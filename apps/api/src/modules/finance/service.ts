import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lte, not, or, sql, type SQL } from 'drizzle-orm';
import {
  addDays,
  addInterval,
  addMonths,
  BILL_HORIZON_DAYS,
  expenseStatus,
  financeCategoryOfRecord,
  FINANCE_CATEGORIES,
  monthOf,
  recurrenceDates,
  type Attachment,
  type Category,
  type Expense,
  type ExpenseCategory,
  type FinanceCategory,
  type FinanceOverview,
  type IncomeCategory,
  type ForecastItem,
  type IsoDate,
  type RecordKind,
  type RecurrenceMonths,
  type RecurringExpense,
  type DataOrigin,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  budgets,
  expenses,
  incomes,
  issueQuotes,
  issues,
  maintenanceTasks,
  properties,
  recurringExpenses,
  renovations,
  serviceRecords,
  type ExpenseRow,
  type RecurringExpenseRow,
} from '../../db/schema';
import { fromPreviousOwnerSql } from '../../lib/access';
import { enqueueStorageDeletion, fileTargets } from '../../lib/storage-deletions';
import { toAttachment } from '../records/service';
import { currentIncome } from '../insurance/service';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Antes de apagar despesas: põe na fila de exclusão os comprovantes delas. O banco apaga as
 * linhas dos anexos em cascata; os arquivos saem do armazenamento pelo job de limpeza.
 */
export async function enqueueExpenseFiles(tx: Executor, where: SQL | undefined) {
  const files = await tx
    .select({ key: attachments.storageKey })
    .from(attachments)
    .innerJoin(expenses, eq(expenses.id, attachments.expenseId))
    .where(where);
  await enqueueStorageDeletion(tx, fileTargets(files.map((f) => f.key)), 'expense_deleted');
}

/** Os comprovantes de cada despesa, para a lista. */
export async function expenseFiles(db: Executor, ids: string[]): Promise<Map<string, Attachment[]>> {
  const map = new Map<string, Attachment[]>();
  if (!ids.length) return map;
  const rows = await db.select().from(attachments).where(inArray(attachments.expenseId, ids)).orderBy(asc(attachments.createdAt));
  for (const r of rows) map.set(r.expenseId!, [...(map.get(r.expenseId!) ?? []), toAttachment(r)]);
  return map;
}

/**
 * Despesas do proprietário atual. As de um dono anterior (pagas antes da venda) não aparecem
 * para quem comprou: são as contas pessoais de outra pessoa, não a história do imóvel.
 */
export const currentPeriodExpense = not(fromPreviousOwnerSql(expenses.propertyId, expenses.createdAt));

export function toExpense(e: ExpenseRow, today: IsoDate, files: Map<string, Attachment[]> = new Map()): Expense {
  return {
    id: e.id,
    propertyId: e.propertyId,
    title: e.title,
    category: e.category as ExpenseCategory | 'renovation',
    amountCents: e.amountCents,
    dueOn: e.dueOn,
    paidOn: e.paidOn,
    status: expenseStatus(e, today),
    recurringId: e.recurringId,
    renovationId: e.renovationId,
    policyId: e.policyId,
    notes: e.notes,
    origin: e.origin as DataOrigin,
    attachments: files.get(e.id) ?? [],
    createdAt: e.createdAt.toISOString(),
  };
}

export function toRecurring(r: RecurringExpenseRow, nextDueOn: IsoDate | null): RecurringExpense {
  return {
    id: r.id,
    propertyId: r.propertyId,
    title: r.title,
    category: r.category as ExpenseCategory,
    amountCents: r.amountCents,
    intervalMonths: r.intervalMonths as RecurrenceMonths,
    firstDueOn: r.firstDueOn,
    endsOn: r.endsOn,
    remindDays: r.remindDays,
    notes: r.notes,
    nextDueOn,
    yearlyCents: Math.round((r.amountCents * 12) / r.intervalMonths),
  };
}

/**
 * Gera as contas a pagar das recorrências até `today + 45 dias`. Só gera datas depois de
 * `materializedUntil`, então uma conta que a pessoa excluiu não volta; a chave única
 * (recorrência, vencimento) protege de duas execuções ao mesmo tempo.
 */
