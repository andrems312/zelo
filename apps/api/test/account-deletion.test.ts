import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { defaultFeatures, todayIn } from '@zelo/shared';
import { dossierReceipts, dossiers, notifications, properties, propertyInvites, propertyMembers, users } from '../src/db/schema';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
type Client = Awaited<ReturnType<typeof t.client>>;
const today = todayIn('America/Sao_Paulo');
const email = (who: string) => `${who}-${randomUUID()}@exemplo.com`;

async function account(address: string, name = 'Pessoa') {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email: address })).statusCode).toBe(201);
  return c;
}

async function newProperty(c: Client, name = 'Casa da Colina') {
  return (await c.post('/api/properties', { name, kind: 'house', features: defaultFeatures('house') })).json().property.id as string;
}

async function userId(address: string) {
  const [u] = await t.db.select({ id: users.id }).from(users).where(eq(users.email, address));
  return u!.id;
}

const lastToken = (to: string) => tokenFromEmail(t.mailer.outbox.filter((m) => m.to === to).at(-1)!.text);
const del = (c: Client) => c.post('/api/account/delete', { password: validUser.password });

describe('guarda de dono único (banco)', () => {
  it('um imóvel ativo não fica sem proprietário; na lixeira, a guarda não se aplica', async () => {
    const owner = email('dona');
    const c = await account(owner);
    const propertyId = await newProperty(c);
    const uid = await userId(owner);
    const dropOwner = () =>
      t.db.transaction(async (tx) => {
        await tx.delete(propertyMembers).where(and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, uid)));
      });
    await expect(dropOwner()).rejects.toThrow();
    expect(await t.db.$count(propertyMembers, eq(propertyMembers.propertyId, propertyId))).toBe(1);

    // Na lixeira: o vínculo pode sair (é o que acontece na exclusão definitiva)...
    expect((await c.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(204);
    await dropOwner();
    // ...mas voltar a ativo sem proprietário, por UPDATE em properties, é barrado.
    await expect(
      t.db.transaction(async (tx) => {
        await tx
          .update(properties)
          .set({ deletedAt: null, deletedById: null, purgeAfter: null })
          .where(eq(properties.id, propertyId));
      }),
    ).rejects.toThrow();
    const [row] = await t.db.select({ deletedAt: properties.deletedAt }).from(properties).where(eq(properties.id, propertyId));
    expect(row!.deletedAt).not.toBeNull();
  });

  it('a transferência troca o dono em etapas e passa pela guarda', async () => {
    const seller = await account(email('vendedora'));
    const propertyId = await newProperty(seller);
    const buyerEmail = email('comprador');
    expect((await seller.post(`/api/properties/${propertyId}/transfer`, { email: buyerEmail })).statusCode).toBe(201);
    const token = lastToken(buyerEmail);
    const buyer = await account(buyerEmail);
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    const owners = await t.db
      .select({ userId: propertyMembers.userId })
      .from(propertyMembers)
      .where(and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.role, 'owner')));
    expect(owners).toEqual([{ userId: await userId(buyerEmail) }]);
  });
});

