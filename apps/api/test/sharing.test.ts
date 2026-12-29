import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  addDays,
  addMonths,
  formatMoney,
  canonicalJson,
  dossierValidityLimit,
  defaultFeatures,
  todayIn,
  type FinanceSummary,
  type DossierManifest,
  type InvitePreview,
  type OwnershipEvent,
  type PendingInvite,
  type PropertyMember,
  type Dossier,
  type PublicDossier,
  type PublicDossierDetails,
  type ServiceRecord,
  type TransferOverview,
} from '@zelo/shared';
import { attachments, dossierReceipts, dossiers, notifications, propertyInvites, serviceRecords } from '../src/db/schema';
import { csvCell } from '../src/modules/finance/routes';
import { pdfText } from '../src/modules/dossiers/pdf';
import { sealPendingRecords } from '../src/modules/records/seal';
import { backfillDossierPdfHashes } from '../src/modules/dossiers/receipts';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';
import { pdfPlainText } from './pdf-text';

const t = setupTestApp();
const PDF = new TextEncoder().encode('%PDF-1.4\n%manual de teste\n');
// PNG real de 1×1 pixel: o PDF do dossiê precisa conseguir desenhar a foto.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const sha256 = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
const today = todayIn('America/Sao_Paulo');
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string, name = 'Pessoa') {
  const c = await t.client();
  const res = await c.post('/api/auth/register', { ...validUser, name, email });
  expect(res.statusCode).toBe(201);
  return c;
}

async function setup() {
  const owner = await account('dona@exemplo.com', 'Dona Ana');
  const res = await owner.post('/api/properties', { name: 'Casa da Praia', kind: 'house', features: defaultFeatures('house') });
  return { owner, propertyId: res.json().property.id as string };
}

/** Convida e devolve o token do link enviado por e-mail. */
async function invite(owner: Client, propertyId: string, email: string, role: 'editor' | 'viewer' = 'editor') {
  t.mailer.outbox.length = 0;
  const res = await owner.post(`/api/properties/${propertyId}/invites`, { email, role });
  expect(res.statusCode).toBe(201);
  const mail = t.mailer.outbox.at(-1)!;
  expect(mail.to).toBe(email);
  return { invite: res.json().invite as PendingInvite, token: tokenFromEmail(mail.text) };
}

async function members(c: Client, propertyId: string) {
  return (await c.get(`/api/properties/${propertyId}/members`)).json().members as PropertyMember[];
}

describe('compartilhamento', () => {
  it('convidado aceita com a conta do e-mail certo e passa a ver o imóvel', async () => {
    const { owner, propertyId } = await setup();
    const { token } = await invite(owner, propertyId, 'bia@exemplo.com', 'editor');

    // Antes de entrar, o link já mostra do que se trata.
    const anon = await t.client();
    const preview = await anon.get(`/api/invites/preview?token=${token}`);
    expect(preview.statusCode).toBe(200);
    expect(preview.json().invite as InvitePreview).toMatchObject({
      kind: 'member',
      propertyName: 'Casa da Praia',
      invitedByName: 'Dona Ana',
      email: 'bia@exemplo.com',
      role: 'editor',
    });

    // Sem login não aceita; com outra conta também não.
    expect((await anon.post('/api/invites/accept', { token })).statusCode).toBe(401);
    const other = await account('outra@exemplo.com');
    const wrong = await other.post('/api/invites/accept', { token });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.message).toContain('bia@exemplo.com');

    const bia = await account('bia@exemplo.com', 'Bia');
    const ok = await bia.post('/api/invites/accept', { token });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ propertyId, kind: 'member' });

    const list = (await bia.get('/api/properties')).json().properties;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: propertyId, role: 'editor', memberCount: 2 });
    // O link aceito também confirma o e-mail.
    expect((await bia.get('/api/auth/me')).json().user.emailVerified).toBe(true);

    // O mesmo link não serve de novo.
    expect((await bia.post('/api/invites/accept', { token })).statusCode).toBe(400);
    expect((await anon.get(`/api/invites/preview?token=${token}`)).statusCode).toBe(400);
  });

  it('papéis: editor registra mas não convida; leitor só vê; e-mails só para o dono', async () => {
    const { owner, propertyId } = await setup();
    const ed = await invite(owner, propertyId, 'editor@exemplo.com', 'editor');
    const vi = await invite(owner, propertyId, 'leitor@exemplo.com', 'viewer');
    const editor = await account('editor@exemplo.com', 'Edu');
    const viewer = await account('leitor@exemplo.com', 'Lia');
    await editor.post('/api/invites/accept', { token: ed.token });
    await viewer.post('/api/invites/accept', { token: vi.token });

    const rec = { title: 'Pintura da fachada', category: 'structure', performedOn: today };
    expect((await editor.post(`/api/properties/${propertyId}/records`, rec)).statusCode).toBe(201);
    expect((await viewer.post(`/api/properties/${propertyId}/records`, rec)).statusCode).toBe(403);
    expect((await editor.post(`/api/properties/${propertyId}/invites`, { email: 'x@exemplo.com', role: 'viewer' })).statusCode).toBe(403);
    expect((await editor.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(403);
    expect((await viewer.get(`/api/properties/${propertyId}/finance`)).statusCode).toBe(200);
    expect((await editor.get(`/api/properties/${propertyId}/dossiers`)).statusCode).toBe(403);

    const seenByOwner = await members(owner, propertyId);
    expect(seenByOwner.map((m) => m.role)).toEqual(['owner', 'editor', 'viewer']);
    expect(seenByOwner.every((m) => m.email)).toBe(true);
    const seenByViewer = await members(viewer, propertyId);
    expect(seenByViewer.filter((m) => !m.isYou).every((m) => m.email === null)).toBe(true);
  });

  it('dono muda papel e remove; membro sai sozinho; quem sai deixa de ver avisos', async () => {
    const { owner, propertyId } = await setup();
    const { token } = await invite(owner, propertyId, 'bia@exemplo.com', 'viewer');
    const bia = await account('bia@exemplo.com');
    await bia.post('/api/invites/accept', { token });
    const biaId = (await bia.get('/api/auth/me')).json().user.id as string;
    const ownerId = (await owner.get('/api/auth/me')).json().user.id as string;

    expect((await owner.patch(`/api/properties/${propertyId}/members/${biaId}`, { role: 'editor' })).json()).toEqual({ role: 'editor' });
    // O dono não rebaixa a si mesmo nem sai: precisa transferir.
    expect((await owner.patch(`/api/properties/${propertyId}/members/${ownerId}`, { role: 'viewer' })).statusCode).toBe(403);
    expect((await owner.delete(`/api/properties/${propertyId}/members/${ownerId}`)).statusCode).toBe(403);
    // Membro não remove outros.
    expect((await bia.delete(`/api/properties/${propertyId}/members/${ownerId}`)).statusCode).toBe(403);

    // Avisos do imóvel chegam para todos os membros...
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config }, new Date(`${addDays(today, 400)}T15:00:00Z`));
    expect((await bia.get('/api/notifications')).json().notifications.length).toBeGreaterThan(0);

    // ...e somem quando a pessoa sai.
    expect((await bia.delete(`/api/properties/${propertyId}/members/${biaId}`)).statusCode).toBe(204);
    expect((await bia.get('/api/notifications')).json()).toMatchObject({ notifications: [], unread: 0 });
    expect(await t.db.$count(notifications, eq(notifications.userId, biaId))).toBe(0);
    expect((await bia.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
  });

  it('convites: não duplica, respeita limites e pode ser cancelado', async () => {
    const { owner, propertyId } = await setup();
    const first = await invite(owner, propertyId, 'bia@exemplo.com');
    const second = await invite(owner, propertyId, 'bia@exemplo.com', 'viewer');
    // Reconvidar substitui o convite anterior.
    const pending = (await owner.get(`/api/properties/${propertyId}/invites`)).json().invites as PendingInvite[];
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ email: 'bia@exemplo.com', role: 'viewer' });
    const anon = await t.client();
    expect((await anon.get(`/api/invites/preview?token=${first.token}`)).statusCode).toBe(400);

    // Já é membro: conflito.
    const self = await owner.post(`/api/properties/${propertyId}/invites`, { email: 'dona@exemplo.com', role: 'viewer' });
    expect(self.statusCode).toBe(409);

    expect((await owner.delete(`/api/invites/${second.invite.id}`)).statusCode).toBe(204);
    expect((await anon.get(`/api/invites/preview?token=${second.token}`)).statusCode).toBe(400);

    // Convite expirado não serve.
    const third = await invite(owner, propertyId, 'caio@exemplo.com');
    await t.db.update(propertyInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(propertyInvites.id, third.invite.id));
    const caio = await account('caio@exemplo.com');
    expect((await caio.post('/api/invites/accept', { token: third.token })).statusCode).toBe(400);

    // Quem não é membro não vê nem cancela convites (e não descobre que o imóvel existe).
    expect((await caio.get(`/api/properties/${propertyId}/invites`)).statusCode).toBe(404);
    expect((await caio.delete(`/api/invites/${third.invite.id}`)).statusCode).toBe(404);
  });
});

