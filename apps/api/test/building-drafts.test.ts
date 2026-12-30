import { describe, expect, it } from 'vitest';
import { defaultFeatures, todayIn, type BuildingAdministration, type BuildingDraft, type BuildingInvitePreview, type Organization } from '@zelo/shared';
import { and, eq } from 'drizzle-orm';
import { auditEvents, buildingDrafts, properties, propertyMembers } from '../src/db/schema';
import { closeExpiredDrafts } from '../src/modules/organizations/drafts';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

async function account(email: string, name: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email })).statusCode).toBe(201);
  const id = (await c.get('/api/auth/me')).json().user.id as string;
  return Object.assign(c, { id });
}
type Client = Awaited<ReturnType<typeof account>>;

const DATA = {
  name: 'Edifício Aroeira',
  street: 'Rua das Flores',
  streetNumber: '100',
  city: 'São Paulo',
  state: 'SP',
  builtYear: 2010,
  units: { fromFloor: 1, toFloor: 3, perFloor: 2 },
};

async function setup() {
  const adm = await account('adm@admin.com', 'Alice Administradora');
  const org = (await adm.post('/api/organizations', { name: 'Administra Bem' })).json().organization as Organization;
  return { adm, org };
}

async function draft(adm: Client, orgId: string, overrides: Record<string, unknown> = {}) {
  t.mailer.outbox.length = 0;
  const res = await adm.post(`/api/organizations/${orgId}/building-drafts`, {
    data: DATA,
    managerName: 'Sônia Síndica',
    managerEmail: 'sindica@exemplo.com',
    proposedAccess: 'editor',
    message: 'Combinado na reunião de ontem.',
    ...overrides,
  });
  expect(res.statusCode, res.body).toBe(201);
  const mail = t.mailer.outbox.at(-1)!;
  return { draft: res.json().draft as BuildingDraft, token: tokenFromEmail(mail.text), mail };
}

const preview = async (c: Client | Awaited<ReturnType<typeof t.client>>, token: string) =>
  c.get(`/api/building-invites/preview?token=${encodeURIComponent(token)}`);

