import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { AlertTriangle, CalendarClock, Download, Paperclip, Pencil, Plus, Repeat, Target, Wallet } from 'lucide-react';
import {
  CATEGORIES,
  FINANCE_CATEGORIES,
  INCOME_CATEGORIES,
  type FinanceCategory,
  type IncomeCategory,
  RECURRENCE_MONTHS,
  formatMoney,
  todayIn,
  type Expense,
  type FinanceOverview,
  type ForecastItem,
  type RecurringExpense,
} from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { formatIsoDate, formatMonth, relativeDue } from '@/features/properties/ui';
import { ImportLink, OriginChip } from '@/features/imports/ui';
import { financeQuery } from '@/features/sharing/queries';
import { ServiceAnalysis } from '@/features/sharing/finance-tab';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { BudgetDialog, ExpenseDialog, PayDialog, RecurringDialog } from './forms';
import { entriesQuery, expensesQuery, financeCsvUrl, overviewQuery, recurringQuery, type LedgerEntry } from './queries';

/*
 * Três séries, que nunca se confundem: o que já foi pago (cinza escuro, à esquerda de hoje),
 * o confirmado (contas e orçamentos aprovados, verde cheio) e o estimado (verde listrado:
 * a listra é o sinal de "ainda não é certo", além da cor e da legenda).
 */
const COLORS = { paid: '#57534e', confirmed: '#1f8a70' } as const;
const HATCH = `repeating-linear-gradient(135deg, ${COLORS.confirmed}55 0 3px, ${COLORS.confirmed}22 3px 6px)`;
const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthLabel = (month: string) => MONTHS[Number(month.slice(5, 7)) - 1]!;

type Modal =
  | { kind: 'expense'; expense?: Expense }
  | { kind: 'pay'; expense: Expense }
  | { kind: 'recurring'; rule?: RecurringExpense }
  | { kind: 'budget' }
  | null;