describe('transferência', () => {
  it('passa a propriedade com todo o histórico; vendedor fica como leitor; demais saem', async () => {
    const { owner, propertyId } = await setup();
    const rec = (await owner.post(`/api/properties/${propertyId}/records`, { title: 'Troca do aquecedor', category: 'climate', performedOn: today }))
      .json().record as ServiceRecord;
    await sealPendingRecords(t.db, 0);

    const ed = await invite(owner, propertyId, 'familia@exemplo.com', 'editor');
    const familia = await account('familia@exemplo.com');
    await familia.post('/api/invites/accept', { token: ed.token });
    const pendingMember = await invite(owner, propertyId, 'tio@exemplo.com', 'viewer');

    expect((await owner.post(`/api/properties/${propertyId}/confirm-data`)).statusCode).toBe(200);
    // Uma planilha importada pela vendedora: o lote (com as linhas lidas) não passa ao comprador.
    const sheet = new TextEncoder().encode(`Data;Descrição;Valor\r\n01/02/2025;Conta de água;90,00`);
    const imported = await owner.upload(`/api/properties/${propertyId}/imports?source=csv&target=expense`, sheet, 'agua.csv');
    expect(imported.statusCode, imported.body).toBe(201);
    expect((await owner.post(`/api/imports/${imported.json().batch.id}/commit`)).statusCode).toBe(200);

    // Não dá para transferir para si mesmo.
    const toSelf = await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'dona@exemplo.com' });
    expect(toSelf.statusCode).toBe(400);

    t.mailer.outbox.length = 0;
    const tr = await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: true });
    expect(tr.statusCode).toBe(201);
    expect(t.mailer.outbox[0]!.subject).toContain('Transferência');
    const token = tokenFromEmail(t.mailer.outbox[0]!.text);

    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    const preview = (await buyer.get(`/api/invites/preview?token=${token}`)).json().invite as InvitePreview;
    expect(preview).toMatchObject({ kind: 'transfer', role: 'owner', keepAccess: true, recordsCount: 1 });

    t.mailer.outbox.length = 0;
    const ok = await buyer.post('/api/invites/accept', { token, confirmTransfer: true });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ propertyId, kind: 'transfer' });
    // O vendedor recebe a confirmação; quem saiu, o aviso de que o acesso terminou.
    expect(t.mailer.outbox.map((m) => m.to).sort()).toEqual(['dona@exemplo.com', 'familia@exemplo.com']);

    const after = await members(buyer, propertyId);
    expect(after.map((m) => [m.email, m.role])).toEqual([
      ['comprador@exemplo.com', 'owner'],
      ['dona@exemplo.com', 'viewer'],
    ]);
    // A família do vendedor perdeu o acesso; convites antigos foram cancelados.
    expect((await familia.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
    expect((await (await t.client()).get(`/api/invites/preview?token=${pendingMember.token}`)).statusCode).toBe(400);

    // A conferência dos dados era da vendedora: o comprador confere de novo.
    expect((await buyer.get(`/api/properties/${propertyId}`)).json().property.dataConfirmedAt).toBeNull();
    expect((await buyer.get(`/api/properties/${propertyId}/imports`)).json().imports).toEqual([]);
    expect((await buyer.get(`/api/imports/${imported.json().batch.id}`)).statusCode).toBe(404);

    // O histórico selado veio junto, com a cadeia íntegra.
    const history = (await buyer.get(`/api/properties/${propertyId}/records`)).json().records as ServiceRecord[];
    expect(history.map((r) => r.id)).toEqual([rec.id]);
    expect((await buyer.get(`/api/properties/${propertyId}/records/verify`)).json().report.ok).toBe(true);

    // O antigo dono agora só lê.
    expect((await owner.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(403);
    expect((await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'x@exemplo.com' })).statusCode).toBe(403);
  });

  it('o histórico de proprietários mostra o cadastro e cada transferência, só com as datas', async () => {
    const { owner, propertyId } = await setup();
    const before = (await owner.get(`/api/properties/${propertyId}/ownership`)).json().history as OwnershipEvent[];
    expect(before.map((e) => e.kind)).toEqual(['registered']);

    // Uma transferência cancelada e outra ainda pendente não contam.
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'desistiu@exemplo.com' });
    const cancelled = (await owner.get(`/api/properties/${propertyId}/invites`)).json().invites as PendingInvite[];
    await owner.delete(`/api/invites/${cancelled[0]!.id}`);
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: true });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    expect((await owner.get(`/api/properties/${propertyId}/ownership`)).json().history).toHaveLength(1);

    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    const res = await buyer.get(`/api/properties/${propertyId}/ownership`);
    expect(res.statusCode).toBe(200);
    const history = res.json().history as OwnershipEvent[];
    expect(history.map((e) => e.kind)).toEqual(['registered', 'transferred']);
    expect(history[0]).toEqual(before[0]);
    expect(history[1]!.at >= history[0]!.at).toBe(true);
    // Sem nomes nem e-mails de quem foi dono.
    expect(JSON.stringify(history)).not.toMatch(/@|Ana|Carlos/);

    // O vendedor, que ficou como leitor, também vê; quem não tem acesso, não.
    expect((await owner.get(`/api/properties/${propertyId}/ownership`)).statusCode).toBe(200);
    const stranger = await account('estranho@exemplo.com');
    expect((await stranger.get(`/api/properties/${propertyId}/ownership`)).statusCode).toBe(404);

    // O dossiê emitido pelo novo dono registra a passagem.
    const dossier = (await buyer.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
    expect(dossier.manifest).toMatchObject({ transfers: 1 });
  });

  it('sem manter acesso, o vendedor sai; uma nova transferência substitui a anterior', async () => {
    const { owner, propertyId } = await setup();
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'a@exemplo.com' });
    const firstToken = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'b@exemplo.com' });
    const secondToken = tokenFromEmail(t.mailer.outbox.at(-1)!.text);

    const a = await account('a@exemplo.com');
    expect((await a.post('/api/invites/accept', { token: firstToken, confirmTransfer: true })).statusCode).toBe(400);
    const b = await account('b@exemplo.com');
    expect((await b.post('/api/invites/accept', { token: secondToken, confirmTransfer: true })).statusCode).toBe(200);
    expect((await owner.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
    expect((await b.get(`/api/properties/${propertyId}`)).json().property).toMatchObject({ role: 'owner', memberCount: 1 });
  });

  it('um membro que compra o imóvel vira proprietário sem duplicar o vínculo', async () => {
    const { owner, propertyId } = await setup();
    const { token: memberToken } = await invite(owner, propertyId, 'filho@exemplo.com', 'viewer');
    const filho = await account('filho@exemplo.com');
    await filho.post('/api/invites/accept', { token: memberToken });
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'filho@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    expect((await filho.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    expect((await members(filho, propertyId)).map((m) => m.role)).toEqual(['owner']);
  });

  it('o aceite sela o que o vendedor registrou: o novo dono não altera nem exclui', async () => {
    const { owner, propertyId } = await setup();
    const rec = (
      await owner.post(`/api/properties/${propertyId}/records`, {
        title: 'Troca de piso',
        category: 'structure',
        performedOn: today,
        costCents: 500000,
      })
    ).json().record as ServiceRecord;
    expect(rec.seal).toBeNull();
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    const after = (await buyer.get(`/api/records/${rec.id}`)).json().record as ServiceRecord;
    expect(after.seal).not.toBeNull();
    expect((await buyer.patch(`/api/records/${rec.id}`, { costCents: 1 })).statusCode).toBe(409);
    expect((await buyer.delete(`/api/records/${rec.id}`)).statusCode).toBe(409);
    expect((await buyer.get(`/api/records/${rec.id}`)).json().record.costCents).toBe(500000);
    expect((await buyer.get(`/api/properties/${propertyId}/records/verify`)).json().report.ok).toBe(true);
    const overview = (await buyer.get(`/api/properties/${propertyId}/transfer`)).json() as TransferOverview;
    expect(overview.received!.handover).toMatchObject({ sealedRecords: 1, headHash: after.seal!.hash });
  });

  it('quem vendeu e ficou com acesso vê só o histórico de serviços até a venda', async () => {
    const { owner, propertyId } = await setup();
    const before = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', category: 'structure', performedOn: today })
    ).json().record as ServiceRecord;
    // Avisos antigos do vendedor sobre o imóvel.
    const scanAt = new Date(`${addDays(today, 400)}T15:00:00Z`);
    const ctx = { db: t.db, mailer: t.mailer, config: (await t.appPromise).config };
    await runReminderScan(ctx, scanAt);
    expect((await owner.get('/api/notifications')).json().notifications.length).toBeGreaterThan(0);

    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: true });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    const after = (
      await buyer.post(`/api/properties/${propertyId}/records`, { title: 'Reforma da cozinha', category: 'structure', performedOn: today })
    ).json().record as ServiceRecord;

    // Resumo: a data da venda, sem plano, passaporte nem pessoas.
    const summary = (await owner.get(`/api/properties/${propertyId}`)).json().property;
    expect(summary.historyUntil).toBeTruthy();
    expect(summary).toMatchObject({ role: 'viewer', memberCount: 0, stats: { total: 0, records: 0 } });
    const list = (await owner.get('/api/properties')).json().properties;
    expect(list[0].historyUntil).toBe(summary.historyUntil);
    expect((await buyer.get(`/api/properties/${propertyId}`)).json().property.historyUntil).toBeNull();

    // Histórico: só o que foi registrado até a venda.
    const mine = (await owner.get(`/api/properties/${propertyId}/records`)).json().records as ServiceRecord[];
    expect(mine.map((r) => r.id)).toEqual([before.id]);
    expect((await owner.get(`/api/records/${before.id}`)).statusCode).toBe(200);
    expect((await owner.get(`/api/records/${after.id}`)).statusCode).toBe(404);
    expect((await owner.get(`/api/properties/${propertyId}/ownership`)).statusCode).toBe(200);

    // Nada do estado atual do imóvel.
    for (const path of ['finance', 'tasks', 'documents', 'equipment', 'issues', 'providers', 'records/verify', 'members']) {
      expect((await owner.get(`/api/properties/${propertyId}/${path}`)).statusCode, path).toBe(403);
    }
    // Avisos, agenda e lembretes não contam mais com o imóvel.
    expect((await owner.get('/api/notifications')).json().notifications).toEqual([]);
    await runReminderScan(ctx, new Date(scanAt.getTime() + 40 * 86_400_000));
    expect((await owner.get('/api/notifications')).json().notifications).toEqual([]);
    expect((await owner.get('/api/agenda')).json().items).toEqual([]);
    expect((await buyer.get('/api/notifications')).json().notifications.length).toBeGreaterThan(0);

    // Pode sair quando quiser.
    const me = (await owner.get('/api/auth/me')).json().user;
    expect((await owner.delete(`/api/properties/${propertyId}/members/${me.id}`)).statusCode).toBe(204);
    expect((await owner.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
  });

  it('se o novo dono convidar de novo quem vendeu, a pessoa volta a ver tudo como membro', async () => {
    const { owner, propertyId } = await setup();
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: true });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    await buyer.post('/api/invites/accept', { token, confirmTransfer: true });
    expect((await owner.get(`/api/properties/${propertyId}/tasks`)).statusCode).toBe(403);
    const me = (await owner.get('/api/auth/me')).json().user;
    await buyer.patch(`/api/properties/${propertyId}/members/${me.id}`, { role: 'editor' });
    expect((await owner.get(`/api/properties/${propertyId}/tasks`)).statusCode).toBe(200);
    expect((await owner.get(`/api/properties/${propertyId}`)).json().property.historyUntil).toBeNull();
  });

  it('anular: só o proprietário, e só o que foi registrado no período dele', async () => {
    const { owner, propertyId } = await setup();
    const old = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', category: 'structure', performedOn: today })
    ).json().record as ServiceRecord;
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    await buyer.post('/api/invites/accept', { token, confirmTransfer: true });

    const oldView = (await buyer.get(`/api/records/${old.id}`)).json().record as ServiceRecord;
    expect(oldView.fromPreviousOwner).toBe(true);
    const voidOld = await buyer.post(`/api/records/${old.id}/void`, { reason: 'Não reconheço este serviço' });
    expect(voidOld.statusCode).toBe(409);
    expect(voidOld.json().error.message).toContain('proprietário anterior');

    const mine = (
      await buyer.post(`/api/properties/${propertyId}/records`, { title: 'Troca de torneira', category: 'hydraulic', performedOn: today })
    ).json().record as ServiceRecord;
    expect(mine.fromPreviousOwner).toBe(false);
    await sealPendingRecords(t.db, 0);
    const { token: edToken } = await invite(buyer, propertyId, 'familia@exemplo.com', 'editor');
    const familia = await account('familia@exemplo.com');
    await familia.post('/api/invites/accept', { token: edToken });
    expect((await familia.post(`/api/records/${mine.id}/void`, { reason: 'Registrado no imóvel errado' })).statusCode).toBe(403);
    expect((await buyer.post(`/api/records/${mine.id}/void`, { reason: 'Registrado no imóvel errado' })).statusCode).toBe(200);
  });

  it('o terceiro dono não vê os nomes de quem foi dono antes; cada um vê o próprio', async () => {
    const { owner, propertyId } = await setup();
    const first = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', category: 'structure', performedOn: today })
    ).json().record as ServiceRecord;
    expect(first.createdByName).toBe('Dona Ana');
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'b@exemplo.com', keepAccess: true });
    let token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const b = await account('b@exemplo.com', 'Bruno Segundo');
    await b.post('/api/invites/accept', { token, confirmTransfer: true });
    const second = (
      await b.post(`/api/properties/${propertyId}/records`, { title: 'Telhado', category: 'structure', performedOn: today })
    ).json().record as ServiceRecord;
    // O segundo dono não vê o nome da primeira; ela, que ficou com o histórico, ainda se vê no que registrou.
    expect((await b.get(`/api/records/${first.id}`)).json().record.createdByName).toBeNull();
    expect((await owner.get(`/api/records/${first.id}`)).json().record.createdByName).toBe('Dona Ana');
    await b.post(`/api/properties/${propertyId}/transfer`, { email: 'c@exemplo.com' });
    token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const c = await account('c@exemplo.com', 'Clara Terceira');
    await c.post('/api/invites/accept', { token, confirmTransfer: true });

    const seen = await c.get(`/api/properties/${propertyId}/records`);
    expect(seen.body).not.toMatch(/Dona Ana|Bruno Segundo/);
    const byId = new Map((seen.json().records as ServiceRecord[]).map((r) => [r.id, r]));
    expect(byId.get(first.id)).toMatchObject({ createdByName: null, fromPreviousOwner: true });
    expect(byId.get(second.id)).toMatchObject({ createdByName: null, fromPreviousOwner: true });
  });

  it('o novo dono vê só os próprios dossiês e o que veio anexado à entrega', async () => {
    const { owner, propertyId } = await setup();
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Pintura', category: 'structure', performedOn: today });
    await sealPendingRecords(t.db, 0);
    const kept = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    const sent = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'b@exemplo.com', dossierId: sent.id });
    let token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const b = await account('b@exemplo.com', 'Bruno Segundo');
    expect((await b.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    const listB = (await b.get(`/api/properties/${propertyId}/dossiers`)).json().dossiers as Dossier[];
    expect(listB.map((d) => [d.code, d.fromPreviousOwner])).toEqual([[sent.code, true]]);
    expect((await b.get(`/api/dossiers/${sent.id}/pdf`)).statusCode).toBe(200);
    expect((await b.get(`/api/dossiers/${sent.id}/manifest`)).statusCode).toBe(200);
    // O da entrega é só para consulta: o link segue as regras de quem o emitiu.
    expect((await b.patch(`/api/dossiers/${sent.id}`, { allowFiles: true })).statusCode).toBe(403);
    expect((await b.post(`/api/dossiers/${sent.id}/revoke`)).statusCode).toBe(403);
    // O que não foi entregue não existe para o novo dono.
    for (const res of [
      await b.get(`/api/dossiers/${kept.id}/pdf`),
      await b.get(`/api/dossiers/${kept.id}/manifest`),
      await b.patch(`/api/dossiers/${kept.id}`, { validDays: 30 }),
      await b.post(`/api/dossiers/${kept.id}/revoke`),
    ]) {
      expect(res.statusCode).toBe(404);
    }
    // O link público antigo continua com as próprias regras.
    const anon = await t.client();
    expect(((await anon.get(`/api/public/dossiers/${kept.code}`)).json().dossier as PublicDossier).authenticity.state).toBe('active');

    // O dossiê herdado não pode ir junto numa nova entrega; um emitido pelo novo dono, sim.
    const inherited = await b.post(`/api/properties/${propertyId}/transfer`, { email: 'c@exemplo.com', dossierId: sent.id });
    expect(inherited.statusCode).toBe(400);
    const own = (await b.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    expect(own.fromPreviousOwner).toBe(false);
    expect((await b.get(`/api/properties/${propertyId}/dossiers`)).json().dossiers.map((d: Dossier) => d.code)).toEqual([own.code, sent.code]);
    await b.post(`/api/properties/${propertyId}/transfer`, { email: 'c@exemplo.com', dossierId: own.id });
    token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const c = await account('c@exemplo.com', 'Clara Terceira');
    await c.post('/api/invites/accept', { token, confirmTransfer: true });
    // O terceiro dono vê só o da segunda entrega.
    const listC = (await c.get(`/api/properties/${propertyId}/dossiers`)).json().dossiers as Dossier[];
    expect(listC.map((d) => d.code)).toEqual([own.code]);
    expect((await c.get(`/api/dossiers/${sent.id}/pdf`)).statusCode).toBe(404);
  });

  it('o link de um dossiê emitido antes da transferência não acompanha a posse nova', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const issue = (await owner.post(`${p}/issues`, { title: 'Infiltração', category: 'structure' })).json().issue;
    const doc = (await owner.post(`${p}/documents`, { type: 'insurance', title: 'Seguro do vendedor' })).json().document;
    const old = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    // Registrado pelo vendedor depois da emissão: conta como novo, até a transferência.
    await owner.post(`${p}/records`, { title: 'Revisão do telhado', category: 'structure', performedOn: today });
    await owner.post(`${p}/transfer`, { email: 'comprador@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    await buyer.post('/api/invites/accept', { token, confirmTransfer: true });

    // A posse nova: outro nome, serviço, documento e a solicitação concluída.
    await buyer.patch(p, { name: 'Casa do Carlos, Rua Nova 10' });
    await buyer.post(`${p}/records`, { title: 'Obra do comprador', category: 'structure', performedOn: today });
    await buyer.post(`${p}/documents`, { type: 'other', title: 'Contrato do comprador' });
    await buyer.patch(`/api/documents/${doc.id}`, { title: 'Seguro novo do comprador' });
    await buyer.post(`/api/issues/${issue.id}/cancel`, {});
    await sealPendingRecords(t.db, 0);

    const anon = await t.client();
    const pub = (await anon.get(`/api/public/dossiers/${old.code}`)).json().dossier.details as PublicDossierDetails;
    expect(pub.property.name).toBe('Casa da Praia');
    expect(pub.ownerChangedAt).not.toBeNull();
    expect(pub.newerRecords).toBe(1);
    expect(pub.intact).toBe(true);
    expect(pub.content!.comparedUntil).toBe(pub.ownerChangedAt);
    expect(pub.content!.added).toEqual({ documents: 0, equipment: 0, transfers: 1 });
    expect(pub.content!.requests!.map((r) => r.now)).toEqual(['open']);
    expect(pub.content!.documents.map((d) => [d.title, d.change])).toEqual([['Seguro do vendedor', 'unchanged']]);
    expect(JSON.stringify(pub)).not.toMatch(/Carlos|Rua Nova|comprador/);

    // O dossiê do novo dono, depois da transferência, compara normalmente.
    const fresh = (await buyer.post(`${p}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    await buyer.post(`${p}/documents`, { type: 'other', title: 'Laudo novo' });
    const pubFresh = (await anon.get(`/api/public/dossiers/${fresh.code}`)).json().dossier.details as PublicDossierDetails;
    expect(pubFresh.ownerChangedAt).toBeNull();
    expect(pubFresh.property.name).toBe('Casa do Carlos, Rua Nova 10');
    expect(pubFresh.content!.comparedUntil).toBeNull();
    expect(pubFresh.content!.added.documents).toBe(1);
  });

  it('preparação, recusa, confirmação explícita e o registro do que foi entregue', async () => {
    const { owner, propertyId } = await setup();
    const editor = await account('editor@exemplo.com');
    const { token: memberToken } = await invite(owner, propertyId, 'editor@exemplo.com');
    await editor.post('/api/invites/accept', { token: memberToken });

    // Só o proprietário vê a tela de preparação.
    expect((await editor.get(`/api/properties/${propertyId}/transfer`)).statusCode).toBe(403);
    expect((await (await account('fora@exemplo.com')).get(`/api/properties/${propertyId}/transfer`)).statusCode).toBe(404);
    const prep = (await owner.get(`/api/properties/${propertyId}/transfer`)).json() as TransferOverview;
    expect(prep.attempts).toEqual([]);
    expect(prep.received).toBeNull();
    expect(prep.preparation.latestDossier).toBeNull();
    expect(prep.preparation.members).toEqual([{ name: 'Pessoa', role: 'editor' }]);

    // Dossiê de outro imóvel não pode ser anexado.
    const other = await owner.post('/api/properties', { name: 'Outro', kind: 'house', features: defaultFeatures('house') });
    const foreign = (await owner.post(`/api/properties/${other.json().property.id}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    expect((await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'c@exemplo.com', dossierId: foreign.id })).statusCode).toBe(400);

    // 1ª tentativa: recusada pelo convidado, sem login. O vendedor é avisado.
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'recusa@exemplo.com' });
    const declinedToken = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    t.mailer.outbox.length = 0;
    const anon = await t.client();
    expect((await anon.post('/api/invites/decline', { token: declinedToken })).statusCode).toBe(204);
    expect(t.mailer.outbox.map((m) => m.to)).toEqual(['dona@exemplo.com']);
    expect((await anon.post('/api/invites/decline', { token: declinedToken })).statusCode).toBe(400);
    const recusa = await account('recusa@exemplo.com');
    expect((await recusa.post('/api/invites/accept', { token: declinedToken, confirmTransfer: true })).statusCode).toBe(400);

    // 2ª tentativa: cancelada pelo vendedor.
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'cancela@exemplo.com' });
    const pending = (await owner.get(`/api/properties/${propertyId}/transfer`)).json() as TransferOverview;
    expect(pending.attempts[0]!.status).toBe('pending');
    expect((await owner.delete(`/api/invites/${pending.attempts[0]!.id}`)).statusCode).toBe(204);

    // 3ª tentativa: com o dossiê atual anexado.
    const dossier = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    expect((await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', dossierId: dossier.id })).statusCode).toBe(201);
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const overview = (await owner.get(`/api/properties/${propertyId}/transfer`)).json() as TransferOverview;
    expect(overview.preparation.latestDossier).toMatchObject({ id: dossier.id, upToDate: true });
    expect(overview.attempts.map((a) => [a.email, a.status])).toEqual([
      ['comprador@exemplo.com', 'pending'],
      ['cancela@exemplo.com', 'canceled'],
      ['recusa@exemplo.com', 'declined'],
    ]);
    expect(overview.attempts[0]!.dossier).toEqual({ id: dossier.id, code: dossier.code });

    const buyer = await account('comprador@exemplo.com', 'Carlos Comprador');
    const preview = (await buyer.get(`/api/invites/preview?token=${token}`)).json().invite as InvitePreview;
    expect(preview.handover).toMatchObject({ otherMembers: 1, dossier: { code: dossier.code } });

    // Sem a confirmação explícita, nada acontece e o convite continua válido.
    const noConfirm = await buyer.post('/api/invites/accept', { token });
    expect(noConfirm.statusCode).toBe(400);
    expect((await owner.get(`/api/properties/${propertyId}`)).json().property.role).toBe('owner');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    // O novo dono vê como recebeu; o vendedor e o editor perderam o acesso.
    const received = (await buyer.get(`/api/properties/${propertyId}/transfer`)).json() as TransferOverview;
    expect(received.received!.handover).toMatchObject({
      fromName: 'Dona Ana',
      toName: 'Carlos Comprador',
      keptAccess: false,
      removedMembers: 1,
      dossierCode: dossier.code,
    });
    expect(received.attempts).toEqual([]);
    expect((await owner.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
    expect((await editor.get(`/api/properties/${propertyId}`)).statusCode).toBe(404);
    // O dossiê emitido antes continua válido para verificação.
    expect((await anon.get(`/api/public/dossiers/${dossier.code}`)).statusCode).toBe(200);
  });
});

