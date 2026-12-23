import { describe, expect, it } from 'vitest';
import { and, eq, isNotNull } from 'drizzle-orm';
import { addDays, defaultFeatures, todayIn, type DocumentEvent, type PropertyDocument } from '@zelo/shared';
import { attachments, notifications, propertyDocuments, users } from '../src/db/schema';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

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

  it('na lixeira, os documentos e os arquivos ficam guardados, mas inacessíveis', async () => {
    const { c, propertyId } = await setup();
    const doc = await newDocument(c, propertyId);
    const up = (await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'a.pdf')).json().attachment;
    const [row] = await t.db.select().from(attachments).where(eq(attachments.id, up.id));
    expect((await c.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(204);
    expect((await c.get(`/api/properties/${propertyId}/documents`)).statusCode).toBe(404);
    expect((await c.patch(`/api/documents/${doc.id}`, { title: 'Outro' })).statusCode).toBe(404);
    expect((await c.get(`/api/attachments/${up.id}`)).statusCode).toBe(404);
    expect(await t.db.$count(propertyDocuments, eq(propertyDocuments.id, doc.id))).toBe(1);
    expect(await t.storage.hash(row!.storageKey)).not.toBeNull();
  });
});

describe('avisos de documento', () => {
  const scan = async () => runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
  const docNotices = () => t.db.select().from(notifications).where(isNotNull(notifications.documentId));

  it('avisa 60 dias antes e quando vence, uma vez só, no sino, no e-mail e no painel', async () => {
    const { c, propertyId } = await setup();
    await t.db.update(users).set({ emailVerifiedAt: new Date() });
    const avcb = await newDocument(c, propertyId, { type: 'fire_certificate', title: 'AVCB', expiresOn: addDays(today, 45) });
    const seguro = await newDocument(c, propertyId, { type: 'insurance', title: 'Seguro residencial', expiresOn: addDays(today, -3) });
    // Fora da janela: vence daqui a 90 dias, venceu há um mês, arquivado ou sem validade.
    await newDocument(c, propertyId, { type: 'inspection_report', title: 'Laudo elétrico', expiresOn: addDays(today, 90) });
    const old = await newDocument(c, propertyId, { type: 'contract', title: 'Contrato antigo', expiresOn: addDays(today, -30) });
    const archived = await newDocument(c, propertyId, { type: 'insurance', title: 'Apólice anterior', expiresOn: addDays(today, 10) });
    await c.post(`/api/documents/${archived.id}/archive`);
    await newDocument(c, propertyId);

    await scan();
    const notices = await docNotices();
    expect(notices.map((n) => [n.documentId, n.kind, n.dueDate]).sort()).toEqual(
      [
        [avcb.id, 'document_expiring', addDays(today, 45)],
        [seguro.id, 'document_expired', addDays(today, -3)],
      ].sort(),
    );
    expect((await scan()).created).toBe(0);

    const mail = t.mailer.outbox.at(-1)!;
    expect(mail.subject).toBe('1 documento do imóvel venceu');
    expect(mail.text).toContain('Documentos vencidos');
    expect(mail.text).toContain('Seguro residencial');
    expect(mail.text).toContain('Documentos vencendo');
    expect(mail.text).toContain('AVCB');
    expect(mail.text).not.toContain('Laudo elétrico');

    const bell = (await c.get('/api/notifications')).json().notifications as { documentId: string | null }[];
    expect(bell.find((n) => n.documentId === avcb.id)).toMatchObject({ kind: 'document_expiring', title: 'AVCB', propertyId });

    // Painel: tudo o que está vencido ou vence em 60 dias, menos o arquivado.
    const overview = (await c.get('/api/overview')).json();
    expect(overview.documents.map((d: { id: string }) => d.id)).toEqual([old.id, seguro.id, avcb.id]);
    expect(overview.documents[2]).toMatchObject({ type: 'fire_certificate', propertyName: 'Casa', expiresOn: addDays(today, 45) });
  });

  it('renovação gera aviso novo; documento arquivado antes do e-mail não é enviado', async () => {
    const { c, propertyId } = await setup();
    await t.db.update(users).set({ emailVerifiedAt: new Date(), emailReminders: false });
    const doc = await newDocument(c, propertyId, { type: 'insurance', title: 'Seguro', expiresOn: addDays(today, 20) });
    await scan();
    expect(await docNotices()).toHaveLength(1);

    // Renovado: a nova data, quando chegar a janela, gera outro aviso.
    await c.patch(`/api/documents/${doc.id}`, { expiresOn: addDays(today, 50) });
    await scan();
    expect((await docNotices()).map((n) => n.dueDate).sort()).toEqual([addDays(today, 20), addDays(today, 50)]);

    // Arquivado com aviso ainda não enviado: o e-mail não sai.
    await t.db.update(notifications).set({ readAt: null, emailedAt: null });
    await c.post(`/api/documents/${doc.id}/archive`);
    await t.db.update(users).set({ emailReminders: true });
    const sent = t.mailer.outbox.length;
    await scan();
    expect(t.mailer.outbox.slice(sent).some((m) => m.text.includes('Seguro'))).toBe(false);
  });

  it('avisa todos os membros e some quando o documento é excluído', async () => {
    const a = await setup();
    await a.c.post(`/api/properties/${a.propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = decodeURIComponent(t.mailer.outbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com' });
    await viewer.post('/api/invites/accept', { token });

    const doc = await newDocument(a.c, a.propertyId, { type: 'fire_certificate', title: 'AVCB', expiresOn: addDays(today, 5) });
    await scan();
    expect(await docNotices()).toHaveLength(2);
    const seen = (await viewer.get('/api/notifications')).json().notifications as { documentId: string | null }[];
    expect(seen.filter((n) => n.documentId === doc.id)).toHaveLength(1);

    expect((await a.c.delete(`/api/documents/${doc.id}`)).statusCode).toBe(204);
    expect(await t.db.$count(notifications, and(isNotNull(notifications.documentId)))).toBe(0);
  });

  it('registra o que muda no documento, sem nome de quem agiu no período do dono anterior', async () => {
    const { c, propertyId } = await setup();
    const doc = await newDocument(c, propertyId, { expiresOn: addDays(today, 200) });
    const events = async (who: Client = c) => {
      const res = await who.get(`/api/documents/${doc.id}/events`);
      expect(res.statusCode, res.body).toBe(200);
      return res.json().events as DocumentEvent[];
    };

    // Salvar sem mudar nada não cria linha.
    expect((await c.patch(`/api/documents/${doc.id}`, { title: 'Escritura definitiva' })).statusCode).toBe(200);
    expect((await events()).map((e) => e.action)).toEqual(['created']);

    await c.patch(`/api/documents/${doc.id}`, { title: 'Escritura registrada', expiresOn: null, notes: 'Matrícula 123' });
    const up = await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'escritura.pdf');
    expect(up.statusCode).toBe(201);
    expect((await c.delete(`/api/attachments/${up.json().attachment.id}`)).statusCode).toBe(204);
    await c.post(`/api/documents/${doc.id}/archive`);
    await c.post(`/api/documents/${doc.id}/archive`); // repetido: não duplica
    await c.post(`/api/documents/${doc.id}/unarchive`);

    const log = await events();
    expect(log.map((e) => e.action)).toEqual(['unarchived', 'archived', 'file_removed', 'file_added', 'updated', 'created']);
    expect(log.find((e) => e.action === 'updated')!.changes).toEqual({
      title: { from: 'Escritura definitiva', to: 'Escritura registrada' },
      expiresOn: { from: addDays(today, 200), to: null },
      notes: { from: null, to: 'Matrícula 123' },
    });
    expect(log.find((e) => e.action === 'file_added')!.changes).toEqual({ filename: 'escritura.pdf' });
    expect(log.every((e) => e.userName === validUser.name)).toBe(true);

    // Depois da transferência, o novo dono vê o que aconteceu, mas não quem fez antes da compra.
    t.mailer.outbox.length = 0;
    await c.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await t.client();
    await buyer.post('/api/auth/register', { ...validUser, name: 'Carlos', email: 'comprador@exemplo.com' });
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    await buyer.patch(`/api/documents/${doc.id}`, { notes: 'Original no cofre' });
    const seen = await events(buyer);
    expect(seen).toHaveLength(7);
    expect(seen[0]).toMatchObject({ action: 'updated', userName: 'Carlos' });
    expect(seen.slice(1).every((e) => e.userName === null)).toBe(true);

    // Quem não é do imóvel não vê.
    const stranger = await setup('estranho@exemplo.com');
    expect((await stranger.c.get(`/api/documents/${doc.id}/events`)).statusCode).toBe(404);
  });
});
