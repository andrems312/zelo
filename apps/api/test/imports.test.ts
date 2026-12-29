import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { addDays, todayIn, type ImportBatch, type ImportRow } from '@zelo/shared';
import { eq } from 'drizzle-orm';
import { aiUsage, serviceRecords } from '../src/db/schema';
import { FakeAiProvider } from '../src/lib/ai';
import { parseInvoiceXml, rowsFromInvoice, tidyCompany, tidyName } from '../src/modules/imports/nfe';
import { decodeText } from '../src/modules/imports/csv';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const br = (iso: string) => iso.split('-').reverse().join('/');
type Client = Awaited<ReturnType<typeof t.client>>;
const enc = (s: string) => new TextEncoder().encode(s);

async function owner() {
  const c = await t.client();
  expect((await c.post('/api/auth/register', validUser)).statusCode).toBe(201);
  const propertyId = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: [] })).json().property.id as string;
  return { c, propertyId };
}

const upload = async (c: Client, propertyId: string, source: string, bytes: Uint8Array, filename: string, target = 'expense') => {
  const res = await c.upload(`/api/properties/${propertyId}/imports?source=${source}&target=${target}`, bytes, filename);
  return res;
};

export function invoiceXml(opts: { key?: string; items?: { desc: string; ncm: string; q?: number; unit: number }[]; status?: string; date?: string } = {}) {
  const key = opts.key ?? '35260612345678000199550010000123451000012345';
  const items = opts.items ?? [
    { desc: 'AR CONDICIONADO SPLIT LG DUAL INVERTER 12000 BTUS', ncm: '84151011', unit: 2899.9 },
    { desc: 'SUPORTE PARA CONDENSADORA', ncm: '73269090', unit: 89.9 },
  ];
  const total = items.reduce((s, i) => s + i.unit * (i.q ?? 1), 0).toFixed(2);
  const det = items
    .map(
      (i, n) =>
        `<det nItem="${n + 1}"><prod><cProd>${n}</cProd><xProd>${i.desc}</xProd><NCM>${i.ncm}</NCM><CFOP>5102</CFOP><uCom>UN</uCom><qCom>${(i.q ?? 1).toFixed(4)}</qCom><vUnCom>${i.unit.toFixed(2)}</vUnCom><vProd>${(i.unit * (i.q ?? 1)).toFixed(2)}</vProd></prod></det>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc versao="4.00" xmlns="http://www.portalfiscal.inf.br/nfe"><NFe><infNFe Id="NFe${key}" versao="4.00"><ide><cUF>35</cUF><mod>55</mod><serie>1</serie><nNF>12345</nNF><dhEmi>${opts.date ?? today}T10:30:00-03:00</dhEmi></ide><emit><CNPJ>12345678000199</CNPJ><xNome>CLIMA FRIO COMERCIO DE ARES LTDA</xNome><xFant>CLIMA FRIO</xFant></emit><dest><CPF>12345678909</CPF><xNome>MARIA SOUZA</xNome></dest>${det}<total><ICMSTot><vNF>${total}</vNF></ICMSTot></total></infNFe></NFe><protNFe><infProt><chNFe>${key}</chNFe><cStat>${opts.status ?? '100'}</cStat></infProt></protNFe></nfeProc>`;
}

describe('importação de planilha', () => {
  it('lê a planilha, separa contas de serviços, marca o que já existe e só grava depois de confirmar', async () => {
    const { c, propertyId } = await owner();
    // Já existe a conta de luz de dois dias atrás: a linha igual entra desmarcada.
    await c.post(`/api/properties/${propertyId}/expenses`, { title: 'Luz', category: 'utilities', amountCents: 18990, dueOn: addDays(today, -2), paidOn: addDays(today, -2) });
    const csv = [
      'Data;Descrição;Categoria;Valor;Fornecedor',
      `${br(addDays(today, -10))};Condomínio;;R$ 850,00;`,
      `${br(addDays(today, -2))};Conta de luz;Energia;189,90;Enel`,
      `${br(addDays(today, -5))};Conserto do vazamento da pia;;350,00;Hidro Já`,
      `${br(addDays(today, 3))};IPTU parcela 4;IPTU;120,00;`,
      `;Sem data;;10,00;`,
      `${br(addDays(today, -1))};Aluguel recebido;;-2500,00;`,
    ].join('\r\n');
    const res = await upload(c, propertyId, 'csv', enc(`\uFEFF${csv}`), 'gastos.csv');
    expect(res.statusCode, res.body).toBe(201);
    const batch = res.json().batch as ImportBatch;
    expect(batch.csv!.mapping).toMatchObject({ date: 0, title: 1, category: 2, amount: 3, provider: 4 });
    const [condo, luz, conserto, iptu, semData, aluguel] = batch.rows;
    expect(condo).toMatchObject({ target: 'expense', include: true, data: { category: 'condo', amountCents: 85000, paid: true } });
    expect(luz!.include).toBe(false);
    expect(luz!.issues.map((i) => i.message).join()).toMatch(/já está no imóvel/);
    // Conserto não vira gasto avulso: vai para o Histórico, como serviço.
    expect(conserto).toMatchObject({ target: 'record', data: { category: 'hydraulic', providerName: 'Hidro Já', amountCents: 35000 } });
    // Data no futuro e "IPTU": conta a pagar? Na planilha sem situação, fica como paga e dá erro.
    expect(iptu!.issues.some((i) => i.level === 'error' && i.field === 'date')).toBe(true);
    expect(semData!.issues.some((i) => i.level === 'error' && i.field === 'date')).toBe(true);
    expect(aluguel).toMatchObject({ include: false });

    // Nada entrou ainda.
    expect((await c.get(`/api/properties/${propertyId}/expenses`)).json().expenses).toHaveLength(1);
    // Com linha marcada e com erro, não confirma.
    expect((await c.post(`/api/imports/${batch.id}/commit`)).statusCode).toBe(400);
    // Corrigir: o IPTU é conta a pagar; a sem data sai.
    const fixed = (await c.patch(`/api/import-rows/${iptu!.id}`, { data: { paid: false } })).json().row as ImportRow;
    expect(fixed.issues.filter((i) => i.level === 'error')).toEqual([]);
    await c.patch(`/api/import-rows/${semData!.id}`, { include: false });

    const done = await c.post(`/api/imports/${batch.id}/commit`);
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json().batch).toMatchObject({ status: 'done', counts: { created: 3 } });
    const expenses = (await c.get(`/api/properties/${propertyId}/expenses`)).json().expenses as { title: string; paidOn: string | null }[];
    expect(expenses.map((e) => e.title).sort()).toEqual(['Condomínio', 'IPTU parcela 4', 'Luz']);
    expect(expenses.find((e) => e.title === 'IPTU parcela 4')!.paidOn).toBeNull();
    const records = (await c.get(`/api/properties/${propertyId}/records`)).json().records as { title: string; costCents: number; origin: string }[];
    expect(records).toEqual([expect.objectContaining({ title: 'Conserto do vazamento da pia', costCents: 35000, origin: 'import' })]);
    // Os lançamentos dos Gastos dizem de onde vieram (o selo "Importado").
    const entries = (await c.get(`/api/properties/${propertyId}/finance/entries`)).json().entries as { title: string; origin: string }[];
    expect(Object.fromEntries(entries.map((e) => [e.title, e.origin]))).toMatchObject({
      Luz: 'manual',
      Condomínio: 'import',
      'Conserto do vazamento da pia': 'import',
    });
    // Confirmar de novo não duplica.
    expect((await c.post(`/api/imports/${batch.id}/commit`)).statusCode).toBe(409);

    // Desfazer tira o que entrou.
    const undo = await c.post(`/api/imports/${batch.id}/undo`);
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json()).toMatchObject({ batch: { status: 'undone' }, kept: [] });
    expect((await c.get(`/api/properties/${propertyId}/expenses`)).json().expenses).toHaveLength(1);
    expect((await c.get(`/api/properties/${propertyId}/records`)).json().records).toHaveLength(0);
  });

  it('a planilha exportada pelo Zelo volta com destino, área do serviço e situação', async () => {
    const { c, propertyId } = await owner();
    const csv = [
      'Data;Descrição;Origem;Categoria;Área do serviço;Prestador;Valor (R$);Situação;Tipo;Garantia até;Selo nº',
      `${br(addDays(today, -30))};Revisão do aquecedor;Serviço (histórico);Manutenção e consertos;Gás;Gás Total;280,00;Pago;Preventiva (plano);${br(addDays(today, 335))};3`,
      `${br(addDays(today, -20))};Condomínio;Conta recorrente;Condomínio;;;900,00;Pago;;;`,
      `${br(addDays(today, -15))};Indenização;Recebimento;Indenização de seguro;;;-1200,00;Recebido;;;`,
    ].join('\r\n');
    const batch = (await upload(c, propertyId, 'csv', enc(csv), 'zelo.csv')).json().batch as ImportBatch;
    expect(batch.rows[0]).toMatchObject({ target: 'record', data: { category: 'gas', kind: 'maintenance', providerName: 'Gás Total', warrantyUntil: addDays(today, 335) } });
    expect(batch.rows[1]).toMatchObject({ target: 'expense', data: { category: 'condo', paid: true } });
    expect(batch.rows[2]!.include).toBe(false);
  });

  it('sem cabeçalho, adivinha as colunas pelo conteúdo; trocar o mapeamento refaz a leitura', async () => {
    const { c, propertyId } = await owner();
    const csv = `${br(addDays(today, -3))},Internet fibra,129.90\n${br(addDays(today, -33))},Internet fibra,129.90\n`;
    const batch = (await upload(c, propertyId, 'csv', enc(csv), 'internet.csv')).json().batch as ImportBatch;
    expect(batch.csv!.headers).toEqual(['Coluna 1', 'Coluna 2', 'Coluna 3']);
    expect(batch.csv!.mapping).toMatchObject({ date: 0, amount: 2, title: 1 });
    expect(batch.rows[0]).toMatchObject({ data: { title: 'Internet fibra', amountCents: 12990, category: 'utilities' } });
    const remapped = (await c.patch(`/api/imports/${batch.id}/mapping`, { mapping: { date: 0, title: 2, amount: null } })).json().batch as ImportBatch;
    expect(remapped.rows[0]!.data).toMatchObject({ title: '129.90', amountCents: null });
  });

  it('o lote é de quem enviou; quem só lê não importa; o profissional não lança gastos', async () => {
    const { c, propertyId } = await owner();
    const batch = (await upload(c, propertyId, 'csv', enc('Data;Descrição;Valor\n01/01/2026;Luz;10,00'), 'a.csv')).json().batch as ImportBatch;
    await c.post(`/api/properties/${propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = t.mailer.outbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!;
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com', name: 'Leitor' });
    expect((await viewer.post('/api/invites/accept', { token: decodeURIComponent(token) })).statusCode).toBe(200);
    expect((await viewer.get(`/api/imports/${batch.id}`)).statusCode).toBe(404);
    expect((await upload(viewer, propertyId, 'csv', enc('Data;Descrição;Valor\n01/01/2026;Luz;10,00'), 'a.csv')).statusCode).toBe(403);
    expect((await viewer.get(`/api/properties/${propertyId}/imports`)).json().imports).toEqual([]);
    expect((await c.get(`/api/properties/${propertyId}/imports`)).json().imports).toHaveLength(1);
  });

  it('planilha grande demais, vazia ou com mais linhas que o limite não entra', async () => {
    const { c, propertyId } = await owner();
    expect((await upload(c, propertyId, 'csv', enc(''), 'v.csv')).statusCode).toBe(400);
    const many = ['Data;Descrição;Valor', ...Array.from({ length: 501 }, (_, i) => `01/01/2026;Item ${i};1,00`)].join('\n');
    expect((await upload(c, propertyId, 'csv', enc(many), 'm.csv')).json().error.message).toMatch(/500 linhas/);
  });

  it('arruma nomes de produto e de empresa vindos da nota', () => {
    expect(tidyName('AQUECEDOR A GAS RINNAI REU 1802 FEH 32L')).toBe('Aquecedor a gas Rinnai REU 1802 FEH 32L');
    expect(tidyName('TUBO PVC SOLDAVEL 25MM')).toBe('Tubo PVC soldavel 25MM');
    expect(tidyCompany('AQUECE BEM COMERCIO LTDA')).toBe('Aquece Bem Comercio');
    expect(tidyCompany('CASA & OBRA MATERIAIS DE CONSTRUCAO S/A')).toBe('Casa & Obra Materiais de Construcao');
  });

  it('lê Windows-1252, como o Excel salva', () => {
    expect(decodeText(new Uint8Array([0x43, 0x6f, 0x6e, 0x64, 0x6f, 0x6d, 0xed, 0x6e, 0x69, 0x6f]))).toBe('Condomínio');
  });
});

describe('importação de nota fiscal (XML)', () => {
  it('a nota vira a compra e o equipamento; a mesma nota não entra duas vezes', async () => {
    const { c, propertyId } = await owner();
    const res = await upload(c, propertyId, 'nfe', enc(invoiceXml()), 'nota.xml');
    expect(res.statusCode, res.body).toBe(201);
    const batch = res.json().batch as ImportBatch;
    expect(batch.invoice).toMatchObject({ number: '12345', issuer: 'CLIMA FRIO', totalCents: 298980, issuedOn: today });
    const [purchase, ac] = batch.rows;
    expect(purchase).toMatchObject({ target: 'expense', data: { title: 'Compra em Clima Frio', category: 'furnishing', amountCents: 298980, date: today } });
    expect(purchase!.data.notes).toMatch(/Ar condicionado split LG/);
    expect(ac).toMatchObject({ target: 'equipment', data: { title: 'Ar condicionado split LG dual inverter 12000 BTUS', category: 'climate', brand: 'LG', date: today } });
    expect(batch.rows).toHaveLength(2);
    // O CPF da compradora não aparece em lugar nenhum.
    expect(JSON.stringify(batch)).not.toMatch(/12345678909|MARIA SOUZA/);

    const done = await c.post(`/api/imports/${batch.id}/commit`);
    expect(done.statusCode, done.body).toBe(200);
    const eq = (await c.get(`/api/properties/${propertyId}/equipment`)).json().equipment as { name: string; origin?: string }[];
    expect(eq.map((e) => e.name)).toEqual(['Ar condicionado split LG dual inverter 12000 BTUS']);

    const again = (await upload(c, propertyId, 'nfe', enc(invoiceXml()), 'nota.xml')).json().batch as ImportBatch;
    expect(again.rows.every((r) => !r.include)).toBe(true);
    expect(again.rows[0]!.issues[0]!.message).toMatch(/já foi importada/);
  });

  it('material de obra vai para o Histórico; aparelho barato não vira equipamento', () => {
    const rows = rowsFromInvoice(
      parseInvoiceXml(
        invoiceXml({
          items: [
            { desc: 'TUBO PVC SOLDAVEL 25MM 6M', ncm: '39172300', q: 4, unit: 24.9 },
            { desc: 'REGISTRO DE GAVETA 3/4 DOCOL', ncm: '84818093', unit: 79.9 },
            { desc: 'VENTILADOR DE MESA 30CM', ncm: '84145110', unit: 129.9 },
          ],
        }),
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ target: 'record', data: { title: 'Compra de material em Clima Frio', category: 'hydraulic', amountCents: 30940 } });
  });

  it('NFS-e nos padrões nacional, ABRASF e paulistano vira serviço no Histórico, sem dados do tomador', async () => {
    const { c, propertyId } = await owner();
    const national = `<?xml version="1.0" encoding="UTF-8"?><NFSe xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.00"><infNFSe Id="NFS35503082123456780001990000000000001224010000001"><xLocEmi>São Paulo</xLocEmi><nNFSe>122</nNFSe><cStat>100</cStat><emit><CNPJ>12345678000199</CNPJ><xNome>HIDRO JA SERVICOS LTDA</xNome></emit><valores><vLiq>480.00</vLiq></valores><DPS versao="1.00"><infDPS Id="DPS1"><dhEmi>${today}T09:00:00-03:00</dhEmi><dCompet>${today}</dCompet><toma><CPF>12345678909</CPF><xNome>MARIA SOUZA</xNome></toma><serv><cServ><cTribNac>070201</cTribNac><xDescServ>Troca do registro do chuveiro e conserto de vazamento na tubulação do banheiro.</xDescServ></cServ></serv><valores><vServPrest><vServ>480.00</vServ></vServPrest></valores></infDPS></DPS></infNFSe></NFSe>`;
    let res = await upload(c, propertyId, 'nfe', enc(national), 'nfse.xml');
    expect(res.statusCode, res.body).toBe(201);
    let batch = res.json().batch as ImportBatch;
    expect(batch.rows).toHaveLength(1);
    expect(batch.rows[0]).toMatchObject({
      target: 'record',
      include: true,
      data: { title: 'Troca do registro do chuveiro e conserto de vazamento na tubulação do banheiro.', category: 'hydraulic', amountCents: 48000, providerName: 'Hidro Ja Servicos', date: today },
    });
    // Nada do tomador.
    expect(JSON.stringify(batch)).not.toMatch(/MARIA|12345678909/);
    expect((await c.post(`/api/imports/${batch.id}/commit`)).statusCode).toBe(200);
    // A mesma nota de novo entra desmarcada.
    batch = (await upload(c, propertyId, 'nfe', enc(national), 'nfse.xml')).json().batch as ImportBatch;
    expect(batch.rows[0]!.include).toBe(false);

    const abrasf = `<CompNfse xmlns="http://www.abrasf.org.br/nfse.xsd"><Nfse versao="2.04"><InfNfse Id="n1"><Numero>3051</Numero><CodigoVerificacao>AB12</CodigoVerificacao><DataEmissao>${today}T14:10:00</DataEmissao><ValoresNfse><ValorLiquidoNfse>350.00</ValorLiquidoNfse></ValoresNfse><PrestadorServico><IdentificacaoPrestador><CpfCnpj><Cnpj>98765432000110</Cnpj></CpfCnpj></IdentificacaoPrestador><RazaoSocial>ELETRICA LUZ ME</RazaoSocial></PrestadorServico><DeclaracaoPrestacaoServico><InfDeclaracaoPrestacaoServico><Servico><Valores><ValorServicos>350.00</ValorServicos></Valores><Discriminacao>Instalação de disjuntor DR no quadro de energia|Teste das tomadas</Discriminacao></Servico><Tomador><RazaoSocial>MARIA SOUZA</RazaoSocial></Tomador></InfDeclaracaoPrestacaoServico></DeclaracaoPrestacaoServico></InfNfse></Nfse></CompNfse>`;
    batch = (await upload(c, propertyId, 'nfe', enc(abrasf), 'abrasf.xml')).json().batch as ImportBatch;
    expect(batch.rows[0]).toMatchObject({
      target: 'record',
      data: { title: 'Instalação de disjuntor DR no quadro de energia', category: 'electrical', amountCents: 35000, providerName: 'Eletrica Luz' },
    });
    expect(batch.rows[0]!.data.notes).toContain('Teste das tomadas');

    const sp = `<RetornoConsulta><NFe><ChaveNFe><InscricaoPrestador>12345678</InscricaoPrestador><NumeroNFe>77</NumeroNFe><CodigoVerificacao>XYZ</CodigoVerificacao></ChaveNFe><DataEmissaoNFe>${today}T10:00:00</DataEmissaoNFe><StatusNFe>C</StatusNFe><CPFCNPJPrestador><CNPJ>11222333000144</CNPJ></CPFCNPJPrestador><RazaoSocialPrestador>PINTURAS SILVA LTDA</RazaoSocialPrestador><ValorServicos>1200.00</ValorServicos><Discriminacao>Pintura da sala e do corredor</Discriminacao></NFe></RetornoConsulta>`;
    batch = (await upload(c, propertyId, 'nfe', enc(sp), 'sp.xml')).json().batch as ImportBatch;
    expect(batch.rows[0]).toMatchObject({ target: 'record', data: { amountCents: 120000, providerName: 'Pinturas Silva' } });
    expect(batch.rows[0]!.issues.map((i) => i.message).join()).toMatch(/cancelada/);
  });

  it('recusa XML com entidades e arquivo que não é nota; avisa nota não autorizada', async () => {
    const { c, propertyId } = await owner();
    const bomb = await upload(c, propertyId, 'nfe', enc('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY a "aaaa">]><a>&a;</a>'), 'b.xml');
    expect(bomb.statusCode).toBe(400);
    expect((await upload(c, propertyId, 'nfe', enc('<html></html>'), 'x.xml')).json().error.message).toMatch(/não é uma NF-e/);
    const canceled = (await upload(c, propertyId, 'nfe', enc(invoiceXml({ status: '101', key: '1'.repeat(44) })), 'c.xml')).json().batch as ImportBatch;
    expect(canceled.rows[0]!.issues.map((i) => i.message).join()).toMatch(/não aparece como autorizada/);
  });

  it('o profissional importa a nota como serviço, mas não como gasto', async () => {
    const { c, propertyId } = await owner();
    const pro = await t.client();
    await pro.post('/api/auth/register', { ...validUser, email: 'eng@exemplo.com', name: 'Eng' });
    const code = (await pro.put('/api/professional/profile', { profession: 'engineer', council: 'none' })).json().profile.connectCode;
    await c.post(`/api/properties/${propertyId}/professionals`, { code });
    const batch = (await upload(pro, propertyId, 'nfe', enc(invoiceXml()), 'n.xml')).json().batch as ImportBatch;
    expect(batch.rows[0]!.issues[0]).toMatchObject({ level: 'error', message: expect.stringMatching(/não pode lançar gastos/) });
    const switched = (await pro.patch(`/api/import-rows/${batch.rows[0]!.id}`, { target: 'record' })).json().row as ImportRow;
    expect(switched.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect((await pro.post(`/api/imports/${batch.id}/commit`)).statusCode).toBe(200);
  });
});

describe('leitura por IA (simulador)', () => {
  it('pede consentimento, respeita a cota do mês, registra o uso e manda a sugestão para revisão', async () => {
    const { c, propertyId } = await owner();
    const app = await t.appPromise;
    const fake = app.ai as FakeAiProvider;
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
    const sha = createHash('sha256').update(photo).digest('hex');
    fake.register(sha, {
      documentKind: 'receipt',
      suggestions: [
        {
          target: 'record',
          fields: { title: 'Troca do chuveiro', date: br(addDays(today, -1)), amountCents: 38990, category: 'hydraulic', providerName: 'João Encanador', kind: 'replacement' },
          confidence: { title: 0.95, amountCents: 0.4 },
          evidence: [{ field: 'amountCents', quote: 'TOTAL R$ 389,90', page: 1 }],
        },
        { target: 'expense', fields: { title: 'Taxa de visita', amountCents: 5000, category: 'nave' }, evidence: [] },
      ],
    });

    expect((await c.get('/api/ai/status')).json().ai).toMatchObject({ enabled: true, simulated: true, consented: false, usedThisMonth: 0 });
    const noConsent = await upload(c, propertyId, 'ai', photo, 'recibo.jpg');
    expect(noConsent.statusCode).toBe(403);
    expect(noConsent.json().error.message).toMatch(/autorize/);
    await c.put('/api/ai/consent', { consent: true });

    const res = await upload(c, propertyId, 'ai', photo, 'recibo.jpg');
    expect(res.statusCode, res.body).toBe(201);
    const batch = res.json().batch as ImportBatch;
    expect(batch).toMatchObject({ source: 'ai', status: 'review', ai: { provider: 'fake', model: 'simulador-1' } });
    const [chuveiro, taxa] = batch.rows;
    expect(chuveiro).toMatchObject({ target: 'record', data: { date: addDays(today, -1), amountCents: 38990, kind: 'replacement' }, source: { quote: 'TOTAL R$ 389,90', page: 1 } });
    expect(chuveiro!.issues.map((i) => i.message).join()).toMatch(/Leitura duvidosa: confira o valor/);
    // Categoria inventada vira "Outros", com aviso; sem trecho de origem, aviso também; sem data, erro.
    expect(taxa).toMatchObject({ data: { category: 'other' } });
    expect(taxa!.issues.map((i) => i.message).join()).toMatch(/não existe no Zelo.*não indicou de onde|não indicou de onde.*não existe no Zelo/s);
    expect(taxa!.issues.some((i) => i.level === 'error' && i.field === 'date')).toBe(true);

    await c.patch(`/api/import-rows/${taxa!.id}`, { include: false });
    expect((await c.post(`/api/imports/${batch.id}/commit`)).statusCode).toBe(200);
    const [record] = (await t.db.select().from(serviceRecords).where(eq(serviceRecords.propertyId, propertyId))) as { origin: string; title: string }[];
    expect(record).toMatchObject({ origin: 'ai_confirmed', title: 'Troca do chuveiro' });
    const usage = await t.db.select().from(aiUsage);
    expect(usage).toEqual([expect.objectContaining({ provider: 'fake', task: 'document_fields', outcome: 'ok', costMicrosUsd: 0 })]);
    expect((await c.get('/api/ai/status')).json().ai).toMatchObject({ consented: true, usedThisMonth: 1 });
  });

  it('falha do provedor e resposta fora do formato não criam nada, mas ficam registradas', async () => {
    const { c, propertyId } = await owner();
    await c.put('/api/ai/consent', { consent: true });
    const pdf = enc('%PDF-1.4 teste');
    const down = await upload(c, propertyId, 'ai', pdf, 'falha.pdf');
    expect(down.statusCode).toBe(500);
    expect(down.json().error.message).toMatch(/não respondeu/);
    const bad = await upload(c, propertyId, 'ai', pdf, 'invalido.pdf');
    expect(bad.statusCode).toBe(400);
    expect((await c.get(`/api/properties/${propertyId}/imports`)).json().imports).toEqual([]);
    expect((await t.db.select().from(aiUsage)).map((u) => u.outcome).sort()).toEqual(['error', 'invalid']);
    // Arquivo que não é foto nem PDF não vai para a IA.
    expect((await upload(c, propertyId, 'ai', enc('oi'), 'a.txt')).statusCode).toBe(400);
  });

  it('a cota do mês por pessoa vale', async () => {
    const { c, propertyId } = await owner();
    await c.put('/api/ai/consent', { consent: true });
    const user = (await c.get('/api/auth/session')).json().user;
    await t.db.insert(aiUsage).values(Array.from({ length: 30 }, () => ({ userId: user.id, provider: 'fake', model: 'x', task: 'document_fields', outcome: 'ok' })));
    const res = await upload(c, propertyId, 'ai', new Uint8Array([0xff, 0xd8, 0xff, 0]), 'nota-luz-10,00.jpg');
    expect(res.statusCode).toBe(429);
    expect(res.json().error.message).toMatch(/30 leituras/);
  });
});
