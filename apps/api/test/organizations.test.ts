import { describe, expect, it } from 'vitest';
import {
  addDays,
  defaultFeatures,
  todayIn,
  weekStart,
  type BuildingAdministration,
  type BuildingUnit,
  type MonthlyReport,
  type Organization,
  type OrgMember,
  type Portfolio,
  type PropertyMember,
} from '@zelo/shared';
import { eq } from 'drizzle-orm';
import { buildingHealthSnapshots } from '../src/db/schema';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';
import { pdfPlainText } from './pdf-text';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const thisMonth = today.slice(0, 7);

type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string, name: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email })).statusCode).toBe(201);
  const id = (await c.get('/api/auth/me')).json().user.id as string;
  return Object.assign(c, { id });
}

async function joinOrg(admin: Client, orgId: string, email: string, role: string, to: Client) {
  t.mailer.outbox.length = 0;
  const res = await admin.post(`/api/organizations/${orgId}/invites`, { email, role });
  expect(res.statusCode, res.body).toBe(201);
  const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
  expect(t.mailer.outbox.at(-1)!.text).toContain('/convite-administradora?token=');
  const preview = await (await t.client()).get(`/api/organization-invites/preview?token=${encodeURIComponent(token)}`);
  expect(preview.statusCode).toBe(200);
  expect(preview.json().invite.role).toBe(role);
  expect((await to.post('/api/organization-invites/accept', { token })).statusCode).toBe(200);
}

/** Uma administradora com administradora, gerente e assistente, e um edifício com uma unidade vinculada. */
async function setup() {
  const sindica = await account('sindica@exemplo.com', 'Sônia Síndica');
  const ana = await account('ana@exemplo.com', 'Ana Moradora');
  const adm = await account('adm@admin.com', 'Alice Administradora');
  const gerente = await account('gerente@admin.com', 'Gil Gerente');
  const assistente = await account('assist@admin.com', 'Ari Assistente');

  const buildingId = (
    await sindica.post('/api/properties', { name: 'Edifício Jardim', kind: 'building', features: defaultFeatures('building') })
  ).json().property.id as string;
  const units = (await sindica.post(`/api/properties/${buildingId}/units`, { units: [{ label: 'Apto 11' }] })).json().units as BuildingUnit[];
  const unitId = (await ana.post('/api/properties', { name: 'Apê da Ana', kind: 'apartment', features: defaultFeatures('apartment') })).json()
    .property.id as string;
  const code = (await sindica.post(`/api/building-units/${units[0]!.id}/code`)).json().code as string;
  expect((await ana.post(`/api/properties/${unitId}/building/link`, { code })).statusCode).toBe(200);
  // A Ana abre uma solicitação de área comum pela unidade (a gestão vê a unidade, não o nome).
  expect(
    (await ana.post(`/api/properties/${unitId}/building/issues`, { title: 'Portão da garagem travando', description: 'Desde ontem' })).statusCode,
  ).toBe(201);

  const created = await adm.post('/api/organizations', { name: 'Administra Bem', taxId: '12.345.678/0001-90' });
  expect(created.statusCode, created.body).toBe(201);
  const org = created.json().organization as Organization;
  expect(org.connectCode).toMatch(/^[A-Z0-9]{8}$/);
  expect(org.taxId).toBe('12345678000190');
  await joinOrg(adm, org.id, 'gerente@admin.com', 'manager', gerente);
  await joinOrg(adm, org.id, 'assist@admin.com', 'assistant', assistente);
  return { sindica, ana, adm, gerente, assistente, buildingId, unitId, units, org };
}

async function connect(sindica: Client, buildingId: string, code: string, access = 'editor') {
  const looked = await sindica.post(`/api/properties/${buildingId}/administration/lookup`, { code: code.toLowerCase() });
  expect(looked.statusCode, looked.body).toBe(200);
  const res = await sindica.post(`/api/properties/${buildingId}/administration`, { code, access });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().administration as BuildingAdministration;
}

async function roleIn(c: Client, propertyId: string) {
  const res = await c.get(`/api/properties/${propertyId}`);
  return res.statusCode === 200 ? (res.json().property.role as string) : res.statusCode;
}

