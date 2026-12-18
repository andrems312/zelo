import { describe, expect, it } from 'vitest';
import { addDays, defaultFeatures, todayIn, type Issue, type ServiceRecord } from '@zelo/shared';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');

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

describe('pendências', () => {
  it('acompanha orçamento e data marcada; a situação segue os dados quando não é escolhida', async () => {
    const { c, propertyId } = await setup();
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'João Encanador' })).json().provider;

    const open = await newIssue(c, propertyId);
    expect(open).toMatchObject({ status: 'open', quoteCents: null, scheduledOn: null, resolved: null, createdByName: validUser.name });

    const quoted = await newIssue(c, propertyId, { title: 'Tomada solta', category: 'electrical', quoteCents: 15000 });
    expect(quoted.status).toBe('quoted');

    const scheduled = await newIssue(c, propertyId, {
      title: 'Infiltração no teto',
      scheduledOn: addDays(today, 5),
      providerId: provider.id,
    });
    expect(scheduled).toMatchObject({ status: 'scheduled', provider: { id: provider.id, name: 'João Encanador' } });

    // Agendar exige a data; a situação escolhida vale mais que a inferida.
    const noDate = await c.patch(`/api/issues/${open.id}`, { status: 'scheduled' });
    expect(noDate.statusCode).toBe(400);
    expect(noDate.json().error.fields).toHaveProperty('scheduledOn');
    const patched = (await c.patch(`/api/issues/${open.id}`, { quoteCents: 30000, status: 'quoted' })).json().issue as Issue;
    expect(patched).toMatchObject({ status: 'quoted', quoteCents: 30000, title: 'Vazamento na pia' });

    // As com data marcada primeiro.
    expect((await list(c, propertyId)).map((i) => i.title)[0]).toBe('Infiltração no teto');
  });

  it('valida entradas e não aceita prestador ou equipamento de outro imóvel', async () => {
    const a = await setup();
    const b = await setup('outro@exemplo.com');
    const foreign = (await b.c.post(`/api/properties/${b.propertyId}/providers`, { name: 'Alheio' })).json().provider;
    const bad = await a.c.post(`/api/properties/${a.propertyId}/issues`, { title: 'X', quoteCents: -5 });
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json().error.fields)).toEqual(expect.arrayContaining(['title', 'quoteCents']));
    const resolvedStatus = await a.c.post(`/api/properties/${a.propertyId}/issues`, { title: 'Pia', status: 'resolved' });
    expect(resolvedStatus.statusCode).toBe(400);
    const wrong = await a.c.post(`/api/properties/${a.propertyId}/issues`, { title: 'Pia', providerId: foreign.id });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.fields).toHaveProperty('providerId');
  });

  it('resolver cria o registro no histórico; excluir esse registro reabre a pendência', async () => {
    const { c, propertyId } = await setup();
    const provider = (await c.post(`/api/properties/${propertyId}/providers`, { name: 'João Encanador' })).json().provider;
    const issue = await newIssue(c, propertyId, { providerId: provider.id, quoteCents: 20000, description: 'Pinga embaixo da pia' });

    expect((await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: addDays(today, 1) })).statusCode).toBe(400);
    const res = await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today, costCents: 18000 });
    expect(res.statusCode).toBe(201);
    const { issue: resolved, recordId } = res.json() as { issue: Issue; recordId: string };
    expect(resolved).toMatchObject({ status: 'resolved', resolved: { recordId, performedOn: today, kind: 'repair' } });

    const record = (await c.get(`/api/records/${recordId}`)).json().record as ServiceRecord;
    expect(record).toMatchObject({
      title: 'Vazamento na pia',
      description: 'Pinga embaixo da pia',
      category: 'hydraulic',
      kind: 'repair',
      providerName: 'João Encanador',
      costCents: 18000,
      performedOn: today,
      taskId: null,
    });

    // Resolvida não muda mais, não é resolvida de novo e não é apagada.
    expect((await c.patch(`/api/issues/${issue.id}`, { title: 'Outro' })).statusCode).toBe(409);
    expect((await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).statusCode).toBe(409);
    expect((await c.delete(`/api/issues/${issue.id}`)).statusCode).toBe(409);
    expect(await list(c, propertyId, 'open')).toHaveLength(0);
    expect(await list(c, propertyId, 'resolved')).toHaveLength(1);

    // Excluir o registro (ainda sem selo) desfaz o "resolver": volta a orçada, com o orçamento.
    expect((await c.delete(`/api/records/${recordId}`)).statusCode).toBe(204);
    const [reopened] = await list(c, propertyId);
    expect(reopened).toMatchObject({ id: issue.id, status: 'quoted', quoteCents: 20000, resolved: null });
  });

  it('anular o registro selado também reabre a pendência, e o registro anulado fica no histórico', async () => {
    const { c, propertyId } = await setup();
    const issue = await newIssue(c, propertyId);
    const { recordId } = (await c.post(`/api/issues/${issue.id}/resolve`, { performedOn: today, kind: 'replacement' })).json();
    expect((await c.post(`/api/records/${recordId}/seal`)).statusCode).toBe(200);
    expect((await c.post(`/api/records/${recordId}/void`, { reason: 'Era no outro apartamento' })).statusCode).toBe(200);
    const [reopened] = await list(c, propertyId);
    expect(reopened).toMatchObject({ status: 'open', resolved: null });
    expect((await c.get(`/api/records/${recordId}`)).json().record.voided).not.toBeNull();
  });

  it('resolver duas vezes ao mesmo tempo gera um registro só', async () => {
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

  it('pendência aberta pode ser descartada; quem só vê consulta, mas não altera; outro imóvel não enxerga', async () => {
    const a = await setup();
    const issue = await newIssue(a.c, a.propertyId);
    await a.c.post(`/api/properties/${a.propertyId}/invites`, { email: 'leitor@exemplo.com', role: 'viewer' });
    const token = decodeURIComponent(t.mailer.outbox.at(-1)!.text.match(/token=([A-Za-z0-9_-]+)/)![1]!);
    const viewer = await t.client();
    await viewer.post('/api/auth/register', { ...validUser, email: 'leitor@exemplo.com' });
    await viewer.post('/api/invites/accept', { token });

    expect(await list(viewer, a.propertyId)).toHaveLength(1);
    expect((await viewer.patch(`/api/issues/${issue.id}`, { title: 'Mudou' })).statusCode).toBe(403);
    expect((await viewer.post(`/api/issues/${issue.id}/resolve`, { performedOn: today })).statusCode).toBe(403);
    expect((await viewer.post(`/api/properties/${a.propertyId}/issues`, { title: 'Nova' })).statusCode).toBe(403);

    const stranger = await setup('estranho@exemplo.com');
    expect((await stranger.c.get(`/api/properties/${a.propertyId}/issues`)).statusCode).toBe(404);
    expect((await stranger.c.delete(`/api/issues/${issue.id}`)).statusCode).toBe(404);

    expect((await a.c.delete(`/api/issues/${issue.id}`)).statusCode).toBe(204);
    expect(await list(a.c, a.propertyId)).toHaveLength(0);
  });

  it('aparecem no painel (abertas) e na agenda (com data marcada, até as que já passaram)', async () => {
    const { c, propertyId } = await setup();
    await newIssue(c, propertyId, { title: 'Sem data' });
    await newIssue(c, propertyId, { title: 'Visita marcada', scheduledOn: addDays(today, 10) });
    await newIssue(c, propertyId, { title: 'Visita que passou', scheduledOn: addDays(today, -3) });
    await newIssue(c, propertyId, { title: 'Muito longe', scheduledOn: addDays(today, 400) });
    const done = await newIssue(c, propertyId, { title: 'Resolvida' });
    await c.post(`/api/issues/${done.id}/resolve`, { performedOn: today });

    const overview = (await c.get('/api/overview')).json();
    expect(overview.totals.issues).toBe(4);
    expect(overview.issues.map((i: { title: string }) => i.title)).toEqual([
      'Visita que passou',
      'Visita marcada',
      'Muito longe',
      'Sem data',
    ]);
    expect(overview.issues[0]).toMatchObject({ propertyId, propertyName: 'Casa', status: 'scheduled' });

    const agenda = (await c.get('/api/agenda?months=6')).json();
    expect(agenda.issues.map((i: { title: string }) => i.title)).toEqual(['Visita que passou', 'Visita marcada']);

    // Outra conta não vê nada disso.
    const other = await setup('outra@exemplo.com');
    expect((await other.c.get('/api/overview')).json().issues).toEqual([]);
    expect((await other.c.get('/api/agenda')).json().issues).toEqual([]);
  });
});