export async function materializeBills(db: Executor, today: IsoDate, propertyId?: string) {
  const horizon = addDays(today, BILL_HORIZON_DAYS);
  const rules = await db
    .select()
    .from(recurringExpenses)
    .where(
      and(
        propertyId ? eq(recurringExpenses.propertyId, propertyId) : undefined,
        or(isNull(recurringExpenses.materializedUntil), sql`${recurringExpenses.materializedUntil} < ${horizon}`),
        or(isNull(recurringExpenses.endsOn), sql`${recurringExpenses.endsOn} > coalesce(${recurringExpenses.materializedUntil}, '-infinity'::date)`),
        // Imóvel na lixeira não gera contas.
        sql`exists (select 1 from ${properties} p where p.id = ${recurringExpenses.propertyId} and p.deleted_at is null)`,
      ),
    );
  let created = 0;
  for (const rule of rules) {
    const from = rule.materializedUntil ? addDays(rule.materializedUntil, 1) : rule.firstDueOn;
    // Uma recorrência começada no passado gera no máximo um ano de contas atrasadas.
    const dates = recurrenceDates(rule, from < addDays(today, -366) ? addDays(today, -366) : from, horizon, 60);
    if (dates.length) {
      const rows = await db
        .insert(expenses)
        .values(
          dates.map((dueOn) => ({
            propertyId: rule.propertyId,
            recurringId: rule.id,
            title: rule.title,
            category: rule.category,
            amountCents: rule.amountCents,
            dueOn,
            createdById: rule.createdById,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: expenses.id });
      created += rows.length;
    }
    await db.update(recurringExpenses).set({ materializedUntil: horizon }).where(eq(recurringExpenses.id, rule.id));
  }
  return { created };
}

/**
 * A venda encerra a vida financeira do vendedor no imóvel: recorrências, contas não pagas e
 * orçamentos saem; as despesas pagas ficam, mas só no período dele (o comprador não as vê).
 */
export async function closeFinanceForTransfer(tx: Executor, propertyId: string) {
  await enqueueExpenseFiles(tx, and(eq(expenses.propertyId, propertyId), isNull(expenses.paidOn)));
  await tx.delete(expenses).where(and(eq(expenses.propertyId, propertyId), isNull(expenses.paidOn)));
  await tx.delete(recurringExpenses).where(eq(recurringExpenses.propertyId, propertyId));
  await tx.delete(budgets).where(eq(budgets.propertyId, propertyId));
}

/** Próximo vencimento não pago de cada recorrência. */
export async function nextDueByRule(db: Executor, rules: RecurringExpenseRow[], today: IsoDate) {
  const ids = rules.map((r) => r.id);
  const unpaid = ids.length
    ? await db
        .select({ recurringId: expenses.recurringId, dueOn: sql<IsoDate>`min(${expenses.dueOn})::text` })
        .from(expenses)
        .where(and(inArray(expenses.recurringId, ids), isNull(expenses.paidOn)))
        .groupBy(expenses.recurringId)
    : [];
  const first = new Map(unpaid.map((u) => [u.recurringId!, u.dueOn]));
  return new Map(
    rules.map((r) => {
      const pending = first.get(r.id);
      if (pending) return [r.id, pending];
      const after = r.materializedUntil ? addDays(r.materializedUntil, 1) : r.firstDueOn;
      const [next] = recurrenceDates(r, after < today ? today : after, addMonths(today, 24), 1);
      return [r.id, next ?? null];
    }),
  );
}

const sum = (expr: SQL) => sql<number>`coalesce(sum(${expr}), 0)::bigint`.mapWith(Number);
const MAX_FORECAST_ITEMS = 600;

/** Média dos últimos 3 valores pagos por tarefa do plano: a referência quando ela não tem estimativa. */
async function recentCostByTask(db: Executor, propertyId: string) {
  const rows = await db.execute<{ task_id: string; avg: string }>(sql`
    select task_id, round(avg(cost_cents))::bigint as avg from (
      select ${serviceRecords.taskId} as task_id, ${serviceRecords.costCents} as cost_cents,
        row_number() over (partition by ${serviceRecords.taskId} order by ${serviceRecords.performedOn} desc) as n
      from ${serviceRecords}
      where ${serviceRecords.propertyId} = ${propertyId} and ${serviceRecords.taskId} is not null
        and ${serviceRecords.costCents} is not null and ${serviceRecords.voidedAt} is null
    ) recent where n <= 3 group by task_id`);
  return new Map(rows.map((r) => [r.task_id, Number(r.avg)]));
}

/**
 * O panorama financeiro: o ano escolhido (gasto, a pagar, orçamento), as contas a pagar, os
 * últimos 12 meses e a previsão dos próximos 12, separando o confirmado do estimado.
 */
export async function financeOverview(db: Db, propertyId: string, year: number, today: IsoDate): Promise<FinanceOverview> {
  await materializeBills(db, today, propertyId);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const visible = and(eq(expenses.propertyId, propertyId), currentPeriodExpense);
  // O serviço de uma reforma concluída não soma: os pagamentos dela já estão nas despesas.
  const validRecords = and(
    eq(serviceRecords.propertyId, propertyId),
    isNull(serviceRecords.voidedAt),
    isNotNull(serviceRecords.costCents),
    isNull(serviceRecords.renovationId),
  );

  // Ano: gasto por categoria (serviços pela data em que foram feitos; despesas pela data do pagamento).
  const servicesByCat = await db
    .select({ renovation: sql<boolean>`${serviceRecords.kind} = 'renovation'`, cents: sum(sql`${serviceRecords.costCents}`) })
    .from(serviceRecords)
    .where(and(validRecords, gte(serviceRecords.performedOn, yearStart), lte(serviceRecords.performedOn, yearEnd)))
    .groupBy(sql`1`);
  const paidByCat = await db
    .select({ category: expenses.category, cents: sum(sql`${expenses.amountCents}`) })
    .from(expenses)
    .where(and(visible, gte(expenses.paidOn, yearStart), lte(expenses.paidOn, yearEnd)))
    .groupBy(expenses.category);
  const pendingByCat = await db
    .select({ category: expenses.category, cents: sum(sql`${expenses.amountCents}`) })
    .from(expenses)
    .where(and(visible, isNull(expenses.paidOn), gte(expenses.dueOn, yearStart), lte(expenses.dueOn, yearEnd)))
    .groupBy(expenses.category);
  const budgetRows = await db
    .select({ category: budgets.category, cents: budgets.amountCents })
    .from(budgets)
    .where(and(eq(budgets.propertyId, propertyId), eq(budgets.year, year)));

  const spent = new Map<FinanceCategory, number>();
  for (const s of servicesByCat) spent.set(s.renovation ? 'renovation' : 'maintenance', s.cents);
  for (const p of paidByCat) spent.set(p.category as FinanceCategory, (spent.get(p.category as FinanceCategory) ?? 0) + p.cents);
  const pending = new Map(pendingByCat.map((p) => [p.category as FinanceCategory, p.cents]));
  const budget = new Map(budgetRows.map((b) => [b.category as FinanceCategory, b.cents]));
  const byCategory = (Object.keys(FINANCE_CATEGORIES) as FinanceCategory[])
    .filter((c) => spent.get(c) || pending.get(c) || budget.has(c))
    .map((category) => ({
      category,
      spentCents: spent.get(category) ?? 0,
      pendingCents: pending.get(category) ?? 0,
      budgetCents: budget.get(category) ?? null,
    }));
  const servicesCents = (spent.get('maintenance') ?? 0) + (spent.get('renovation') ?? 0);
  const totalSpent = byCategory.reduce((s, c) => s + c.spentCents, 0);

  // Contas a pagar: atrasadas e as dos próximos 45 dias.
  const billRows = await db
    .select()
    .from(expenses)
    .where(and(visible, isNull(expenses.paidOn), lte(expenses.dueOn, addDays(today, BILL_HORIZON_DAYS))))
    .orderBy(asc(expenses.dueOn), asc(expenses.title))
    .limit(200);
  const billFiles = await expenseFiles(db, billRows.map((e) => e.id));

  // Últimos 12 meses, terminando no mês atual.
  const thisMonth = `${monthOf(today)}-01`;
  const historyStart = addMonths(thisMonth, -11);
  const serviceMonths = await db
    .select({ month: sql<string>`to_char(${serviceRecords.performedOn}, 'YYYY-MM')`, cents: sum(sql`${serviceRecords.costCents}`) })
    .from(serviceRecords)
    .where(and(validRecords, gte(serviceRecords.performedOn, historyStart), lte(serviceRecords.performedOn, today)))
    .groupBy(sql`1`);
  const expenseMonths = await db
    .select({ month: sql<string>`to_char(${expenses.paidOn}, 'YYYY-MM')`, cents: sum(sql`${expenses.amountCents}`) })
    .from(expenses)
    .where(and(visible, gte(expenses.paidOn, historyStart), lte(expenses.paidOn, today)))
    .groupBy(sql`1`);
  const history = Array.from({ length: 12 }, (_, i) => {
    const month = monthOf(addMonths(historyStart, i));
    return {
      month,
      servicesCents: serviceMonths.find((m) => m.month === month)?.cents ?? 0,
      expensesCents: expenseMonths.find((m) => m.month === month)?.cents ?? 0,
    };
  });

  // Previsão: do dia de hoje até o fim do 12º mês (o mês atual conta só o que ainda falta).
  const forecastEnd = addDays(addMonths(thisMonth, 12), -1);
  const items: ForecastItem[] = [];

  // Confirmado: contas não pagas (as atrasadas entram hoje) e orçamentos aprovados de solicitações abertas.
  const unpaid = await db
    .select()
    .from(expenses)
    .where(and(visible, isNull(expenses.paidOn), lte(expenses.dueOn, forecastEnd)))
    .orderBy(asc(expenses.dueOn));
  for (const e of unpaid) {
    const overdue = e.dueOn < today;
    items.push({
      date: overdue ? today : e.dueOn,
      title: e.title,
      category: e.category as FinanceCategory,
      cents: e.amountCents,
      source: 'bill',
      certainty: 'confirmed',
      ...(overdue && { overdue: true }),
    });
  }
  const quotes = await db
    .select({ title: issues.title, scheduledOn: issues.scheduledOn, cents: issueQuotes.amountCents })
    .from(issues)
    .innerJoin(issueQuotes, and(eq(issueQuotes.issueId, issues.id), eq(issueQuotes.status, 'approved')))
    .where(and(eq(issues.propertyId, propertyId), isNull(issues.resolvedAt)));
  for (const q of quotes) {
    const date = q.scheduledOn && q.scheduledOn >= today && q.scheduledOn <= forecastEnd ? q.scheduledOn : today;
    items.push({ date, title: q.title, category: 'maintenance', cents: q.cents, source: 'quote', certainty: 'confirmed' });
  }

  // Estimado: as próximas datas das recorrências (ainda não viraram contas) e as manutenções do plano.
  const rules = await db
    .select()
    .from(recurringExpenses)
    .where(eq(recurringExpenses.propertyId, propertyId));
  for (const r of rules) {
    const from = r.materializedUntil ? addDays(r.materializedUntil, 1) : today;
    for (const date of recurrenceDates(r, from < today ? today : from, forecastEnd, 60)) {
      items.push({ date, title: r.title, category: r.category as FinanceCategory, cents: r.amountCents, source: 'recurring', certainty: 'estimated' });
    }
  }
  const tasks = await db
    .select()
    .from(maintenanceTasks)
    .where(and(eq(maintenanceTasks.propertyId, propertyId), eq(maintenanceTasks.active, true)));
  const recent = await recentCostByTask(db, propertyId);
  let unknown = 0;
  for (const t of tasks) {
    const cents = t.estimatedCostCents ?? recent.get(t.id) ?? null;
    // Atrasada: entra hoje, uma vez; depois segue a frequência a partir da data prevista.
    let date = t.nextDueDate < today ? today : t.nextDueDate;
    if (cents === null && date <= forecastEnd) unknown++;
    for (let n = 0; date <= forecastEnd && n < 60; n++) {
      items.push({ date, title: t.title, category: 'maintenance', cents, source: 'plan', certainty: 'estimated' });
      date = addInterval(date, t.intervalValue, t.intervalUnit);
    }
  }

  // Reformas em planejamento ou em obra: o que falta do orçamento (orçamento menos tudo o que já
  // foi lançado nela, pago ou a pagar; o lançado a pagar já entrou acima como conta). Cai no fim
  // previsto da obra, ou no início previsto se ela ainda não começou; sem data, entra hoje.
  const works = await db
    .select({
      title: renovations.title,
      status: renovations.status,
      budgetCents: renovations.budgetCents,
      plannedStartOn: renovations.plannedStartOn,
      plannedEndOn: renovations.plannedEndOn,
      launchedCents: sql<number>`coalesce((select sum(e.amount_cents) from ${expenses} e where e.renovation_id = renovations.id), 0)::bigint`.mapWith(Number),
    })
    .from(renovations)
    .where(and(eq(renovations.propertyId, propertyId), inArray(renovations.status, ['planning', 'in_progress']), isNotNull(renovations.budgetCents)));
  for (const w of works) {
    const left = (w.budgetCents ?? 0) - w.launchedCents;
    if (left <= 0) continue;
    const planned = w.status === 'planning' ? (w.plannedStartOn ?? w.plannedEndOn) : w.plannedEndOn;
    const date = planned && planned > today ? planned : today;
    if (date > forecastEnd) continue;
    items.push({ date, title: w.title, category: 'renovation', cents: left, source: 'renovation', certainty: 'estimated' });
  }

  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.certainty === b.certainty ? 0 : a.certainty === 'confirmed' ? -1 : 1));
  const forecast = Array.from({ length: 12 }, (_, i) => {
    const month = monthOf(addMonths(thisMonth, i));
    const inMonth = items.filter((it) => monthOf(it.date) === month);
    const total = (c: ForecastItem['certainty']) => inMonth.filter((it) => it.certainty === c).reduce((s, it) => s + (it.cents ?? 0), 0);
    return { month, confirmedCents: total('confirmed'), estimatedCents: total('estimated') };
  });

  const budgetTotal = budgetRows.length ? budgetRows.reduce((s, b) => s + b.cents, 0) : null;
  const [received] = await db
    .select({ cents: sum(sql`${incomes.amountCents}`) })
    .from(incomes)
    .where(and(eq(incomes.propertyId, propertyId), currentIncome, gte(incomes.receivedOn, yearStart), lte(incomes.receivedOn, yearEnd)));
  return {
    year,
    today,
    totals: {
      spentCents: totalSpent,
      servicesCents,
      expensesCents: totalSpent - servicesCents,
      pendingCents: [...pending.values()].reduce((s, v) => s + v, 0),
      budgetCents: budgetTotal,
      receivedCents: received?.cents ?? 0,
      netCents: totalSpent - (received?.cents ?? 0),
    },
    byCategory,
    bills: billRows.map((e) => toExpense(e, today, billFiles)),
    history,
    forecast,
    forecastItems: items.slice(0, MAX_FORECAST_ITEMS),
    forecastUnknown: unknown,
  };
}

