import { describe, expect, it } from 'vitest';
import { addDays, defaultFeatures, todayIn, type Issue, type IssueDetail, type ServiceRecord } from '@zelo/shared';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);

type Client = Awaited<ReturnType<typeof t.client>>;

async function setup(email = validUser.email) {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email });
  const propertyId = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  return { c, propertyId };
}

async function newIssue(c: Client, propertyId: string, body: object = {}) {
  const res = await c.post(`/api/properties/${propertyId}/issues`, { title: 'Vazamento na pia', category: 'hydraulic', ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().issue as Issue;
}

async function list(c: Client, propertyId: string, status = 'all') {
  return (await c.get(`/api/properties/${propertyId}/issues?status=${status}`)).json().issues as Issue[];
}

async function detail(c: Client, id: string) {
  const res = await c.get(`/api/issues/${id}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json().issue as IssueDetail;
}

async function addQuote(c: Client, id: string, body: object) {
  const res = await c.post(`/api/issues/${id}/quotes`, body);
  expect(res.statusCode, res.body).toBe(201);
  return res.json().issue as IssueDetail;
}

describe('solicitações', () => {
  it('uma solicitação simples nasce aberta e vai até o fim sem orçamento', async () => {
    const { c, propertyId } = await setup();
    const issue = await newIssue(c, propertyId);
    expect(issue).toMatchObject({
      status: 'open',
      priority: 'normal',
      requestedOn: today,
      propertyName: 'Casa',
      createdByName: validUser.name,
      closedAt: null,
      record: null,
      quotes: { count: 0, pending: 0, lowestCents: null, approved: null },
    });

    expect((await c.patch(`/api/issues/${issue.id}`, { status: 'in_progress' })).json().issue.status).toBe('in_progress');
    const done = (await c.post(`/api/issues/${issue.id}/complete`)).json().issue as Issue;
    expect(done).toMatchObject({ status: 'done', record: null });
    expect(done.closedAt).not.toBeNull();

    // Concluir não cria registro nem gasto sozinho.
    expect((await c.get(`/api/properties/${propertyId}/records`)).json().records).toHaveLength(0);

    const events = (await detail(c, issue.id)).events.map((e) => e.action);
    expect(events).toEqual(['completed', 'status_changed', 'created']);
  });

  it('valida entradas e não aceita prestador ou equipamento de outro imóvel', async () => {
    const a = await setup();
    const b = await setup('outro@exemplo.com');
    const foreign = (await b.c.post(`/api/properties/${b.propertyId}/providers`, { name: 'Alheio' })).json().provider;
    const bad = await a.c.post(`/api/properties/${a.propertyId}/issues`, { title: 'X', priority: 'altíssima' });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().error.fields)).toEqual(expect.arrayContaining(['title', 'priority']));
    expect((await a.c.post(`/api/properties/${a.propertyId}/issues`, { title: 'Pia', status: 'done' })).statusCode).toBe(400);
    const wrong = await a.c.post(`/api/properties/${a.propertyId}/issues`, { title: 'Pia', providerId: foreign.id });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.fields).toHaveProperty('providerId');

    const issue = await newIssue(a.c, a.propertyId);
    const quote = await a.c.post(`/api/issues/${issue.id}/quotes`, { amountCents: 1000, providerId: foreign.id });
    expect(quote.statusCode).toBe(400);
    expect((await a.c.post(`/api/issues/${issue.id}/quotes`, { amountCents: -1 })).statusCode).toBe(400);
  });

  it('orçamentos: comparar, aprovar um (os outros ficam rejeitados) e desfazer a aprovação', async () => {
    const { c, propertyId } = await setup();
    const joao = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'João Encanador' })).json().provider;
    const maria = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'Maria Reformas' })).json().provider;
    const issue = await newIssue(c, propertyId);

    await addQuote(c, issue.id, { providerId: joao.id, amountCents: 30000, estimatedDays: 2, description: 'Troca do sifão' });
    const two = await addQuote(c, issue.id, { providerId: maria.id, amountCents: 22000, quotedOn: addDays(today, -1) });
    expect(two.status).toBe('awaiting_approval');
    expect(two.quotes).toMatchObject({ count: 2, pending: 2, lowestCents: 22000, approved: null });
    // Do menor para o maior.
    expect(two.quoteList.map((q) => q.amountCents)).toEqual([22000, 30000]);

    const joaoQuote = two.quoteList.find((q) => q.provider?.id === joao.id)!;
    const approved = (await c.post(`/api/issues/${issue.id}/quotes/${joaoQuote.id}/approve`)).json().issue as IssueDetail;
    expect(approved).toMatchObject({
      status: 'approved',
      provider: { id: joao.id },
      quotes: { approved: { id: joaoQuote.id, amountCents: 30000, providerName: 'João Encanador' }, pending: 0 },
    });
    expect(approved.quoteList.map((q) => q.status).sort()).toEqual(['approved', 'rejected']);

    // Mudou de ideia: desfaz. Sem nenhum aguardando, volta a esperar orçamento.
    const undone = (await c.post(`/api/issues/${issue.id}/quotes/${joaoQuote.id}/reject`)).json().issue as IssueDetail;
    expect(undone).toMatchObject({ status: 'awaiting_quote', quotes: { approved: null } });

    // Em execução, orçamento novo não muda a situação.
    await c.patch(`/api/issues/${issue.id}`, { status: 'in_progress' });
    const third = await addQuote(c, issue.id, { amountCents: 5000 });
    expect(third.status).toBe('in_progress');
    const removed = await c.delete(`/api/issues/${issue.id}/quotes/${third.quoteList.find((q) => q.amountCents === 5000)!.id}`);
    expect(removed.json().issue.quotes.count).toBe(2);

    const actions = (await detail(c, issue.id)).events.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['quote_added', 'quote_approved', 'quote_rejected', 'quote_removed', 'status_changed']));
  });

  it('registrar no histórico: valor confirmado pela pessoa, sem gasto duplicado, e um registro só', async () => {
    const { c, propertyId } = await setup();
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'João Encanador' })).json().provider;
    const issue = await newIssue(c, propertyId, { description: 'Pinga embaixo da pia' });
    const withQuote = await addQuote(c, issue.id, { providerId: provider.id, amountCents: 20000 });
    await c.post(`/api/issues/${issue.id}/quotes/${withQuote.quoteList[0]!.id}/approve`);

    // O orçamento aprovado não é gasto.
    expect((await c.get(`/api/properties/${propertyId}/finance`)).json().finance).toMatchObject({ totalCents: 0, count: 0 });

    expect((await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: addDays(today, 1) })).statusCode).toBe(400);
    const res = await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today, costCents: 18000 });
    expect(res.statusCode).toBe(201);
    const { issue: resolved, recordId } = res.json() as { issue: Issue; recordId: string };
    expect(resolved).toMatchObject({ status: 'done', record: { id: recordId, performedOn: today, kind: 'repair' } });

    const record = (await c.get(`/api/records/${recordId}`)).json().record as ServiceRecord;
    expect(record).toMatchObject({
      title: 'Vazamento na pia',
      description: 'Pinga embaixo da pia',
      providerName: 'João Encanador',
      costCents: 18000,
      performedOn: today,
    });
    expect((await c.get(`/api/properties/${propertyId}/finance`)).json().finance).toMatchObject({ totalCents: 18000, count: 1 });

    // Encerrada não muda, não é registrada de novo, não é apagada; observação ainda pode.
    expect((await c.patch(`/api/issues/${issue.id}`, { title: 'Outro' })).statusCode).toBe(409);
    expect((await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).statusCode).toBe(409);
    expect((await c.post(`/api/issues/${issue.id}/quotes`, { amountCents: 100 })).statusCode).toBe(409);
    expect((await c.delete(`/api/issues/${issue.id}`)).statusCode).toBe(409);
    expect((await c.post(`/api/issues/${issue.id}/notes`, { text: 'Voltou a pingar?' })).statusCode).toBe(201);
    expect(await list(c, propertyId, 'active')).toHaveLength(0);
    expect(await list(c, propertyId, 'done')).toHaveLength(1);

    // Excluir o registro (ainda sem selo): a solicitação continua concluída, sem o vínculo.
    expect((await c.delete(`/api/records/${recordId}`)).statusCode).toBe(204);
    const unlinked = await detail(c, issue.id);
    expect(unlinked).toMatchObject({ status: 'done', record: null });
    expect(unlinked.events[0]!.action).toBe('record_unlinked');
    // E dá para registrar de novo.
    expect((await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).statusCode).toBe(201);
  });

  it('concluir sem registrar e registrar depois', async () => {
    const { c, propertyId } = await setup();
    const issue = await newIssue(c, propertyId);
    await c.post(`/api/issues/${issue.id}/complete`);
    expect((await c.post(`/api/issues/${issue.id}/complete`)).statusCode).toBe(409);
    const res = await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today, costCents: 5000 });
    expect(res.statusCode).toBe(201);
    const events = (await detail(c, issue.id)).events.map((e) => e.action);
    // Um "concluída" só: registrar depois não conclui de novo.
    expect(events.filter((e) => e === 'completed')).toHaveLength(1);
    expect(events[0]).toBe('registered');
  });

  it('anular o registro selado desfaz só o vínculo, e o registro anulado fica no histórico', async () => {
    const { c, propertyId } = await setup();
    const issue = await newIssue(c, propertyId);
    const { recordId } = (await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today, kind: 'replacement' })).json();
    expect((await c.post(`/api/records/${recordId}/seal`)).statusCode).toBe(200);
    expect((await c.post(`/api/records/${recordId}/void`, { reason: 'Era no outro apartamento' })).statusCode).toBe(200);
    const [after] = await list(c, propertyId);
    expect(after).toMatchObject({ status: 'done', record: null });
    expect((await c.get(`/api/records/${recordId}`)).json().record.voided).not.toBeNull();
  });

  it('registrar duas vezes ao mesmo tempo gera um registro só', async () => {
    const { c, propertyId } = await setup();
    const issue = await newIssue(c, propertyId);
    const results = await Promise.all([
      c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today }),
      c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today }),
    ]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const records = (await c.get(`/api/properties/${propertyId}/records`)).json().records as ServiceRecord[];
    expect(records.filter((r) => r.title === 'Vazamento na pia')).toHaveLength(1);
  });

  it('cancelar guarda o motivo; reabrir volta pela situação dos orçamentos', async () => {
    const { c, propertyId } = await setup();
    const issue = await newIssue(c, propertyId);
    await addQuote(c, issue.id, { amountCents: 10000 });
    const canceled = (await c.post(`/api/issues/${issue.id}/cancel`, { reason: 'O vizinho resolveu' })).json().issue as Issue;
    expect(canceled.status).toBe('canceled');
    expect((await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).statusCode).toBe(409);
    expect((await c.post(`/api/issues/${issue.id}/cancel`, {})).statusCode).toBe(409);
    expect((await detail(c, issue.id)).events[0]).toMatchObject({ action: 'canceled', data: { reason: 'O vizinho resolveu' } });

    const reopened = (await c.post(`/api/issues/${issue.id}/reopen`)).json().issue as Issue;
    expect(reopened).toMatchObject({ status: 'awaiting_approval', closedAt: null });
    expect((await c.post(`/api/issues/${issue.id}/reopen`)).statusCode).toBe(409);
  });

  it('fotos e documentos ficam na solicitação, com a mesma checagem de arquivo e de imóvel', async () => {
    const a = await setup();
    const b = await setup('outro@exemplo.com');
    const issue = await newIssue(a.c, a.propertyId);
    const up = await a.c.upload(`/api/properties/${a.propertyId}/attachments?issueId=${issue.id}`, JPEG, 'mancha.jpg');
    expect(up.statusCode, up.body).toBe(201);
    const withFile = await detail(a.c, issue.id);
    expect(withFile.attachments.map((f) => f.filename)).toEqual(['mancha.jpg']);
    expect(withFile.events[0]).toMatchObject({ action: 'file_added', data: { filename: 'mancha.jpg' } });

    // Solicitação de um imóvel não recebe arquivo pelo endereço de outro imóvel.
    const crossed = await b.c.upload(`/api/properties/${b.propertyId}/attachments?issueId=${issue.id}`, JPEG, 'x.jpg');
    expect(crossed.statusCode).toBe(404);
    const notImage = await a.c.upload(`/api/properties/${a.propertyId}/attachments?issueId=${issue.id}`, new Uint8Array([1, 2, 3]), 'x.exe');
    expect(notImage.statusCode).toBe(400);

    expect((await a.c.delete(`/api/attachments/${withFile.attachments[0]!.id}`)).statusCode).toBe(204);
    expect((await detail(a.c, issue.id)).events[0]!.action).toBe('file_removed');
  });

  it('quem só vê consulta, mas não altera; outro imóvel não enxerga; a anotada por engano pode ser excluída', async () => {
    const a = await setup();
    const issue = await newIssue(a.c, a.propertyId);
    await a.c.post(`/api/properties/${a.propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = decodeURIComponent(t.mailer.outbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com' });
    await viewer.post('/api/invites/accept', { token });

    expect(await list(viewer, a.propertyId)).toHaveLength(1);
    expect((await viewer.get('/api/issues')).json().issues).toHaveLength(1);
    expect((await viewer.get(`/api/issues/${issue.id}`)).statusCode).toBe(200);
    expect((await viewer.patch(`/api/issues/${issue.id}`, { title: 'Mudou' })).statusCode).toBe(403);
    expect((await viewer.post(`/api/issues/${issue.id}/notes`, { text: 'Oi' })).statusCode).toBe(403);
    expect((await viewer.post(`/api/issues/${issue.id}/quotes`, { amountCents: 100 })).statusCode).toBe(403);
    expect((await viewer.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).statusCode).toBe(403);
    expect((await viewer.post(`/api/properties/${a.propertyId}/issues`, { title: 'Nova' })).statusCode).toBe(403);

    const stranger = await setup('estranho@exemplo.com');
    expect((await stranger.c.get(`/api/properties/${a.propertyId}/issues`)).statusCode).toBe(404);
    expect((await stranger.c.get(`/api/issues/${issue.id}`)).statusCode).toBe(404);
    expect((await stranger.c.get('/api/issues')).json().issues).toEqual([]);
    expect((await stranger.c.get(`/api/issues?propertyId=${a.propertyId}`)).json().issues).toEqual([]);

    expect((await a.c.delete(`/api/issues/${issue.id}`)).statusCode).toBe(204);
    expect(await list(a.c, a.propertyId)).toHaveLength(0);
  });

  it('aparecem no painel (em andamento, urgentes primeiro) e na agenda (com data marcada)', async () => {
    const { c, propertyId } = await setup();
    await newIssue(c, propertyId, { title: 'Sem data' });
    await newIssue(c, propertyId, { title: 'Visita marcada', scheduledOn: addDays(today, 10) });
    await newIssue(c, propertyId, { title: 'Visita que passou', scheduledOn: addDays(today, -3) });
    await newIssue(c, propertyId, { title: 'Muito longe', scheduledOn: addDays(today, 400) });
    await newIssue(c, propertyId, { title: 'Urgente', priority: 'high' });
    const done = await newIssue(c, propertyId, { title: 'Concluída' });
    await c.post(`/api/issues/${done.id}/complete`);
    const canceled = await newIssue(c, propertyId, { title: 'Cancelada' });
    await c.post(`/api/issues/${canceled.id}/cancel`, {});

    const overview = (await c.get('/api/overview')).json();
    expect(overview.totals.issues).toBe(5);
    expect(overview.issues.map((i: { title: string }) => i.title)).toEqual([
      'Urgente',
      'Visita que passou',
      'Visita marcada',
      'Muito longe',
      'Sem data',
    ]);
    expect(overview.issues[0]).toMatchObject({ propertyId, propertyName: 'Casa', status: 'open', priority: 'high' });

    const agenda = (await c.get('/api/agenda?months=6')).json();
    expect(agenda.issues.map((i: { title: string }) => i.title)).toEqual(['Visita que passou', 'Visita marcada']);

    // Outra conta não vê nada disso.
    const other = await setup('outra@exemplo.com');
    expect((await other.c.get('/api/overview')).json().issues).toEqual([]);
    expect((await other.c.get('/api/agenda')).json().issues).toEqual([]);
  });

  it('excluir só nas primeiras 48h; depois, cancelar guarda linha do tempo, orçamentos e arquivos', async () => {
    const { c, propertyId } = await setup();
    const fresh = await newIssue(c, propertyId, { title: 'Aberta por engano' });
    expect((await c.delete(`/api/issues/${fresh.id}`)).statusCode).toBe(204);

    const old = await newIssue(c, propertyId, { title: 'Infiltração na laje' });
    await c.post(`/api/issues/${old.id}/quotes`, { amountCents: 90000 });
    await c.post(`/api/issues/${old.id}/notes`, { text: 'Mancha aumentou.' });
    expect((await c.upload(`/api/properties/${propertyId}/attachments?issueId=${old.id}`, JPEG, 'mancha.jpg')).statusCode).toBe(201);
    await t.sql`update issues set created_at = now() - interval '49 hours' where id = ${old.id}`;

    const refused = await c.delete(`/api/issues/${old.id}`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.message).toMatch(/Cancele/);
    expect((await c.post(`/api/issues/${old.id}/cancel`, { reason: 'Vamos esperar a reforma' })).statusCode).toBe(200);
    const kept = await detail(c, old.id);
    expect(kept.status).toBe('canceled');
    expect(kept.quoteList).toHaveLength(1);
    expect(kept.attachments).toHaveLength(1);
    expect(kept.events.map((e) => e.action)).toEqual(expect.arrayContaining(['note', 'canceled']));
  });

  it('excluir o serviço de uma solicitação que contava como manutenção do plano registra a perda do vínculo', async () => {
    const { c, propertyId } = await setup();
    const task = (
      await c.post(`/api/properties/${propertyId}/tasks`, { title: 'Revisar sifões', intervalValue: 6, intervalUnit: 'month', nextDueDate: today })
    ).json().task;
    const issue = await newIssue(c, propertyId);
    const recordId = (await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).json().recordId as string;
    expect((await c.post(`/api/records/${recordId}/count-as-task`, { taskId: task.id })).statusCode).toBe(200);

    // Desfazer só a ligação com o plano, pela tarefa: o serviço fica, e a solicitação continua ligada a ele.
    const completionId = (await c.get(`/api/tasks/${task.id}`)).json().history[0].id;
    expect((await c.delete(`/api/tasks/${task.id}/completions/${completionId}`)).statusCode).toBe(204);
    expect((await detail(c, issue.id)).record).not.toBeNull();

    // Contando de novo e excluindo o serviço pelo Histórico: a tarefa volta e a solicitação registra a perda.
    expect((await c.post(`/api/records/${recordId}/count-as-task`, { taskId: task.id })).statusCode).toBe(200);
    expect((await c.delete(`/api/records/${recordId}`)).statusCode).toBe(204);
    const after = await detail(c, issue.id);
    expect(after).toMatchObject({ status: 'done', record: null });
    expect(after.events[0]!.action).toBe('record_unlinked');
    expect((await c.get(`/api/tasks/${task.id}`)).json().task.lastDoneOn).toBeNull();
  });

  it('o orçamento guarda o nome do prestador da época, mesmo se ele for renomeado ou excluído', async () => {
    const { c, propertyId } = await setup();
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'João Encanador' })).json().provider;
    const issue = await newIssue(c, propertyId);
    await c.post(`/api/issues/${issue.id}/quotes`, { amountCents: 25000, providerId: provider.id });
    const quoteId = (await detail(c, issue.id)).quoteList[0]!.id;
    expect((await c.post(`/api/issues/${issue.id}/quotes/${quoteId}/approve`)).statusCode).toBe(200);

    expect((await c.patch(`/api/providers/${provider.id}`, { name: 'J. Silva Hidráulica' })).statusCode).toBe(200);
    expect((await detail(c, issue.id)).quoteList[0]!.provider).toEqual({ id: provider.id, name: 'João Encanador' });

    expect((await c.delete(`/api/providers/${provider.id}`)).statusCode).toBe(204);
    const after = await detail(c, issue.id);
    expect(after.quoteList[0]!.provider).toEqual({ id: null, name: 'João Encanador' });
    expect((await list(c, propertyId))[0]!.quotes.approved).toMatchObject({ amountCents: 25000, providerName: 'João Encanador' });
  });
});