export function FinanceTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const today = todayIn();
  const currentYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [modal, setModal] = useState<Modal>(null);
  const navigate = useNavigate();
  // Pagamento de reforma se edita pela reforma (a categoria dela não existe numa despesa avulsa).
  const openRenovations = () => void navigate({ to: '/app/imoveis/$propertyId', params: { propertyId }, search: { aba: 'reformas' } });
  const overview = useQuery(overviewQuery(propertyId, year));
  const lastYear = useQuery({ ...overviewQuery(propertyId, year - 1), enabled: modal?.kind === 'budget' });
  const recurring = useQuery(recurringQuery(propertyId));
  const expenses = useQuery(expensesQuery(propertyId));
  // Os anos com serviços registrados; o atual e o próximo (para planejar o orçamento) sempre aparecem.
  const serviceYears = useQuery(financeQuery(propertyId, null));
  const years = useMemo(() => {
    const set = new Set([currentYear + 1, currentYear, ...(serviceYears.data?.years ?? [])]);
    for (const e of expenses.data ?? []) set.add(Number((e.paidOn ?? e.dueOn).slice(0, 4)));
    return [...set].filter((y) => y >= 2000).sort((a, b) => b - a);
  }, [currentYear, serviceYears.data, expenses.data]);
  const byId = useMemo(() => new Map((expenses.data ?? []).map((e) => [e.id, e])), [expenses.data]);

  if (overview.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando gastos" />
      </div>
    );
  }
  if (overview.isError) return <Alert tone="error">{errorMessage(overview.error)}</Alert>;
  const o = overview.data;
  const nothingYet = (recurring.data?.length ?? 0) === 0 && (expenses.data?.length ?? 0) === 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="finance-year" className="sr-only">
          Ano
        </label>
        <select
          id="finance-year"
          value={year}
          onChange={(e) => setYear(Number(e.target.value))}
          className="h-10 rounded-md bg-white px-2 text-sm font-medium text-stone-800 ring-1 ring-stone-300 ring-inset focus:ring-2 focus:ring-brand-600 focus:outline-none"
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
              {y === currentYear + 1 ? ' (planejar)' : ''}
            </option>
          ))}
        </select>
        <a
          href={financeCsvUrl(propertyId, year)}
          download
          className={buttonClass({ variant: 'secondary', size: 'sm', className: 'h-10' })}
          aria-label={`Exportar planilha de ${year}`}
        >
          <Download className="size-4" aria-hidden /> <span className="hidden sm:inline">Planilha</span>
        </a>
        {canEdit && (
          <div className="ml-auto flex gap-2">
            <ImportLink propertyId={propertyId} kind="gastos" className="h-10" />
            <Button className="h-10" size="sm" onClick={() => setModal({ kind: 'expense' })}>
              <Plus className="size-4" aria-hidden /> Nova despesa
            </Button>
          </div>
        )}
      </div>

      {nothingYet && canEdit && (
        <Card className="p-5 sm:p-6">
          <div className="flex gap-4">
            <span className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700 sm:flex">
              <Wallet className="size-5" aria-hidden />
            </span>
            <div className="min-w-0">
              <h2 className="font-semibold text-stone-900">Todos os custos do imóvel num lugar só</h2>
              <p className="mt-1 text-sm text-stone-600">
                Os serviços do Histórico já entram aqui com o valor pago. Cadastre também as contas fixas (condomínio,
                IPTU, seguro) para ver o custo real do ano, receber aviso antes de cada vencimento e prever os próximos
                12 meses.
              </p>
              <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                <Button size="sm" onClick={() => setModal({ kind: 'recurring' })}>
                  <Repeat className="size-4" aria-hidden /> Cadastrar conta recorrente
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setModal({ kind: 'expense' })}>
                  Lançar uma despesa
                </Button>
              </div>
            </div>
          </div>
        </Card>
      )}

      <Bills overview={o} canEdit={canEdit} onPay={(expense) => setModal({ kind: 'pay', expense })} onEdit={(expense) => (expense.renovationId ? openRenovations() : setModal({ kind: 'expense', expense }))} />

      <Summary overview={o} />

      <Timeline overview={o} />

      <Budget overview={o} canEdit={canEdit} onEdit={() => setModal({ kind: 'budget' })} />

      <RecurringList
        rules={recurring.data}
        today={o.today}
        canEdit={canEdit}
        onAdd={() => setModal({ kind: 'recurring' })}
        onEdit={(rule) => setModal({ kind: 'recurring', rule })}
      />

      <Entries
        propertyId={propertyId}
        year={year}
        canEdit={canEdit}
        onEdit={(id) => {
          const expense = byId.get(id);
          if (expense?.renovationId) openRenovations();
          else if (expense) setModal({ kind: 'expense', expense });
        }}
      />

      <ServiceAnalysis propertyId={propertyId} year={year} />

      {modal?.kind === 'expense' && (
        <ExpenseDialog
          key={modal.expense?.id ?? 'new'}
          propertyId={propertyId}
          expense={modal.expense}
          // Os comprovantes mudam com a janela aberta: lê a versão atual da despesa.
          attachments={modal.expense && (byId.get(modal.expense.id) ?? o.bills.find((b) => b.id === modal.expense!.id) ?? modal.expense).attachments}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === 'pay' && <PayDialog key={modal.expense.id} expense={modal.expense} onClose={() => setModal(null)} />}
      {modal?.kind === 'recurring' && (
        <RecurringDialog key={modal.rule?.id ?? 'new'} propertyId={propertyId} rule={modal.rule} onClose={() => setModal(null)} />
      )}
      {modal?.kind === 'budget' && (
        <BudgetDialog propertyId={propertyId} overview={o} lastYear={lastYear.data} onClose={() => setModal(null)} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Contas a pagar
// ---------------------------------------------------------------------------

function Bills({
  overview,
  canEdit,
  onPay,
  onEdit,
}: {
  overview: FinanceOverview;
  canEdit: boolean;
  onPay: (e: Expense) => void;
  onEdit: (e: Expense) => void;
}) {
  const bills = overview.bills;
  if (bills.length === 0) return null;
  const overdue = bills.filter((b) => b.status === 'overdue');
  const total = bills.reduce((s, b) => s + b.amountCents, 0);
  return (
    <Card>
      <CardHeader
        title="Contas a pagar"
        description={
          overdue.length
            ? `${overdue.length} ${overdue.length === 1 ? 'atrasada' : 'atrasadas'} · ${formatMoney(total)} nos próximos 45 dias`
            : `${formatMoney(total)} nos próximos 45 dias`
        }
      />
      <ul className="divide-y divide-stone-100">
        {bills.map((b) => (
          <li key={b.id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
            <button
              type="button"
              className="min-w-0 flex-1 text-left disabled:cursor-default"
              onClick={() => onEdit(b)}
              disabled={!canEdit}
            >
              <p className="truncate font-medium text-stone-900">{b.title}</p>
              <p className={cn('text-[13px]', b.status === 'overdue' ? 'font-medium text-red-700' : 'text-stone-500')}>
                {b.status === 'overdue' ? 'Atrasada · venceu ' : 'Vence '}
                {formatIsoDate(b.dueOn, false)} ({relativeDue(b.dueOn, overview.today).toLowerCase()})
              </p>
            </button>
            <span className="shrink-0 font-semibold text-stone-900 tabular-nums">{formatMoney(b.amountCents)}</span>
            {canEdit && (
              <Button size="sm" variant={b.status === 'overdue' ? 'primary' : 'secondary'} onClick={() => onPay(b)}>
                Pagar
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Resumo do ano
// ---------------------------------------------------------------------------

function Stat({ label, value, detail, tone }: { label: string; value: string; detail?: React.ReactNode; tone?: 'warn' }) {
  return (
    <Card className="p-4 sm:p-5">
      <p className="text-[13px] text-stone-500">{label}</p>
      <p className={cn('mt-1 text-xl font-bold tracking-tight tabular-nums sm:text-2xl lg:text-xl xl:text-2xl', tone === 'warn' ? 'text-red-700' : 'text-stone-900')}>
        {value}
      </p>
      {detail && <p className="mt-1 text-[13px] text-stone-500">{detail}</p>}
    </Card>
  );
}

function Summary({ overview: o }: { overview: FinanceOverview }) {
  const t = o.totals;
  const next12 = o.forecast.reduce((s, m) => s + m.confirmedCents + m.estimatedCents, 0);
  const confirmed = o.forecast.reduce((s, m) => s + m.confirmedCents, 0);
  const used = t.budgetCents ? Math.round((t.spentCents / t.budgetCents) * 100) : null;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat
        label={`Gasto em ${o.year}`}
        value={formatMoney(t.spentCents)}
        detail={
          t.receivedCents > 0
            ? `${formatMoney(t.receivedCents)} em entradas · líquido ${formatMoney(t.netCents)}`
            : `${formatMoney(t.servicesCents)} em serviços · ${formatMoney(t.expensesCents)} em despesas`
        }
      />
      <Stat label={`A pagar em ${o.year}`} value={formatMoney(t.pendingCents)} detail="contas já lançadas, ainda não pagas" />
      <Stat
        label="Orçamento"
        value={used === null ? '—' : `${used}%`}
        tone={used !== null && used > 100 ? 'warn' : undefined}
        detail={t.budgetCents ? `usado de ${formatMoney(t.budgetCents)}` : `sem orçamento para ${o.year}`}
      />
      <Stat label="Próximos 12 meses" value={formatMoney(next12)} detail={`${formatMoney(confirmed)} confirmado, o resto estimado`} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Histórico e previsão
// ---------------------------------------------------------------------------

interface Bar {
  month: string;
  paid: number;
  confirmed: number;
  estimated: number;
}

function Legend({ view }: { view: 'past' | 'next' }) {
  const items =
    view === 'past'
      ? [{ label: 'Pago', style: { background: COLORS.paid } }]
      : [
          { label: 'Confirmado (contas lançadas, orçamentos aprovados)', style: { background: COLORS.confirmed } },
          { label: 'Estimado (recorrências e plano de manutenção)', style: { background: HATCH, boxShadow: `inset 0 0 0 1px ${COLORS.confirmed}` } },
        ];
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-stone-600">
      {items.map((i) => (
        <li key={i.label} className="inline-flex items-center gap-1.5">
          <span className="size-3 rounded-[3px]" style={i.style} aria-hidden />
          {i.label}
        </li>
      ))}
    </ul>
  );
}

function Timeline({ overview: o }: { overview: FinanceOverview }) {
  const [view, setView] = useState<'next' | 'past'>('next');
  const thisMonth = o.today.slice(0, 7);
  const bars: Bar[] =
    view === 'past'
      ? o.history.map((h) => ({ month: h.month, paid: h.servicesCents + h.expensesCents, confirmed: 0, estimated: 0 }))
      : o.forecast.map((f) => ({ month: f.month, paid: 0, confirmed: f.confirmedCents, estimated: f.estimatedCents }));
  const [selected, setSelected] = useState<string | null>(null);
  const active = selected && bars.some((b) => b.month === selected) ? selected : view === 'next' ? thisMonth : null;
  const max = Math.max(...bars.map((b) => b.paid + b.confirmed + b.estimated), 1);
  const HEIGHT = 150;
  const detailId = useId();

  return (
    <Card>
      <CardHeader
        title={view === 'next' ? 'Previsão dos próximos 12 meses' : 'Últimos 12 meses'}
        description={
          view === 'next'
            ? 'O que já está certo e o que é estimativa. Toque num mês para ver o que entra nele.'
            : 'O que foi pago: serviços do Histórico e despesas.'
        }
        action={
          <div className="inline-flex rounded-lg bg-stone-100 p-0.5 text-[13px] font-medium" role="group" aria-label="Período do gráfico">
            {(
              [
                ['past', 'Histórico'],
                ['next', 'Previsão'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={view === key}
                onClick={() => {
                  setView(key);
                  setSelected(null);
                }}
                className={cn('rounded-md px-3 py-1.5', view === key ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600')}
              >
                {label}
              </button>
            ))}
          </div>
        }
      />
      <div className="space-y-4 p-5 sm:p-6">
        <Legend view={view} />
        <div className="flex items-end gap-[3px]" style={{ height: HEIGHT }} role="group" aria-label="Gastos por mês">
          {bars.map((b) => {
            const total = b.paid + b.confirmed + b.estimated;
            const isActive = active === b.month;
            const h = (v: number) => (v > 0 ? Math.max((v / max) * HEIGHT, 3) : 0);
            const label =
              view === 'past'
                ? `${formatMonth(b.month)}: pago ${formatMoney(b.paid)}`
                : `${formatMonth(b.month)}: ${formatMoney(b.confirmed)} confirmado e ${formatMoney(b.estimated)} estimado`;
            return (
              <button
                key={b.month}
                type="button"
                onClick={() => setSelected(b.month)}
                aria-label={label}
                aria-pressed={isActive}
                aria-controls={view === 'next' ? detailId : undefined}
                className={cn(
                  'flex h-full min-w-0 flex-1 flex-col items-stretch justify-end rounded-sm px-[1px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-600',
                  isActive && 'bg-stone-100',
                )}
              >
                {total === 0 && <span className="h-[2px] rounded-full bg-stone-200" aria-hidden />}
                {b.estimated > 0 && (
                  <span
                    className="rounded-t-[3px]"
                    style={{ height: h(b.estimated), background: HATCH, boxShadow: `inset 0 0 0 1px ${COLORS.confirmed}` }}
                    aria-hidden
                  />
                )}
                {b.confirmed > 0 && (
                  <span className={cn(b.estimated > 0 ? '' : 'rounded-t-[3px]')} style={{ height: h(b.confirmed), background: COLORS.confirmed }} aria-hidden />
                )}
                {b.paid > 0 && <span className="rounded-t-[3px]" style={{ height: h(b.paid), background: COLORS.paid }} aria-hidden />}
              </button>
            );
          })}
        </div>
        <div className="-mt-2 flex gap-[3px] text-center text-[11px] text-stone-500" aria-hidden>
          {bars.map((b, i) => (
            <span key={b.month} className={cn('min-w-0 flex-1 truncate', i % 2 === 1 && 'invisible sm:visible', b.month === thisMonth && 'font-semibold text-stone-800')}>
              {monthLabel(b.month)}
            </span>
          ))}
        </div>
        {view === 'next' && active && <MonthDetail id={detailId} overview={o} month={active} />}
        {view === 'past' && active && (
          <p className="text-sm text-stone-700">
            {formatMonth(active)}: <strong className="tabular-nums">{formatMoney(bars.find((b) => b.month === active)?.paid ?? 0)}</strong> pagos.
          </p>
        )}
        {view === 'next' && o.forecastUnknown > 0 && (
          <p className="flex gap-2 text-[13px] text-stone-500">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />
            {o.forecastUnknown === 1 ? 'Uma tarefa do plano' : `${o.forecastUnknown} tarefas do plano`} sem valor de referência{' '}
            {o.forecastUnknown === 1 ? 'ficou' : 'ficaram'} fora da soma. Informe o custo estimado na tarefa (aba Plano) ou
            registre o valor pago ao concluir.
          </p>
        )}
      </div>
    </Card>
  );
}

const SOURCE_LABEL: Record<ForecastItem['source'], string> = {
  bill: 'Conta lançada',
  quote: 'Orçamento aprovado',
  recurring: 'Conta recorrente',
  plan: 'Plano de manutenção',
  renovation: 'Restante do orçamento da reforma',
};

function MonthDetail({ id, overview: o, month }: { id: string; overview: FinanceOverview; month: string }) {
  const items = o.forecastItems.filter((i) => i.date.startsWith(month));
  const m = o.forecast.find((f) => f.month === month);
  return (
    <div id={id} className="rounded-lg bg-stone-50 p-4" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold text-stone-900 first-letter:uppercase">
          {formatMonth(month)}
          {month === o.today.slice(0, 7) && <span className="font-normal text-stone-500"> · daqui até o fim do mês</span>}
        </p>
        {m && (
          <p className="text-[13px] text-stone-600 tabular-nums">
            {formatMoney(m.confirmedCents)} confirmado · {formatMoney(m.estimatedCents)} estimado
          </p>
        )}
      </div>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-stone-500">Nada previsto neste mês.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {items.map((i, n) => (
            <li key={`${i.source}-${i.title}-${i.date}-${n}`} className="flex items-start gap-3 text-sm">
              <span
                className={cn(
                  'mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset',
                  i.certainty === 'confirmed' ? 'bg-brand-50 text-brand-800 ring-brand-200' : 'bg-white text-stone-600 ring-stone-300 ring-dashed',
                )}
              >
                {i.certainty === 'confirmed' ? 'Confirmado' : 'Estimado'}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block break-words text-stone-900">{i.title}</span>
                <span className={cn('text-[12px]', i.overdue ? 'font-medium text-red-700' : 'text-stone-500')}>
                  {i.overdue ? 'Atrasada' : formatIsoDate(i.date, false)} · {SOURCE_LABEL[i.source]}
                </span>
              </span>
              <span className="shrink-0 font-medium text-stone-900 tabular-nums">{i.cents === null ? 'sem valor' : formatMoney(i.cents)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Orçamento
// ---------------------------------------------------------------------------

function Budget({ overview: o, canEdit, onEdit }: { overview: FinanceOverview; canEdit: boolean; onEdit: () => void }) {
  const rows = o.byCategory.filter((c) => c.spentCents > 0 || c.pendingCents > 0 || c.budgetCents !== null);
  const hasBudget = o.totals.budgetCents !== null;
  return (
    <Card>
      <CardHeader
        title={`Por categoria em ${o.year}`}
        description={hasBudget ? 'Gasto e a pagar comparados com o orçamento do ano.' : 'Defina um orçamento para acompanhar o quanto já foi usado.'}
        action={
          canEdit && (
            <Button size="sm" variant="secondary" onClick={onEdit}>
              <Target className="size-4" aria-hidden /> {hasBudget ? 'Orçamento' : 'Definir orçamento'}
            </Button>
          )
        }
      />
      <div className="p-5 sm:p-6">
        {rows.length === 0 ? (
          <p className="text-sm text-stone-500">Nenhum gasto nem orçamento em {o.year}.</p>
        ) : (
          <ul className="space-y-4">
            {rows.map((c) => {
              const budget = c.budgetCents;
              const scale = Math.max(budget ?? 0, c.spentCents + c.pendingCents, 1);
              const over = budget !== null && c.spentCents > budget;
              const willOver = budget !== null && !over && c.spentCents + c.pendingCents > budget;
              return (
                <li key={c.category}>
                  <div className="flex items-baseline justify-between gap-3 text-sm">
                    <span className="min-w-0 text-stone-800">{FINANCE_CATEGORIES[c.category]}</span>
                    {budget !== null && (
                      <span className={cn('shrink-0 text-[13px] font-semibold tabular-nums', over ? 'text-red-700' : 'text-stone-600')}>
                        {Math.round((c.spentCents / Math.max(budget, 1)) * 100)}%
                      </span>
                    )}
                  </div>
                  <div className="relative mt-1.5 h-2.5 overflow-hidden rounded-full bg-stone-100" aria-hidden>
                    <div
                      className="absolute inset-y-0 left-0"
                      style={{ width: `${((c.spentCents + c.pendingCents) / scale) * 100}%`, background: HATCH }}
                    />
                    <div
                      className="absolute inset-y-0 left-0 rounded-full"
                      style={{
                        width: `${(c.spentCents / scale) * 100}%`,
                        background: over ? '#b91c1c' : budget === null ? '#a8a29e' : COLORS.confirmed,
                      }}
                    />
                    {budget !== null && budget < scale && (
                      <div className="absolute inset-y-0 w-0.5 bg-stone-800" style={{ left: `${(budget / scale) * 100}%` }} />
                    )}
                  </div>
                  <p className="mt-1 text-[13px] text-stone-600 tabular-nums">
                    <strong className={cn(over ? 'text-red-700' : 'text-stone-900')}>{formatMoney(c.spentCents)}</strong>
                    {budget !== null ? ` de ${formatMoney(budget)}` : ' · sem orçamento'}
                    {c.pendingCents > 0 && ` · ${formatMoney(c.pendingCents)} a pagar`}
                  </p>
                  {(over || willOver) && (
                    <p className="mt-0.5 text-[12px] font-medium text-red-700">
                      {over ? `Passou ${formatMoney(c.spentCents - budget!)} do orçamento.` : 'Com o que falta pagar, passa do orçamento.'}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Contas recorrentes
// ---------------------------------------------------------------------------

function RecurringList({
  rules,
  today,
  canEdit,
  onAdd,
  onEdit,
}: {
  rules: RecurringExpense[] | undefined;
  today: string;
  canEdit: boolean;
  onAdd: () => void;
  onEdit: (r: RecurringExpense) => void;
}) {
  if (!rules || (rules.length === 0 && !canEdit)) return null;
  const yearly = rules.reduce((s, r) => s + r.yearlyCents, 0);
  return (
    <Card>
      <CardHeader
        title="Contas recorrentes"
        description={rules.length ? `${formatMoney(yearly)} por ano, somadas.` : 'Condomínio, IPTU, seguro, internet: cadastre uma vez e o Zelo lembra de cada vencimento.'}
        action={
          canEdit && (
            <Button size="sm" variant="secondary" onClick={onAdd}>
              <Plus className="size-4" aria-hidden /> Nova
            </Button>
          )
        }
      />
      {rules.length > 0 && (
        <ul className="divide-y divide-stone-100">
          {rules.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                onClick={() => onEdit(r)}
                disabled={!canEdit}
                className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-stone-50 disabled:cursor-default disabled:hover:bg-transparent sm:px-6"
              >
                <Repeat className="size-4 shrink-0 text-stone-400" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-stone-900">{r.title}</span>
                  <span className="text-[13px] text-stone-500">
                    {RECURRENCE_MONTHS[r.intervalMonths]} · {FINANCE_CATEGORIES[r.category]}
                    {!r.nextDueOn
                      ? ' · encerrada'
                      : r.nextDueOn < today
                        ? ` · conta de ${formatIsoDate(r.nextDueOn, false)} em atraso`
                        : ` · próxima ${formatIsoDate(r.nextDueOn, false)}`}
                  </span>
                </span>
                <span className="shrink-0 font-semibold text-stone-900 tabular-nums">{formatMoney(r.amountCents)}</span>
                {canEdit && <Pencil className="size-4 shrink-0 text-stone-400" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Lançamentos do ano
// ---------------------------------------------------------------------------

const STATUS = {
  pending: { label: 'A pagar', className: 'bg-amber-50 text-amber-900 ring-amber-200' },
  overdue: { label: 'Atrasada', className: 'bg-red-50 text-red-800 ring-red-200' },
} as const;

function Entries({ propertyId, year, canEdit, onEdit }: { propertyId: string; year: number; canEdit: boolean; onEdit: (id: string) => void }) {
  const [filter, setFilter] = useState<'all' | 'service' | 'expense' | 'income'>('all');
  const [limit, setLimit] = useState(30);
  const entries = useQuery(entriesQuery(propertyId, year));
  const hasIncome = (entries.data ?? []).some((e) => e.source === 'income');
  const list = (entries.data ?? []).filter((e) => filter === 'all' || e.source === filter);
  const total = list.filter((e) => e.status === 'paid').reduce((s, e) => s + e.cents, 0);
  const received = list.filter((e) => e.status === 'received').reduce((s, e) => s + e.cents, 0);

  return (
    <Card>
      <CardHeader
        title={`Lançamentos de ${year}`}
        description={
          entries.data
            ? `${list.length} ${list.length === 1 ? 'lançamento' : 'lançamentos'} · ${formatMoney(total)} pagos${received ? ` · ${formatMoney(received)} recebidos` : ''}`
            : undefined
        }
        action={
          <div className="inline-flex rounded-lg bg-stone-100 p-0.5 text-[13px] font-medium" role="group" aria-label="Filtrar lançamentos">
            {(
              [
                ['all', 'Tudo'],
                ['service', 'Serviços'],
                ['expense', 'Despesas'],
                ...(hasIncome ? ([['income', 'Recebidos']] as const) : []),
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className={cn('rounded-md px-2.5 py-1.5', filter === key ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600')}
              >
                {label}
              </button>
            ))}
          </div>
        }
      />
      {entries.isPending ? (
        <div className="flex justify-center py-8 text-brand-700">
          <Spinner className="size-5" label="Carregando lançamentos" />
        </div>
      ) : entries.isError ? (
        <div className="p-5">
          <Alert tone="error">{errorMessage(entries.error)}</Alert>
        </div>
      ) : list.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-stone-500 sm:px-6">Nenhum lançamento em {year}.</p>
      ) : (
        <>
          <ul className="divide-y divide-stone-100">
            {list.slice(0, limit).map((e) => (
              <EntryRow key={`${e.source}-${e.id}`} entry={e} canEdit={canEdit} onEdit={onEdit} />
            ))}
          </ul>
          {list.length > limit && (
            <div className="border-t border-stone-100 p-3 text-center">
              <Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + 50)}>
                Mostrar mais ({list.length - limit})
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function EntryRow({ entry: e, canEdit, onEdit }: { entry: LedgerEntry; canEdit: boolean; onEdit: (id: string) => void }) {
  const editable = canEdit && e.source === 'expense';
  const detail = [
    formatIsoDate(e.date),
    e.source === 'income' ? INCOME_CATEGORIES[e.category as IncomeCategory] : FINANCE_CATEGORIES[e.category as FinanceCategory],
    e.serviceCategory && e.serviceCategory !== 'other' ? CATEGORIES[e.serviceCategory] : null,
    e.providerName,
  ]
    .filter(Boolean)
    .join(' · ');
  const content = (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-medium text-stone-900">{e.title}</span>
          {e.recurring && <Repeat className="size-3.5 shrink-0 text-stone-400" aria-label="Conta recorrente" />}
          {e.source === 'service' && <CalendarClock className="size-3.5 shrink-0 text-stone-400" aria-label="Serviço do Histórico" />}
          {e.files > 0 && (
            <Paperclip
              className="size-3.5 shrink-0 text-stone-400"
              aria-label={e.files === 1 ? 'Com comprovante' : `Com ${e.files} arquivos`}
            />
          )}
          <OriginChip origin={e.origin} />
        </span>
        <span className="block truncate text-[13px] text-stone-500">{detail}</span>
      </span>
      {(e.status === 'pending' || e.status === 'overdue') && (
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset', STATUS[e.status].className)}>
          {STATUS[e.status].label}
        </span>
      )}
      <span
        className={cn(
          'shrink-0 font-semibold tabular-nums',
          e.status === 'received' ? 'text-brand-700' : e.status === 'paid' ? 'text-stone-900' : 'text-stone-500',
        )}
      >
        {e.status === 'received' && <span className="sr-only">Recebido: </span>}
        {e.status === 'received' ? `+ ${formatMoney(e.cents)}` : formatMoney(e.cents)}
      </span>
    </>
  );
  return (
    <li>
      {editable ? (
        <button type="button" onClick={() => onEdit(e.id)} className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-stone-50 sm:px-6">
          {content}
        </button>
      ) : (
        <div className="flex items-center gap-3 px-5 py-3 sm:px-6">{content}</div>
      )}
    </li>
  );
}
