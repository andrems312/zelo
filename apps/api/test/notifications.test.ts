import { describe, expect, it } from 'vitest';
import { addDays, defaultFeatures, todayIn, type AppNotification, type Issue } from '@zelo/shared';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

type Client = Awaited<ReturnType<typeof t.client>>;
interface Page {
  unread: number;
  unreadByCategory: Record<string, number>;
  nextOffset: number | null;
  notifications: AppNotification[];
}

async function account(email: string, name: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, name, email })).statusCode).toBe(201);
  return c;
}

/** Ana é dona do imóvel e Bia é editora convidada. */
async function setup() {
  const ana = await account('ana@exemplo.com', 'Ana');
  const propertyId = (await ana.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  t.mailer.outbox.length = 0;
  await ana.post(`/api/properties/${propertyId}/invites`, { email: 'bia@exemplo.com', role: 'editor' });
  const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
  const bia = await account('bia@exemplo.com', 'Bia');
  expect((await bia.post('/api/invites/accept', { token })).statusCode).toBe(200);
  return { ana, bia, propertyId };
}

async function page(c: Client, query = '') {
  const res = await c.get(`/api/notifications${query}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Page;
}

async function newIssue(c: Client, propertyId: string, body: object = {}) {
  const res = await c.post(`/api/properties/${propertyId}/issues`, { title: 'Vazamento na pia', ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().issue as Issue;
}

const scan = async () => runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });

describe('central de notificações', () => {
  it('avisa as outras pessoas do imóvel sobre a solicitação, nunca quem agiu', async () => {
    const { ana, bia, propertyId } = await setup();
    const issue = await newIssue(ana, propertyId, { priority: 'high' });

    expect((await page(ana)).notifications).toHaveLength(0);
    const forBia = await page(bia);
    expect(forBia.unread).toBe(1);
    expect(forBia.unreadByCategory).toMatchObject({ requests: 1 });
    expect(forBia.notifications[0]).toMatchObject({
      kind: 'issue_update',
      category: 'requests',
      issueId: issue.id,
      propertyId,
      propertyName: 'Casa',
      title: 'Vazamento na pia',
      readAt: null,
      data: { action: 'created', actorName: 'Ana', priority: 'high' },
    });

    await bia.post(`/api/issues/${issue.id}/notes`, { text: 'Passei lá, está pingando.' });
    const forAna = (await page(ana)).notifications;
    expect(forAna).toHaveLength(1);
    expect(forAna[0]!.data).toMatchObject({ action: 'note', actorName: 'Bia', text: 'Passei lá, está pingando.' });
  });

  it('orçamento esperando decisão e serviço marcado: sem repetir e lidos sozinhos quando deixam de valer', async () => {
    const { ana, bia, propertyId } = await setup();
    const issue = await newIssue(ana, propertyId, { scheduledOn: addDays(today, 2) });
    const kinds = async (c: Client) => (await page(c, '?state=unread')).notifications.map((n) => n.kind).sort();

    expect(await kinds(ana)).toEqual(['issue_scheduled']);
    await ana.post(`/api/issues/${issue.id}/quotes`, { providerName: 'Hidro Já', amountCents: 25000 });
    await ana.patch(`/api/issues/${issue.id}`, { status: 'awaiting_approval' });
    expect(await kinds(ana)).toEqual(['issue_awaiting_approval', 'issue_scheduled']);

    // A varredura diária encontra os mesmos avisos e não duplica nada.
    await scan();
    await scan();
    expect(await kinds(ana)).toEqual(['issue_awaiting_approval', 'issue_scheduled']);
    expect((await kinds(bia)).filter((k) => k !== 'issue_update')).toEqual(['issue_awaiting_approval', 'issue_scheduled']);

    // Remarcar troca o aviso antigo pelo novo.
    await ana.patch(`/api/issues/${issue.id}`, { scheduledOn: addDays(today, 3) });
    const scheduled = (await page(ana)).notifications.filter((n) => n.kind === 'issue_scheduled');
    expect(scheduled.map((n) => [n.dueDate, n.readAt === null])).toEqual(
      expect.arrayContaining([
        [addDays(today, 3), true],
        [addDays(today, 2), false],
      ]),
    );

    // Cancelar encerra tudo o que estava pendente sobre ela, para todo mundo.
    await ana.post(`/api/issues/${issue.id}/cancel`, { reason: 'Resolvido pelo vizinho' });
    expect(await kinds(ana)).toEqual([]);
    expect((await kinds(bia)).filter((k) => k !== 'issue_update')).toEqual([]);
    await scan();
    expect(await kinds(ana)).toEqual([]);

    // Apagar uma solicitação leva junto os avisos dela.
    const other = await newIssue(ana, propertyId, { title: 'Portão travando' });
    const count = (await page(bia)).notifications.length;
    expect((await ana.delete(`/api/issues/${other.id}`)).statusCode).toBe(204);
    expect((await page(bia)).notifications).toHaveLength(count - 1);
  });

  it('filtra por categoria e estado, marca em lote e isola quem não é do imóvel', async () => {
    const { ana, bia, propertyId } = await setup();
    await newIssue(ana, propertyId, { title: 'Primeira' });
    await newIssue(ana, propertyId, { title: 'Segunda' });
    expect((await ana.post(`/api/properties/${propertyId}/documents`, {
      title: 'Seguro residencial',
      type: 'insurance',
      expiresOn: addDays(today, 10),
    })).statusCode).toBe(201);
    await scan();

    const all = await page(bia);
    expect(all.unreadByCategory).toMatchObject({ requests: 2, documents: 1 });
    expect((await page(bia, '?category=documents')).notifications.map((n) => n.kind)).toEqual(['document_expiring']);
    expect((await page(bia, '?limit=1')).nextOffset).toBe(1);

    const first = all.notifications.find((n) => n.category === 'requests')!;
    expect((await bia.post('/api/notifications/read', { ids: [first.id] })).statusCode).toBe(204);
    expect((await page(bia, '?state=read')).notifications.map((n) => n.id)).toEqual([first.id]);
    expect((await bia.post(`/api/notifications/${first.id}/unread`)).statusCode).toBe(204);
    await bia.post('/api/notifications/read', { category: 'requests' });
    expect((await page(bia)).unreadByCategory).toMatchObject({ requests: 0, documents: 1 });

    // Ninguém mexe nos avisos dos outros.
    const stranger = await account('x@exemplo.com', 'Estranho');
    expect((await page(stranger)).notifications).toHaveLength(0);
    await stranger.post('/api/notifications/read', { ids: all.notifications.map((n) => n.id) });
    expect((await page(bia)).unread).toBe(1);

    // Quem sai do imóvel deixa de ver os avisos dele.
    const me = (await bia.get('/api/auth/me')).json().user.id as string;
    expect((await ana.delete(`/api/properties/${propertyId}/members/${me}`)).statusCode).toBe(204);
    expect((await page(bia)).notifications).toHaveLength(0);
  });

  it('o resumo por e-mail continua só com prazos, sem as novidades de solicitações', async () => {
    const { ana, propertyId } = await setup();
    await newIssue(ana, propertyId, { scheduledOn: today });
    expect((await ana.post(`/api/properties/${propertyId}/documents`, {
      title: 'Seguro residencial',
      type: 'insurance',
      expiresOn: addDays(today, 10),
    })).statusCode).toBe(201);
    await t.sql`UPDATE users SET email_verified_at = now()`;
    t.mailer.outbox.length = 0;
    await scan();
    const toAna = t.mailer.outbox.filter((m) => m.to === 'ana@exemplo.com');
    expect(toAna).toHaveLength(1);
    expect(toAna[0]!.text).toContain('Seguro residencial');
    expect(toAna[0]!.text).not.toContain('Vazamento na pia');
  });

  it('pausar, tirar de uso, anular e arquivar marcam como lidos só os avisos que perderam o sentido', async () => {
    const { ana, bia, propertyId } = await setup();
    const soon = addDays(today, 5);
    const newTask = async (title: string) =>
      (await ana.post(`/api/properties/${propertyId}/tasks`, { title, intervalValue: 6, intervalUnit: 'month', nextDueDate: soon })).json()
        .task.id as string;
    const paused = await newTask('Limpar calhas');
    const moved = await newTask('Revisar portão');
    const kept = await newTask('Trocar filtro');
    const heater = (await ana.post(`/api/properties/${propertyId}/equipment`, { name: 'Aquecedor', category: 'gas', warrantyUntil: soon })).json()
      .equipment.id as string;
    const record = (
      await ana.post(`/api/properties/${propertyId}/records`, { title: 'Bomba nova', category: 'other', performedOn: today, warrantyUntil: soon })
    ).json().record.id as string;
    expect((await ana.post(`/api/records/${record}/seal`)).statusCode).toBe(200);
    const doc = (await ana.post(`/api/properties/${propertyId}/documents`, { title: 'Seguro', type: 'insurance', expiresOn: soon })).json()
      .document.id as string;
    await scan();

    const unread = async (column: string, id: string) =>
      Number((await t.sql.unsafe(`select count(*) from notifications where ${column} = $1 and read_at is null`, [id]))[0]!.count);
    for (const [col, id] of [['task_id', paused], ['task_id', moved], ['task_id', kept], ['equipment_id', heater], ['record_id', record], ['document_id', doc]]) {
      expect(await unread(col!, id!), col).toBe(2); // Ana e Bia
    }

    expect((await ana.patch(`/api/tasks/${paused}`, { active: false })).statusCode).toBe(200);
    expect((await ana.patch(`/api/tasks/${moved}`, { nextDueDate: addDays(today, 60) })).statusCode).toBe(200);
    expect((await ana.patch(`/api/tasks/${kept}`, { title: 'Trocar filtro da piscina' })).statusCode).toBe(200);
    expect((await ana.post(`/api/equipment/${heater}/retire`, { retiredOn: today, reason: 'broken' })).statusCode).toBe(200);
    expect((await ana.post(`/api/records/${record}/void`, { reason: 'Era do vizinho' })).statusCode).toBe(200);
    expect((await ana.post(`/api/documents/${doc}/archive`)).statusCode).toBe(200);

    expect(await unread('task_id', paused)).toBe(0);
    expect(await unread('task_id', moved)).toBe(0);
    // Mudar só o título não mexe nos avisos.
    expect(await unread('task_id', kept)).toBe(2);
    expect(await unread('equipment_id', heater)).toBe(0);
    expect(await unread('record_id', record)).toBe(0);
    expect(await unread('document_id', doc)).toBe(0);
    // Nada foi apagado: os avisos continuam na central, como lidos, para as duas.
    const forBia = await page(bia, '?state=read');
    expect(forBia.notifications.length).toBe(5);
    expect(forBia.unread).toBe(1);
  });

  it('desfazer uma conclusão traz de volta o aviso do vencimento, para todos', async () => {
    const { ana, bia, propertyId } = await setup();
    const soon = addDays(today, 5);
    const task = (await ana.post(`/api/properties/${propertyId}/tasks`, { title: 'Limpar calhas', intervalValue: 6, intervalUnit: 'month', nextDueDate: soon })).json().task;
    await scan();
    const unread = async () =>
      Number((await t.sql`select count(*) from notifications where task_id = ${task.id} and read_at is null`)[0]!.count);
    expect(await unread()).toBe(2);

    expect((await ana.post(`/api/tasks/${task.id}/complete`, { doneOn: today })).statusCode).toBe(201);
    expect(await unread()).toBe(0);
    const completionId = (await ana.get(`/api/tasks/${task.id}`)).json().history[0].id;
    expect((await ana.delete(`/api/tasks/${task.id}/completions/${completionId}`)).statusCode).toBe(204);
    expect((await ana.get(`/api/tasks/${task.id}`)).json().task.nextDueDate).toBe(soon);
    expect(await unread()).toBe(2);
    expect((await page(bia, '?state=unread')).notifications.map((n) => n.kind)).toEqual(['due_soon']);
    // Sem novo e-mail: o resumo diário não manda de novo o que já mandou.
    t.mailer.outbox.length = 0;
    await scan();
    expect(t.mailer.outbox.filter((m) => m.text.includes('Limpar calhas'))).toHaveLength(0);
  });
});