describe('exclusão de conta', () => {
  it('a vendedora sai: some o PDF dos dossiês que não foram na entrega, fica o registro e o dossiê entregue', async () => {
    const sellerEmail = email('vendedora');
    const seller = await account(sellerEmail, 'Vera Vendedora');
    const propertyId = await newProperty(seller);
    await seller.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', category: 'structure', performedOn: today });
    const extra = (await seller.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
    const handed = (await seller.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
    const [extraRow] = await t.db.select().from(dossiers).where(eq(dossiers.id, extra.id));
    // Dossiê antigo, sem hash: é calculado antes de o PDF sair.
    await t.db
      .update(dossierReceipts)
      .set({ pdfSha256: null, pdfSha256Source: null, pdfSha256RecordedAt: null })
      .where(eq(dossierReceipts.code, extra.code));

    const buyerEmail = email('comprador');
    const tr = await seller.post(`/api/properties/${propertyId}/transfer`, { email: buyerEmail, keepAccess: true, dossierId: handed.id });
    expect(tr.statusCode).toBe(201);
    const token = lastToken(buyerEmail);
    const buyer = await account(buyerEmail, 'Caio Comprador');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    expect((await del(seller)).statusCode).toBe(204);
    expect(await t.db.$count(users, eq(users.email, sellerEmail))).toBe(0);

    // O dossiê fora da entrega: sem PDF e sem conteúdo, com o registro mínimo fechado.
    expect(await t.db.$count(dossiers, eq(dossiers.id, extra.id))).toBe(0);
    expect(await t.storage.hash(extraRow!.storageKey)).toBeNull();
    const [receipt] = await t.db.select().from(dossierReceipts).where(eq(dossierReceipts.code, extra.code));
    expect(receipt).toMatchObject({ dossierId: null, pdfSha256Source: 'backfill' });
    expect(receipt!.pdfSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt!.closedAt).not.toBeNull();
    const anon = await t.client();
    const pub = (await anon.get(`/api/public/dossiers/${extra.code}`)).json().dossier;
    expect(pub.authenticity.state).toBe('removed');
    expect(pub.details).toBeNull();

    // O dossiê entregue continua, para o comprador e no link público.
    expect(await t.db.$count(dossiers, eq(dossiers.id, handed.id))).toBe(1);
    expect((await buyer.get(`/api/dossiers/${handed.id}/pdf`)).statusCode).toBe(200);
    expect((await anon.get(`/api/public/dossiers/${handed.code}`)).json().dossier.authenticity.state).toBe('active');

    // O registro da entrega fica, sem o nome dela; o imóvel e o histórico do comprador ficam intactos.
    const [invite] = await t.db.select().from(propertyInvites).where(eq(propertyInvites.propertyId, propertyId));
    expect(invite!.handover).toMatchObject({ fromName: null, toName: 'Caio Comprador' });
    expect(invite!.invitedById).toBeNull();
    const transfers = (await buyer.get(`/api/properties/${propertyId}/transfer`)).json();
    expect(JSON.stringify(transfers)).not.toContain('Vera');
    expect((await buyer.get(`/api/properties/${propertyId}/records`)).json().records).toHaveLength(1);
  });

  it('quem só participava sai: o imóvel fica, os convites perdem o e-mail e os avisos perdem o nome', async () => {
    const owner = await account(email('dona'), 'Dona Ana');
    const propertyId = await newProperty(owner);
    const other = await newProperty(owner, 'Apartamento');
    const editorEmail = email('editor');
    t.mailer.outbox.length = 0;
    await owner.post(`/api/properties/${propertyId}/invites`, { email: editorEmail, role: 'editor' });
    const token = lastToken(editorEmail);
    const editor = await account(editorEmail, 'Edu Editor');
    expect((await editor.post('/api/invites/accept', { token })).statusCode).toBe(200);
    // Um convite ainda aberto para a mesma pessoa, em outro imóvel.
    await owner.post(`/api/properties/${other}/invites`, { email: editorEmail, role: 'viewer' });
    const pendingToken = lastToken(editorEmail);

    const issue = (await editor.post(`/api/properties/${propertyId}/issues`, { title: 'Vazamento', category: 'hydraulic' })).json().issue;
    expect((await editor.post(`/api/issues/${issue.id}/notes`, { text: 'Chamei o encanador' })).statusCode).toBe(201);
    const notes = () =>
      t.db
        .select({ data: notifications.data })
        .from(notifications)
        .where(and(eq(notifications.propertyId, propertyId), eq(notifications.kind, 'issue_update')));
    const before = await notes();
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((n) => n.data?.actorName === 'Edu Editor')).toBe(true);

    expect((await del(editor)).statusCode).toBe(204);

    expect((await owner.get(`/api/properties/${propertyId}`)).json().property).toMatchObject({ memberCount: 1, role: 'owner' });
    const invites = await t.db
      .select()
      .from(propertyInvites)
      .where(sql`${propertyInvites.propertyId} in (${propertyId}, ${other})`);
    expect(invites).toHaveLength(2);
    expect(invites.every((i) => i.email === null)).toBe(true);
    expect(invites.find((i) => i.propertyId === other)!.revokedAt).not.toBeNull();
    expect((await (await t.client()).get(`/api/invites/preview?token=${pendingToken}`)).statusCode).toBe(400);
    expect((await owner.get(`/api/properties/${other}/invites`)).json().invites).toEqual([]);
    const after = await notes();
    expect(after.length).toBe(before.length);
    expect(after.every((n) => n.data?.actorName === null)).toBe(true);
  });

  it('com imóvel próprio ativo, recusa e lista os imóveis; nada muda', async () => {
    const address = email('dona');
    const c = await account(address);
    await newProperty(c, 'Casa Azul');
    await newProperty(c, 'Sítio');
    const res = await del(c);
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('“Casa Azul”');
    expect(res.json().error.message).toContain('“Sítio”');
    expect(await t.db.$count(users, eq(users.email, address))).toBe(1);
    expect((await c.get('/api/auth/me')).statusCode).toBe(200);
  });
});
