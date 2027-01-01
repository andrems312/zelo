import { describe, expect, it } from 'vitest';
import { addDays, addMonths, todayIn, type Expense, type FinanceOverview, type RecurringExpense } from '@zelo/shared';
import { runReminderScan } from '../src/modules/notifications/reminders';
import { setupTestApp, tokenFromEmail, validUser } from './helpers';

const t = setupTestApp();
const PDF = new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const today = todayIn('America/Sao_Paulo');
const year = Number(today.slice(0, 4));
type Client = Awaited<ReturnType<typeof t.client>>;

async function account(email: string) {
  const c = await t.client();
  expect((await c.post('/api/auth/register', { ...validUser, email })).statusCode).toBe(201);
  return c;
}

async function setup() {
  const owner = await account('dona@exemplo.com');
  // Apartamento sem itens marcados: o plano começa vazio e a previsão só tem o que o teste criar.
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

const overview = async (c: Client, propertyId: string, y = year) =>
  (await c.get(`/api/properties/${propertyId}/finance/overview?year=${y}`)).json().overview as FinanceOverview;

async function addExpense(c: Client, propertyId: string, body: Record<string, unknown>) {
  const res = await c.post(`/api/properties/${propertyId}/expenses`, { category: 'condo', ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().expense as Expense;
}

async function addRecurring(c: Client, propertyId: string, body: Record<string, unknown>) {
  const res = await c.post(`/api/properties/${propertyId}/recurring-expenses`, {
    title: 'Condomínio',
    category: 'condo',
    amountCents: 80000,
    intervalMonths: 1,
    ...body,
  });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().recurring as RecurringExpense;
}

const expensesOf = async (c: Client, propertyId: string) =>
  (await c.get(`/api/properties/${propertyId}/expenses`)).json().expenses as Expense[];

describe('financeiro: despesas e contas', () => {
  it('soma serviços e despesas pagas sem duplicar, e separa o que está a pagar', async () => {
    const { owner, propertyId } = await setup();
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Troca do sifão', performedOn: today, costCents: 15000, kind: 'repair' });
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Pintura da sala', performedOn: today, costCents: 250000, kind: 'renovation' });
    await addExpense(owner, propertyId, { title: 'IPTU', category: 'tax', amountCents: 120000, dueOn: today, paidOn: today });
    const bill = await addExpense(owner, propertyId, { title: 'Seguro', category: 'insurance', amountCents: 60000, dueOn: addDays(today, 10) });
    expect(bill.status).toBe('pending');

    const o = await overview(owner, propertyId);
    expect(o.totals).toMatchObject({ spentCents: 385000, servicesCents: 265000, expensesCents: 120000 });
    const cat = Object.fromEntries(o.byCategory.map((c) => [c.category, c]));
    expect(cat.maintenance!.spentCents).toBe(15000);
    expect(cat.renovation!.spentCents).toBe(250000);
    expect(cat.tax!.spentCents).toBe(120000);
    // Só conta como pendente se vence no ano escolhido.
    if (addDays(today, 10).startsWith(String(year))) expect(cat.insurance!.pendingCents).toBe(60000);
    expect(o.bills.map((b) => b.title)).toEqual(['Seguro']);
    // A previsão tem o seguro como confirmado; o histórico do mês, o que já foi pago.
    expect(o.forecastItems).toContainEqual(expect.objectContaining({ title: 'Seguro', certainty: 'confirmed', source: 'bill', cents: 60000 }));
    expect(o.history.at(-1)).toEqual({ month: today.slice(0, 7), servicesCents: 265000, expensesCents: 120000 });
  });

  it('serviço não entra como despesa avulsa, e pagamento não pode ser no futuro', async () => {
    const { owner, propertyId } = await setup();
    const asService = await owner.post(`/api/properties/${propertyId}/expenses`, {
      title: 'Conserto',
      category: 'maintenance',
      amountCents: 100,
      dueOn: today,
    });
    expect(asService.statusCode).toBe(400);
    const future = await owner.post(`/api/properties/${propertyId}/expenses`, {
      title: 'Luz',
      category: 'utilities',
      amountCents: 100,
      dueOn: today,
      paidOn: addDays(today, 2),
    });
    expect(future.statusCode).toBe(400);
    expect(future.json().error.fields.paidOn).toBeTruthy();
  });

  it('paga com outro valor, não paga duas vezes e desfaz o pagamento', async () => {
    const { owner, propertyId } = await setup();
    const bill = await addExpense(owner, propertyId, { title: 'Luz', category: 'utilities', amountCents: 20000, dueOn: addDays(today, -2) });
    expect(bill.status).toBe('overdue');
    const paid = await owner.post(`/api/expenses/${bill.id}/pay`, { paidOn: today, amountCents: 23450 });
    expect(paid.statusCode).toBe(200);
    expect(paid.json().expense).toMatchObject({ status: 'paid', amountCents: 23450, paidOn: today });
    expect((await owner.post(`/api/expenses/${bill.id}/pay`, { paidOn: today })).statusCode).toBe(409);
    const undo = await owner.post(`/api/expenses/${bill.id}/unpay`, {});
    expect(undo.json().expense.status).toBe('overdue');
    expect((await owner.delete(`/api/expenses/${bill.id}`)).statusCode).toBe(204);
    expect(await expensesOf(owner, propertyId)).toEqual([]);
  });
});

describe('financeiro: contas recorrentes', () => {
  it('gera as contas dos próximos 45 dias uma vez só, e o resto fica na previsão como estimativa', async () => {
    const { owner, propertyId } = await setup();
    const rule = await addRecurring(owner, propertyId, { firstDueOn: addDays(today, 5) });
    expect(rule.nextDueOn).toBe(addDays(today, 5));
    expect(rule.yearlyCents).toBe(960000);
    const first = await expensesOf(owner, propertyId);
    // 45 dias cobrem 1 ou 2 vencimentos mensais.
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect(first.length).toBeLessThanOrEqual(2);
    expect(first.every((e) => e.recurringId === rule.id && e.status === 'pending')).toBe(true);

    // Ver de novo não duplica.
    await owner.get(`/api/properties/${propertyId}/recurring-expenses`);
    await overview(owner, propertyId);
    expect(await expensesOf(owner, propertyId)).toHaveLength(first.length);

    const o = await overview(owner, propertyId);
    const condo = o.forecastItems.filter((i) => i.title === 'Condomínio');
    expect(condo.filter((i) => i.certainty === 'confirmed')).toHaveLength(first.length);
    // Contas geradas + estimativas = um vencimento por mês, nos 12 meses (o primeiro é daqui a 5 dias).
    expect(condo.length).toBeGreaterThanOrEqual(11);
    expect(condo.length).toBeLessThanOrEqual(12);
    expect(new Set(condo.map((i) => i.date)).size).toBe(condo.length);
    const total = o.forecast.reduce((s, m) => s + m.confirmedCents + m.estimatedCents, 0);
    expect(total).toBe(condo.length * 80000);
  });

  it('conta excluída não volta; mudar o valor atualiza as não pagas; mudar a data refaz', async () => {
    const { owner, propertyId } = await setup();
    const rule = await addRecurring(owner, propertyId, { firstDueOn: addDays(today, -40) });
    let bills = await expensesOf(owner, propertyId);
    expect(bills.length).toBeGreaterThanOrEqual(2);
    const overdue = bills.find((b) => b.status === 'overdue')!;
    await owner.post(`/api/expenses/${overdue.id}/pay`, { paidOn: today });
    const toDelete = bills.find((b) => b.status !== 'overdue' && b.id !== overdue.id)!;
    await owner.delete(`/api/expenses/${toDelete.id}`);
    await overview(owner, propertyId);
    bills = await expensesOf(owner, propertyId);
    expect(bills.find((b) => b.dueOn === toDelete.dueOn)).toBeUndefined();

    // Novo valor: a paga fica como foi; as não pagas acompanham.
    await owner.patch(`/api/recurring-expenses/${rule.id}`, { amountCents: 90000 });
    bills = await expensesOf(owner, propertyId);
    expect(bills.find((b) => b.id === overdue.id)!.amountCents).toBe(80000);
    expect(bills.filter((b) => b.status !== 'paid' && b.dueOn >= today).every((b) => b.amountCents === 90000)).toBe(true);

    // Nova data: as futuras não pagas são refeitas a partir dela; a paga continua.
    const moved = await owner.patch(`/api/recurring-expenses/${rule.id}`, { firstDueOn: addDays(today, 3) });
    expect(moved.statusCode).toBe(200);
    bills = await expensesOf(owner, propertyId);
    expect(bills.some((b) => b.id === overdue.id && b.status === 'paid')).toBe(true);
    const pending = bills.filter((b) => b.status === 'pending').map((b) => b.dueOn).sort();
    expect(pending[0]).toBe(addDays(today, 3));
    // A conta antiga ainda atrasada continua: é uma dívida real, não some porque a data mudou.
    const stillOverdue = bills.filter((b) => b.status === 'overdue');
    expect(stillOverdue).toHaveLength(1);
    expect(moved.json().recurring.nextDueOn).toBe(stillOverdue[0]!.dueOn);

    // Encerrar: saem as não pagas, a paga fica no histórico.
    expect((await owner.delete(`/api/recurring-expenses/${rule.id}`)).statusCode).toBe(204);
    bills = await expensesOf(owner, propertyId);
    expect(bills.map((b) => b.status)).toEqual(['paid']);
    expect(bills[0]!.recurringId).toBeNull();
  });

  it('dia 31 continua dia 31 depois de um mês curto', async () => {
    const { owner, propertyId } = await setup();
    // O próximo dia 31 depois de hoje: o teste não pode depender da data em que roda
    // (em 1º de janeiro, "31 de janeiro do ano que vem" já saía da previsão de 12 meses).
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    while (new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate() !== 31) d.setUTCMonth(d.getUTCMonth() + 1, 1);
    const first = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-31`;
    await addRecurring(owner, propertyId, { firstDueOn: first, intervalMonths: 1 });
    const o = await overview(owner, propertyId);
    const dates = o.forecastItems.filter((i) => i.title === 'Condomínio').map((i) => i.date);
    // Em 12 meses sempre há um mês curto seguido de um mês de 31 dias: o 31 volta depois do encurtado.
    const shortened = dates.findIndex((x) => /-(28|29|30)$/.test(x));
    expect(shortened).toBeGreaterThan(-1);
    expect(dates.slice(shortened + 1).some((x) => x.endsWith('-31'))).toBe(true);
  });

  it('recusa fim antes do começo', async () => {
    const { owner, propertyId } = await setup();
    const res = await owner.post(`/api/properties/${propertyId}/recurring-expenses`, {
      title: 'Seguro',
      category: 'insurance',
      amountCents: 1000,
      intervalMonths: 12,
      firstDueOn: today,
      endsOn: addDays(today, -1),
    });
    expect(res.statusCode).toBe(400);
  });
});

describe('financeiro: previsão e orçamento', () => {
  it('estima a manutenção do plano pela estimativa da tarefa ou pela média dos últimos serviços', async () => {
    const { owner, propertyId } = await setup();
    const withEstimate = (
      await owner.post(`/api/properties/${propertyId}/tasks`, {
        title: 'Limpar caixa d’água',
        intervalValue: 6,
        intervalUnit: 'month',
        nextDueDate: addDays(today, 20),
        estimatedCostCents: 30000,
      })
    ).json().task;
    expect(withEstimate.estimatedCostCents).toBe(30000);
    const byHistory = (
      await owner.post(`/api/properties/${propertyId}/tasks`, { title: 'Revisar ar-condicionado', intervalValue: 1, intervalUnit: 'year', nextDueDate: addDays(today, 30) })
    ).json().task;
    for (const cost of [10000, 20000]) {
      await owner.post(`/api/properties/${propertyId}/records`, { title: 'Revisão', performedOn: today, costCents: cost, taskId: byHistory.id });
    }
    await owner.post(`/api/properties/${propertyId}/tasks`, { title: 'Dedetizar', intervalValue: 1, intervalUnit: 'year', nextDueDate: addDays(today, 40) });

    const o = await overview(owner, propertyId);
    const plan = o.forecastItems.filter((i) => i.source === 'plan');
    const water = plan.filter((i) => i.title === 'Limpar caixa d’água');
    expect(water.length).toBe(2);
    expect(water.every((i) => i.cents === 30000 && i.certainty === 'estimated')).toBe(true);
    // Concluída pelos serviços, a revisão foi para o ano que vem; a estimativa é a média (R$ 150).
    const ac = plan.filter((i) => i.title === 'Revisar ar-condicionado');
    expect(ac.every((i) => i.cents === 15000)).toBe(true);
    expect(plan.find((i) => i.title === 'Dedetizar')!.cents).toBeNull();
    // As tarefas do catálogo sem valor de referência também contam como desconhecidas.
    expect(o.forecastUnknown).toBe(new Set(plan.filter((i) => i.cents === null).map((i) => i.title)).size);
    expect(o.forecastUnknown).toBeGreaterThanOrEqual(1);
  });

  it('grava o orçamento por categoria, compara com o gasto e apaga a categoria zerada', async () => {
    const { owner, propertyId } = await setup();
    await addExpense(owner, propertyId, { title: 'Condomínio', amountCents: 50000, dueOn: today, paidOn: today });
    const res = await owner.post(`/api/properties/${propertyId}/budget`, {
      year,
      items: [
        { category: 'condo', amountCents: 600000 },
        { category: 'maintenance', amountCents: 200000 },
      ],
    });
    expect(res.statusCode).toBe(200);
    let o = res.json().overview as FinanceOverview;
    expect(o.totals.budgetCents).toBe(800000);
    expect(o.byCategory.find((c) => c.category === 'condo')).toMatchObject({ spentCents: 50000, budgetCents: 600000 });
    expect(o.byCategory.find((c) => c.category === 'maintenance')).toMatchObject({ spentCents: 0, budgetCents: 200000 });

    await owner.post(`/api/properties/${propertyId}/budget`, { year, items: [{ category: 'maintenance', amountCents: null }] });
    o = await overview(owner, propertyId);
    expect(o.totals.budgetCents).toBe(600000);
    expect(o.byCategory.some((c) => c.category === 'maintenance')).toBe(false);
    // Outro ano não tem orçamento.
    expect((await overview(owner, propertyId, year + 1)).totals.budgetCents).toBeNull();
  });
});

describe('financeiro: acesso, avisos e venda', () => {
  it('quem só lê vê; editor lança; quem não é membro não acha nada', async () => {
    const { owner, propertyId } = await setup();
    const bill = await addExpense(owner, propertyId, { title: 'Condomínio', amountCents: 50000, dueOn: today });
    const rule = await addRecurring(owner, propertyId, { firstDueOn: addDays(today, 60) });
    const reader = await member(owner, propertyId, 'leitor@exemplo.com', 'viewer');
    const editor = await member(owner, propertyId, 'editor@exemplo.com', 'editor');
    const stranger = await account('outro@exemplo.com');

    expect((await reader.get(`/api/properties/${propertyId}/finance/overview`)).statusCode).toBe(200);
    expect((await reader.post(`/api/expenses/${bill.id}/pay`, { paidOn: today })).statusCode).toBe(403);
    expect((await reader.patch(`/api/recurring-expenses/${rule.id}`, { amountCents: 1 })).statusCode).toBe(403);
    expect((await reader.post(`/api/properties/${propertyId}/budget`, { year, items: [] })).statusCode).toBe(403);
    expect((await reader.post(`/api/properties/${propertyId}/expenses`, { title: 'Xis', category: 'other', amountCents: 1, dueOn: today })).statusCode).toBe(403);

    expect((await editor.post(`/api/expenses/${bill.id}/pay`, { paidOn: today })).statusCode).toBe(200);
    await addExpense(editor, propertyId, { title: 'Faxina', category: 'household', amountCents: 20000, dueOn: today, paidOn: today });

    expect((await stranger.get(`/api/properties/${propertyId}/finance/overview`)).statusCode).toBe(404);
    expect((await stranger.patch(`/api/expenses/${bill.id}`, { title: 'Xis' })).statusCode).toBe(404);
    expect((await stranger.delete(`/api/recurring-expenses/${rule.id}`)).statusCode).toBe(404);
  });

  it('avisa proprietário e editor antes do vencimento e no atraso, não quem só lê; pagar limpa o aviso', async () => {
    const { owner, propertyId } = await setup();
    const reader = await member(owner, propertyId, 'leitor@exemplo.com', 'viewer');
    await member(owner, propertyId, 'editor@exemplo.com', 'editor');
    const soon = await addExpense(owner, propertyId, { title: 'IPTU', category: 'tax', amountCents: 30000, dueOn: addDays(today, 2) });
    await addExpense(owner, propertyId, { title: 'Luz', category: 'utilities', amountCents: 12000, dueOn: addDays(today, -3) });
    await addExpense(owner, propertyId, { title: 'Seguro', category: 'insurance', amountCents: 9000, dueOn: addDays(today, 20) });
    await addExpense(owner, propertyId, { title: 'Água', category: 'utilities', amountCents: 9000, dueOn: addDays(today, -3), paidOn: today });

    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    const kinds = async (c: Client) =>
      ((await c.get('/api/notifications')).json().notifications as { kind: string; title: string }[])
        .filter((n) => n.kind.startsWith('bill_'))
        .map((n) => `${n.kind}:${n.title}`)
        .sort();
    expect(await kinds(owner)).toEqual(['bill_due_soon:IPTU', 'bill_overdue:Luz']);
    expect(await kinds(reader)).toEqual([]);
    // O e-mail do resumo diário traz as contas.
    expect(t.mailer.outbox.some((m) => m.text.includes('Contas a pagar') && m.text.includes('IPTU'))).toBe(true);

    // Rodar de novo não repete; pagar marca o aviso como lido.
    await runReminderScan({ db: t.db, mailer: t.mailer, config: (await t.appPromise).config });
    expect(await kinds(owner)).toHaveLength(2);
    await owner.post(`/api/expenses/${soon.id}/pay`, { paidOn: today });
    const unread = (await owner.get('/api/notifications?state=unread')).json().notifications as { title: string }[];
    expect(unread.map((n) => n.title)).not.toContain('IPTU');
  });

  it('na venda, o comprador não herda contas, recorrências, orçamento nem despesas do vendedor; os serviços seguem', async () => {
    const { owner, propertyId } = await setup();
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Troca do sifão', performedOn: today, costCents: 15000 });
    await addExpense(owner, propertyId, { title: 'IPTU', category: 'tax', amountCents: 120000, dueOn: today, paidOn: today });
    const unpaid = await addExpense(owner, propertyId, { title: 'Condomínio', amountCents: 80000, dueOn: addDays(today, 5) });
    await addRecurring(owner, propertyId, { firstDueOn: addDays(today, 10) });
    await owner.post(`/api/properties/${propertyId}/budget`, { year, items: [{ category: 'condo', amountCents: 900000 }] });

    t.mailer.outbox.length = 0;
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: false });
    const token = tokenFromEmail(t.mailer.outbox[0]!.text);
    const buyer = await account('comprador@exemplo.com');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);

    const o = await overview(buyer, propertyId);
    expect(o.totals).toMatchObject({ spentCents: 15000, servicesCents: 15000, expensesCents: 0, pendingCents: 0, budgetCents: null });
    expect(o.bills).toEqual([]);
    expect(o.forecastItems.filter((i) => i.source !== 'plan')).toEqual([]);
    expect(await expensesOf(buyer, propertyId)).toEqual([]);
    expect((await buyer.get(`/api/properties/${propertyId}/recurring-expenses`)).json().recurring).toEqual([]);
    expect((await buyer.patch(`/api/expenses/${unpaid.id}`, { title: 'Xis' })).statusCode).toBe(404);
    const csv = (await buyer.get(`/api/properties/${propertyId}/finance/export.csv`)).body;
    expect(csv).toContain('Troca do sifão');
    expect(csv).not.toContain('IPTU');
  });

  it('comprovante da despesa: entra na lista, só quem mexe no financeiro envia, sai com a despesa e fica com a vendedora', async () => {
    const { owner, propertyId } = await setup();
    const viewer = await member(owner, propertyId, 'leitor@exemplo.com', 'viewer');
    const iptu = await addExpense(owner, propertyId, { title: 'IPTU', category: 'tax', amountCents: 120000, dueOn: today, paidOn: today });
    const up = (c: Client, id: string) => c.upload(`/api/properties/${propertyId}/attachments?expenseId=${id}`, PDF, 'guia-iptu.pdf');

    const sent = await up(owner, iptu.id);
    expect(sent.statusCode, sent.body).toBe(201);
    const fileId = sent.json().attachment.id as string;
    expect((await up(viewer, iptu.id)).statusCode).toBe(403);
    const listed = (await expensesOf(viewer, propertyId)).find((e) => e.id === iptu.id)!;
    expect(listed.attachments.map((a) => a.filename)).toEqual(['guia-iptu.pdf']);
    expect((await viewer.get(`/api/attachments/${fileId}`)).statusCode).toBe(200);
    // A lista de lançamentos mostra o clipe.
    const entries = (await viewer.get(`/api/properties/${propertyId}/finance/entries`)).json().entries as { id: string; files: number }[];
    expect(entries.find((e) => e.id === iptu.id)!.files).toBe(1);

    // Excluir a despesa leva o comprovante junto (linha e arquivo).
    const luz = await addExpense(owner, propertyId, { title: 'Luz', category: 'utilities', amountCents: 9000, dueOn: today, paidOn: today });
    const luzFile = (await up(owner, luz.id)).json().attachment.id as string;
    const [row] = await t.sql`select storage_key from attachments where id = ${luzFile}`;
    expect((await owner.delete(`/api/expenses/${luz.id}`)).statusCode).toBe(204);
    expect((await owner.get(`/api/attachments/${luzFile}`)).statusCode).toBe(404);
    expect(await t.storage.hash(row!.storage_key)).toBeNull();

    // Na venda, as despesas da vendedora (e os comprovantes) não passam ao comprador.
    t.mailer.outbox.length = 0;
    await owner.post(`/api/properties/${propertyId}/transfer`, { email: 'comprador@exemplo.com', keepAccess: false });
    const token = tokenFromEmail(t.mailer.outbox[0]!.text);
    const buyer = await account('comprador@exemplo.com');
    expect((await buyer.post('/api/invites/accept', { token, confirmTransfer: true })).statusCode).toBe(200);
    expect((await buyer.get(`/api/attachments/${fileId}`)).statusCode).toBe(404);
    expect((await up(buyer, iptu.id)).statusCode).toBe(403);
  });

  it('exporta serviços e despesas numa planilha só, com origem e situação', async () => {
    const { owner, propertyId } = await setup();
    await owner.post(`/api/properties/${propertyId}/records`, { title: 'Troca do sifão', performedOn: today, costCents: 15000 });
    await addExpense(owner, propertyId, { title: '=HYPERLINK("x")', category: 'tax', amountCents: 120050, dueOn: today, paidOn: today });
    await addExpense(owner, propertyId, { title: 'Seguro', category: 'insurance', amountCents: 60000, dueOn: addMonths(today, 1) });
    const res = await owner.get(`/api/properties/${propertyId}/finance/export.csv`);
    expect(res.headers['content-type']).toContain('text/csv');
    const lines = res.body.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines[0]).toBe('Data;Descrição;Origem;Categoria;Área do serviço;Prestador;Valor (R$);Situação;Tipo;Garantia até;Selo nº');
    expect(lines).toHaveLength(4);
    expect(lines.find((l) => l.includes('sifão'))).toContain('Serviço (histórico);Manutenção e consertos;Outros;;150,00;Pago;Corretiva / avulsa');
    expect(lines.find((l) => l.includes('HYPERLINK'))).toMatch(/^[^;]+;"'=HYPERLINK/);
    expect(lines.find((l) => l.includes('Seguro'))).toContain('Despesa;Seguro;;;600,00;A pagar');
  });
});

