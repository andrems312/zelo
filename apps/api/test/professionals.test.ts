import { describe, expect, it } from 'vitest';
import { addDays, todayIn, type InspectionDetail, type IssueDetail, type ProfessionalDashboard, type PropertyMember } from '@zelo/shared';
import { eq } from 'drizzle-orm';
import { serviceRecords } from '../src/db/schema';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string, name = 'Pessoa') {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email, name })).statusCode).toBe(201);
  return c;
}

/** Engenheira com perfil (autocadastro) e uma dona com um imóvel, ainda sem ligação entre as duas. */
async function setup() {
  const pro = await account('eng@exemplo.com', 'Eng. Bia Souza');
  const res = await pro.put('/api/professional/profile', {
    profession: 'engineer',
    council: 'crea',
    registryNumber: '5061234567',
    registryState: 'SP',
    company: 'Souza Inspeções',
    phone: '11 99999-0000',
  });
  expect(res.statusCode, res.body).toBe(200);
  const code = res.json().profile.connectCode as string;
  const owner = await account('dona@exemplo.com', 'Dona Ana');
  const propertyId = (await owner.post('/api/properties', { name: 'Casa', kind: 'house', features: [] })).json().property.id as string;
  await owner.post(`/api/properties/${propertyId}/rooms`, { name: 'Banheiro', kind: 'bathroom' });
  return { pro, owner, propertyId, code };
}

async function connected() {
  const s = await setup();
  const res = await s.owner.post(`/api/properties/${s.propertyId}/professionals`, { code: s.code });
  expect(res.statusCode, res.body).toBe(201);
  return s;
}

const dashboard = async (c: Client) => (await c.get('/api/professional/dashboard')).json() as ProfessionalDashboard;