describe('administradoras', () => {
  it('a equipe tem papéis próprios: só quem administra vê o código e os e-mails, convida e muda papéis', async () => {
    const { adm, gerente, assistente, org } = await setup();
    const asManager = (await gerente.get(`/api/organizations/${org.id}`)).json().organization as Organization;
    expect(asManager.myRole).toBe('manager');
    expect(asManager.connectCode).toBeNull();
    const team = (await gerente.get(`/api/organizations/${org.id}/members`)).json();
    expect(team.invites).toEqual([]);
    const others = (team.members as OrgMember[]).filter((m) => !m.isYou);
    expect(others.every((m) => m.email === '')).toBe(true);

    expect((await gerente.post(`/api/organizations/${org.id}/invites`, { email: 'x@admin.com', role: 'manager' })).statusCode).toBe(403);
    expect((await assistente.patch(`/api/organizations/${org.id}/members/${gerente.id}`, { role: 'admin' })).statusCode).toBe(403);
    expect((await gerente.post(`/api/organizations/${org.id}/code`)).statusCode).toBe(403);

    // A única administradora não pode deixar a administradora sem administrador.
    expect((await adm.patch(`/api/organizations/${org.id}/members/${adm.id}`, { role: 'manager' })).statusCode).toBe(409);
    expect((await adm.delete(`/api/organizations/${org.id}/members/${adm.id}`)).statusCode).toBe(409);
    expect((await adm.post('/api/account/delete', { password: validUser.password })).statusCode).toBe(409);

    // Novo código: o antigo deixa de valer.
    const fresh = (await adm.post(`/api/organizations/${org.id}/code`)).json().organization as Organization;
    expect(fresh.connectCode).not.toBe(org.connectCode);

    // Quem não é da equipe não descobre a administradora.
    const estranho = await account('estranho@exemplo.com', 'Estranho');
    expect((await estranho.get(`/api/organizations/${org.id}`)).statusCode).toBe(404);
    expect((await estranho.get(`/api/organizations/${org.id}/portfolio`)).statusCode).toBe(404);
    expect((await estranho.get('/api/organizations')).json().organizations).toEqual([]);
  });

  it('o síndico liga pelo código; a equipe entra no edifício pelo papel e pela atribuição, nunca nas unidades', async () => {
    const { sindica, adm, gerente, assistente, buildingId, unitId, org } = await setup();
    // Só o síndico liga: a gestão e a própria administradora não conseguem.
    expect((await adm.post(`/api/properties/${buildingId}/administration`, { code: org.connectCode })).statusCode).toBe(404);
    expect((await sindica.post(`/api/properties/${unitId}/administration`, { code: org.connectCode })).statusCode).toBe(404);
    expect((await sindica.post(`/api/properties/${buildingId}/administration/lookup`, { code: 'ZZZZZZZZ' })).statusCode).toBe(404);

    t.mailer.outbox.length = 0;
    const admin = await connect(sindica, buildingId, org.connectCode!);
    expect(admin.current?.organization.name).toBe('Administra Bem');
    expect(t.mailer.outbox.map((m) => m.to)).toEqual(['adm@admin.com']);

    // A administradora entra em todos os edifícios; o resto da equipe, só nos atribuídos.
    expect(await roleIn(adm, buildingId)).toBe('editor');
    expect(await roleIn(gerente, buildingId)).toBe(404);
    expect(await roleIn(assistente, buildingId)).toBe(404);
    const managementId = admin.current!.id;
    expect((await gerente.put(`/api/building-managements/${managementId}/team`, { userIds: [gerente.id] })).statusCode).toBe(403);
    expect((await adm.put(`/api/building-managements/${managementId}/team`, { userIds: [gerente.id, assistente.id] })).statusCode).toBe(200);
    expect(await roleIn(gerente, buildingId)).toBe('editor');
    // O assistente só consulta, mesmo com o edifício em gestão.
    expect(await roleIn(assistente, buildingId)).toBe('viewer');
    expect((await assistente.post(`/api/properties/${buildingId}/issues`, { title: 'Teste' })).statusCode).toBe(403);

    // As unidades continuam privadas: nem a administradora alcança a da Ana.
    for (const c of [adm, gerente, assistente]) {
      expect((await c.get(`/api/properties/${unitId}`)).statusCode).toBe(404);
      expect((await c.get(`/api/properties/${unitId}/records`)).statusCode).toBe(404);
    }

    // O síndico vê de onde vem o acesso e não mexe nessas linhas pela lista de pessoas.
    const members = (await sindica.get(`/api/properties/${buildingId}/members`)).json().members as PropertyMember[];
    const staffRow = members.find((m) => m.userId === gerente.id)!;
    expect(staffRow.organization?.name).toBe('Administra Bem');
    expect((await sindica.patch(`/api/properties/${buildingId}/members/${gerente.id}`, { role: 'viewer' })).statusCode).toBe(409);
    expect((await sindica.delete(`/api/properties/${buildingId}/members/${gerente.id}`)).statusCode).toBe(409);
    expect((await gerente.delete(`/api/properties/${buildingId}/members/${gerente.id}`)).statusCode).toBe(409);
    expect((await sindica.post(`/api/properties/${buildingId}/manager-handover`, { userId: gerente.id })).statusCode).toBe(409);

    // Em consulta, o teto vale para todos.
    const patched = await sindica.patch(`/api/building-managements/${managementId}`, { access: 'viewer' });
    expect(patched.statusCode).toBe(200);
    expect(await roleIn(adm, buildingId)).toBe('viewer');
    expect(await roleIn(gerente, buildingId)).toBe('viewer');
    expect((await adm.patch(`/api/building-managements/${managementId}`, { access: 'editor' })).statusCode).toBe(403);

    // Sair da equipe tira o acesso ao edifício.
    expect((await adm.delete(`/api/organizations/${org.id}/members/${assistente.id}`)).statusCode).toBe(204);
    expect(await roleIn(assistente, buildingId)).toBe(404);
  });

  it('trocar ou encerrar a administradora preserva o histórico do edifício', async () => {
    const { sindica, adm, gerente, buildingId, org } = await setup();
    const first = await connect(sindica, buildingId, org.connectCode!);
    await adm.put(`/api/building-managements/${first.current!.id}/team`, { userIds: [gerente.id] });
    // A equipe trabalha: abre uma solicitação e registra um serviço.
    const issue = await gerente.post(`/api/properties/${buildingId}/issues`, { title: 'Infiltração na garagem', priority: 'high' });
    expect(issue.statusCode).toBe(201);
    expect((await gerente.post(`/api/properties/${buildingId}/records`, { title: 'Limpeza da caixa', category: 'hydraulic', performedOn: today })).statusCode).toBe(201);

    // Outra administradora assume: a anterior perde o acesso, e o vínculo vai para o histórico.
    const outra = await account('outra@adm2.com', 'Otávio');
    const org2 = (await outra.post('/api/organizations', { name: 'Gestão Nova' })).json().organization as Organization;
    t.mailer.outbox.length = 0;
    const second = await connect(sindica, buildingId, org2.connectCode!);
    expect(t.mailer.outbox.map((m) => m.to).sort()).toEqual(['adm@admin.com', 'outra@adm2.com']);
    expect(second.current?.organization.name).toBe('Gestão Nova');
    expect(second.history).toHaveLength(1);
    expect(second.history[0]).toMatchObject({ organization: { name: 'Administra Bem' }, endReason: 'replaced', team: [] });
    expect(await roleIn(adm, buildingId)).toBe(404);
    expect(await roleIn(gerente, buildingId)).toBe(404);
    expect(await roleIn(outra, buildingId)).toBe('editor');

    // Nada do que a equipe anterior fez se perdeu.
    const issues = (await sindica.get(`/api/properties/${buildingId}/issues`)).json().issues as { title: string }[];
    expect(issues.map((i) => i.title)).toContain('Infiltração na garagem');
    const records = (await sindica.get(`/api/properties/${buildingId}/records`)).json().records as { title: string }[];
    expect(records.map((r) => r.title)).toContain('Limpeza da caixa');
    // A administradora antiga continua vendo o vínculo encerrado na própria lista (sem acesso aos dados).
    const old = (await adm.get(`/api/organizations/${org.id}/managements`)).json().managements as { endedAt: string | null }[];
    expect(old).toHaveLength(1);
    expect(old[0]!.endedAt).not.toBeNull();
    expect((await adm.get(`/api/organizations/${org.id}/portfolio`)).json().portfolio.buildings).toEqual([]);

    // A nova administradora encerra por conta própria.
    expect((await outra.delete(`/api/building-managements/${second.current!.id}`)).statusCode).toBe(204);
    const after = (await sindica.get(`/api/properties/${buildingId}/administration`)).json().administration as BuildingAdministration;
    expect(after.current).toBeNull();
    expect(after.history.map((h) => h.endReason)).toEqual(['left', 'replaced']);
    expect(await roleIn(outra, buildingId)).toBe(404);
    // Ninguém de fora encerra ou muda um vínculo.
    const third = await connect(sindica, buildingId, org2.connectCode!);
    const estranho = await account('estranho@exemplo.com', 'Estranho');
    expect((await estranho.delete(`/api/building-managements/${third.current!.id}`)).statusCode).toBe(404);
    expect((await gerente.delete(`/api/building-managements/${third.current!.id}`)).statusCode).toBe(404);
  });

  it('quem já tem acesso direto fica com ele, e um convite direto do síndico tira a pessoa da sincronização', async () => {
    const { sindica, adm, gerente, buildingId, org } = await setup();
    const admin = await connect(sindica, buildingId, org.connectCode!);
    await adm.put(`/api/building-managements/${admin.current!.id}/team`, { userIds: [gerente.id] });
    t.mailer.outbox.length = 0;
    expect((await sindica.post(`/api/properties/${buildingId}/invites`, { email: 'gerente@admin.com', role: 'editor' })).statusCode).toBe(201);
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    expect((await gerente.post('/api/invites/accept', { token })).statusCode).toBe(200);
    const row = ((await sindica.get(`/api/properties/${buildingId}/members`)).json().members as PropertyMember[]).find((m) => m.userId === gerente.id)!;
    expect(row.organization).toBeNull();
    // Encerrar a administradora não tira quem foi convidado diretamente.
    expect((await sindica.delete(`/api/building-managements/${admin.current!.id}`)).statusCode).toBe(204);
    expect(await roleIn(gerente, buildingId)).toBe('editor');
    expect(await roleIn(adm, buildingId)).toBe(404);
  });

  it('a carteira mostra o que pede atenção, o que piorou e os vencimentos, sem dados das unidades', async () => {
    const { sindica, adm, gerente, assistente, buildingId, org } = await setup();
    const admin = await connect(sindica, buildingId, org.connectCode!);
    await adm.put(`/api/building-managements/${admin.current!.id}/team`, { userIds: [assistente.id] });

    // Um retrato antigo, de quando estava tudo em dia (como o job semanal teria guardado).
    await t.db.insert(buildingHealthSnapshots).values({
      propertyId: buildingId,
      periodStart: addDays(weekStart(today), -28),
      rulesVersion: 1,
      levels: { plan: 'ok', issues: 'ok', documents: 'ok', warranties: 'empty', inspections: 'empty' },
      metrics: {},
    });
    expect((await sindica.post(`/api/properties/${buildingId}/issues`, { title: 'Bomba do recalque parada', priority: 'high' })).statusCode).toBe(201);
    expect(
      (await sindica.post(`/api/properties/${buildingId}/documents`, { type: 'fire_certificate', title: 'AVCB', expiresOn: addDays(today, 20) }))
        .statusCode,
    ).toBe(201);

    const res = await adm.get(`/api/organizations/${org.id}/portfolio`);
    expect(res.statusCode).toBe(200);
    const p = res.json().portfolio as Portfolio;
    expect(p.scope).toBe('all');
    expect(p.totals.buildings).toBe(1);
    const b = p.buildings[0]!;
    expect(b.levels.issues).toBe('urgent');
    expect(b.trend).toBe('worse');
    expect(b.worsened).toContain('issues');
    expect(p.totals.worsened).toBe(1);
    expect(p.issues.map((i) => i.title)).toContain('Bomba do recalque parada');
    // A solicitação da moradora aparece com a unidade, como a gestão já vê, nunca com o nome dela.
    const deadline = p.deadlines.find((d) => d.title === 'AVCB')!;
    expect(deadline).toMatchObject({ kind: 'document', label: 'AVCB ou CLCB', expired: false });
    expect(b.units).toEqual({ total: 1, linked: 1 });
    const body = JSON.stringify(p);
    expect(body).not.toContain('Ana');
    expect(body).not.toContain('ana@exemplo.com');
    expect(body).not.toContain('Apê da Ana');

    // Quem não administra vê só os edifícios atribuídos a ele.
    const asAssistant = (await assistente.get(`/api/organizations/${org.id}/portfolio`)).json().portfolio as Portfolio;
    expect(asAssistant.scope).toBe('assigned');
    expect(asAssistant.buildings.map((x) => x.buildingId)).toEqual([buildingId]);
    expect(asAssistant.buildings[0]!.mine).toBe(true);
    const asManager = (await gerente.get(`/api/organizations/${org.id}/portfolio`)).json().portfolio as Portfolio;
    expect(asManager.buildings).toEqual([]);
  });

  it('o relatório mensal sai do histórico confiável da saúde, em dados e em PDF', async () => {
    const { sindica, adm, ana, buildingId, unitId, org } = await setup();
    await connect(sindica, buildingId, org.connectCode!);
    expect((await sindica.post(`/api/properties/${buildingId}/records`, { title: 'Manutenção do elevador', category: 'other', performedOn: today })).statusCode).toBe(
      201,
    );
    expect((await sindica.post(`/api/properties/${buildingId}/meetings`, { heldOn: today, title: 'Assembleia ordinária', decisions: ['Aprovar a pintura'] })).statusCode).toBe(
      201,
    );

    const res = await adm.get(`/api/properties/${buildingId}/reports/monthly?month=${thisMonth}`);
    expect(res.statusCode, res.body).toBe(200);
    const r = res.json().report as MonthlyReport;
    expect(r.organizationName).toBe('Administra Bem');
    expect(r.weeks.length).toBeGreaterThan(0);
    expect(r.services?.map((s) => s.title)).toContain('Manutenção do elevador');
    expect(r.issues?.opened).toBeGreaterThanOrEqual(1);
    expect(r.issues?.list.find((i) => i.title === 'Portão da garagem travando')?.unitName).toBe('Apto 11');
    expect(r.meetings).toEqual([{ title: 'Assembleia ordinária', heldOn: today, decisions: 1 }]);
    expect(JSON.stringify(r)).not.toContain('Ana');

    const pdf = await adm.get(`/api/properties/${buildingId}/reports/monthly/pdf?month=${thisMonth}`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    const text = await pdfPlainText(pdf.rawPayload);
    expect(text).toContain('Edifício Jardim');
    expect(text).toContain('Manutenção do elevador');
    expect(text).toContain('Saúde do edifício');

    // Mês futuro, unidade, ou quem não é da gestão: nada.
    const [y, m] = thisMonth.split('-').map(Number) as [number, number];
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    expect((await adm.get(`/api/properties/${buildingId}/reports/monthly?month=${next}`)).statusCode).toBe(400);
    expect((await ana.get(`/api/properties/${unitId}/reports/monthly?month=${thisMonth}`)).statusCode).toBe(404);
    expect((await ana.get(`/api/properties/${buildingId}/reports/monthly?month=${thisMonth}`)).statusCode).toBe(404);
    expect((await sindica.get(`/api/properties/${buildingId}/reports/monthly?month=2026-13`)).statusCode).toBe(400);
  });

  it('a conta sozinha numa administradora leva a administradora junto e encerra os vínculos', async () => {
    const sindica = await account('sindica@exemplo.com', 'Sônia');
    const solo = await account('solo@adm.com', 'Sol');
    const buildingId = (await sindica.post('/api/properties', { name: 'Prédio', kind: 'building', features: [] })).json().property.id as string;
    const org = (await solo.post('/api/organizations', { name: 'Solo Adm' })).json().organization as Organization;
    await connect(sindica, buildingId, org.connectCode!);
    expect((await solo.post('/api/account/delete', { password: validUser.password })).statusCode).toBe(204);
    const after = (await sindica.get(`/api/properties/${buildingId}/administration`)).json().administration as BuildingAdministration;
    expect(after.current).toBeNull();
    expect(after.history[0]).toMatchObject({ organization: { id: null, name: 'Solo Adm' }, endReason: 'left' });
    const members = (await sindica.get(`/api/properties/${buildingId}/members`)).json().members as PropertyMember[];
    expect(members).toHaveLength(1);
    const rows = await t.db.select().from(buildingHealthSnapshots).where(eq(buildingHealthSnapshots.propertyId, buildingId));
    expect(Array.isArray(rows)).toBe(true);
  });
});