/** Um lançamento do histórico financeiro: serviço do histórico ou despesa. */
export interface LedgerEntry {
  id: string;
  source: 'service' | 'expense' | 'income';
  date: IsoDate;
  title: string;
  category: FinanceCategory | IncomeCategory;
  /** Área do serviço (elétrica, hidráulica...), só nos serviços. */
  serviceCategory: Category | null;
  /** null: serviço registrado sem valor (só aparece na planilha). */
  cents: number | null;
  status: 'paid' | 'pending' | 'overdue' | 'received';
  /** Pagamento de reforma: edita-se pela reforma. */
  renovationId: string | null;
  /** Aluguel recebido: o contrato. */
  leaseId: string | null;
  providerName: string | null;
  recordKind: RecordKind | null;
  planned: boolean;
  warrantyUntil: IsoDate | null;
  sealSeq: number | null;
  recurring: boolean;
  /** De onde veio o lançamento (digitado, importado ou lido por IA). Aluguéis são sempre digitados. */
  origin: DataOrigin;
  /** Arquivos juntados: comprovantes da despesa ou notas e fotos do serviço. */
  files: number;
}

/**
 * Todos os lançamentos de um período, sem duplicar: serviços com valor (pela data em que foram
 * feitos) e despesas (pela data do pagamento, ou do vencimento enquanto não pagas).
 */