describe('pré-cadastro de edifício pela administradora', () => {
  it('fica aguardando o síndico, sem criar edifício nem dar acesso a nada', async () => {
    const { adm, org } = await setup();
    const { draft: d, token, mail } = await draft(adm, org.id);
    expect(mail.to).toBe('sindica@exemplo.com');
    expect(mail.text).toContain('/convite-edificio?token=');
    expect(mail.text).toContain('Edifício Aroeira');
    expect(d).toMatchObject({ status: 'pending', unitsCount: 6, managerEmail: 'sindica@exemplo.com' });

    // Nenhum imóvel nasceu, e a administradora não tem acesso a nenhum.
    expect(await t.db.$count(properties)).toBe(0);
    expect((await adm.get('/api/properties')).json().properties).toEqual([]);
    const pf = (await adm.get(`/api/organizations/${org.id}/portfolio`)).json().portfolio;
    expect(pf.buildings).toEqual([]);
    expect(pf.totals.pendingDrafts).toBe(1);

    // A prévia pelo link mostra o que a administradora informou, sem lista de edifícios de ninguém.
    const anon = await t.client();
    const p = (await preview(anon, token)).json().invite as BuildingInvitePreview;
    expect(p).toMatchObject({ organizationName: 'Administra Bem', unitsCount: 6, proposedAccess: 'editor', ownBuildings: null });
    expect((await preview(adm, token)).json().invite.ownBuildings).toBeNull();

    // Duplicidade na própria carteira, e convite para si mesma: barrados.
    expect(
      (await adm.post(`/api/organizations/${org.id}/building-drafts`, { data: { ...DATA, name: 'Condomínio Aroeira' }, managerName: 'Xavier', managerEmail: 'x@exemplo.com' }))
        .statusCode,
    ).toBe(409);
    expect(
      (await adm.post(`/api/organizations/${org.id}/building-drafts`, { data: { ...DATA, name: 'Outro' }, managerName: 'Xavier', managerEmail: 'adm@admin.com' })).statusCode,
    ).toBe(400);

    // Só quem administra cria e vê o contato; de fora, nem existe.
    const t2 = await t.client();
    await t2.post('/api/auth/register', { ...validUser, name: 'Gil', email: 'gil@admin.com' });
    t.mailer.outbox.length = 0;
    await adm.post(`/api/organizations/${org.id}/invites`, { email: 'gil@admin.com', role: 'manager' });
    await t2.post('/api/organization-invites/accept', { token: tokenFromEmail(t.mailer.outbox.at(-1)!.text) });
    const asManager = (await t2.get(`/api/organizations/${org.id}/building-drafts`)).json().drafts as BuildingDraft[];
    expect(asManager[0]!.managerEmail).toBeNull();
    expect((await t2.post(`/api/organizations/${org.id}/building-drafts`, { data: { ...DATA, name: 'Bloco B' }, managerName: 'Xavier', managerEmail: 'y@exemplo.com' })).statusCode).toBe(403);
    expect((await t2.delete(`/api/building-drafts/${d.id}`)).statusCode).toBe(403);
    const estranho = await account('estranho@exemplo.com', 'Estranho');
    expect((await estranho.get(`/api/organizations/${org.id}/building-drafts`)).statusCode).toBe(404);
    expect((await estranho.patch(`/api/building-drafts/${d.id}`, { managerName: 'Eu' })).statusCode).toBe(404);
  });

  it('o síndico confere, corrige e aceita: o edifício nasce dele, e a administradora entra no nível escolhido', async () => {
    const { adm, org } = await setup();
    const { draft: d, token } = await draft(adm, org.id);
    // Outra conta não aceita o convite de outro e-mail.
    const outra = await account('outra@exemplo.com', 'Outra');
    const wrong = await outra.post('/api/building-invites/accept', { token, access: 'editor', target: { mode: 'new', data: DATA }, declaration: true });
    expect(wrong.statusCode).toBe(403);

    const sindica = await account('sindica@exemplo.com', 'Sônia Síndica');
    expect((await preview(sindica, token)).json().invite.ownBuildings).toEqual([]);
    // Sem a declaração, não aceita.
    expect((await sindica.post('/api/building-invites/accept', { token, access: 'viewer', target: { mode: 'new', data: DATA } })).statusCode).toBe(400);

    t.mailer.outbox.length = 0;
    const res = await sindica.post('/api/building-invites/accept', {
      token,
      access: 'viewer',
      target: { mode: 'new', data: { ...DATA, name: 'Edifício Aroeira II', streetNumber: '102' } },
      declaration: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    const buildingId = res.json().buildingId as string;
    expect(t.mailer.outbox.map((m) => m.to)).toEqual(['adm@admin.com']);

    // O edifício é da síndica, com os dados que ela conferiu e as unidades do pré-cadastro.
    const b = (await sindica.get(`/api/properties/${buildingId}`)).json().property;
    expect(b).toMatchObject({ name: 'Edifício Aroeira II', kind: 'building', role: 'owner' });
    expect((await sindica.get(`/api/properties/${buildingId}/units`)).json().units).toHaveLength(6);
    const owners = await t.db
      .select()
      .from(propertyMembers)
      .where(and(eq(propertyMembers.propertyId, buildingId), eq(propertyMembers.role, 'owner')));
    expect(owners.map((o) => o.userId)).toEqual([sindica.id]);

    // A administradora entra só em consulta, como a síndica decidiu, e não publica dossiê.
    expect((await adm.get(`/api/properties/${buildingId}`)).json().property.role).toBe('viewer');
    expect((await adm.post(`/api/properties/${buildingId}/dossiers`, { includePhotos: false })).statusCode).toBe(403);
    const admin = (await sindica.get(`/api/properties/${buildingId}/administration`)).json().administration as BuildingAdministration;
    expect(admin.current).toMatchObject({ access: 'viewer', organization: { name: 'Administra Bem' }, fromDraft: { linkedExisting: false } });

    // O pré-cadastro fecha, sem o contato do síndico, e o link não serve de novo.
    const [row] = await t.db.select().from(buildingDrafts).where(eq(buildingDrafts.id, d.id));
    expect(row).toMatchObject({ status: 'accepted', buildingId, managerEmail: null, managerName: null, tokenHash: null });
    expect((await preview(sindica, token)).statusCode).toBe(400);
    const pf = (await adm.get(`/api/organizations/${org.id}/portfolio`)).json().portfolio;
    expect(pf.totals.pendingDrafts).toBe(0);
    expect(pf.buildings.map((x: { name: string }) => x.name)).toEqual(['Edifício Aroeira II']);

    // A auditoria registra o aceite, o que foi corrigido e a declaração (sem o e-mail).
    const events = await t.db.select().from(auditEvents).where(eq(auditEvents.action, 'building_draft_accepted'));
    expect(events).toHaveLength(1);
    expect(events[0]!.metadata).toMatchObject({ mode: 'new', access: 'viewer', corrected: ['name', 'streetNumber'] });
    expect(JSON.stringify(events[0]!.metadata)).not.toContain('sindica@exemplo.com');
  });

  it('se o edifício já existe no Zelo, o síndico usa o dele e o histórico é preservado', async () => {
    const { adm, org } = await setup();
    const sindica = await account('sindica@exemplo.com', 'Sônia Síndica');
    const existing = (await sindica.post('/api/properties', { name: 'Condomínio Aroeira', kind: 'building', city: 'São Paulo', features: defaultFeatures('building') }))
      .json().property.id as string;
    await sindica.post(`/api/properties/${existing}/records`, { title: 'Limpeza da caixa', category: 'hydraulic', performedOn: today });
    // Ele já tinha outra administradora: a nova a substitui no aceite.
    const velha = await account('velha@adm.com', 'Velha');
    const oldOrg = (await velha.post('/api/organizations', { name: 'Antiga Adm' })).json().organization as Organization;
    await sindica.post(`/api/properties/${existing}/administration`, { code: oldOrg.connectCode });

    const { token } = await draft(adm, org.id);
    const own = (await preview(sindica, token)).json().invite.ownBuildings;
    expect(own).toEqual([expect.objectContaining({ id: existing, match: true, currentOrganization: 'Antiga Adm' })]);

    // Não dá para usar edifício de outra pessoa.
    const alheio = (await velha.post('/api/properties', { name: 'Alheio', kind: 'building', features: [] })).json().property.id as string;
    expect(
      (await sindica.post('/api/building-invites/accept', { token, access: 'editor', target: { mode: 'existing', buildingId: alheio }, declaration: true })).statusCode,
    ).toBe(404);

    const res = await sindica.post('/api/building-invites/accept', { token, access: 'editor', target: { mode: 'existing', buildingId: existing }, declaration: true });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().buildingId).toBe(existing);
    expect(await t.db.$count(properties, eq(properties.kind, 'building'))).toBe(2);
    const records = (await sindica.get(`/api/properties/${existing}/records`)).json().records as { title: string }[];
    expect(records.map((r) => r.title)).toContain('Limpeza da caixa');
    const admin = (await sindica.get(`/api/properties/${existing}/administration`)).json().administration as BuildingAdministration;
    expect(admin.current).toMatchObject({ organization: { name: 'Administra Bem' }, fromDraft: { linkedExisting: true } });
    expect(admin.history[0]).toMatchObject({ organization: { name: 'Antiga Adm' }, endReason: 'replaced' });
    expect((await adm.get(`/api/properties/${existing}`)).json().property.role).toBe('editor');
    // Mesmo com gestão, dossiê, convites e unidades dos moradores continuam só com o síndico.
    expect((await adm.post(`/api/properties/${existing}/dossiers`, { includePhotos: false })).statusCode).toBe(403);
    expect((await adm.post(`/api/properties/${existing}/invites`, { email: 'z@exemplo.com', role: 'viewer' })).statusCode).toBe(403);
  });

  it('recusa sem conta, cancelamento, correção, reenvio e expiração', async () => {
    const { adm, org } = await setup();
    // Recusar: sem login, só com o token; nada é criado e o contato some.
    const first = await draft(adm, org.id);
    t.mailer.outbox.length = 0;
    const anon = await t.client();
    expect((await anon.post('/api/building-invites/decline', { token: first.token, reason: 'not_manager' })).statusCode).toBe(200);
    expect(t.mailer.outbox.map((m) => m.to)).toEqual(['adm@admin.com']);
    expect(t.mailer.outbox[0]!.text).toContain('não sou o síndico');
    const [declined] = await t.db.select().from(buildingDrafts).where(eq(buildingDrafts.id, first.draft.id));
    expect(declined).toMatchObject({ status: 'declined', managerEmail: null, managerName: null, tokenHash: null });
    expect((await anon.post('/api/building-invites/decline', { token: first.token, reason: 'other' })).statusCode).toBe(400);
    expect(await t.db.$count(properties)).toBe(0);
    expect((await adm.patch(`/api/building-drafts/${first.draft.id}`, { managerName: 'Outro' })).statusCode).toBe(409);

    // Corrigir o e-mail: o link antigo para de valer e o novo vai para o endereço certo.
    const second = await draft(adm, org.id);
    t.mailer.outbox.length = 0;
    const fixed = await adm.patch(`/api/building-drafts/${second.draft.id}`, { managerEmail: 'certo@exemplo.com', data: { ...DATA, city: 'Santos' } });
    expect(fixed.statusCode, fixed.body).toBe(200);
    expect(t.mailer.outbox.map((m) => m.to)).toEqual(['certo@exemplo.com']);
    const newToken = tokenFromEmail(t.mailer.outbox[0]!.text);
    expect((await preview(anon, second.token)).statusCode).toBe(400);
    expect((await preview(anon, newToken)).json().invite.data.city).toBe('Santos');

    // Reenviar troca o link de novo.
    t.mailer.outbox.length = 0;
    expect((await adm.post(`/api/building-drafts/${second.draft.id}/resend`)).statusCode).toBe(200);
    const resent = tokenFromEmail(t.mailer.outbox[0]!.text);
    expect((await preview(anon, newToken)).statusCode).toBe(400);

    // Expirado: não abre nem aceita; o reenvio dá novo prazo.
    await t.db.update(buildingDrafts).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(buildingDrafts.id, second.draft.id));
    expect((await preview(anon, resent)).statusCode).toBe(400);
    expect((await anon.post('/api/building-invites/decline', { token: resent, reason: 'other' })).statusCode).toBe(400);
    const listed = (await adm.get(`/api/organizations/${org.id}/building-drafts`)).json().drafts as BuildingDraft[];
    expect(listed.find((x) => x.id === second.draft.id)!.status).toBe('expired');
    t.mailer.outbox.length = 0;
    expect((await adm.post(`/api/building-drafts/${second.draft.id}/resend`)).statusCode).toBe(200);
    expect((await preview(anon, tokenFromEmail(t.mailer.outbox[0]!.text))).statusCode).toBe(200);

    // Vencido há mais de 30 dias: o job fecha e apaga o contato; não há mais reenvio.
    await t.db.update(buildingDrafts).set({ expiresAt: new Date(Date.now() - 31 * 86_400_000) }).where(eq(buildingDrafts.id, second.draft.id));
    expect(await closeExpiredDrafts(t.db)).toBe(1);
    const [closed] = await t.db.select().from(buildingDrafts).where(eq(buildingDrafts.id, second.draft.id));
    expect(closed).toMatchObject({ status: 'expired', managerEmail: null, tokenHash: null });
    expect((await adm.post(`/api/building-drafts/${second.draft.id}/resend`)).statusCode).toBe(409);

    // Cancelar: o link deixa de valer e o mesmo prédio pode ser pré-cadastrado de novo.
    const third = await draft(adm, org.id);
    expect((await adm.delete(`/api/building-drafts/${third.draft.id}`)).statusCode).toBe(204);
    expect((await preview(anon, third.token)).statusCode).toBe(400);
    const actions = (await t.db.select({ a: auditEvents.action }).from(auditEvents)).map((r) => r.a);
    expect(actions).toEqual(expect.arrayContaining(['building_draft_created', 'building_draft_updated', 'building_draft_resent', 'building_draft_declined', 'building_draft_canceled']));
  });
});
