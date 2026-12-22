import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { defaultFeatures, PROPERTY_TRASH_DAYS, todayIn, type TrashedProperty } from '@zelo/shared';
import { auditEvents, maintenanceTasks, notifications, properties, propertyInvites, propertyMembers, serviceRecords } from '../src/db/schema';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
type Client = Awaited<ReturnType<typeof t.client>>;
const today = todayIn('America/Sao_Paulo');
const email = (who: string) => `${who}-${randomUUID()}@exemplo.com`;

async function account(address = email('pessoa')) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email: address })).statusCode).toBe(201);
  return c;
}

async function invite(owner: Client, propertyId: string, to: string, role: 'editor' | 'viewer' = 'editor') {
  t.mailer.outbox.length = 0;
  expect((await owner.post(`/api/properties/${propertyId}/invites`, { email: to, role })).statusCode).toBe(201);
  return tokenFromEmail(t.mailer.outbox.find((m) => m.to === to)!.text);
}

/** Imóvel com dona, editor, um serviço registrado, um dossiê e um aviso para o editor. */
async function setup() {
  const owner = await account();
  const propertyId = (await owner.post('/api/properties', { name: 'Casa da Serra', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  const editorEmail = email('editor');
  const token = await invite(owner, propertyId, editorEmail);
  const editor = await account(editorEmail);
  expect((await editor.post('/api/invites/accept', { token })).statusCode).toBe(200);
  const record = (
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Revisão elétrica', category: 'electrical', performedOn: today })
  ).json().record;
  const dossier = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
  const [editorMember] = await t.db
    .select({ userId: propertyMembers.userId })
    .from(propertyMembers)
    .where(and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.role, 'editor')));
  await t.db.insert(notifications).values({
    userId: editorMember!.userId,
    propertyId,
    subjectId: randomUUID(),
    kind: 'due_soon',
    dueDate: today,
  });
  return { owner, editor, propertyId, record, dossier, editorEmail };
}

const trash = (c: Client, propertyId: string, password = validUser.password) =>
  c.post(`/api/properties/${propertyId}/trash`, { password });

describe('lixeira de imóveis', () => {
  it('só a dona, com a senha, manda para a lixeira', async () => {
    const { owner, editor, propertyId } = await setup();
    const stranger = await account();
    expect((await stranger.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(404);
    expect((await trash(editor, propertyId)).statusCode).toBe(403);
    const wrong = await trash(owner, propertyId, 'senha-errada-123');
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.fields.password).toBe('Senha incorreta.');
    expect((await owner.post(`/api/properties/${propertyId}/trash`, {})).statusCode).toBe(400);
    expect((await owner.get(`/api/properties/${propertyId}`)).statusCode).toBe(200);
  });

  it('na lixeira, o imóvel some para todos, mas nada é apagado', async () => {
    const { owner, editor, propertyId, record } = await setup();
    const pending = email('convidado');
    const token = await invite(owner, propertyId, pending, 'viewer');

    const before = Date.now();
    expect((await trash(owner, propertyId)).statusCode).toBe(204);

    for (const c of [owner, editor]) {
      expect((await c.get('/api/properties')).json().properties.map((p: { id: string }) => p.id)).not.toContain(propertyId);
      expect((await c.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
      expect((await c.get(`/api/records/${record.id}`)).statusCode).toBe(404);
      expect((await c.get(`/api/properties/${propertyId}/records`)).statusCode).toBe(404);
      const agenda = (await c.get('/api/agenda?months=12')).json();
      expect(JSON.stringify(agenda)).not.toContain(propertyId);
    }
    expect((await editor.patch(`/api/records/${record.id}`, { title: 'Outro' })).statusCode).toBe(404);
    expect((await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).statusCode).toBe(404);

    // Avisos do imóvel somem; o convite aberto deixa de valer.
    expect(await t.db.$count(notifications, eq(notifications.propertyId, propertyId))).toBe(0);
    expect((await editor.get('/api/notifications')).json().notifications).toEqual([]);
    expect((await t.client().then((c) => c.get(`/api/invites/preview?token=${token}`))).statusCode).toBe(400);
    const [inv] = await t.db.select().from(propertyInvites).where(eq(propertyInvites.email, pending));
    expect(inv!.revokedAt).not.toBeNull();

    // Os dados e os vínculos continuam lá, para a restauração.
    expect(await t.db.$count(serviceRecords, eq(serviceRecords.propertyId, propertyId))).toBe(1);
    expect(await t.db.$count(propertyMembers, eq(propertyMembers.propertyId, propertyId))).toBe(2);
    const [row] = await t.db.select().from(properties).where(eq(properties.id, propertyId));
    expect(row!.deletedAt!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row!.purgeAfter!.getTime() - row!.deletedAt!.getTime()).toBe(PROPERTY_TRASH_DAYS * 86_400_000);

    // Só a dona vê a lixeira.
    const listed = (await owner.get('/api/properties/trash')).json().properties as TrashedProperty[];
    expect(listed).toEqual([expect.objectContaining({ id: propertyId, name: 'Casa da Serra', memberCount: 1 })]);
    expect((await editor.get('/api/properties/trash')).json().properties).toEqual([]);

    const [event] = await t.db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, 'property_trashed'), eq(auditEvents.userId, row!.deletedById!)));
    expect(event!.metadata).toMatchObject({ propertyId, members: 2 });
  });

  it('na lixeira, a tarefa agendada não gera lembretes', async () => {
    const { owner, propertyId } = await setup();
    await t.db.update(maintenanceTasks).set({ nextDueDate: '2020-01-01' }).where(eq(maintenanceTasks.propertyId, propertyId));
    expect((await trash(owner, propertyId)).statusCode).toBe(204);
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(await t.db.$count(notifications, eq(notifications.propertyId, propertyId))).toBe(0);
    // Restaurado, volta a avisar.
    expect((await owner.post(`/api/properties/${propertyId}/restore`)).statusCode).toBe(200);
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(await t.db.$count(notifications, eq(notifications.propertyId, propertyId))).toBeGreaterThan(0);
  });

  it('não exclui com uma transferência em andamento', async () => {
    const { owner, propertyId } = await setup();
    expect((await owner.post(`/api/properties/${propertyId}/transfer`, { email: email('comprador') })).statusCode).toBe(201);
    const res = await trash(owner, propertyId);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('transferência');
    expect((await owner.get(`/api/properties/${propertyId}`)).statusCode).toBe(200);
  });

  it('a dona restaura dentro do prazo e tudo volta como estava', async () => {
    const { owner, editor, propertyId, record } = await setup();
    expect((await trash(owner, propertyId)).statusCode).toBe(204);
    expect((await editor.post(`/api/properties/${propertyId}/restore`)).statusCode).toBe(403);

    const res = await owner.post(`/api/properties/${propertyId}/restore`);
    expect(res.statusCode).toBe(200);
    expect(res.json().property).toMatchObject({ id: propertyId, role: 'owner' });
    expect((await editor.get(`/api/records/${record.id}`)).statusCode).toBe(200);
    expect((await owner.get('/api/properties/trash')).json().properties).toEqual([]);
    const [row] = await t.db.select().from(properties).where(eq(properties.id, propertyId));
    expect(row).toMatchObject({ deletedAt: null, deletedById: null, purgeAfter: null });

    // Fora da lixeira, restaurar não faz nada.
    expect((await owner.post(`/api/properties/${propertyId}/restore`)).statusCode).toBe(409);
  });

  it('depois do prazo, não restaura mais', async () => {
    const { owner, propertyId } = await setup();
    expect((await trash(owner, propertyId)).statusCode).toBe(204);
    await t.db
      .update(properties)
      .set({ purgeAfter: new Date(Date.now() - 60_000) })
      .where(eq(properties.id, propertyId));
    const res = await owner.post(`/api/properties/${propertyId}/restore`);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('prazo');
  });

  it('na lixeira, o banco continua impedindo um segundo proprietário', async () => {
    const { owner, propertyId } = await setup();
    expect((await trash(owner, propertyId)).statusCode).toBe(204);
    const [ed] = await t.db
      .select({ userId: propertyMembers.userId })
      .from(propertyMembers)
      .where(and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.role, 'editor')));
    await expect(
      t.db
        .update(propertyMembers)
        .set({ role: 'owner' })
        .where(and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, ed!.userId))),
    ).rejects.toThrow();
    expect((await owner.post(`/api/properties/${propertyId}/restore`)).statusCode).toBe(200);
  });

  it('o link público do dossiê fica indisponível e volta com a restauração', async () => {
    const { owner, propertyId, dossier } = await setup();
    const anon = await t.client();
    expect((await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.authenticity.state).toBe('active');

    expect((await trash(owner, propertyId)).statusCode).toBe(204);
    const off = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier;
    expect(off.authenticity).toMatchObject({ code: dossier.code, state: 'unavailable', removedAt: null });
    expect(off.authenticity.pdf.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(off.details).toBeNull();
    expect(JSON.stringify(off)).not.toContain('Casa da Serra');
    expect((await anon.get(`/api/public/dossiers/${dossier.code}/files/${randomUUID()}`)).statusCode).toBe(404);

    expect((await owner.post(`/api/properties/${propertyId}/restore`)).statusCode).toBe(200);
    const back = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier;
    expect(back.authenticity.state).toBe('active');
    expect(back.details).not.toBeNull();
  });
});
