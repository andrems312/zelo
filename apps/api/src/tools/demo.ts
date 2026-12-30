/**
 * Dados de demonstração: uma conta com um apartamento já "vivido", para avaliar o Zelo
 * sem precisar cadastrar tudo à mão.
 *
 *   pnpm demo                      (no desenvolvimento, usa apps/api/.env)
 *   node dist/tools/demo.js        (na imagem Docker ou com a API compilada)
 *
 * Tudo passa pela própria API (as mesmas regras e validações de quem usa o app), então os
 * dados saem coerentes: selos encadeados, plano recalculado, avisos e passaporte. Rodar de
 * novo apaga a conta de demonstração e cria outra do zero. Recusa rodar em produção.
 */
import { crc32, deflateSync } from 'node:zlib';
import PDFDocument from 'pdfkit';
import { eq } from 'drizzle-orm';
import { addDays, addMonths, CSRF_HEADER, CSRF_HEADER_VALUE, defaultFeatures, suggestedRooms, todayIn, unitsByFloor } from '@zelo/shared';
import { buildApp } from '../app';
import { loadConfig } from '../config';
import { createDb } from '../db/client';
import { buildingHealthSnapshots, users } from '../db/schema';
import { MemoryMailer } from '../lib/mailer';
import { runReminderScan } from '../modules/notifications/reminders';
import { snapshotBuilding } from '../modules/buildings/history';

export const DEMO_EMAIL = 'demo@zelo.local';
export const DEMO_PASSWORD = 'casa-azul-2026!';
/** Segunda pessoa, com quem o apartamento é compartilhado (para ver os avisos de solicitação). */
const PARTNER_EMAIL = 'carlos@zelo.local';
const TENANT_EMAIL = 'julia@zelo.local';
/** A engenheira que cuida do apartamento: entrou pelo código de conexão e fez o laudo. */
const PROFESSIONAL_EMAIL = 'marina@zelo.local';
/** O síndico do prédio da Ana: o edifício tem as áreas comuns, e o apartamento dela está ligado. */
const MANAGER_EMAIL = 'roberto@zelo.local';
/** A administradora que cuida dos dois prédios do Roberto, e o gerente predial da equipe. */
const ORG_ADMIN_EMAIL = 'paula@zelo.local';
/** Síndica convidada pelo pré-cadastro: ainda sem conta, para mostrar o fluxo do convite. */
const DRAFT_MANAGER_EMAIL = 'carla@zelo.local';
const ORG_MANAGER_EMAIL = 'bruno@zelo.local';

const config = loadConfig();
if (config.isProduction) {
  console.error('Os dados de demonstração não podem ser criados em produção.');
  process.exit(2);
}

const { db, sql } = createDb(config.DATABASE_URL);
const mailer = new MemoryMailer();
const app = await buildApp({ config, db, mailer, rateLimit: false });
let cookie = '';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: Method, url: string, body?: unknown): Promise<any> {
  const res = await app.inject({
    method,
    url: `/api${url}`,
    payload: body as never,
    headers: {
      ...(cookie && { cookie }),
      ...(method !== 'GET' && { [CSRF_HEADER]: CSRF_HEADER_VALUE, origin: config.APP_URL }),
    },
  });
  const set = res.cookies.find((c) => c.name.endsWith('zelo_session'));
  if (set) cookie = set.value ? `${set.name}=${set.value}` : '';
  if (res.statusCode >= 400) throw new Error(`${method} ${url} → ${res.statusCode}: ${res.body}`);
  return res.body ? res.json() : null;
}

/** PDF de uma página, para os anexos parecerem documentos de verdade quando abertos. */
function pdf(title: string, lines: string[]): Promise<Uint8Array> {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 56 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.fontSize(9).fillColor('#a8a29e').text('DOCUMENTO FICTÍCIO · DADOS DE DEMONSTRAÇÃO DO ZELO');
    doc.moveDown(1.5).fontSize(18).fillColor('#1c1917').text(title);
    doc.moveDown().fontSize(11).fillColor('#44403c');
    for (const line of lines) doc.text(line).moveDown(0.4);
    doc.end();
  });
}

async function upload(propertyId: string, target: string, filename: string, bytes: Uint8Array, type = 'application/pdf') {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type }), filename);
  return call('POST', `/properties/${propertyId}/attachments?${target}`, form);
}

/** Uma "foto" PNG simples (degradê com uma faixa), para a vistoria e o laudo terem imagem. */
function photo(width: number, height: number, from: [number, number, number], to: [number, number, number]): Uint8Array {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1);
    const stripe = Math.abs(y - height * 0.62) < height * 0.04;
    for (let x = 0; x < width; x++) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) rows[o + c] = stripe ? 70 : Math.round(from[c]! + (to[c]! - from[c]!) * t - (x / width) * 18);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return new Uint8Array(
    Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]),
  );
}