export async function ledger(
  db: Db,
  propertyId: string,
  year: number | null,
  today: IsoDate,
  opts: { unpriced?: boolean } = {},
): Promise<LedgerEntry[]> {
  const range = (col: SQL | typeof serviceRecords.performedOn | typeof incomes.receivedOn) =>
    year === null ? undefined : sql`${col} between ${`${year}-01-01`}::date and ${`${year}-12-31`}::date`;
  const services = await db
    .select()
    .from(serviceRecords)
    .where(
      and(
        eq(serviceRecords.propertyId, propertyId),
        isNull(serviceRecords.voidedAt),
        isNull(serviceRecords.renovationId),
        opts.unpriced ? undefined : isNotNull(serviceRecords.costCents),
        range(serviceRecords.performedOn),
      ),
    )
    .orderBy(desc(serviceRecords.performedOn))
    .limit(5000);
  const dateOf = sql`coalesce(${expenses.paidOn}, ${expenses.dueOn})`;
  const own = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.propertyId, propertyId), currentPeriodExpense, range(dateOf)))
    .orderBy(desc(dateOf))
    .limit(5000);

  const received = await db
    .select()
    .from(incomes)
    .where(and(eq(incomes.propertyId, propertyId), currentIncome, range(incomes.receivedOn)))
    .orderBy(desc(incomes.receivedOn))
    .limit(1000);

  // Quantos arquivos cada lançamento tem (o clipe na lista).
  const fileCounts = new Map<string, number>();
  const recordIds = services.map((r) => r.id);
  const expenseIds = own.map((e) => e.id);
  if (recordIds.length || expenseIds.length) {
    const counted = await db
      .select({ id: sql<string>`coalesce(${attachments.recordId}, ${attachments.expenseId})`, n: sql<number>`count(*)::int` })
      .from(attachments)
      .where(
        or(
          recordIds.length ? inArray(attachments.recordId, recordIds) : undefined,
          expenseIds.length ? inArray(attachments.expenseId, expenseIds) : undefined,
        ),
      )
      .groupBy(sql`1`);
    for (const c of counted) fileCounts.set(c.id, c.n);
  }

  const entries: LedgerEntry[] = [
    ...services.map((r) => ({
      id: r.id,
      source: 'service' as const,
      date: r.performedOn,
      title: r.title,
      category: financeCategoryOfRecord(r.kind as RecordKind | null),
      serviceCategory: r.category as Category,
      cents: r.costCents,
      status: 'paid' as const,
      providerName: r.providerName,
      recordKind: r.kind as RecordKind | null,
      planned: r.planned,
      warrantyUntil: r.warrantyUntil,
      sealSeq: r.sealSeq,
      recurring: false,
      renovationId: null,
      leaseId: null,
      origin: r.origin as DataOrigin,
      files: fileCounts.get(r.id) ?? 0,
    })),
    ...own.map((e) => ({
      id: e.id,
      source: 'expense' as const,
      date: e.paidOn ?? e.dueOn,
      title: e.title,
      category: e.category as FinanceCategory,
      serviceCategory: null,
      cents: e.amountCents,
      status: expenseStatus(e, today),
      providerName: null,
      recordKind: null,
      planned: false,
      warrantyUntil: null,
      sealSeq: null,
      recurring: e.recurringId !== null,
      renovationId: e.renovationId,
      leaseId: null,
      origin: e.origin as DataOrigin,
      files: fileCounts.get(e.id) ?? 0,
    })),
    ...received.map((r) => ({
      id: r.id,
      source: 'income' as const,
      date: r.receivedOn,
      title: r.title,
      category: r.category as IncomeCategory,
      serviceCategory: null,
      cents: r.amountCents,
      status: 'received' as const,
      providerName: null,
      recordKind: null,
      planned: false,
      warrantyUntil: null,
      sealSeq: null,
      recurring: false,
      renovationId: null,
      leaseId: r.leaseId,
      origin: 'manual' as const,
      files: 0,
    })),
  ];
  // Mais recentes primeiro; no mesmo dia, o que foi lançado por último primeiro.
  return entries.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