describe('profissionais', () => {
  it('o profissional se cadastra sozinho, e o acesso a um imóvel só vem do proprietário', async () => {
    const pro = await account('eng@exemplo.com', 'Eng. Bia Souza');
    expect((await pro.get('/api/professional/profile')).json().profile).toBeNull();
    // Conselho sem número não passa.
    expect((await pro.put('/api/professional/profile', { profession: 'engineer', council: 'crea' })).statusCode).toBe(400);
    const created = (await pro.put('/api/professional/profile', { profession: 'architect', council: 'cau', registryNumber: 'A123' })).json().profile;
    expect(created.connectCode).toMatch(/^[2-9A-HJ-NP-Z]{10}$/);
    // Editar mantém o código; trocar gera outro.
    const edited = (await pro.put('/api/professional/profile', { profession: 'architect', council: 'cau', registryNumber: 'A124' })).json().profile;
    expect(edited.connectCode).toBe(created.connectCode);
    const renewed = (await pro.post('/api/professional/profile/code')).json().profile;
    expect(renewed.connectCode).not.toBe(created.connectCode);

    // Sem convite nem código, nenhum imóvel aparece.
    expect(await dashboard(pro)).toMatchObject({ clients: [], totals: { properties: 0 } });
  });

  it('o proprietário confere o código, dá acesso e vê o registro do profissional na lista de pessoas', async () => {
    const { pro, owner, propertyId, code } = await setup();
    // O código vale com hífen e minúsculas, como foi ditado.
    const ditado = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase();
    const lookup = await owner.post('/api/professional/lookup', { code: ditado });
    expect(lookup.statusCode, lookup.body).toBe(200);
    expect(lookup.json().professional).toMatchObject({ name: 'Eng. Bia Souza', registry: 'CREA-SP 5061234567', company: 'Souza Inspeções' });
    expect((await owner.post('/api/professional/lookup', { code: '2222222222' })).statusCode).toBe(404);

    t.mailer.outbox.length = 0;
    expect((await owner.post(`/api/properties/${propertyId}/professionals`, { code: ditado })).statusCode).toBe(201);
    expect(t.mailer.outbox.at(-1)).toMatchObject({ to: 'eng@exemplo.com' });
    expect(t.mailer.outbox.at(-1)!.subject).toMatch(/deu acesso/);
    // De novo: já tem acesso. O próprio código: recusado.
    expect((await owner.post(`/api/properties/${propertyId}/professionals`, { code })).statusCode).toBe(409);
    const ownCode = (await owner.put('/api/professional/profile', { profession: 'other' })).json().profile.connectCode;
    expect((await owner.post(`/api/properties/${propertyId}/professionals`, { code: ownCode })).statusCode).toBe(409);
    // Quem não é proprietário não usa códigos neste imóvel.
    expect((await pro.post(`/api/properties/${propertyId}/professionals`, { code: ownCode })).statusCode).toBe(403);

    const members = (await owner.get(`/api/properties/${propertyId}/members`)).json().members as PropertyMember[];
    expect(members.find((m) => m.role === 'professional')).toMatchObject({
      name: 'Eng. Bia Souza',
      professional: { registry: 'CREA-SP 5061234567', profession: 'engineer' },
    });
    // O proprietário tem perfil (criado acima), mas não entrou como profissional: o perfil dele não aparece.
    expect(members.find((m) => m.role === 'owner')!.professional).toBeNull();

    const panel = await dashboard(pro);
    expect(panel.clients).toEqual([expect.objectContaining({ ownerName: 'Dona Ana', properties: [expect.objectContaining({ propertyId, name: 'Casa' })] })]);
  });

  it('também entra por convite com o papel de profissional', async () => {
    const owner = await account('dona@exemplo.com', 'Dona Ana');
    const propertyId = (await owner.post('/api/properties', { name: 'Casa', kind: 'house', features: [] })).json().property.id as string;
    const pro = await account('tec@exemplo.com', 'Téc. Caio');
    t.mailer.outbox.length = 0;
    expect((await owner.post(`/api/properties/${propertyId}/invites`, { email: 'tec@exemplo.com', role: 'professional' })).statusCode).toBe(201);
    const mail = t.mailer.outbox.at(-1)!;
    expect(mail.text).toMatch(/como profissional/);
    expect((await pro.post('/api/invites/accept', { token: tokenFromEmail(mail.text) })).statusCode).toBe(200);
    expect((await pro.get(`/api/properties/${propertyId}`)).json().property.role).toBe('professional');
    // Sem perfil ainda: aparece no painel e na lista, sem o registro.
    expect((await dashboard(pro)).totals.properties).toBe(1);
    const members = (await owner.get(`/api/properties/${propertyId}/members`)).json().members as PropertyMember[];
    expect(members.find((m) => m.role === 'professional')!.professional).toBeNull();
  });

  it('o profissional trabalha no imóvel, sem ver o dinheiro, os seguros, a locação e as pessoas', async () => {
    const { pro, owner, propertyId } = await connected();
    for (const path of ['records', 'tasks', 'documents', 'equipment', 'rooms', 'issues', 'inspections', 'renovations', 'providers']) {
      const res = await pro.get(`/api/properties/${propertyId}/${path}`);
      expect(res.statusCode, `${path} → ${res.statusCode}`).toBe(200);
    }
    for (const path of ['finance/overview', 'insurance', 'leases', 'members', 'dossiers', 'transfer']) {
      const res = await pro.get(`/api/properties/${propertyId}/${path}`);
      expect([403, 404], `${path} → ${res.statusCode}`).toContain(res.statusCode);
    }

    // Uma solicitação com orçamento: o profissional vê o pedido, não os valores.
    const issue = (await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Infiltração no teto', category: 'structure' })).json().issue;
    expect((await owner.post(`/api/issues/${issue.id}/quotes`, { amountCents: 180000 })).statusCode).toBe(201);
    const seen = (await pro.get(`/api/issues/${issue.id}`)).json().issue as IssueDetail;
    expect(seen.quoteList).toEqual([]);
    expect(seen.quotes).toMatchObject({ count: 0, lowestCents: null });
    expect(seen.events.some((e) => e.action.startsWith('quote_'))).toBe(false);
    expect(JSON.stringify(seen)).not.toContain('180000');
    const listed = (await pro.get(`/api/properties/${propertyId}/issues`)).json().issues;
    expect(listed[0].quotes.lowestCents).toBeNull();
    expect((await pro.get('/api/issues')).json().issues[0].quotes.lowestCents).toBeNull();
    // Nem lança nem aprova orçamentos; mas anota e acompanha o serviço.
    expect((await pro.post(`/api/issues/${issue.id}/quotes`, { amountCents: 90000 })).statusCode).toBe(403);
    const noted = await pro.post(`/api/issues/${issue.id}/notes`, { text: 'Fissura na laje, precisa de impermeabilização.' });
    expect(noted.statusCode, noted.body).toBe(201);
    expect(JSON.stringify(noted.json())).not.toContain('180000');
    // O dono continua vendo tudo.
    expect(((await owner.get(`/api/issues/${issue.id}`)).json().issue as IssueDetail).quoteList).toHaveLength(1);

    // Reforma: o profissional acompanha a obra, sem orçamento e pagamentos (e não muda o orçamento).
    const reno = (await owner.post(`/api/properties/${propertyId}/renovations`, { title: 'Banheiro', category: 'hydraulic', budgetCents: 2000000 })).json()
      .renovation;
    expect(reno.budgetCents).toBe(2000000);
    expect((await pro.get(`/api/renovations/${reno.id}`)).json().renovation).toMatchObject({ budgetCents: null, payments: [] });
    expect((await pro.get(`/api/properties/${propertyId}/renovations`)).json().renovations[0].budgetCents).toBeNull();
    await pro.patch(`/api/renovations/${reno.id}`, { budgetCents: 1, technicalName: 'Eng. Bia Souza' });
    expect((await owner.get(`/api/renovations/${reno.id}`)).json().renovation).toMatchObject({ budgetCents: 2000000, technicalName: 'Eng. Bia Souza' });
    const proReno = (await pro.post(`/api/properties/${propertyId}/renovations`, { title: 'Fachada', category: 'structure', budgetCents: 5 })).json().renovation;
    expect((await owner.get(`/api/renovations/${proReno.id}`)).json().renovation.budgetCents).toBeNull();

    // Não vira dono de nada: não convida, não anula, não exclui o imóvel.
    expect((await pro.post(`/api/properties/${propertyId}/invites`, { email: 'x@exemplo.com', role: 'viewer' })).statusCode).toBe(403);
    expect((await pro.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(403);
  });

  it('o serviço com ART guarda o responsável técnico no selo, e os selos antigos seguem batendo', async () => {
    const { pro, owner, propertyId } = await connected();
    const old = (await owner.post(`/api/properties/${propertyId}/records`, { title: 'Troca de resistência', performedOn: addDays(today, -30) })).json().record;
    expect((await owner.post(`/api/records/${old.id}/seal`)).statusCode).toBe(200);

    const res = await pro.post(`/api/properties/${propertyId}/records`, {
      title: 'Inspeção do SPDA',
      category: 'electrical',
      performedOn: today,
      technicalName: 'Eng. Bia Souza',
      technicalRegistry: 'CREA-SP 5061234567',
      artNumber: '28027230241234567',
    });
    expect(res.statusCode, res.body).toBe(201);
    const record = res.json().record;
    expect(record).toMatchObject({ technicalRegistry: 'CREA-SP 5061234567', artNumber: '28027230241234567' });
    const sealed = (await pro.post(`/api/records/${record.id}/seal`)).json().record;
    expect(sealed.seal.prevHash).toBe((await owner.get(`/api/records/${old.id}`)).json().record.seal.hash);

    const report = (await owner.get(`/api/properties/${propertyId}/records/verify`)).json().report;
    expect(report).toMatchObject({ ok: true, records: 2 });
    // Mexer na ART depois do selo quebra a conferência.
    await t.db.update(serviceRecords).set({ artNumber: '1' }).where(eq(serviceRecords.id, record.id));
    expect((await owner.get(`/api/properties/${propertyId}/records/verify`)).json().report.ok).toBe(false);
  });

  it('os avisos de orçamento (decisão pendente, valor aprovado) não chegam ao profissional', async () => {
    const { pro, owner, propertyId } = await connected();
    const issue = (await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Vazamento', category: 'hydraulic' })).json().issue;
    await owner.post(`/api/issues/${issue.id}/quotes`, { providerName: 'Hidro Já', amountCents: 25000 });
    await owner.patch(`/api/issues/${issue.id}`, { status: 'awaiting_approval' });
    const quoteId = (await owner.get(`/api/issues/${issue.id}`)).json().issue.quoteList[0].id as string;
    await owner.post(`/api/issues/${issue.id}/quotes/${quoteId}/approve`);
    const notes = (await pro.get('/api/notifications')).json().notifications as { kind: string; data: Record<string, unknown> }[];
    expect(notes.some((n) => n.kind === 'issue_awaiting_approval')).toBe(false);
    expect(notes.some((n) => n.data.action === 'quote_approved' || 'amountCents' in n.data)).toBe(false);
    // A solicitação em si ele acompanha.
    expect(notes.some((n) => n.kind === 'issue_update' && n.data.action === 'created')).toBe(true);
  });

  it('o laudo classifica os problemas por risco, assina com o registro e abre as solicitações', async () => {
    const { pro, owner, propertyId } = await connected();
    const created = await pro.post(`/api/properties/${propertyId}/inspections`, { kind: 'technical', performedOn: today, artNumber: 'ART-99' });
    expect(created.statusCode, created.body).toBe(201);
    let v = created.json().inspection as InspectionDetail;
    expect(v).toMatchObject({ inspectorName: 'Eng. Bia Souza', technicalRegistry: 'CREA-SP 5061234567', artNumber: 'ART-99', leaseId: null });
    expect(v.items.some((i) => i.roomName === 'Sistemas' && i.label.startsWith('Estrutura'))).toBe(true);
    expect(v.items.some((i) => i.label === 'Chaves entregues')).toBe(false);
    // Laudo não se liga a contrato.
    expect((await pro.post(`/api/properties/${propertyId}/inspections`, { kind: 'technical', performedOn: today, leaseId: crypto.randomUUID() })).statusCode).toBe(400);

    const structure = v.items.find((i) => i.label.startsWith('Estrutura'))!;
    const box = v.items.find((i) => i.label === 'Box')!;
    const paint = v.items.find((i) => i.roomName === 'Banheiro' && i.label === 'Paredes e pintura')!;
    // Risco só em problema.
    expect((await pro.patch(`/api/inspection-items/${structure.id}`, { condition: 'good', risk: 'critical' })).statusCode).toBe(400);
    await pro.patch(`/api/inspection-items/${structure.id}`, { condition: 'damaged', notes: 'Fissura de 2 mm na viga da garagem.' });
    await pro.patch(`/api/inspection-items/${box.id}`, { condition: 'damaged', risk: 'medium' });
    await pro.patch(`/api/inspection-items/${paint.id}`, { condition: 'fair', risk: 'minimal' });
    for (const i of v.items) if (![structure.id, box.id, paint.id].includes(i.id)) await pro.patch(`/api/inspection-items/${i.id}`, { condition: 'good' });

    // Falta o risco da estrutura.
    const blocked = await pro.post(`/api/inspections/${v.id}/finalize`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.message).toMatch(/risco de 1 problema/);
    await pro.patch(`/api/inspection-items/${structure.id}`, { risk: 'critical' });
    // Voltar a "bom" tira o risco.
    expect((await pro.patch(`/api/inspection-items/${paint.id}`, { condition: 'good' })).json().item.risk).toBeNull();
    await pro.patch(`/api/inspection-items/${paint.id}`, { condition: 'fair', risk: 'minimal' });
    v = (await pro.post(`/api/inspections/${v.id}/finalize`)).json().inspection;
    expect(v.status).toBe('done');
    expect(v.riskCounts).toEqual({ critical: 1, medium: 1, minimal: 1 });
    expect(v.fingerprint).toMatch(/^[0-9a-f]{64}$/);

    // Críticos e médios viram solicitações, com a prioridade do risco; repetir não duplica.
    const opened = await pro.post(`/api/inspections/${v.id}/issues`);
    expect(opened.statusCode, opened.body).toBe(201);
    expect(opened.json().created).toBe(2);
    const again = await pro.post(`/api/inspections/${v.id}/issues`);
    expect(again.json().created).toBe(0);
    const list = (await owner.get(`/api/properties/${propertyId}/issues`)).json().issues as IssueDetail[];
    expect(list.map((i) => [i.title, i.priority, i.category]).sort()).toEqual([
      ['Box (Banheiro)', 'normal', 'finishes'],
      ['Estrutura (trincas, fissuras, armaduras) (Sistemas)', 'high', 'structure'],
    ]);
    const linked = (await pro.get(`/api/inspections/${v.id}`)).json().inspection as InspectionDetail;
    expect(linked.items.find((i) => i.id === structure.id)!.issueId).toBeTruthy();
    expect(linked.items.find((i) => i.id === paint.id)!.issueId).toBeNull();
    // Com solicitações abertas, o laudo não reabre.
    expect((await pro.post(`/api/inspections/${v.id}/reopen`)).statusCode).toBe(409);

    const pdf = await owner.get(`/api/inspections/${v.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-disposition']).toMatch(/laudo-inspecao-tecnica/);

    // Painel: a solicitação urgente aparece no cliente.
    const panel = await dashboard(pro);
    expect(panel.clients[0]!.properties[0]).toMatchObject({ openIssues: 2, urgentIssues: 1, draftInspections: 0 });
  });

  it('uma vistoria de locação não aceita risco', async () => {
    const { owner, propertyId } = await connected();
    const v = (await owner.post(`/api/properties/${propertyId}/inspections`, { kind: 'routine', performedOn: today })).json().inspection as InspectionDetail;
    const item = v.items[0]!;
    const res = await owner.patch(`/api/inspection-items/${item.id}`, { condition: 'damaged', risk: 'critical' });
    expect(res.statusCode).toBe(400);
    expect((await owner.post(`/api/inspections/${v.id}/issues`)).statusCode).toBe(409);
  });
});