describe('gastos', () => {
  it('soma por ano, categoria e prestador e separa preventivo de corretivo', async () => {
    const { owner, propertyId } = await setup();
    const task = (await owner.get(`/api/properties/${propertyId}/tasks`)).json().tasks[0];
    await owner.post(`/api/tasks/${task.id}/complete`, { doneOn: '2025-03-10', costCents: 20000 });
    const provider = (await owner.post(`/api/properties/${propertyId}/providers`, { name: 'Elétrica Silva' })).json().provider;
    await owner.post(`/api/properties/${propertyId}/records`, {
      title: 'Troca do disjuntor',
      category: 'electrical',
      performedOn: '2025-07-02',
      providerId: provider.id,
      costCents: 35000,
    });
    await owner.post(`/api/properties/${propertyId}/records`, { title: '=HYPERLINK("x")', category: 'other', performedOn: '2024-01-15', costCents: 5000 });
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Visita sem custo', category: 'other', performedOn: '2025-08-01' });
    const voided = (
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Lançado errado', category: 'other', performedOn: '2025-08-01', costCents: 99999 })
    ).json().record as ServiceRecord;
    await owner.post(`/api/records/${voided.id}/seal`);
    await owner.post(`/api/records/${voided.id}/void`, { reason: 'Valor digitado errado' });

    const all = (await owner.get(`/api/properties/${propertyId}/finance`)).json().finance as FinanceSummary;
    expect(all).toMatchObject({
      year: null,
      years: [2025, 2024],
      totalCents: 60000,
      preventiveCents: 20000,
      correctiveCents: 40000,
      count: 4,
      withoutCost: 1,
    });
    expect(all.byYear).toEqual([
      { year: 2024, totalCents: 5000, preventiveCents: 0, correctiveCents: 5000, count: 1 },
      { year: 2025, totalCents: 55000, preventiveCents: 20000, correctiveCents: 35000, count: 3 },
    ]);
    expect(all.byProvider[0]).toEqual({ providerName: 'Elétrica Silva', totalCents: 35000, count: 1 });
    expect(all.byMonth).toEqual([]);

    const y2025 = (await owner.get(`/api/properties/${propertyId}/finance?year=2025`)).json().finance as FinanceSummary;
    expect(y2025.totalCents).toBe(55000);
    expect(y2025.byMonth).toHaveLength(12);
    expect(y2025.byMonth[6]).toEqual({ month: 7, preventiveCents: 0, correctiveCents: 35000 });
    expect(y2025.byCategory.map((c) => c.category)).toContain('electrical');

    const csv = await owner.get(`/api/properties/${propertyId}/finance/export.csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('zelo-gastos-casa-da-praia.csv');
    const lines = csv.body.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Data;Descrição;Origem;Categoria;Área do serviço;Prestador;Valor (R$);Situação;Tipo;Garantia até;Selo nº');
    expect(lines).toHaveLength(5); // cabeçalho + 4 (o anulado fica de fora)
    expect(csv.body).toContain(
      '02/07/2025;Troca do disjuntor;Serviço (histórico);Manutenção e consertos;Elétrica;Elétrica Silva;350,00;Pago;Corretiva / avulsa',
    );
    // Fórmulas viram texto.
    expect(csv.body).toContain(`"'=HYPERLINK(""x"")"`);
  });

  it('csvCell neutraliza fórmulas e escapa separadores', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('-3800,00')).toBe('-3800,00');
    expect(csvCell('-1+2')).toBe("'-1+2");
    // Número negativo puro não executa nada: fica número. Com qualquer outra coisa depois do sinal, é neutralizado.
    expect(csvCell('-5')).toBe('-5');
    expect(csvCell('-5+cmd')).toBe("'-5+cmd");
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('diz "oi"')).toBe('"diz ""oi"""');
    expect(csvCell(null)).toBe('');
  });
});

describe('dossiê', () => {
  async function sealedHistory() {
    const s = await setup();
    for (const title of ['Limpeza da caixa d’água', 'Revisão elétrica 🔌']) {
      await s.owner.post(`/api/properties/${s.propertyId}/records`, { title, category: 'hydraulic', performedOn: today, costCents: 12345 });
    }
    await sealPendingRecords(t.db, 0);
    return s;
  }

  it('gera o PDF, guarda e a página pública confirma que nada mudou', async () => {
    const { owner, propertyId } = await sealedHistory();
    const res = await owner.post(`/api/properties/${propertyId}/dossiers`, { includeCosts: true });
    expect(res.statusCode).toBe(201);
    const dossier = res.json().dossier;
    expect(dossier).toMatchObject({ recordsCount: 2, includeCosts: true, revokedAt: null });
    expect(dossier.code).toMatch(/^[2-9A-HJKMNP-Z]{12}$/);

    const pdf = await owner.get(`/api/dossiers/${dossier.id}/pdf`);
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    // Baixar de novo devolve o mesmo arquivo.
    expect((await owner.get(`/api/dossiers/${dossier.id}/pdf`)).rawPayload.equals(pdf.rawPayload)).toBe(true);

    // Qualquer pessoa com o código confere, aceitando hífens e minúsculas.
    const anon = await t.client();
    const formatted = dossier.code.toLowerCase().match(/.{4}/g).join('-');
    const pub = await anon.get(`/api/public/dossiers/${formatted}`);
    expect(pub.statusCode).toBe(200);
    expect(pub.json().dossier.authenticity).toMatchObject({ state: 'active', recordsCount: 2 });
    const body = pub.json().dossier.details as PublicDossierDetails;
    expect(body).toMatchObject({ intact: true, recordsCount: 2, newerRecords: 0 });
    expect(body.property.name).toBe('Casa da Praia');
    expect(body.records.map((r) => r.seq)).toEqual([1, 2]);
    // A página pública não mostra valores.
    expect(JSON.stringify(body)).not.toContain('12345');

    // Novos serviços depois da emissão não invalidam o dossiê.
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Novo serviço', category: 'other', performedOn: today });
    await sealPendingRecords(t.db, 0);
    const later = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.details;
    expect(later).toMatchObject({ intact: true, newerRecords: 1 });
    expect(later.records).toHaveLength(2);

    // Mexer num registro selado (direto no banco) é detectado.
    await t.db.update(serviceRecords).set({ costCents: 1 }).where(eq(serviceRecords.sealSeq, 1));
    expect((await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.details.intact).toBe(false);
  });

  it('revogar mostra o aviso na verificação; só o dono gera e baixa', async () => {
    const { owner, propertyId } = await sealedHistory();
    const dossier = (await owner.post(`/api/properties/${propertyId}/dossiers`, {})).json().dossier;
    const stranger = await account('estranho@exemplo.com');
    expect((await stranger.get(`/api/dossiers/${dossier.id}/pdf`)).statusCode).toBe(404);
    expect((await stranger.post(`/api/dossiers/${dossier.id}/revoke`)).statusCode).toBe(404);

    const revoked = (await owner.post(`/api/dossiers/${dossier.id}/revoke`)).json().dossier;
    expect(revoked.revokedAt).not.toBeNull();
    // A resposta traz o mesmo dossiê da lista, com o nome de quem emitiu (regressão: vinha vazio).
    expect(revoked.createdByName).toBe(dossier.createdByName);
    expect(revoked.createdByName).toBeTruthy();
    const pub = (await (await t.client()).get(`/api/public/dossiers/${dossier.code}`)).json().dossier as PublicDossier;
    expect(pub.authenticity).toMatchObject({ state: 'revoked', code: dossier.code, revokedAt: revoked.revokedAt });
    expect(pub.details).toBeNull();
    expect(JSON.stringify(pub)).not.toContain('Casa');

    expect((await stranger.get('/api/public/dossiers/AAAA-BBBB-CCCC')).statusCode).toBe(404);
    expect((await stranger.get('/api/public/dossiers/nada')).statusCode).toBe(404);
    const list = (await owner.get(`/api/properties/${propertyId}/dossiers`)).json().dossiers;
    expect(list).toHaveLength(1);
  });

  it('guarda a fotografia do conteúdo com o SHA-256 de cada arquivo', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const doc = (await owner.post(`${p}/documents`, { type: 'owner_manual', title: 'Manual do proprietário', issuedOn: '2020-03-01' }))
      .json().document;
    expect((await owner.upload(`${p}/attachments?documentId=${doc.id}`, PDF, 'manual.pdf')).statusCode).toBe(201);
    const old = (await owner.post(`${p}/documents`, { type: 'other', title: 'Laudo antigo' })).json().document;
    await owner.post(`/api/documents/${old.id}/archive`);
    const eq1 = (await owner.post(`${p}/equipment`, { name: 'Aquecedor', category: 'hydraulic', brand: 'Rinnai' })).json()
      .equipment;
    expect((await owner.upload(`${p}/attachments?equipmentId=${eq1.id}`, PDF, 'nota-aquecedor.pdf')).statusCode).toBe(201);
    const rec = (await owner.post(`${p}/records`, { title: 'Troca do sifão', category: 'hydraulic', performedOn: today })).json()
      .record as ServiceRecord;
    expect((await owner.upload(`${p}/attachments?recordId=${rec.id}`, PNG, 'sifao.png')).statusCode).toBe(201);
    await sealPendingRecords(t.db, 0);

    const res = await owner.post(`${p}/dossiers`, {});
    expect(res.statusCode).toBe(201);
    const dossier = res.json().dossier;
    expect(dossier.manifest).toMatchObject({ documents: 1, equipment: 1, files: 3, transfers: 0 });

    const got = await owner.get(`/api/dossiers/${dossier.id}/manifest`);
    expect(got.statusCode).toBe(200);
    const { manifest, hash, intact } = got.json() as { manifest: DossierManifest; hash: string; intact: boolean };
    expect(intact).toBe(true);
    expect(hash).toBe(dossier.manifest.hash);
    // Qualquer pessoa com o manifesto recalcula a mesma impressão digital.
    expect(sha256(canonicalJson(manifest))).toBe(hash);
    expect(manifest).toMatchObject({
      version: 4,
      issuedAt: dossier.createdAt,
      records: { count: 1, headHash: dossier.headHash },
      ownership: [{ kind: 'registered' }],
    });
    // O documento arquivado fica de fora; o arquivo vem com a impressão digital dos bytes.
    expect(manifest.documents).toEqual([
      {
        id: doc.id,
        type: 'owner_manual',
        title: 'Manual do proprietário',
        issuedOn: '2020-03-01',
        expiresOn: null,
        files: [expect.objectContaining({ name: 'manual.pdf', mimeType: 'application/pdf', sha256: sha256(PDF) })],
      },
    ]);
    expect(manifest.equipment[0]).toMatchObject({ id: eq1.id, name: 'Aquecedor', brand: 'Rinnai', retiredOn: null });
    expect(manifest.equipment[0]!.files[0]).toMatchObject({ name: 'nota-aquecedor.pdf', sha256: sha256(PDF) });
    expect(manifest.photos).toEqual([expect.objectContaining({ recordId: rec.id, mimeType: 'image/png', sha256: sha256(PNG) })]);

    // Sem fotos, a lista de fotos do manifesto fica vazia.
    const noPhotos = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier;
    expect(noPhotos.manifest).toMatchObject({ files: 2 });

    // Mexer no manifesto guardado (direto no banco) é detectado.
    await t.db
      .update(dossiers)
      .set({ manifest: { ...manifest, documents: [{ ...manifest.documents[0]!, title: 'Outro' }] } })
      .where(eq(dossiers.id, dossier.id));
    expect((await owner.get(`/api/dossiers/${dossier.id}/manifest`)).json().intact).toBe(false);

    // Dossiês anteriores à fotografia continuam funcionando, sem resumo.
    await t.db.update(dossiers).set({ manifest: null, manifestHash: null }).where(eq(dossiers.id, noPhotos.id));
    const list = (await owner.get(`${p}/dossiers`)).json().dossiers;
    expect(list.find((d: { id: string }) => d.id === noPhotos.id).manifest).toBeNull();
    expect((await owner.get(`/api/dossiers/${noPhotos.id}/manifest`)).statusCode).toBe(404);

    // Só o dono vê a fotografia.
    const { token } = await invite(owner, propertyId, 'editor@exemplo.com', 'editor');
    const editor = await account('editor@exemplo.com');
    await editor.post('/api/invites/accept', { token });
    expect((await editor.get(`/api/dossiers/${dossier.id}/manifest`)).statusCode).toBe(403);
    const stranger = await account('estranho@exemplo.com');
    expect((await stranger.get(`/api/dossiers/${dossier.id}/manifest`)).statusCode).toBe(404);
  });

  it('foto que o PDF não mostra (WebP) fica de fora com aviso, e a contagem diz quantas entraram', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const rec = (await owner.post(`${p}/records`, { title: 'Troca do piso', category: 'finishes', performedOn: today })).json().record;
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(8)]);
    expect((await owner.upload(`${p}/attachments?recordId=${rec.id}`, PNG, 'antes.png')).statusCode).toBe(201);
    expect((await owner.upload(`${p}/attachments?recordId=${rec.id}`, webp, 'depois.webp')).statusCode).toBe(201);
    await sealPendingRecords(t.db, 0);
    const dossier = (await owner.post(`${p}/dossiers`, { includePhotos: true })).json().dossier;
    const text = pdfPlainText((await owner.get(`/api/dossiers/${dossier.id}/pdf`)).rawPayload).replace(/\s+/g, ' ');
    expect(text).toContain('Inclui 1 foto dos serviços.');
    expect(text).toContain('1 foto não entrou neste PDF: 1 em formato que o PDF não mostra (como WebP). Ela continua no Zelo, nos serviços do Histórico.');
  });

  it('o PDF traz proprietários, documentos, reformas e equipamentos fora de uso; a identificação só se pedida', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    await owner.patch(p, {
      street: 'Rua das Hortênsias',
      streetNumber: '45',
      neighborhood: 'Capivari',
      postalCode: '12460000',
      registryNumber: '78.910',
      privateAreaM2: 180.5,
      bedrooms: 3,
    });
    const doc = (await owner.post(`${p}/documents`, { type: 'occupancy', title: 'Habite-se da prefeitura', expiresOn: '2020-01-01' }))
      .json().document;
    await owner.upload(`${p}/attachments?documentId=${doc.id}`, PDF, 'habite-se.pdf');
    const old = (await owner.post(`${p}/equipment`, { name: 'Boiler antigo', category: 'hydraulic' })).json().equipment;
    const neu = (await owner.post(`${p}/equipment`, { name: 'Aquecedor a gás', category: 'gas' })).json().equipment;
    expect(
      (await owner.post(`/api/equipment/${old.id}/retire`, { retiredOn: today, reason: 'replaced', replacedById: neu.id })).statusCode,
    ).toBe(200);
    await owner.post(`${p}/records`, {
      title: 'Troca do boiler pelo aquecedor',
      category: 'gas',
      kind: 'replacement',
      equipmentId: neu.id,
      performedOn: today,
      providerName: 'Gás & Cia',
    });
    await owner.post(`${p}/records`, { title: 'Reforma da cozinha', category: 'finishes', kind: 'renovation', performedOn: '2025-05-10' });
    await owner.post(`${p}/records`, { title: 'Limpeza de calhas', category: 'structure', kind: 'maintenance', performedOn: today });
    await sealPendingRecords(t.db, 0);

    // Sem a identificação: aparecem as seções novas, mas não o endereço nem a matrícula.
    const plain = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier;
    expect(plain.includeIdentity).toBe(false);
    const text = pdfPlainText((await owner.get(`/api/dossiers/${plain.id}/pdf`)).rawPayload);
    for (const expected of [
      'O imóvel e seus proprietários',
      'Cadastro no Zelo',
      'Documentação',
      'Habite-se da prefeitura',
      '(vencido)',
      `sha ${sha256(PDF).slice(0, 16)}`,
      'Reformas, instalações e trocas',
      'Troca do boiler pelo aquecedor',
      'Reforma da cozinha',
      'Fora de uso desde',
      'substituído por Aquecedor a gás',
      plain.manifest.hash,
      'não foram incluídos nesta emissão',
    ]) {
      expect(text, expected).toContain(expected);
    }
    // A manutenção de rotina fica só no histórico, não na lista de reformas.
    const reformas = text.slice(text.indexOf('Reformas, instalações e trocas'), text.indexOf('Todos os serviços selados'));
    expect(reformas).toContain('Reforma da cozinha');
    expect(reformas).not.toContain('Limpeza de calhas');
    expect(text).not.toContain('Hortênsias');
    expect(text).not.toContain('78.910');
    const manifest = (await owner.get(`/api/dossiers/${plain.id}/manifest`)).json().manifest as DossierManifest;
    expect(manifest.identity).toBeUndefined();

    // Com a identificação, o endereço e a matrícula entram no PDF e na fotografia.
    const full = (await owner.post(`${p}/dossiers`, { includePhotos: false, includeIdentity: true })).json().dossier;
    expect(full.includeIdentity).toBe(true);
    const fullText = pdfPlainText((await owner.get(`/api/dossiers/${full.id}/pdf`)).rawPayload);
    expect(fullText).toContain('Rua das Hortênsias, 45 · Capivari');
    expect(fullText).toContain('CEP 12460-000');
    expect(fullText).toContain('78.910');
    expect(fullText).toContain('180,5 m²');
    expect(fullText).toContain('3 quartos');
    const fullManifest = (await owner.get(`/api/dossiers/${full.id}/manifest`)).json();
    expect(fullManifest.intact).toBe(true);
    expect(fullManifest.manifest.identity).toMatchObject({ registryNumber: '78.910', postalCode: '12460-000' });
  });

  it('versão 4: ambientes, reformas, seguro vigente e vistorias entram sem valores; a versão 3 continua conferindo', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const room = async (name: string, kind: string) => (await owner.post(`${p}/rooms`, { name, kind })).json().room.id as string;
    const kitchen = await room('Cozinha', 'kitchen');
    await room('Banheiro social', 'bathroom');
    const renovation = async (body: Record<string, unknown>) => {
      const res = await owner.post(`${p}/renovations`, { budgetCents: 4_200_000, ...body });
      expect(res.statusCode, res.body).toBe(201);
      return res.json().renovation as { id: string };
    };
    const wiring = await renovation({
      title: 'Elétrica nova',
      category: 'electrical',
      status: 'in_progress',
      roomIds: [kitchen],
      technicalName: 'Eng. Marta Silva',
      technicalRegistry: 'CREA-SP 123456',
      artNumber: '2802723',
      condoApproval: 'approved',
    });
    await owner.post(`/api/renovations/${wiring.id}/payments`, { title: 'Entrada', amountCents: 150_000, dueOn: today, paidOn: today });
    const pipes = await renovation({ title: 'Troca dos canos', category: 'hydraulic', status: 'in_progress' });
    await renovation({ title: 'Pintura futura', category: 'finishes' });
    const policy = (
      await owner.post(`${p}/policies`, {
        insurer: 'Porto Seguro',
        policyNumber: '999.888',
        startsOn: addMonths(today, -2),
        endsOn: addMonths(today, 10),
        premiumCents: 98_700,
        coverages: [{ name: 'Danos por água', limitCents: 2_000_000 }],
      })
    ).json().policy;
    await owner.post(`${p}/policies`, { insurer: 'Seguro velho', startsOn: addMonths(today, -24), endsOn: addMonths(today, -12) });
    let v = (await owner.post(`${p}/inspections`, { kind: 'routine', performedOn: today, inspectorName: 'Dona Ana' })).json().inspection;
    for (const [i, item] of (v.items as { id: string }[]).entries()) {
      await owner.patch(`/api/inspection-items/${item.id}`, { condition: i === 0 ? 'damaged' : 'good' });
    }
    v = (await owner.post(`/api/inspections/${v.id}/finalize`)).json().inspection;
    expect(v.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    await owner.post(`${p}/confirm-data`);

    const dossier = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    const { manifest, intact } = (await owner.get(`/api/dossiers/${dossier.id}/manifest`)).json() as {
      manifest: DossierManifest;
      intact: boolean;
    };
    expect(intact).toBe(true);
    expect(manifest.rooms!.map((r) => r.name)).toEqual(['Cozinha', 'Banheiro social']);
    // A planejada fica de fora; nenhuma traz orçamento ou pagamento.
    expect(manifest.renovations!.map((r) => [r.title, r.status, r.rooms, r.technical?.artNumber ?? null])).toEqual([
      ['Elétrica nova', 'in_progress', ['Cozinha'], '2802723'],
      ['Troca dos canos', 'in_progress', [], null],
    ]);
    // Só a apólice vigente, sem número, prêmio nem limites.
    expect(manifest.insurance).toEqual([
      { id: policy.id, kind: 'home', insurer: 'Porto Seguro', startsOn: addMonths(today, -2), endsOn: addMonths(today, 10), coverages: ['Danos por água'] },
    ]);
    expect(manifest.inspections).toEqual([
      expect.objectContaining({ kind: 'routine', fingerprint: v.fingerprint, inspectorName: null, problems: 1 }),
    ]);
    expect(manifest.dataConfirmedAt).toEqual(expect.any(String));
    const raw = JSON.stringify(manifest);
    for (const secret of ['999.888', '98700', '4200000', '150000', 'Dona Ana']) expect(raw).not.toContain(secret);

    // O PDF mostra as seções novas; sem valores liberados, nada de dinheiro da reforma.
    const text = pdfPlainText((await owner.get(`/api/dossiers/${dossier.id}/pdf`)).rawPayload);
    for (const expected of [
      'Passaporte do imóvel',
      'Ambientes',
      'Banheiro social',
      'Elétrica nova',
      'ART/RRT 2802723',
      'Seguro e vistorias',
      'Porto Seguro',
      'Danos por água',
      `sha ${v.fingerprint.slice(0, 16)}`,
      'O proprietário conferiu estes dados em',
      'Reformas técnicas com ART ou RRT',
    ]) {
      expect(text, expected).toContain(expected);
    }
    expect(text).not.toContain('Pintura futura');
    expect(text).not.toContain('orçamento R$');
    const withCosts = (await owner.post(`${p}/dossiers`, { includePhotos: false, includeCosts: true })).json().dossier as Dossier;
    const costText = pdfPlainText((await owner.get(`/api/dossiers/${withCosts.id}/pdf`)).rawPayload);
    // A célula quebra a linha no meio do valor: compara sem as quebras.
    const flat = (x: string) => x.replace(/\s+/g, ' ');
    expect(flat(costText)).toContain(flat(`orçamento ${formatMoney(4_200_000)} · pago ${formatMoney(150_000)}`));

    // A página pública acompanha: a reforma concluída e a apólice mudada aparecem.
    await owner.post(`/api/renovations/${pipes.id}/complete`, { finishedOn: today });
    await owner.patch(`/api/policies/${policy.id}`, { endsOn: addMonths(today, 11) });
    const anon = await t.client();
    const content = async (code: string) =>
      ((await anon.get(`/api/public/dossiers/${code}`)).json().dossier.details as PublicDossierDetails).content!;
    const c = await content(dossier.code);
    expect(c.rooms!.map((r) => r.name)).toEqual(['Cozinha', 'Banheiro social']);
    expect(c.renovations!.map((r) => [r.title, r.status, r.now])).toEqual([
      ['Elétrica nova', 'in_progress', 'in_progress'],
      ['Troca dos canos', 'in_progress', 'done'],
    ]);
    expect(c.insurance!.map((x) => [x.insurer, x.change, x.changedFields])).toEqual([['Porto Seguro', 'changed', ['Fim da vigência']]]);
    expect(c.inspections!.map((x) => x.change)).toEqual(['unchanged']);
    expect(c.dataConfirmedAt).toEqual(manifest.dataConfirmedAt);

    // Um dossiê da versão 3 (sem as partes novas) confere igual e a página mostra só o que ele tinha.
    const { rooms: _r, renovations: _rv, insurance: _i, inspections: _in, dataConfirmedAt: _d, ...rest } = manifest;
    const v3 = { ...rest, version: 3 };
    const v3Hash = sha256(canonicalJson(v3));
    await t.db.update(dossiers).set({ manifest: v3, manifestHash: v3Hash }).where(eq(dossiers.id, withCosts.id));
    await t.db.update(dossierReceipts).set({ manifestHash: v3Hash }).where(eq(dossierReceipts.code, withCosts.code));
    expect((await owner.get(`/api/dossiers/${withCosts.id}/manifest`)).json().intact).toBe(true);
    const old = await content(withCosts.code);
    expect(old).toMatchObject({ intact: true, rooms: null, renovations: null, insurance: null, inspections: null, dataConfirmedAt: null });
  });

  it('solicitações e plano: concluída ligada ao selo, em andamento à parte, cancelada fora e sem valores na página', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const provider = (await owner.post(`${p}/providers`, { name: 'João Encanador' })).json().provider;
    const newIssue = async (title: string) =>
      (await owner.post(`${p}/issues`, { title, category: 'hydraulic' })).json().issue as { id: string };

    // Concluída com orçamento aprovado de R$ 200 e gasto efetivo de R$ 180.
    const done = await newIssue('Vazamento na pia');
    const quoted = (await owner.post(`/api/issues/${done.id}/quotes`, { providerId: provider.id, amountCents: 20000 })).json().issue;
    await owner.post(`/api/issues/${done.id}/quotes/${quoted.quoteList[0].id}/approve`);
    expect((await owner.post(`/api/issues/${done.id}/resolve`, { performedOn: today, costCents: 18000 })).statusCode).toBe(201);
    await sealPendingRecords(t.db, 0);
    // Em andamento e cancelada.
    const open = await newIssue('Portão travando');
    await owner.patch(`/api/issues/${open.id}`, { scheduledOn: addDays(today, 5) });
    const canceled = await newIssue('Pintura da fachada');
    await owner.post(`/api/issues/${canceled.id}/cancel`, { reason: 'Desistimos' });

    const withCosts = (await owner.post(`${p}/dossiers`, { includePhotos: false, includeCosts: true })).json().dossier;
    const text = pdfPlainText((await owner.get(`/api/dossiers/${withCosts.id}/pdf`)).rawPayload);
    const requests = text.slice(text.indexOf('SEÇÃO 04'), text.indexOf('SEÇÃO 05'));
    expect(requests).toContain('Vazamento na pia');
    expect(requests).toContain('Selo #1');
    expect(requests).toContain(formatMoney(20000));
    expect(requests).toContain('Orçamento aprovado é o valor combinado');
    expect(requests).toContain('Portão travando');
    expect(text).not.toContain('Pintura da fachada');
    // O total de gastos soma o serviço (R$ 180), nunca o orçamento.
    expect(text).toContain(`Total registrado em serviços: ${formatMoney(18000)}`);
    for (const expected of ['Conteúdo deste dossiê', 'Estado documental', 'Plano de manutenção', 'Manutenções realizadas', 'PREVISTA']) {
      expect(text, expected).toContain(expected);
    }

    // Sem valores e sem as em andamento.
    const plain = (await owner.post(`${p}/dossiers`, { includePhotos: false, includeOpenRequests: false })).json().dossier;
    const plainText = pdfPlainText((await owner.get(`/api/dossiers/${plain.id}/pdf`)).rawPayload);
    expect(plainText).toContain('Vazamento na pia');
    expect(plainText).not.toContain('Portão travando');
    expect(plainText).not.toContain(formatMoney(20000));
    expect(plainText).toContain('não foram incluídas nesta emissão');

    // A página pública mostra as solicitações e o plano da emissão, sem valores nem prestador do orçamento.
    const anon = await t.client();
    await owner.post(`/api/issues/${open.id}/cancel`, { reason: 'Resolvido pelo síndico' });
    const pub = (await anon.get(`/api/public/dossiers/${withCosts.code}`)).json().dossier.details;
    expect(pub.content.intact).toBe(true);
    expect(pub.content.openRequestsIncluded).toBe(true);
    expect(pub.content.requests).toEqual([
      expect.objectContaining({ title: 'Vazamento na pia', status: 'done', recordSeq: 1, now: 'done' }),
      expect.objectContaining({ title: 'Portão travando', status: 'open', scheduledOn: addDays(today, 5), now: 'canceled' }),
    ]);
    expect(pub.content.plan.length).toBeGreaterThan(0);
    expect(pub.content.profile).toMatchObject({ kind: 'house' });
    const json = JSON.stringify(pub);
    // O prestador do serviço já aparece na lista de serviços selados; o que não pode sair são valores e canceladas.
    for (const secret of ['20000', '18000', 'amountCents', 'Desistimos', 'Pintura da fachada']) {
      expect(json, secret).not.toContain(secret);
    }
  });

  it('o link vence, pode ser prorrogado e conta as visitas de quem não tem acesso', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const before = Date.now();
    const dossier = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    const days = (new Date(dossier.expiresAt!).getTime() - before) / 86_400_000;
    expect(days).toBeGreaterThan(89.99);
    expect(days).toBeLessThan(90.01);
    expect(dossier).toMatchObject({ allowFiles: false, views: { count: 0, lastAt: null }, fileDownloads: 0 });
    const longest = (await owner.post(`${p}/dossiers`, { includePhotos: false, validDays: null })).json().dossier as Dossier;
    expect(longest.expiresAt).toBe(dossierValidityLimit(new Date(longest.createdAt)).toISOString());
    expect((await owner.post(`${p}/dossiers`, { validDays: 7 })).statusCode).toBe(400);
    const text = pdfPlainText((await owner.get(`/api/dossiers/${dossier.id}/pdf`)).rawPayload);
    expect(text).toContain('Verificação disponível até');

    // Duas visitas de fora contam; o dono conferindo o próprio link, não.
    const anon = await t.client();
    const pub = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier as PublicDossier;
    expect(pub.authenticity).toMatchObject({ state: 'active', expiresAt: dossier.expiresAt });
    expect(pub.details).toMatchObject({ expiresAt: dossier.expiresAt, files: [] });
    await anon.get(`/api/public/dossiers/${dossier.code}`);
    await owner.get(`/api/public/dossiers/${dossier.code}`);
    const listed = () =>
      owner.get(`${p}/dossiers`).then((r) => (r.json().dossiers as Dossier[]).find((d) => d.id === dossier.id)!);
    const seen = await listed();
    expect(seen.views.count).toBe(2);
    expect(seen.views.lastAt).not.toBeNull();

    // Vencido: a página só diz que venceu, sem mostrar o imóvel, e não conta visita.
    await t.db.update(dossiers).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(dossiers.id, dossier.id));
    const expired = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier as PublicDossier;
    expect(expired.authenticity).toMatchObject({ state: 'expired', code: dossier.code });
    expect(expired.details).toBeNull();
    expect((await listed()).views.count).toBe(2);

    // Prorrogar conta o prazo a partir de agora.
    const renewed = await owner.patch(`/api/dossiers/${dossier.id}`, { validDays: 30 });
    expect(renewed.statusCode).toBe(200);
    const left = (new Date(renewed.json().dossier.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(left).toBeGreaterThan(29.99);
    expect((await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.authenticity.state).toBe('active');
    // "Sem prazo" agora é o máximo: 5 anos contados da emissão, não de hoje.
    expect((await owner.patch(`/api/dossiers/${dossier.id}`, { validDays: null })).json().dossier.expiresAt).toBe(
      dossierValidityLimit(new Date(dossier.createdAt)).toISOString(),
    );
    expect((await owner.patch(`/api/dossiers/${dossier.id}`, {})).statusCode).toBe(400);

    // Só o dono altera; revogado não volta.
    const { token } = await invite(owner, propertyId, 'editor@exemplo.com', 'editor');
    const editor = await account('editor@exemplo.com');
    await editor.post('/api/invites/accept', { token });
    expect((await editor.patch(`/api/dossiers/${dossier.id}`, { allowFiles: true })).statusCode).toBe(403);
    const stranger = await account('estranho@exemplo.com');
    expect((await stranger.patch(`/api/dossiers/${dossier.id}`, { allowFiles: true })).statusCode).toBe(404);
    await owner.post(`/api/dossiers/${dossier.id}/revoke`);
    expect((await owner.patch(`/api/dossiers/${dossier.id}`, { validDays: 30 })).statusCode).toBe(409);
  });

  it('os arquivos só abrem se o dono liberar e se continuam iguais aos da emissão', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const doc = (await owner.post(`${p}/documents`, { type: 'deed', title: 'Escritura' })).json().document;
    const docFile = (await owner.upload(`${p}/attachments?documentId=${doc.id}`, PDF, 'escritura.pdf')).json().attachment;
    const eqp = (await owner.post(`${p}/equipment`, { name: 'Bomba da piscina', category: 'leisure' })).json().equipment;
    const eqFile = (await owner.upload(`${p}/attachments?equipmentId=${eqp.id}`, PDF, 'manual-bomba.pdf')).json().attachment;
    const rec = (await owner.post(`${p}/records`, { title: 'Troca do filtro', category: 'leisure', performedOn: today })).json()
      .record as ServiceRecord;
    const photo = (await owner.upload(`${p}/attachments?recordId=${rec.id}`, PNG, 'filtro.png')).json().attachment;
    await sealPendingRecords(t.db, 0);

    const anon = await t.client();
    const dossier = (await owner.post(`${p}/dossiers`, {})).json().dossier as Dossier;
    const fileUrl = (id: string) => `/api/public/dossiers/${dossier.code}/files/${id}`;
    expect((await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.details.files).toEqual([]);
    expect((await anon.get(fileUrl(docFile.id))).statusCode).toBe(404);

    expect((await owner.patch(`/api/dossiers/${dossier.id}`, { allowFiles: true })).json().dossier.allowFiles).toBe(true);
    const files = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.details.files;
    expect(files).toEqual([
      expect.objectContaining({ id: docFile.id, group: 'document', context: 'Escritura', name: 'escritura.pdf', available: true }),
      expect.objectContaining({ id: eqFile.id, group: 'equipment', context: 'Bomba da piscina', available: true }),
      expect.objectContaining({ id: photo.id, group: 'photo', context: 'Troca do filtro', sha256: sha256(PNG), available: true }),
    ]);

    const got = await anon.get(fileUrl(docFile.id));
    expect(got.statusCode).toBe(200);
    expect(got.headers['content-type']).toBe('application/pdf');
    expect(got.headers['cache-control']).toBe('no-store');
    expect(got.rawPayload.equals(Buffer.from(PDF))).toBe(true);
    expect((await anon.get(`${fileUrl(docFile.id)}?download=1`)).headers['content-disposition']).toMatch(/^attachment;/);
    // O dono baixando não conta.
    await owner.get(fileUrl(docFile.id));
    const list = (await owner.get(`${p}/dossiers`)).json().dossiers as Dossier[];
    expect(list[0]!.fileDownloads).toBe(2);

    // Arquivo enviado depois da emissão não faz parte do dossiê.
    const later = (await owner.upload(`${p}/attachments?documentId=${doc.id}`, PDF, 'segunda-via.pdf')).json().attachment;
    expect((await anon.get(fileUrl(later.id))).statusCode).toBe(404);
    // Arquivo apagado ou alterado depois: aparece como indisponível e não é servido.
    expect((await owner.delete(`/api/attachments/${docFile.id}`)).statusCode).toBe(204);
    await t.db.update(attachments).set({ sha256: 'x'.repeat(64) }).where(eq(attachments.id, eqFile.id));
    const after = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier.details.files;
    expect(after.map((f: { available: boolean }) => f.available)).toEqual([false, false, true]);
    expect((await anon.get(fileUrl(docFile.id))).statusCode).toBe(404);
    expect((await anon.get(fileUrl(eqFile.id))).statusCode).toBe(404);
    expect((await anon.get(fileUrl(photo.id))).statusCode).toBe(200);
    expect((await anon.get(fileUrl('00000000-0000-4000-8000-000000000000'))).statusCode).toBe(404);

    // Fechar o acesso ou revogar corta na hora.
    await owner.patch(`/api/dossiers/${dossier.id}`, { allowFiles: false });
    expect((await anon.get(fileUrl(photo.id))).statusCode).toBe(404);
    await owner.patch(`/api/dossiers/${dossier.id}`, { allowFiles: true });
    await owner.post(`/api/dossiers/${dossier.id}/revoke`);
    expect((await anon.get(fileUrl(photo.id))).statusCode).toBe(404);
  });

  it('a página pública mostra a fotografia e aponta o que mudou desde a emissão', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    await owner.patch(p, { registryNumber: '11.111', street: 'Rua A' });
    const insurance = (await owner.post(`${p}/documents`, { type: 'insurance', title: 'Seguro residencial', expiresOn: '2099-01-01' }))
      .json().document;
    const insuranceFile = (await owner.upload(`${p}/attachments?documentId=${insurance.id}`, PDF, 'apolice.pdf')).json().attachment;
    const plan = (await owner.post(`${p}/documents`, { type: 'floor_plan', title: 'Planta aprovada' })).json().document;
    const heater = (await owner.post(`${p}/equipment`, { name: 'Aquecedor', category: 'gas', brand: 'Rinnai' })).json().equipment;
    const pump = (await owner.post(`${p}/equipment`, { name: 'Bomba', category: 'hydraulic', brand: 'Dancor' })).json().equipment;
    const fan = (await owner.post(`${p}/equipment`, { name: 'Ventilador', category: 'climate' })).json().equipment;

    const full = (await owner.post(`${p}/dossiers`, { includePhotos: false, includeIdentity: true })).json().dossier as Dossier;
    const plain = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    const anon = await t.client();
    const content = async (code: string) =>
      ((await anon.get(`/api/public/dossiers/${code}`)).json().dossier.details as PublicDossierDetails).content!;

    const fresh = await content(full.code);
    expect(fresh).toMatchObject({
      intact: true,
      hash: full.manifest!.hash,
      identity: { registryNumber: '11.111', street: 'Rua A' },
      identityChanged: [],
      ownership: [{ kind: 'registered' }],
      added: { documents: 0, equipment: 0, transfers: 0 },
    });
    expect(fresh.documents.map((d) => [d.title, d.change, d.validity, d.files])).toEqual([
      ['Planta aprovada', 'unchanged', 'none', 0],
      ['Seguro residencial', 'unchanged', 'valid', 1],
    ]);
    expect(fresh.equipment.map((e) => [e.name, e.change])).toEqual([
      ['Aquecedor', 'unchanged'],
      ['Bomba', 'unchanged'],
      ['Ventilador', 'unchanged'],
    ]);
    // Sem a identificação no dossiê, a página não a mostra.
    expect((await content(plain.code)).identity).toBeNull();

    // A vida do imóvel segue: renovações, trocas, arquivamentos, novidades e uma venda.
    await owner.patch(`/api/documents/${insurance.id}`, { expiresOn: '2100-01-01' });
    await owner.delete(`/api/attachments/${insuranceFile.id}`);
    await owner.post(`/api/documents/${plan.id}/archive`);
    await owner.post(`${p}/documents`, { type: 'other', title: 'Laudo novo' });
    await owner.post(`/api/equipment/${heater.id}/retire`, { retiredOn: today, reason: 'broken' });
    await owner.patch(`/api/equipment/${pump.id}`, { brand: 'Schneider' });
    expect((await owner.delete(`/api/equipment/${fan.id}`)).statusCode).toBe(204);
    await owner.post(`${p}/equipment`, { name: 'Aquecedor novo', category: 'gas' });
    await owner.patch(p, { registryNumber: '22.222' });
    await owner.post(`${p}/transfer`, { email: 'comprador@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('comprador@exemplo.com');
    await buyer.post('/api/invites/accept', { token, confirmTransfer: true });

    const later = await content(full.code);
    expect(later.intact).toBe(true);
    expect(later.documents.map((d) => [d.title, d.change, d.changedFields, d.filesChanged])).toEqual([
      ['Planta aprovada', 'archived', [], 0],
      ['Seguro residencial', 'changed', ['Validade'], 1],
    ]);
    // Mostra o que estava na emissão, não o valor novo.
    expect(later.documents[1]!.expiresOn).toBe('2099-01-01');
    expect(later.equipment.map((e) => [e.name, e.change, e.changedFields])).toEqual([
      ['Aquecedor', 'retired', []],
      ['Bomba', 'changed', ['Marca']],
      ['Ventilador', 'removed', []],
    ]);
    expect(later.equipment[1]!.brand).toBe('Dancor');
    expect(later.added).toEqual({ documents: 1, equipment: 1, transfers: 1 });
    expect(later.identityChanged).toEqual(['Matrícula']);
    expect(JSON.stringify(later)).not.toContain('22.222');
    // No dossiê sem identificação, a mudança da matrícula não é revelada.
    expect((await content(plain.code)).identityChanged).toEqual([]);

    // Mexer na fotografia guardada (direto no banco) é detectado.
    const row = (await t.db.select().from(dossiers).where(eq(dossiers.id, full.id)))[0]!;
    await t.db
      .update(dossiers)
      .set({ manifest: { ...row.manifest!, ownership: [] } })
      .where(eq(dossiers.id, full.id));
    expect((await content(full.code)).intact).toBe(false);

    // Dossiês anteriores à fotografia não têm conteúdo para comparar.
    await t.db.update(dossiers).set({ manifest: null, manifestHash: null }).where(eq(dossiers.id, plain.id));
    expect((await anon.get(`/api/public/dossiers/${plain.code}`)).json().dossier.details.content).toBeNull();
  });

  it('o registro de autenticidade guarda o SHA-256 do PDF e responde mesmo sem o imóvel', async () => {
    const { owner, propertyId } = await sealedHistory();
    const dossier = (await owner.post(`/api/properties/${propertyId}/dossiers`, {})).json().dossier as Dossier;
    const pdf = await owner.get(`/api/dossiers/${dossier.id}/pdf`);
    const anon = await t.client();
    const pub = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier as PublicDossier;
    expect(pub.authenticity).toMatchObject({
      code: dossier.code,
      issuedAt: dossier.createdAt,
      state: 'active',
      recordsCount: 2,
      headHash: dossier.headHash,
      manifestHash: dossier.manifest!.hash,
      removedAt: null,
    });
    // A impressão digital confere com o arquivo que o dono baixa: é o que o navegador compara.
    expect(pub.authenticity.pdf).toEqual({ sha256: sha256(pdf.rawPayload), source: 'emission', recordedAt: dossier.createdAt });
    // O registro mínimo não guarda imóvel, autor nem caminho de arquivo.
    const [receipt] = await t.db.select().from(dossierReceipts).where(eq(dossierReceipts.code, dossier.code));
    expect(Object.keys(receipt!)).not.toEqual(expect.arrayContaining(['propertyId']));
    expect(JSON.stringify(receipt)).not.toMatch(/Casa|Dona|properties\//);
    expect(receipt!.retainUntil.toISOString()).toBe(dossierValidityLimit(new Date(dossier.createdAt)).toISOString());

    // Sem o dossiê (o que a exclusão definitiva do imóvel vai fazer), a autenticidade continua.
    await t.db.update(dossierReceipts).set({ closedAt: new Date(), finalExpiresAt: new Date(dossier.expiresAt) }).where(eq(dossierReceipts.code, dossier.code));
    await t.db.delete(dossiers).where(eq(dossiers.id, dossier.id));
    const gone = (await anon.get(`/api/public/dossiers/${dossier.code}`)).json().dossier as PublicDossier;
    expect(gone.details).toBeNull();
    expect(gone.authenticity).toMatchObject({ state: 'removed', headHash: dossier.headHash, expiresAt: dossier.expiresAt });
    expect(gone.authenticity.removedAt).not.toBeNull();
    expect(gone.authenticity.pdf!.sha256).toBe(sha256(pdf.rawPayload));
    expect(JSON.stringify(gone)).not.toContain('Casa');
  });

  it('dossiês antigos ganham o SHA-256 do PDF a partir do arquivo guardado, marcado como posterior', async () => {
    const { owner, propertyId } = await sealedHistory();
    const kept = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    const lost = (await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier as Dossier;
    const pdf = (await owner.get(`/api/dossiers/${kept.id}/pdf`)).rawPayload;
    // Como os emitidos antes da conferência: sem impressão do PDF. Um deles perdeu o arquivo.
    await t.db.update(dossierReceipts).set({ pdfSha256: null, pdfSha256Source: null, pdfSha256RecordedAt: null });
    const { storage } = await t.appPromise;
    const [lostRow] = await t.db.select().from(dossiers).where(eq(dossiers.id, lost.id));
    await storage.delete(lostRow!.storageKey);

    const at = new Date('2027-01-05T12:00:00Z');
    expect(await backfillDossierPdfHashes(t.db, storage, { now: at })).toEqual({ hashed: 1, unreadable: 1, remaining: 1 });
    const anon = await t.client();
    const pub = (await anon.get(`/api/public/dossiers/${kept.code}`)).json().dossier as PublicDossier;
    expect(pub.authenticity.pdf).toEqual({ sha256: sha256(pdf), source: 'backfill', recordedAt: at.toISOString() });
    expect(((await anon.get(`/api/public/dossiers/${lost.code}`)).json().dossier as PublicDossier).authenticity.pdf).toBeNull();
    // Rodar de novo não muda o que já foi registrado.
    expect(await backfillDossierPdfHashes(t.db, storage)).toEqual({ hashed: 0, unreadable: 1, remaining: 1 });
    const again = (await anon.get(`/api/public/dossiers/${kept.code}`)).json().dossier as PublicDossier;
    expect(again.authenticity.pdf!.recordedAt).toBe(at.toISOString());
  });

  it('o link vale no máximo 5 anos desde a emissão, também ao prorrogar', async () => {
    const { owner, propertyId } = await sealedHistory();
    const forever = (await owner.post(`/api/properties/${propertyId}/dossiers`, { validDays: null })).json().dossier as Dossier;
    expect(forever.expiresAt).toBe(dossierValidityLimit(new Date(forever.createdAt)).toISOString());
    // Emitido há quase 5 anos: prorrogar por 1 ano para no limite, sem reiniciar o prazo.
    const issued = new Date(Date.now() - (5 * 365 - 10) * 86_400_000);
    await t.db.update(dossiers).set({ createdAt: issued }).where(eq(dossiers.id, forever.id));
    const capped = (await owner.patch(`/api/dossiers/${forever.id}`, { validDays: 365 })).json().dossier as Dossier;
    expect(capped.expiresAt).toBe(dossierValidityLimit(issued).toISOString());
    // Passados os 5 anos, não dá mais para prorrogar.
    await t.db.update(dossiers).set({ createdAt: new Date(Date.now() - 6 * 365 * 86_400_000) }).where(eq(dossiers.id, forever.id));
    const late = await owner.patch(`/api/dossiers/${forever.id}`, { validDays: 30 });
    expect(late.statusCode).toBe(409);
    expect(late.json().error.message).toContain('5 anos');
  });

  it('dossierValidityLimit: 29 de fevereiro vira 28', () => {
    expect(dossierValidityLimit(new Date('2024-02-29T15:00:00Z')).toISOString()).toBe('2029-02-28T15:00:00.000Z');
    expect(dossierValidityLimit(new Date('2026-12-21T10:00:00Z')).toISOString()).toBe('2031-12-21T10:00:00.000Z');
  });

  it('limita a geração a 10 por hora por imóvel', async () => {
    const { owner, propertyId } = await setup();
    for (let i = 0; i < 10; i++) {
      expect((await owner.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).statusCode).toBe(201);
    }
    expect((await owner.post(`/api/properties/${propertyId}/dossiers`, {})).statusCode).toBe(429);
  });

  it('pdfText mantém os acentos e troca o que a fonte não tem', () => {
    expect(pdfText('Instalação elétrica — ação “ok”')).toBe('Instalação elétrica — ação “ok”');
    expect(pdfText('Tomada 🔌 → nova')).toBe('Tomada ? nova');
    expect(pdfText('Casa 🏠')).toBe('Casa');
  });

  it('preparação e dossiê contam as garantias com o mesmo critério', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const until = addDays(today, 300);
    await owner.post(`${p}/equipment`, { name: 'Aquecedor', category: 'gas', warrantyUntil: until });
    const retired = (await owner.post(`${p}/equipment`, { name: 'Bomba velha', category: 'hydraulic', warrantyUntil: until })).json().equipment.id;
    await owner.post(`/api/equipment/${retired}/retire`, { retiredOn: today, reason: 'broken' });
    await owner.post(`${p}/records`, { title: 'Telhado', category: 'structure', performedOn: today, warrantyUntil: until });
    const voided = (await owner.post(`${p}/records`, { title: 'Errado', category: 'other', performedOn: today, warrantyUntil: until })).json()
      .record.id;
    await sealPendingRecords(t.db, 0);
    expect((await owner.post(`/api/records/${voided}/void`, { reason: 'Era de outro imóvel' })).statusCode).toBe(200);
    await owner.post(`${p}/records`, { title: 'Portão', category: 'other', performedOn: today, warrantyUntil: until });

    const warranties = async () => ((await owner.get(`${p}/transfer`)).json() as TransferOverview).preparation.warranties;
    const pdfCount = async () => {
      const dossier = (await owner.post(`${p}/dossiers`, { includePhotos: false })).json().dossier;
      const text = pdfPlainText((await owner.get(`/api/dossiers/${dossier.id}/pdf`)).rawPayload);
      return Number(text.match(/(\d+) vigentes?/)![1]);
    };

    // Equipamento em uso e serviço selado contam nos dois; o serviço sem selo só na preparação, marcado.
    expect(await warranties()).toEqual({ active: 3, expiringSoon: 0, pendingSeal: 1 });
    expect(await pdfCount()).toBe(3 - 1);
    await sealPendingRecords(t.db, 0);
    expect(await warranties()).toEqual({ active: 3, expiringSoon: 0, pendingSeal: 0 });
    expect(await pdfCount()).toBe(3);
  });

  it('quem perde o acesso na transferência recebe um aviso, sem o nome de quem comprou', async () => {
    const { owner, propertyId } = await setup();
    const editor = await account('edu@exemplo.com', 'Edu Editor');
    await editor.post('/api/invites/accept', { token: (await invite(owner, propertyId, 'edu@exemplo.com')).token });
    const viewer = await account('lia@exemplo.com', 'Lia Leitora');
    await viewer.post('/api/invites/accept', { token: (await invite(owner, propertyId, 'lia@exemplo.com', 'viewer')).token });

    const transfer = async (from: Client, email: string, name: string, keepAccess: boolean) => {
      t.mailer.outbox.length = 0;
      await from.post(`/api/properties/${propertyId}/transfer`, { email, keepAccess });
      const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
      const buyer = await account(email, name);
      t.mailer.outbox.length = 0;
      expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
      return buyer;
    };
    const ended = () => t.mailer.outbox.filter((m) => m.subject === 'Seu acesso a "Casa da Praia" terminou');

    // Primeira venda: Ana fica com o histórico; Edu e Lia saem e são avisados.
    const bob = await transfer(owner, 'bob@exemplo.com', 'Bob Comprador', true);
    expect(ended().map((m) => m.to).sort()).toEqual(['edu@exemplo.com', 'lia@exemplo.com']);
    for (const m of ended()) {
      expect(m.text).toContain('mudou de proprietário');
      expect(m.text).not.toContain('Bob');
      expect(m.text).toContain('peça um novo convite');
    }
    expect(t.mailer.outbox.filter((m) => m.to === 'dona@exemplo.com').map((m) => m.subject)).toEqual([
      'Transferência de "Casa da Praia" concluída',
    ]);

    // Segunda venda: Ana, que via só o histórico, perde o acesso e é lembrada dos dossiês.
    await transfer(bob, 'carla@exemplo.com', 'Carla Compradora', false);
    expect(ended().map((m) => m.to)).toEqual(['dona@exemplo.com']);
    expect(ended()[0]!.text).toContain('continuam conferíveis');
    expect(ended()[0]!.text).not.toContain('Carla');
    // Bob, o vendedor, recebe só a confirmação da venda.
    expect(t.mailer.outbox.filter((m) => m.to === 'bob@exemplo.com').map((m) => m.subject)).toEqual([
      'Transferência de "Casa da Praia" concluída',
    ]);
  });

  it('ligar ou desligar do plano um serviço do proprietário anterior é recusado', async () => {
    const { owner, propertyId } = await setup();
    const p = `/api/properties/${propertyId}`;
    const task = (await owner.post(`${p}/tasks`, { title: 'Revisar bomba', intervalValue: 6, intervalUnit: 'month', nextDueDate: today })).json()
      .task;
    const loose = (await owner.post(`${p}/records`, { title: 'Conserto da bomba', category: 'hydraulic', performedOn: today })).json().record;
    const linked = (await owner.post(`${p}/records`, { title: 'Revisão da bomba', category: 'hydraulic', performedOn: today })).json().record;
    expect((await owner.post(`/api/records/${linked.id}/count-as-task`, { taskId: task.id })).statusCode).toBe(200);

    t.mailer.outbox.length = 0;
    await owner.post(`${p}/transfer`, { email: 'bob@exemplo.com' });
    const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
    const buyer = await account('bob@exemplo.com', 'Bob');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    // O corretivo do vendedor não vira preventivo, e o preventivo dele não vira corretivo.
    const count = await buyer.post(`/api/records/${loose.id}/count-as-task`, { taskId: task.id });
    expect(count.statusCode).toBe(409);
    expect(count.json().error.message).toMatch(/proprietário anterior/);
    const detail = (await buyer.get(`/api/tasks/${task.id}`)).json();
    expect(detail.history).toHaveLength(1);
    expect(detail.history[0]).toMatchObject({ fromRecord: true, fromPreviousOwner: true });
    expect((await buyer.delete(`/api/tasks/${task.id}/completions/${detail.history[0].id}`)).statusCode).toBe(409);
    const records = (await buyer.get(`${p}/records`)).json().records as ServiceRecord[];
    expect(records.find((r) => r.id === linked.id)).toMatchObject({ taskId: task.id });

    // O serviço do próprio comprador continua podendo contar.
    const mine = (await buyer.post(`${p}/records`, { title: 'Troca do selo', category: 'hydraulic', performedOn: today })).json().record;
    expect((await buyer.post(`/api/records/${mine.id}/count-as-task`, { taskId: task.id })).statusCode).toBe(200);
    expect((await buyer.get(`/api/tasks/${task.id}`)).json().history[0]).toMatchObject({ fromPreviousOwner: false });
  });
});
