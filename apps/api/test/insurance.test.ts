import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  todayIn,
  type Expense,
  type FinanceOverview,
  type InsuranceClaim,
  type InsuranceClaimDetail,
  type InsurancePolicy,
  type Issue,
} from '@zelo/shared';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email })).statusCode).toBe(201);
  return c;
}

async function setup() {
  const owner = await account('dona@exemplo.com');
  const res = await owner.post('/api/properties', { name: 'Apto', kind: 'apartment', features: [] });
  return { owner, propertyId: res.json().property.id as string };
}

async function member(owner: Client, propertyId: string, email: string, role: 'editor' | 'viewer') {
  t.mailer.outbox.length = 0;
  await owner.post(`/api/properties/${propertyId}/invites`, { email, role });
  const token = tokenFromEmail(t.mailer.outbox.at(-1)!.text);
  const c = await account(email);
  expect((await c.post('/api/invites/accept', { token })).statusCode).toBe(200);
  return c;
}

async function incident(c: Client, propertyId: string, body: Record<string, unknown> = {}) {
  const res = await c.post(`/api/properties/${propertyId}/issues`, {
    title: 'Vazamento no teto do banheiro',
    kind: 'incident',
    priority: 'high',
    incidentCause: 'leak',
    damages: 'Forro de gesso manchado, armário inchado.',
    occurredAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().issue as Issue;
}

async function policy(c: Client, propertyId: string, body: Record<string, unknown> = {}) {
  const res = await c.post(`/api/properties/${propertyId}/policies`, {
    insurer: 'Porto Seguro',
    policyNumber: '123.456',
    startsOn: addMonths(today, -6),
    endsOn: addMonths(today, 6),
    premiumCents: 120000,
    coverages: [{ name: 'Danos por água', limitCents: 2000000 }],
    assistancePhone: '0800 727 0800',
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().policy as InsurancePolicy;
}

const overview = async (c: Client, propertyId: string) =>
  (await c.get(`/api/properties/${propertyId}/finance/overview?year=${today.slice(0, 4)}`)).json().overview as FinanceOverview;

describe('ocorrências', () => {
  it('registra com hora, causa e danos, e filtra pelo tipo', async () => {
    const { owner, propertyId } = await setup();
    const inc = await incident(owner, propertyId);
    expect(inc).toMatchObject({ kind: 'incident', incidentCause: 'leak', damages: 'Forro de gesso manchado, armário inchado.' });
    expect(inc.occurredAt).toBeTruthy();
    await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Trocar a resistência do chuveiro' });
    const list = async (q: string) => ((await owner.get(`/api/properties/${propertyId}/issues${q}`)).json().issues as Issue[]).map((i) => i.title);
    expect(await list('?kind=incident')).toEqual(['Vazamento no teto do banheiro']);
    expect(await list('?kind=request')).toEqual(['Trocar a resistência do chuveiro']);

    // Uma solicitação comum ignora os campos de ocorrência.
    const plain = (
      await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Pintar a grade', damages: 'x', incidentCause: 'fire' })
    ).json().issue as Issue;
    expect(plain).toMatchObject({ kind: 'request', damages: null, incidentCause: null, occurredAt: null });
  });

  it('não aceita ocorrência no futuro; virar solicitação limpa os dados da ocorrência', async () => {
    const { owner, propertyId } = await setup();
    const future = await owner.post(`/api/properties/${propertyId}/issues`, {
      title: 'Curto no quadro',
      kind: 'incident',
      occurredAt: new Date(Date.now() + 3 * 3600_000).toISOString(),
    });
    expect(future.statusCode).toBe(400);
    expect(future.json().error.fields.occurredAt).toBeTruthy();

    const inc = await incident(owner, propertyId);
    const res = await owner.patch(`/api/issues/${inc.id}`, { kind: 'request' });
    expect(res.json().issue).toMatchObject({ kind: 'request', damages: null, occurredAt: null });
    const back = await owner.patch(`/api/issues/${inc.id}`, { kind: 'incident', damages: 'Teto manchado' });
    expect(back.json().issue.kind).toBe('incident');
    expect(back.json().issue.occurredAt).toBeTruthy();
  });
});

describe('seguros', () => {
  it('cadastra a apólice e lança o prêmio em parcelas, com centavos exatos', async () => {
    const { owner, propertyId } = await setup();
    const p = await policy(owner, propertyId, {
      premiumCents: 100000,
      premiumToFinance: { paid: false, installments: 3, firstDueOn: addDays(today, 5) },
    });
    expect(p).toMatchObject({ insurer: 'Porto Seguro', status: 'active', claimCount: 0 });
    const expenses = ((await owner.get(`/api/properties/${propertyId}/expenses`)).json().expenses as Expense[]).sort((a, b) =>
      a.dueOn.localeCompare(b.dueOn),
    );
    expect(expenses.map((e) => [e.title, e.amountCents, e.category, e.status])).toEqual([
      ['Seguro Porto Seguro (1/3)', 33334, 'insurance', 'pending'],
      ['Seguro Porto Seguro (2/3)', 33333, 'insurance', 'pending'],
      ['Seguro Porto Seguro (3/3)', 33333, 'insurance', 'pending'],
    ]);

    const paid = await policy(owner, propertyId, { insurer: 'Tokio', premiumToFinance: { paid: true, installments: 1, firstDueOn: today } });
    expect(paid.insurer).toBe('Tokio');
    const all = (await owner.get(`/api/properties/${propertyId}/expenses`)).json().expenses as Expense[];
    expect(all.find((e) => e.title === 'Seguro Tokio')).toMatchObject({ status: 'paid', amountCents: 120000 });

    const bad = await owner.post(`/api/properties/${propertyId}/policies`, { insurer: 'X Seg', startsOn: today, endsOn: addDays(today, -1) });
    expect(bad.statusCode).toBe(400);
  });

  it('sinistro liga ocorrência e apólice; a indenização paga entra no financeiro e sai se o pagamento for desfeito', async () => {
    const { owner, propertyId } = await setup();
    const p = await policy(owner, propertyId);
    const inc = await incident(owner, propertyId);
    const res = await owner.post(`/api/properties/${propertyId}/claims`, { policyId: p.id, issueId: inc.id, claimedCents: 450000 });
    expect(res.statusCode, res.body).toBe(201);
    const claim = res.json().claim as InsuranceClaim;
    expect(claim).toMatchObject({ status: 'opened', issue: { id: inc.id }, policy: { insurer: 'Porto Seguro' } });

    // A mesma ocorrência não vira dois sinistros; solicitação comum não vira sinistro.
    expect((await owner.post(`/api/properties/${propertyId}/claims`, { policyId: p.id, issueId: inc.id })).statusCode).toBe(409);
    const plain = (await owner.post(`/api/properties/${propertyId}/issues`, { title: 'Trocar lâmpada' })).json().issue;
    expect((await owner.post(`/api/properties/${propertyId}/claims`, { policyId: p.id, issueId: plain.id })).statusCode).toBe(400);

    // "Paga" exige valor e data.
    const missing = await owner.patch(`/api/claims/${claim.id}`, { status: 'paid' });
    expect(missing.statusCode).toBe(400);
    expect(Object.keys(missing.json().error.fields).sort()).toEqual(['paidCents', 'paidOn']);

    await owner.patch(`/api/claims/${claim.id}`, { status: 'in_review' });
    await owner.patch(`/api/claims/${claim.id}`, { status: 'approved', approvedCents: 380000 });
    const paid = await owner.patch(`/api/claims/${claim.id}`, { status: 'paid', paidCents: 380000, paidOn: today });
    expect(paid.statusCode, paid.body).toBe(200);

    let o = await overview(owner, propertyId);
    expect(o.totals.receivedCents).toBe(380000);
    expect(o.totals.netCents).toBe(o.totals.spentCents - 380000);
    const entries = (await owner.get(`/api/properties/${propertyId}/finance/entries?year=${today.slice(0, 4)}`)).json().entries;
    expect(entries).toContainEqual(expect.objectContaining({ source: 'income', cents: 380000, status: 'received' }));
    const csv = (await owner.get(`/api/properties/${propertyId}/finance/export.csv`)).body;
    expect(csv).toContain('Recebimento;Indenização de seguro;;;-3800,00;Recebido');

    // Valor corrigido: o recebimento acompanha (um só, nunca dois).
    await owner.patch(`/api/claims/${claim.id}`, { paidCents: 390000 });
    expect((await overview(owner, propertyId)).totals.receivedCents).toBe(390000);
    // Marcado como pago por engano: o dinheiro sai do financeiro.
    await owner.patch(`/api/claims/${claim.id}`, { status: 'approved' });
    o = await overview(owner, propertyId);
    expect(o.totals.receivedCents).toBe(0);

    const detail = (await owner.get(`/api/claims/${claim.id}`)).json().claim as InsuranceClaimDetail;
    const actions = detail.events.map((e) => e.action);
    expect(actions).toContain('paid');
    expect(actions.filter((a) => a === 'status_changed').length).toBeGreaterThanOrEqual(3);
    // A ocorrência registra que virou sinistro.
    const issue = (await owner.get(`/api/issues/${inc.id}`)).json().issue;
    expect(issue.events.map((e: { action: string }) => e.action)).toContain('claim_opened');

    // Apólice com sinistro não pode ser excluída.
    expect((await owner.delete(`/api/policies/${p.id}`)).statusCode).toBe(409);
  });

  it('avisa a renovação 30 dias antes, uma vez só, mesmo com o documento da apólice vencendo junto', async () => {
    const { owner, propertyId } = await setup();
    const reader = await member(owner, propertyId, 'leitor@exemplo.com', 'viewer');
    const doc = (
      await owner.post(`/api/properties/${propertyId}/documents`, {
        type: 'insurance',
        title: 'Apólice 2026',
        expiresOn: addDays(today, 20),
      })
    ).json().document;
    await policy(owner, propertyId, { endsOn: addDays(today, 20), documentId: doc.id });
    await policy(owner, propertyId, { insurer: 'Longe', endsOn: addDays(today, 200) });
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    const kinds = async (c: Client) =>
      ((await c.get('/api/notifications')).json().notifications as { kind: string; title: string }[])
        .filter((n) => n.kind.startsWith('policy') || n.kind.startsWith('document'))
        .map((n) => `${n.kind}:${n.title}`);
    expect(await kinds(owner)).toEqual(['policy_expiring:Porto Seguro']);
    expect(await kinds(reader)).toEqual([]);
  });

  it('quem só lê vê; quem não é membro não acha; na venda, o comprador não vê apólices, sinistros nem indenizações', async () => {
    const { owner, propertyId } = await setup();
    const p = await policy(owner, propertyId);
    const inc = await incident(owner, propertyId);
    const claim = (await owner.post(`/api/properties/${propertyId}/claims`, { policyId: p.id, issueId: inc.id })).json().claim;
    await owner.patch(`/api/claims/${claim.id}`, { status: 'paid', paidCents: 1000, paidOn: today });
    const reader = await member(owner, propertyId, 'leitor@exemplo.com', 'viewer');
    const stranger = await account('outro@exemplo.com');

    expect((await reader.get(`/api/properties/${propertyId}/insurance`)).json().policies).toHaveLength(1);
    expect((await reader.patch(`/api/policies/${p.id}`, { insurer: 'Outra' })).statusCode).toBe(403);
    expect((await reader.post(`/api/claims/${claim.id}/notes`, { text: 'oi' })).statusCode).toBe(403);
    expect((await stranger.get(`/api/properties/${propertyId}/insurance`)).statusCode).toBe(404);
    expect((await stranger.get(`/api/claims/${claim.id}`)).statusCode).toBe(404);

    t.mailer.outbox.length = 0;
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: false });
    const token = tokenFromEmail(t.mailer.outbox[0]!.text);
    const buyer = await account('comprador@exemplo.com');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    expect((await buyer.get(`/api/properties/${propertyId}/insurance`)).json()).toEqual({ policies: [], claims: [] });
    expect((await buyer.get(`/api/claims/${claim.id}`)).statusCode).toBe(404);
    expect((await overview(buyer, propertyId)).totals.receivedCents).toBe(0);
    // A ocorrência é história do imóvel: continua.
    expect((await buyer.get(`/api/issues/${inc.id}`)).statusCode).toBe(200);
  });
});