try {
  // Recomeçar do zero: os imóveis próprios vão para a lixeira, e a exclusão da conta os apaga
  // de vez, com os arquivos (a conta só sai sem imóvel próprio ativo).
  // O gerente sai antes da administradora: a última pessoa leva a administradora junto.
  for (const email of [DEMO_EMAIL, PARTNER_EMAIL, TENANT_EMAIL, PROFESSIONAL_EMAIL, MANAGER_EMAIL, DRAFT_MANAGER_EMAIL, ORG_MANAGER_EMAIL, ORG_ADMIN_EMAIL]) {
    const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (existing) {
      await call('POST', '/auth/login', { email, password: DEMO_PASSWORD });
      const { properties: mine } = (await call('GET', '/properties')) as { properties: { id: string; role: string }[] };
      for (const p of mine.filter((x) => x.role === 'owner')) {
        await call('POST', `/properties/${p.id}/trash`, { password: DEMO_PASSWORD });
      }
      await call('POST', '/account/delete', { password: DEMO_PASSWORD });
      cookie = '';
    }
  }

  await call('POST', '/auth/register', { name: 'Ana Ribeiro', email: DEMO_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, DEMO_EMAIL));

  const today = todayIn('America/Sao_Paulo');
  const ago = (days: number) => addDays(today, -days);
  const ahead = (days: number) => addDays(today, days);

  const { property } = await call('POST', '/properties', {
    name: 'Apartamento Pinheiros',
    kind: 'apartment',
    city: 'São Paulo',
    state: 'SP',
    builtYear: 2019,
    handoverDate: '2019-08-15',
    features: [...defaultFeatures('apartment'), 'air_conditioning', 'gas_heater', 'water_filter'],
    street: 'Rua dos Pinheiros',
    streetNumber: '1200',
    complement: 'Apto 84',
    neighborhood: 'Pinheiros',
    postalCode: '05422-001',
    registryNumber: '123.456',
    registryOffice: '10º Cartório de Registro de Imóveis de São Paulo',
    privateAreaM2: 78,
    bedrooms: 2,
    bathrooms: 2,
    parkingSpaces: 1,
    builderName: 'Construtora Exemplo',
    developmentName: 'Residencial Jardim das Árvores',
  });
  const pid: string = property.id;

  // Prestadores
  const provider = async (name: string, specialty: string, phone: string, rating: number) =>
    (await call('POST', `/properties/${pid}/providers`, { name, specialty, phone, rating })).provider.id as string;
  const eletricista = await provider('João Eletricista', 'electrical', '(11) 98888-1111', 5);
  const hidraulica = await provider('Hidro Serviços Ltda.', 'hydraulic', '(11) 3333-2222', 4);
  const clima = await provider('Clima Ar Refrigeração', 'climate', '(11) 97777-3333', 5);

  // Ambientes: os sugeridos para um apartamento, com o banheiro da suíte a mais
  const { rooms } = await call('POST', `/properties/${pid}/rooms/batch`, {
    rooms: [...suggestedRooms('apartment'), { name: 'Banheiro da suíte', kind: 'bathroom' }],
  });
  const room = (name: string) => (rooms as { id: string; name: string }[]).find((r) => r.name === name)!.id;

  // Equipamentos
  const equip = async (body: Record<string, unknown>) => (await call('POST', `/properties/${pid}/equipment`, body)).equipment.id as string;
  const split = await equip({
    name: 'Ar-condicionado da sala',
    category: 'climate',
    brand: 'Marca Exemplo',
    model: 'Split Inverter 12.000 BTU',
    roomId: room('Sala'),
    location: 'Parede da janela',
    installedOn: ago(300),
    warrantyUntil: ahead(430),
    providerId: clima,
  });
  await upload(pid, `equipmentId=${split}`, 'nota-fiscal-ar-condicionado.pdf', await pdf('Nota fiscal · Ar-condicionado', [
    'Split Inverter 12.000 BTU, instalação inclusa.',
    'Garantia do fabricante: 24 meses a partir da instalação.',
  ]));
  const heater = await equip({
    name: 'Aquecedor a gás',
    category: 'gas',
    brand: 'Marca Exemplo',
    model: 'Passagem 20 L/min',
    roomId: room('Área de serviço'),
    installedOn: '2019-08-15',
    warrantyUntil: '2021-08-15',
  });
  await equip({ name: 'Purificador de água', category: 'hydraulic', roomId: room('Cozinha'), installedOn: ago(500) });

  // Documentos
  const doc = async (body: Record<string, unknown>) => (await call('POST', `/properties/${pid}/documents`, body)).document.id as string;
  const registry = await doc({ type: 'registry', title: 'Matrícula atualizada', issuedOn: ago(200) });
  await upload(pid, `documentId=${registry}`, 'matricula.pdf', await pdf('Certidão de matrícula', [
    'Matrícula nº 123.456 · 10º Cartório de Registro de Imóveis de São Paulo.',
    'Documento fictício, apenas para demonstração.',
  ]));
  const manual = await doc({ type: 'owner_manual', title: 'Manual do proprietário da construtora', issuedOn: '2019-08-15' });
  await upload(pid, `documentId=${manual}`, 'manual-do-proprietario.pdf', await pdf('Manual de uso, operação e manutenção', [
    'Prazos de garantia por sistema e rotinas de manutenção recomendadas.',
  ]));
  // Garantias da construção (prazos fictícios do "termo" da demo, não referências normativas).
  const planTasks = (await call('GET', `/properties/${pid}/tasks`)).tasks as { id: string; templateKey: string | null }[];
  const taskOf = (key: string) => planTasks.filter((t) => t.templateKey === key).map((t) => t.id);
  const warranty = (body: Record<string, unknown>) =>
    call('POST', `/properties/${pid}/warranties`, { startsOn: '2019-08-15', documentId: manual, ...body });
  await warranty({
    system: 'structure',
    title: 'Estrutura (solidez e segurança)',
    months: 120,
    source: 'Manual do proprietário, tabela de garantias (exemplo)',
    taskIds: taskOf('cracks_inspection'),
  });
  await warranty({
    system: 'electrical',
    title: 'Quadro e circuitos elétricos',
    startsOn: ago(4 * 365 + 330),
    months: 60,
    source: 'Termo de garantia da reforma elétrica (exemplo)',
    conditions: 'Teste semestral do dispositivo DR e revisão do quadro por eletricista.',
    taskIds: [...taskOf('dr_test'), ...taskOf('electrical_panel')],
  });
  await warranty({
    system: 'waterproofing',
    title: 'Impermeabilização das áreas molhadas',
    months: 60,
    source: 'Manual do proprietário, tabela de garantias (exemplo)',
    taskIds: taskOf('grout_sealing'),
  });
  await doc({ type: 'condominium', title: 'Convenção do condomínio' });
  const apolice = await doc({ type: 'insurance', title: 'Apólice do seguro residencial', issuedOn: ago(345), expiresOn: ahead(20) });
  await upload(pid, `documentId=${apolice}`, 'apolice.pdf', await pdf('Apólice de seguro residencial', [
    'Seguradora fictícia, apenas para demonstração.',
  ]));
  // O seguro vence em 20 dias: o aviso de renovação aparece no sino.
  const { policy } = await call('POST', `/properties/${pid}/policies`, {
    kind: 'home',
    insurer: 'Seguradora Horizonte',
    policyNumber: '01.18.2026.0042',
    startsOn: addDays(ahead(20), -365),
    endsOn: ahead(20),
    premiumCents: 68000,
    deductibleCents: 50000,
    coverages: [
      { name: 'Incêndio, raio e explosão', limitCents: 50000000 },
      { name: 'Danos elétricos', limitCents: 1500000 },
      { name: 'Danos por água', limitCents: 1000000 },
      { name: 'Roubo e furto qualificado', limitCents: 2000000 },
      { name: 'Responsabilidade civil familiar', limitCents: 3000000 },
    ],
    assistancePhone: '0800 000 1234',
    broker: 'Corretora Bem Seguro',
    documentId: apolice,
    notes: 'Assistência inclui chaveiro, encanador e eletricista (3 usos por ano).',
  });
  await doc({ type: 'property_tax', title: 'IPTU 2026', issuedOn: ago(330) });

  // Serviços já feitos (a maior parte vai ser selada logo abaixo)
  const record = async (body: Record<string, unknown>) => (await call('POST', `/properties/${pid}/records`, body)).record.id as string;
  const sealed: string[] = [];
  const instalacao = await record({
    title: 'Instalação do ar-condicionado da sala',
    category: 'climate',
    kind: 'installation',
    performedOn: ago(300),
    providerId: clima,
    equipmentId: split,
    costCents: 120000,
    warrantyUntil: ahead(65),
    description: 'Instalação com suporte, dreno e ponto elétrico dedicado. Garantia do serviço: 12 meses.',
  });
  sealed.push(instalacao);
  sealed.push(
    await record({
      title: 'Troca do disjuntor geral',
      category: 'electrical',
      kind: 'replacement',
      performedOn: ago(210),
      providerId: eletricista,
      costCents: 38000,
      warrantyUntil: ahead(155),
      description: 'Disjuntor geral desarmando com o chuveiro e o forno ligados. Trocado por um de 50 A.',
    }),
  );
  const vazamento = await record({
    title: 'Conserto de vazamento sob a pia da cozinha',
    category: 'hydraulic',
    kind: 'repair',
    performedOn: ago(150),
    providerId: hidraulica,
    costCents: 25000,
  });
  await upload(pid, `recordId=${vazamento}`, 'recibo-vazamento.pdf', await pdf('Recibo · Hidro Serviços', [
    'Troca do sifão e da vedação da válvula da pia. Valor: R$ 250,00.',
  ]));
  sealed.push(vazamento);
  // Manutenções do plano já feitas: concluir a tarefa cria o registro e empurra a próxima data.
  const { tasks } = await call('GET', `/properties/${pid}/tasks`);
  const task = (title: string) => (tasks as { id: string; title: string }[]).find((t) => t.title === title)?.id;
  const done = async (title: string, body: Record<string, unknown>) => {
    const id = task(title);
    if (!id) throw new Error(`Tarefa do catálogo não encontrada: ${title}`);
    return (await call('POST', `/tasks/${id}/complete`, body)).recordId as string;
  };
  sealed.push(
    await done('Revisão do aquecedor a gás', {
      doneOn: ago(90),
      equipmentId: heater,
      costCents: 18000,
      notes: 'Limpeza do queimador e teste de estanqueidade.',
    }),
  );
  for (const id of sealed) await call('POST', `/records/${id}/seal`);
  // A nota da instalação chegou depois do selo: vira comprovante complementar.
  await upload(pid, `recordId=${instalacao}`, 'nota-instalacao.pdf', await pdf('Nota fiscal de serviço · Instalação', [
    'Instalação de ar-condicionado split. Valor: R$ 1.200,00.',
  ]));
  // Um registro recente, ainda no prazo de correção (sem selo).
  await record({ title: 'Rejunte do box do banheiro', category: 'finishes', kind: 'repair', performedOn: ago(1), costCents: 15000 });

  await done('Limpar ralos, sifões e caixas sifonadas', { doneOn: ago(20) });
  await done('Trocar o refil do filtro de água', { doneOn: ago(20), costCents: 9500 });

  // Solicitações: uma esperando decidir entre dois orçamentos, uma aprovada com visita marcada,
  // uma simples (sem orçamento) e uma concluída e registrada no histórico.
  const { issue: infiltracao } = await call('POST', `/properties/${pid}/issues`, {
    title: 'Mancha de infiltração no teto do banheiro',
    roomId: room('Banheiro social'),
    category: 'hydraulic',
    priority: 'high',
    requestedOn: ago(6),
    description: 'Provavelmente vem do apartamento de cima. Avisar o síndico.',
  });
  await call('POST', `/issues/${infiltracao.id}/quotes`, {
    providerId: hidraulica,
    amountCents: 85000,
    estimatedDays: 2,
    quotedOn: ago(4),
    description: 'Abrir o forro, localizar o vazamento e refazer a vedação. Pintura à parte.',
  });
  const outra = await provider('Reforma Rápida', 'hydraulic', '(11) 96666-4444', 3);
  await call('POST', `/issues/${infiltracao.id}/quotes`, {
    providerId: outra,
    amountCents: 120000,
    estimatedDays: 4,
    quotedOn: ago(2),
    description: 'Inclui a pintura do teto.',
  });
  await call('POST', `/issues/${infiltracao.id}/notes`, { text: 'Síndico avisado. O vizinho de cima vai deixar entrar na sexta.' });

  const { issue: tomada } = await call('POST', `/properties/${pid}/issues`, {
    title: 'Tomada da cozinha esquentando',
    roomId: room('Cozinha'),
    category: 'electrical',
    requestedOn: ago(3),
    scheduledOn: ahead(2),
  });
  const quoted = await call('POST', `/issues/${tomada.id}/quotes`, { providerId: eletricista, amountCents: 18000, estimatedDays: 1 });
  await call('POST', `/issues/${tomada.id}/quotes/${quoted.issue.quoteList[0].id}/approve`);

  await call('POST', `/properties/${pid}/issues`, {
    title: 'Trocar o vedante da descarga',
    category: 'hydraulic',
    priority: 'low',
  });

  const { issue: porta } = await call('POST', `/properties/${pid}/issues`, {
    title: 'Porta do quarto raspando no piso',
    category: 'finishes',
    roomId: room('Quarto'),
  });
  await call('PATCH', `/issues/${porta.id}`, { status: 'in_progress' });
  await call('POST', `/issues/${porta.id}/resolve`, { performedOn: today, kind: 'repair', costCents: 9000, notes: 'Dobradiças ajustadas.' });

  // Uma ocorrência que virou sinistro, com a indenização já paga (entra em Gastos como recebimento).
  const occurred = new Date(`${ago(48)}T21:40:00-03:00`).toISOString();
  const { issue: raio } = await call('POST', `/properties/${pid}/issues`, {
    title: 'Queda de raio queimou a TV e o roteador',
    kind: 'incident',
    category: 'electrical',
    priority: 'high',
    roomId: room('Sala'),
    occurredAt: occurred,
    requestedOn: ago(48),
    incidentCause: 'electrical',
    damages: 'TV de 55" não liga; roteador queimado; disjuntor da sala desarmou.',
  });
  const { claim } = await call('POST', `/properties/${pid}/claims`, {
    policyId: policy.id,
    issueId: raio.id,
    claimNumber: 'SIN-2026-7781',
    openedOn: ago(47),
    claimedCents: 420000,
  });
  await call('POST', `/claims/${claim.id}/notes`, { text: 'Técnico da seguradora fez a vistoria e levou o laudo da TV.' });
  await call('PATCH', `/claims/${claim.id}`, { status: 'in_review' });
  await call('PATCH', `/claims/${claim.id}`, { status: 'approved', approvedCents: 370000 });
  await call('PATCH', `/claims/${claim.id}`, { status: 'paid', paidCents: 320000, paidOn: ago(9) });
  await call('PATCH', `/issues/${raio.id}`, { status: 'in_progress' });
  await call('POST', `/issues/${raio.id}/resolve`, {
    performedOn: ago(20),
    kind: 'repair',
    costCents: 410000,
    notes: 'TV e roteador substituídos; DPS instalado no quadro.',
  });

  // Financeiro: contas fixas (as passadas pagas, a última do condomínio atrasada), despesas
  // avulsas e o orçamento do ano. Serviços e consertos já entram pelos registros acima.
  const day = (date: string, d: number) => `${date.slice(0, 8)}${String(d).padStart(2, '0')}`;
  const { recurring: condo } = await call('POST', `/properties/${pid}/recurring-expenses`, {
    title: 'Condomínio',
    category: 'condo',
    amountCents: 85000,
    intervalMonths: 1,
    firstDueOn: day(addMonths(today, -5), 10),
    remindDays: 5,
  });
  const { recurring: internet } = await call('POST', `/properties/${pid}/recurring-expenses`, {
    title: 'Internet',
    category: 'utilities',
    amountCents: 12990,
    intervalMonths: 1,
    firstDueOn: day(addMonths(today, -3), 20),
  });
  await call('POST', `/properties/${pid}/recurring-expenses`, {
    title: 'Seguro residencial',
    category: 'insurance',
    amountCents: 68000,
    intervalMonths: 12,
    firstDueOn: addDays(today, 20),
    remindDays: 10,
  });
  const { expenses: bills } = await call('GET', `/properties/${pid}/expenses`);
  const past = (bills as { id: string; dueOn: string; recurringId: string }[])
    .filter((b) => b.dueOn < today)
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  const lastCondo = past.filter((b) => b.recurringId === condo.id).at(-1);
  for (const b of past) {
    if (b.id === lastCondo?.id) continue;
    await call('POST', `/expenses/${b.id}/pay`, { paidOn: b.dueOn, ...(b.recurringId === internet.id && { amountCents: 12990 }) });
  }
  for (const e of [
    { title: 'IPTU (cota única)', category: 'tax', amountCents: 142000, dueOn: ago(120), paidOn: ago(121) },
    { title: 'Conta de luz', category: 'utilities', amountCents: 21870, dueOn: ago(12), paidOn: ago(13) },
    { title: 'Geladeira nova', category: 'furnishing', amountCents: 389000, dueOn: ago(40), paidOn: ago(40) },
    { title: 'Faxina pós-obra', category: 'household', amountCents: 35000, dueOn: ago(25), paidOn: ago(25) },
  ]) {
    await call('POST', `/properties/${pid}/expenses`, e);
  }
  // Contas de água trazidas de uma planilha: mostra a importação revisada (selo "Importado"
  // nos Gastos e o lote em Importações, que dá para desfazer).
  const br = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const sheet = [
    'Data;Descrição;Categoria;Valor;Fornecedor',
    `${br(ago(75))};Conta de água;Água;R$ 96,40;Sabesp`,
    `${br(ago(45))};Conta de água;Água;R$ 88,10;Sabesp`,
    `${br(ago(15))};Conta de água;Água;R$ 91,75;Sabesp`,
  ].join('\r\n');
  const csvForm = new FormData();
  csvForm.append('file', new Blob([new TextEncoder().encode(`\uFEFF${sheet}`)], { type: 'text/csv' }), 'contas-de-agua.csv');
  const { batch } = await call('POST', `/properties/${pid}/imports?source=csv&target=expense`, csvForm);
  await call('POST', `/imports/${batch.id}/commit`);

  await call('POST', `/properties/${pid}/budget`, {
    year: Number(today.slice(0, 4)),
    items: [
      { category: 'maintenance', amountCents: 400000 },
      { category: 'renovation', amountCents: 2000000 },
      { category: 'condo', amountCents: 1020000 },
      { category: 'tax', amountCents: 150000 },
      { category: 'insurance', amountCents: 70000 },
      { category: 'utilities', amountCents: 400000 },
      { category: 'furnishing', amountCents: 300000 },
    ],
  });

  // Uma reforma em obra: orçamento, dois pagamentos feitos e a parcela final a pagar.
  const { renovation: banheiro } = await call('POST', `/properties/${pid}/renovations`, {
    title: 'Reforma do banheiro social',
    scope: 'Trocar revestimento e louças, refazer a impermeabilização do box e a hidráulica do chuveiro.',
    category: 'hydraulic',
    status: 'in_progress',
    startedOn: ago(18),
    plannedStartOn: ago(20),
    plannedEndOn: ahead(15),
    budgetCents: 1800000,
    roomIds: [room('Banheiro social')],
    providerId: outra,
    technicalName: 'Arq. Paula Mendes',
    technicalRegistry: 'CAU A123456-7',
    artNumber: 'RRT 13928374',
    condoApproval: 'approved',
    condoDecidedOn: ago(25),
    notes: 'Obra das 9h às 17h, conforme o regulamento do condomínio.',
  });
  await call('POST', `/renovations/${banheiro.id}/payments`, { title: 'Sinal da obra', amountCents: 600000, dueOn: ago(18), paidOn: ago(18) });
  await call('POST', `/renovations/${banheiro.id}/payments`, { title: 'Revestimentos e louças', amountCents: 520000, dueOn: ago(10), paidOn: ago(10) });
  await call('POST', `/renovations/${banheiro.id}/payments`, { title: 'Parcela final', amountCents: 600000, dueOn: ahead(16) });

  // Um dossiê já emitido, para ver a página pública de verificação.
  const { dossier } = await call('POST', `/properties/${pid}/dossiers`, { includePhotos: false });

  // O apartamento é compartilhado com o Carlos, que mexe nas solicitações: a Ana é avisada.
  await call('POST', `/properties/${pid}/invites`, { email: PARTNER_EMAIL, role: 'editor' });
  const token = decodeURIComponent(mailer.lastTo(PARTNER_EMAIL)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
  const ana = cookie;
  cookie = '';
  await call('POST', '/auth/register', { name: 'Carlos Ribeiro', email: PARTNER_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, PARTNER_EMAIL));
  await call('POST', '/invites/accept', { token });
  await call('POST', `/issues/${infiltracao.id}/notes`, { text: 'Falei com o vizinho de cima: ele também viu umidade no banheiro dele.' });
  await call('POST', `/properties/${pid}/issues`, {
    title: 'Interfone sem som',
    category: 'electrical',
    description: 'A campainha toca, mas não dá para ouvir quem está falando.',
  });
  cookie = ana;

  // Um segundo imóvel, alugado: contrato com reajuste e caução, aluguéis marcados como
  // recebidos (o último ainda não), a vistoria de entrada com fotos e a inquilina no Zelo.
  const { property: studio } = await call('POST', '/properties', {
    name: 'Studio Vila Madalena',
    kind: 'apartment',
    city: 'São Paulo',
    state: 'SP',
    builtYear: 2015,
    features: [...defaultFeatures('apartment'), 'gas_heater'],
    street: 'Rua Harmonia',
    streetNumber: '455',
    complement: 'Apto 32',
    neighborhood: 'Vila Madalena',
    postalCode: '05435-000',
  });
  const sid = studio.id as string;
  const { rooms: studioRooms } = await call('POST', `/properties/${sid}/rooms/batch`, {
    rooms: [
      { name: 'Sala e quarto', kind: 'living' },
      { name: 'Cozinha', kind: 'kitchen' },
      { name: 'Banheiro', kind: 'bathroom' },
    ],
  });
  void studioRooms;
  const leaseStart = addMonths(today, -8);
  const { lease } = await call('POST', `/properties/${sid}/leases`, {
    tenantName: 'Júlia Prado',
    tenantEmail: TENANT_EMAIL,
    tenantPhone: '(11) 98888-1234',
    startsOn: leaseStart,
    endsOn: addMonths(leaseStart, 30),
    firstDueOn: addDays(leaseStart, 9),
    rentCents: 280000,
    adjustmentIndex: 'igpm',
    adjustmentNotes: 'Anual, no aniversário do contrato',
    guaranteeKind: 'deposit',
    guaranteeCents: 840000,
    guaranteeNotes: 'Três aluguéis, em conta poupança',
  });
  const { lease: detail } = await call('GET', `/leases/${lease.id}`);
  const late = (detail.months as { month: string; dueOn: string; status: string; expectedCents: number }[]).filter((m) => m.status === 'overdue');
  // Todos recebidos, menos o mais recente: aparece como "não marcado" e gera o aviso.
  for (const m of late.slice(1)) {
    await call('POST', `/leases/${lease.id}/rent`, { month: m.month, amountCents: m.expectedCents, receivedOn: addDays(m.dueOn, 1) });
  }
  const { tasks: studioTasks } = await call('GET', `/properties/${sid}/tasks`);
  const duties = (studioTasks as { id: string; title: string }[]).filter((t) => /filtro|ralo|ar-condicionado|limpe/i.test(t.title)).slice(0, 3);
  await call('PUT', `/properties/${sid}/tenant-duties`, { tenantTaskIds: duties.map((t) => t.id) });

  const { inspection: entrada } = await call('POST', `/properties/${sid}/inspections`, {
    kind: 'move_in',
    leaseId: lease.id,
    performedOn: leaseStart,
    inspectorName: 'Ana Ribeiro',
  });
  const notes: Record<string, [string, string]> = {
    'Banheiro|Box': ['fair', 'Pequeno risco no vidro, canto inferior esquerdo.'],
    'Sala e quarto|Paredes e pintura': ['fair', 'Marca de prego atrás da porta.'],
    'Cozinha|Pia e bancada': ['new', 'Bancada trocada antes da locação.'],
  };
  for (const item of entrada.items as { id: string; roomName: string; label: string }[]) {
    const [condition, note] = notes[`${item.roomName}|${item.label}`] ?? ['good', null];
    await call('PATCH', `/inspection-items/${item.id}`, { condition, notes: note });
  }
  const box = (entrada.items as { id: string; roomName: string; label: string }[]).find((i) => i.roomName === 'Banheiro' && i.label === 'Box');
  if (box) await upload(sid, `inspectionItemId=${box.id}`, 'box.png', photo(320, 240, [214, 226, 232], [160, 178, 188]), 'image/png');
  const bancada = (entrada.items as { id: string; roomName: string; label: string }[]).find((i) => i.roomName === 'Cozinha' && i.label === 'Pia e bancada');
  if (bancada) await upload(sid, `inspectionItemId=${bancada.id}`, 'bancada.png', photo(320, 240, [236, 232, 226], [196, 188, 176]), 'image/png');
  await call('POST', `/inspections/${entrada.id}/finalize`);

  await call('POST', `/leases/${lease.id}/invite`, { email: TENANT_EMAIL });
  const tenantToken = decodeURIComponent(mailer.lastTo(TENANT_EMAIL)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
  cookie = '';
  await call('POST', '/auth/register', { name: 'Júlia Prado', email: TENANT_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, TENANT_EMAIL));
  await call('POST', '/invites/accept', { token: tenantToken });
  await call('POST', `/inspections/${entrada.id}/ack`, { note: 'De acordo. O risco no box já existia quando recebi as chaves.' });
  await call('POST', `/properties/${sid}/issues`, {
    title: 'Torneira da cozinha pingando',
    category: 'hydraulic',
    description: 'Pinga mesmo bem fechada, desde o fim de semana.',
  });
  cookie = ana;

  // A engenheira se cadastrou sozinha como profissional; a Ana usou o código dela para dar acesso.
  // Ela fez a inspeção técnica do apartamento (com riscos), abriu as solicitações do laudo
  // e registrou a revisão elétrica com ART.
  cookie = '';
  await call('POST', '/auth/register', { name: 'Marina Costa', email: PROFESSIONAL_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, PROFESSIONAL_EMAIL));
  const { profile: marinaProfile } = await call('PUT', '/professional/profile', {
    profession: 'engineer',
    council: 'crea',
    registryNumber: '5063218790',
    registryState: 'SP',
    company: 'Costa Engenharia Predial',
    phone: '(11) 97777-4321',
    specialties: 'Inspeção predial, patologias, instalações elétricas',
  });
  const marina = cookie;
  cookie = ana;
  await call('POST', `/properties/${pid}/professionals`, { code: marinaProfile.connectCode });
  cookie = marina;
  const { inspection: laudo } = await call('POST', `/properties/${pid}/inspections`, {
    kind: 'technical',
    performedOn: addDays(today, -6),
    artNumber: '28027230251987654',
  });
  type LaudoItem = { id: string; roomName: string; label: string };
  const findings: Record<string, { condition: string; risk?: string; notes?: string }> = {
    'Impermeabilização e infiltrações': {
      condition: 'damaged',
      risk: 'critical',
      notes: 'Umidade ativa no teto do banheiro social, vinda da unidade de cima. Corrigir antes que chegue à armadura.',
    },
    'Instalações elétricas e quadro': { condition: 'fair', risk: 'medium', notes: 'Quadro sem DR nos circuitos das áreas molhadas.' },
    'Esquadrias e vidros': { condition: 'fair', risk: 'minimal', notes: 'Borracha da janela da sala ressecada. Acompanhar.' },
  };
  for (const item of laudo.items as LaudoItem[]) {
    const f = findings[item.label];
    await call('PATCH', `/inspection-items/${item.id}`, f ?? { condition: item.label === 'Gás' ? 'na' : 'good' });
  }
  await call('POST', `/inspections/${laudo.id}/finalize`);
  await call('POST', `/inspections/${laudo.id}/issues`);
  const { record: eletrica } = await call('POST', `/properties/${pid}/records`, {
    title: 'Revisão do quadro elétrico e instalação de DR',
    performedOn: addDays(today, -2),
    category: 'electrical',
    kind: 'repair',
    description: 'DR de 30 mA nos circuitos do banheiro e da cozinha. Reaperto geral dos bornes.',
    technicalName: 'Marina Costa',
    technicalRegistry: 'CREA-SP 5063218790',
    artNumber: '28027230251990012',
  });
  await call('POST', `/records/${eletrica.id}/seal`);
  cookie = ana;

  // O edifício da Ana (docs/EDIFICIOS.md): o síndico cadastrou as áreas comuns e as unidades,
  // liberou alguns documentos aos moradores e entregou o código do apto 84 para a Ana.
  cookie = '';
  await call('POST', '/auth/register', { name: 'Roberto Almeida', email: MANAGER_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, MANAGER_EMAIL));
  const { property: predio } = await call('POST', '/properties', {
    name: 'Edifício Jardim Pinheiros',
    kind: 'building',
    city: 'São Paulo',
    state: 'SP',
    builtYear: 2019,
    handoverDate: '2019-08-15',
    features: [...defaultFeatures('building'), 'pool', 'generator'],
    street: 'Rua dos Pinheiros',
    streetNumber: '1200',
    neighborhood: 'Pinheiros',
    builderName: 'Construtora Exemplo',
    rooms: suggestedRooms('building', [...defaultFeatures('building'), 'pool']),
  });
  const bid = predio.id as string;
  const { units: predioUnits } = await call('POST', `/properties/${bid}/units`, { units: unitsByFloor(1, 8, 4) });
  const bdoc = async (body: Record<string, unknown>) => (await call('POST', `/properties/${bid}/documents`, body)).document.id as string;
  const convencao = await bdoc({ type: 'condominium', title: 'Convenção do condomínio', residentsVisible: true });
  await upload(bid, `documentId=${convencao}`, 'convencao.pdf', await pdf('Convenção do Condomínio Edifício Jardim Pinheiros', ['Documento fictício, apenas para demonstração.']));
  const ata = await bdoc({ type: 'minutes', title: 'Ata da assembleia ordinária', issuedOn: ago(60), residentsVisible: true });
  await upload(bid, `documentId=${ata}`, 'ata-assembleia.pdf', await pdf('Ata da assembleia geral ordinária', [
    'Aprovada a previsão orçamentária e o programa de manutenção das áreas comuns.',
    'Documento fictício, apenas para demonstração.',
  ]));
  await call('POST', `/properties/${bid}/meetings`, {
    kind: 'ordinary',
    heldOn: ago(60),
    title: 'Assembleia geral ordinária',
    agenda: 'Prestação de contas, previsão orçamentária e manutenção das áreas comuns.',
    decisions: [
      'Aprovada a previsão orçamentária do próximo exercício.',
      'Aprovada a limpeza semestral dos reservatórios com laudo de potabilidade.',
      'Aprovado o orçamento para revisar a impermeabilização da cobertura.',
    ],
    documentId: ata,
    residentsVisible: true,
  });
  await bdoc({ type: 'fire_certificate', title: 'AVCB', issuedOn: ago(900), expiresOn: ahead(140), residentsVisible: true });
  await bdoc({ type: 'contract', title: 'Contrato da conservadora de elevadores' });
  const btasks = (await call('GET', `/properties/${bid}/tasks`)).tasks as { id: string; templateKey: string | null }[];
  const btask = (key: string) => btasks.find((x) => x.templateKey === key)?.id;
  for (const [key, days] of [['reservoir_cleaning', 40], ['elevator_service', 12], ['booster_pumps_check', 20], ['spda_inspection', 200]] as const) {
    const id = btask(key);
    if (id) await call('POST', `/tasks/${id}/complete`, { doneOn: ago(days) });
  }
  await call('POST', `/properties/${bid}/warranties`, {
    system: 'structure',
    title: 'Estrutura do edifício (solidez e segurança)',
    startsOn: '2019-08-15',
    months: 120,
    source: 'Termo de garantia da construtora (exemplo)',
    taskIds: [btask('building_inspection')].filter(Boolean),
  });
  await call('POST', `/properties/${bid}/warranties`, {
    system: 'waterproofing',
    title: 'Impermeabilização da cobertura e da piscina',
    startsOn: '2019-08-15',
    months: 60,
    source: 'Termo de garantia da construtora (exemplo)',
  });
  // A mesma engenheira cuida do prédio: o síndico deu acesso pelo código dela.
  await call('POST', `/properties/${bid}/professionals`, { code: marinaProfile.connectCode });
  const apto84 = (predioUnits as { id: string; label: string }[]).find((u) => u.label === 'Apto 84')!;
  const { code: codigo84 } = await call('POST', `/building-units/${apto84.id}/code`);
  const roberto = cookie;
  cookie = ana;
  await call('POST', `/properties/${pid}/building/link`, { code: codigo84 });
  await call('POST', `/properties/${pid}/building/issues`, {
    title: 'Luz do corredor do 8º andar queimada',
    description: 'Desde ontem à noite, perto do elevador social.',
  });
  // Um código entregue e ainda não usado, para a lista mostrar a situação.
  cookie = roberto;
  await call('POST', `/building-units/${(predioUnits as { id: string }[])[0]!.id}/code`);
  // Depois de a Ana ligar a unidade, o síndico libera o regulamento: ela recebe o aviso.
  const regulamento = await bdoc({ type: 'condominium', title: 'Regulamento interno', issuedOn: ago(30), residentsVisible: true });
  await upload(bid, `documentId=${regulamento}`, 'regulamento.pdf', await pdf('Regulamento interno', ['Documento fictício, apenas para demonstração.']));
  cookie = ana;

  // A evolução da saúde: o retrato desta semana é o real; as semanas anteriores são
  // fictícias (só na demonstração), com o plano saindo de atrasos para em dia.
  await snapshotBuilding(db, bid);
  const [current] = await db.select().from(buildingHealthSnapshots).where(eq(buildingHealthSnapshots.propertyId, bid));
  if (current) {
    const past = [
      { weeks: 5, overdue: 4, plan: 'attention', issues: 'attention', linked: 0 },
      { weeks: 4, overdue: 3, plan: 'attention', issues: 'attention', linked: 0 },
      { weeks: 3, overdue: 2, plan: 'attention', issues: 'ok', linked: 1 },
      { weeks: 2, overdue: 1, plan: 'attention', issues: 'ok', linked: 1 },
      { weeks: 1, overdue: 0, plan: 'ok', issues: 'ok', linked: 1 },
    ];
    await db
      .insert(buildingHealthSnapshots)
      .values(
        past.map((w) => ({
          propertyId: bid,
          periodStart: addDays(current.periodStart, -7 * w.weeks),
          takenAt: new Date(Date.now() - w.weeks * 7 * 86_400_000),
          rulesVersion: current.rulesVersion,
          levels: { ...current.levels, plan: w.plan, issues: w.issues },
          metrics: { ...current.metrics, planOverdue: w.overdue, unitsLinked: w.linked },
        })),
      )
      .onConflictDoNothing();
  }

  // A administradora: a Paula cadastra, convida o Bruno como gerente predial, e o Roberto liga os
  // dois prédios dele pelo código. O segundo prédio piorou (um retrato antigo em dia e, agora,
  // uma urgência e o AVCB vencido), para a carteira ter o que mostrar.
  cookie = roberto;
  const { property: ipe } = await call('POST', '/properties', {
    name: 'Condomínio Residencial Ipê',
    kind: 'building',
    city: 'São Paulo',
    state: 'SP',
    builtYear: 2008,
    features: defaultFeatures('building'),
  });
  await call('POST', `/properties/${ipe.id}/units`, { units: unitsByFloor(1, 6, 2) });
  await call('POST', `/properties/${ipe.id}/documents`, { type: 'fire_certificate', title: 'AVCB', issuedOn: ago(1100), expiresOn: ago(12) });
  await call('POST', `/properties/${ipe.id}/issues`, { title: 'Bomba de recalque desarmando', priority: 'high', category: 'hydraulic', requestedOn: ago(3) });
  await call('POST', `/properties/${ipe.id}/issues`, { title: 'Lâmpadas queimadas na garagem', category: 'electrical', requestedOn: ago(40) });
  await snapshotBuilding(db, ipe.id);
  const [ipeNow] = await db.select().from(buildingHealthSnapshots).where(eq(buildingHealthSnapshots.propertyId, ipe.id));
  if (ipeNow) {
    await db
      .insert(buildingHealthSnapshots)
      .values({
        propertyId: ipe.id,
        periodStart: addDays(ipeNow.periodStart, -28),
        takenAt: new Date(Date.now() - 28 * 86_400_000),
        rulesVersion: ipeNow.rulesVersion,
        levels: { ...ipeNow.levels, issues: 'ok', documents: 'ok' },
        metrics: { ...ipeNow.metrics, issuesOpen: 0, issuesHighPriority: 0, documentsExpired: 0 },
      })
      .onConflictDoNothing();
  }

  await call('POST', '/auth/register', { name: 'Paula Mendes', email: ORG_ADMIN_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, ORG_ADMIN_EMAIL));
  const paula = cookie;
  const { organization: adm } = await call('POST', '/organizations', { name: 'Administradora Exemplo' });
  mailer.outbox.length = 0;
  await call('POST', `/organizations/${adm.id}/invites`, { email: ORG_MANAGER_EMAIL, role: 'manager' });
  const orgToken = /token=([A-Za-z0-9_-]+)/.exec(mailer.outbox.at(-1)!.text)![1]!;
  await call('POST', '/auth/register', { name: 'Bruno Tavares', email: ORG_MANAGER_EMAIL, password: DEMO_PASSWORD, acceptTerms: true });
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.email, ORG_MANAGER_EMAIL));
  await call('POST', '/organization-invites/accept', { token: decodeURIComponent(orgToken) });
  const bruno = (await call('GET', '/auth/me')).user.id as string;

  cookie = roberto;
  const jardim = (await call('POST', `/properties/${bid}/administration`, { code: adm.connectCode, access: 'editor' })).administration.current.id;
  await call('POST', `/properties/${ipe.id}/administration`, { code: adm.connectCode, access: 'editor' });
  cookie = paula;
  await call('PUT', `/building-managements/${jardim}/team`, { userIds: [bruno] });
  // Um edifício que a administradora pré-cadastrou e que espera a síndica conferir e aceitar.
  mailer.outbox.length = 0;
  await call('POST', `/organizations/${adm.id}/building-drafts`, {
    data: {
      name: 'Edifício Jacarandá',
      street: 'Rua dos Ipês',
      streetNumber: '250',
      neighborhood: 'Centro',
      city: 'Curitiba',
      state: 'PR',
      builtYear: 2008,
      units: { fromFloor: 1, toFloor: 8, perFloor: 4 },
    },
    managerName: 'Carla Nogueira',
    managerEmail: DRAFT_MANAGER_EMAIL,
    proposedAccess: 'editor',
    message: 'Conforme combinamos na assembleia, este é o convite para o condomínio entrar no Zelo.',
  });
  const draftLink = /(http\S+convite-edificio\?token=\S+)/.exec(mailer.outbox.at(-1)!.text)![1]!;
  cookie = ana;

  // Os avisos com data (manutenções, garantias, documentos, solicitações) saem do job diário:
  // roda uma vez agora para a central já ter o que mostrar.
  await runReminderScan({ db, mailer, config });

  console.log('\nDados de demonstração criados.\n');
  console.log(`  Endereço:  ${config.APP_URL}`);
  console.log(`  E-mail:    ${DEMO_EMAIL}`);
  console.log(`  Senha:     ${DEMO_PASSWORD}`);
  console.log(`  Inquilina: ${TENANT_EMAIL} (mesma senha)`);
  console.log(`  Engenheira: ${PROFESSIONAL_EMAIL} (mesma senha)`);
  console.log(`  Síndico:   ${MANAGER_EMAIL} (mesma senha)`);
  console.log(`  Administradora: ${ORG_ADMIN_EMAIL}; gerente: ${ORG_MANAGER_EMAIL} (mesma senha)`);
  console.log(`  Pré-cadastro: convite para ${DRAFT_MANAGER_EMAIL} em ${draftLink}`);
  console.log(`  Dossiê:    ${config.APP_URL}/verificar/${dossier.code}\n`);
} finally {
  await app.close();
  await sql.end();
}
