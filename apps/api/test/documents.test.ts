import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { addDays, defaultFeatures, todayIn, type PropertyDocument } from '@zelo/shared';
import { attachments, propertyDocuments } from '../src/db/schema';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const PDF = new TextEncoder().encode('%PDF-1.4\n%escritura de teste\n');
const FAKE = new TextEncoder().encode('<html>não é pdf</html>');

type Client = Awaited<ReturnType<typeof t.client>>;

async function setup(email = validUser.email) {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email });
  const propertyId = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  return { c, propertyId };
}

async function newDocument(c: Client, propertyId: string, body: object = {}) {
  const res = await c.post(`/api/properties/${propertyId}/documents`, { type: 'deed', title: 'Escritura definitiva', ...body });
  expect(res.statusCode).toBe(201);
  return res.json().document as PropertyDocument;
}

/** Simula a passagem do prazo de correção (48h). */
async function age(documentId: string) {
  const old = new Date(Date.now() - 49 * 60 * 60 * 1000);
  await t.db.update(propertyDocuments).set({ createdAt: old }).where(eq(propertyDocuments.id, documentId));
  await t.db.update(attachments).set({ createdAt: old }).where(eq(attachments.documentId, documentId));
}

describe('documentos do imóvel', () => {
  it('cadastra com arquivo, lista e mostra a validade', async () => {
    const { c, propertyId } = await setup();
    const doc = await newDocument(c, propertyId, { issuedOn: '2020-03-10', notes: 'Cartório do 2º ofício' });
    expect(doc).toMatchObject({ type: 'deed', validity: 'none', archivedAt: null, deletable: true, createdByName: validUser.name });

    const up = await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'escritura.pdf');
    expect(up.statusCode).toBe(201);
    expect((await c.get(`/api/attachments/${up.json().attachment.id}`)).statusCode).toBe(200);

    await newDocument(c, propertyId, { type: 'fire_certificate', title: 'AVCB', expiresOn: addDays(today, 20) });
    await newDocument(c, propertyId, { type: 'insurance', title: 'Seguro residencial', expiresOn: addDays(today, -1) });
    const list = (await c.get(`/api/properties/${propertyId}/documents`)).json().documents as PropertyDocument[];
    // Os que vencem antes aparecem primeiro.
    expect(list.map((d) => [d.title, d.validity])).toEqual([
      ['Seguro residencial', 'expired'],
      ['AVCB', 'expiring'],
      ['Escritura definitiva', 'none'],
    ]);
    expect(list[2]!.attachments).toEqual([expect.objectContaining({ filename: 'escritura.pdf', deletable: true })]);
  });

  it('valida tipo, datas e o formato do arquivo', async () => {
    const { c, propertyId } = await setup();
    expect((await c.post(`/api/properties/${propertyId}/documents`, { type: 'xyz', title: 'Doc' })).statusCode).toBe(400);
    const future = await c.post(`/api/properties/${propertyId}/documents`, { type: 'deed', title: 'Doc', issuedOn: addDays(today, 3) });
    expect(future.statusCode).toBe(400);
    const backwards = await c.post(`/api/properties/${propertyId}/documents`, {
      type: 'insurance',
      title: 'Seguro',
      issuedOn: '2026-01-10',
      expiresOn: '2025-01-10',
    });
    expect(backwards.json().error.fields).toHaveProperty('expiresOn');

    const doc = await newDocument(c, propertyId);
    expect((await c.patch(`/api/documents/${doc.id}`, { expiresOn: '2019-01-01', issuedOn: '2020-01-01' })).statusCode).toBe(400);
    expect((await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, FAKE, 'x.pdf')).statusCode).toBe(400);
    // Dois donos de uma vez não.
    const both = await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}&equipmentId=${doc.id}`, PDF, 'a.pdf');
    expect(both.statusCode).toBe(400);
  });

  it('edita; depois de 48h não exclui mais, só arquiva', async () => {
    const { c, propertyId } = await setup();
    const doc = await newDocument(c, propertyId);
    const up = (await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'a.pdf')).json().attachment;

    const edited = (await c.patch(`/api/documents/${doc.id}`, { title: 'Escritura registrada', notes: '' })).json().document;
    expect(edited).toMatchObject({ title: 'Escritura registrada', notes: null });
    expect((await c.patch(`/api/documents/${doc.id}`, {})).statusCode).toBe(200);

    await age(doc.id);
    const del = await c.delete(`/api/documents/${doc.id}`);
    expect(del.statusCode).toBe(400);
    expect(del.json().error.message).toMatch(/Arquive/);
    expect((await c.delete(`/api/attachments/${up.id}`)).statusCode).toBe(400);

    const archived = (await c.post(`/api/documents/${doc.id}/archive`)).json().document as PropertyDocument;
    expect(archived.archivedAt).not.toBeNull();
    expect(archived.deletable).toBe(false);
    // Arquivado não recebe arquivo novo, mas o que tinha continua acessível.
    expect((await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'b.pdf')).statusCode).toBe(400);
    expect((await c.get(`/api/attachments/${up.id}`)).statusCode).toBe(200);

    const back = (await c.post(`/api/documents/${doc.id}/unarchive`)).json().document;
    expect(back.archivedAt).toBeNull();
  });

  it('dentro do prazo, excluir apaga o documento e os arquivos', async () => {
    const { c, propertyId } = await setup();
    const doc = await newDocument(c, propertyId);
    const up = (await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'a.pdf')).json().attachment;
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, up.id));
    expect(await t.storage.hash(row!.storageKey)).not.toBeNull();

    expect((await c.delete(`/api/documents/${doc.id}`)).statusCode).toBe(204);
    expect((await c.get(`/api/attachments/${up.id}`)).statusCode).toBe(404);
    expect(await t.storage.hash(row!.storageKey)).toBeNull();
    expect((await c.get(`/api/properties/${propertyId}/documents`)).json().documents).toEqual([]);
  });

  it('quem só visualiza lê, mas não altera; documento de outro imóvel não serve', async () => {
    const a = await setup();
    const doc = await newDocument(a.c, a.propertyId);
    await a.c.post(`/api/properties/${a.propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const invite = t.mailer.outbox.at(-1)!;
    const token = decodeURIComponent(invite.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com' });
    expect((await viewer.post('/api/invites/accept', { token })).statusCode).toBe(200);

    expect((await viewer.get(`/api/properties/${a.propertyId}/documents`)).json().documents).toHaveLength(1);
    expect((await viewer.patch(`/api/documents/${doc.id}`, { title: 'Outro' })).statusCode).toBe(403);
    expect((await viewer.post(`/api/documents/${doc.id}/archive`)).statusCode).toBe(403);
    expect((await viewer.post(`/api/properties/${a.propertyId}/documents`, { type: 'deed', title: 'Matrícula' })).statusCode).toBe(403);

    const b = await setup('outra@exemplo.com');
    const cross = await b.c.upload(`/api/properties/${b.propertyId}/attachments?documentId=${doc.id}`, PDF, 'a.pdf');
    expect(cross.statusCode).toBe(404);
  });

  it('excluir o imóvel leva os documentos e os arquivos junto', async () => {
    const { c, propertyId } = await setup();
    const doc = await newDocument(c, propertyId);
    const up = (await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'a.pdf')).json().attachment;
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, up.id));
    expect((await c.delete(`/api/properties/${propertyId}`)).statusCode).toBe(204);
    expect(await t.db.select().from(propertyDocuments)).toEqual([]);
    expect(await t.storage.hash(row!.storageKey)).toBeNull();
  });
});
