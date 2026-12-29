import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { CalendarClock, ChevronRight, ClipboardList, Plus, Siren, Wallet } from 'lucide-react';
import {
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  formatMoney,
  isActiveIssue,
  todayIn,
  type IsoDate,
  type Issue,
  type IssuePriority,
  type IssueStatus,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/misc';
import { CategoryIcon, EmptyState, formatIsoDate } from '@/features/properties/ui';
import { cn } from '@/lib/cn';
import type { IssueFilter } from './queries';

const STATUS_STYLE: Record<IssueStatus, string> = {
  open: 'bg-stone-100 text-stone-700 ring-stone-200',
  awaiting_quote: 'bg-sky-50 text-sky-800 ring-sky-200',
  awaiting_approval: 'bg-amber-50 text-amber-800 ring-amber-200',
  approved: 'bg-violet-50 text-violet-800 ring-violet-200',
  in_progress: 'bg-blue-50 text-blue-800 ring-blue-200',
  done: 'bg-brand-50 text-brand-800 ring-brand-200',
  canceled: 'bg-stone-50 text-stone-500 ring-stone-200',
};

const badge = 'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset';

/** Situação da solicitação, sempre com o texto (a cor só reforça). */
export function IssueStatusBadge({ status, className }: { status: IssueStatus; className?: string }) {
  return <span className={cn(badge, STATUS_STYLE[status], className)}>{ISSUE_STATUSES[status]}</span>;
}

/** Só aparece quando foge do normal: "Urgente" chama a atenção, "Baixa" fica discreta. */
export function PriorityBadge({ priority, className }: { priority: IssuePriority; className?: string }) {
  if (priority === 'normal') return null;
  return (
    <span
      className={cn(
        badge,
        priority === 'high' ? 'bg-red-50 text-red-800 ring-red-200' : 'bg-white text-stone-500 ring-stone-200',
        className,
      )}
    >
      {priority === 'high' ? 'Urgente' : `Prioridade ${ISSUE_PRIORITIES.low.toLowerCase()}`}
    </span>
  );
}

/** Marca de ocorrência (sinistro, dano), diferente de um pedido de conserto comum. */
export function IncidentBadge({ className }: { className?: string }) {
  return (
    <span className={cn(badge, 'gap-1 bg-orange-50 text-orange-800 ring-orange-200', className)}>
      <Siren className="size-3" aria-hidden /> Ocorrência
    </span>
  );
}

/** "Aconteceu em 12 jan às 14:30". */
export function occurredText(iso: string) {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` as IsoDate;
  return `${formatIsoDate(local)} às ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "Marcada para 12 jan", ou o aviso de que a data passou sem o serviço ser concluído. */
export function scheduleText(scheduledOn: IsoDate, today: IsoDate) {
  if (scheduledOn < today) return `Data marcada passou (${formatIsoDate(scheduledOn)})`;
  if (scheduledOn === today) return 'Marcada para hoje';
  return `Marcada para ${formatIsoDate(scheduledOn)}`;
}

/** Resumo dos orçamentos para a lista: o aprovado, ou quantos chegaram e o menor valor. */
export function quoteSummary(q: Issue['quotes']): string | null {
  if (q.approved) return `Aprovado ${formatMoney(q.approved.amountCents)}`;
  if (q.count === 0) return null;
  const open = q.count === 1 ? '1 orçamento' : `${q.count} orçamentos`;
  return q.lowestCents !== null && q.count > 1
    ? `${open} · a partir de ${formatMoney(q.lowestCents)}`
    : q.lowestCents !== null
      ? `Orçamento ${formatMoney(q.lowestCents)}`
      : open;
}

const FILTERS: { key: IssueFilter; label: string }[] = [
  { key: 'active', label: 'Em andamento' },
  { key: 'done', label: 'Concluídas' },
  { key: 'canceled', label: 'Canceladas' },
  { key: 'all', label: 'Todas' },
];

function matches(issue: Issue, filter: IssueFilter) {
  if (filter === 'all') return true;
  if (filter === 'active') return isActiveIssue(issue.status);
  return issue.status === filter;
}

/**
 * Lista de solicitações com filtro por situação. Usada na área Solicitações (todos os
 * imóveis) e na aba do imóvel.
 */
export function IssueList({
  issues,
  showProperty,
  onNew,
  onNewIncident,
  emptyAction,
  newInToolbar = true,
}: {
  issues: Issue[];
  showProperty: boolean;
  /** Sem `onNew`, a pessoa só pode ver (acesso de leitura). */
  onNew?: () => void;
  onNewIncident?: () => void;
  emptyAction?: React.ReactNode;
  /** Falso quando a página já tem o botão no cabeçalho. */
  newInToolbar?: boolean;
}) {
  const [filter, setFilter] = useState<IssueFilter>('active');
  const [onlyIncidents, setOnlyIncidents] = useState(false);
  const today = todayIn();
  const hasIncidents = issues.some((i) => i.kind === 'incident');
  const pool = onlyIncidents && hasIncidents ? issues.filter((i) => i.kind === 'incident') : issues;
  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((f) => [f.key, pool.filter((i) => matches(i, f.key)).length])) as Record<IssueFilter, number>,
    [pool],
  );
  const shown = pool.filter((i) => matches(i, filter));
  const waiting = issues.filter((i) => i.status === 'awaiting_approval').length;

  if (issues.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={ClipboardList}
          title="Algo quebrou ou precisa de conserto?"
          action={
            onNew ? (
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button onClick={onNew}>
                  <Plus className="size-4" aria-hidden /> Nova solicitação
                </Button>
                {onNewIncident && (
                  <Button variant="secondary" onClick={onNewIncident}>
                    <Siren className="size-4" aria-hidden /> Registrar ocorrência
                  </Button>
                )}
              </div>
            ) : (
              emptyAction
            )
          }
        >
          Anote o vazamento, a tomada solta ou a infiltração. Aqui você guarda os orçamentos, decide qual aprovar, acompanha o serviço e, no
          fim, registra tudo no histórico do imóvel. Sem planilha nem conversa perdida. Se foi um imprevisto (vazamento do vizinho, curto,
          furto), registre como ocorrência: ela guarda a hora, os danos e pode virar sinistro no seguro.
        </EmptyState>
      </Card>
    );
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filtrar por situação" className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-pressed={filter === f.key}
              onClick={() => setFilter(f.key)}
              className={cn(
                'rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition-colors',
                filter === f.key
                  ? 'bg-brand-700 text-white ring-brand-700'
                  : 'bg-white text-stone-600 ring-stone-200 hover:bg-stone-50 hover:text-stone-900',
              )}
            >
              {f.label} <span className={cn('ml-0.5', filter === f.key ? 'text-white/80' : 'text-stone-400')}>{counts[f.key]}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {hasIncidents && (
            <label className="inline-flex items-center gap-2 text-sm text-stone-600">
              <input
                type="checkbox"
                className="size-4 rounded border-stone-300 text-brand-700 focus:ring-brand-600"
                checked={onlyIncidents}
                onChange={(e) => setOnlyIncidents(e.target.checked)}
              />
              Só ocorrências
            </label>
          )}
          {onNewIncident && (
            <Button variant="secondary" size="sm" onClick={onNewIncident}>
              <Siren className="size-4" aria-hidden /> Ocorrência
            </Button>
          )}
          {onNew && newInToolbar && (
            <Button variant="secondary" size="sm" onClick={onNew}>
              <Plus className="size-4" aria-hidden /> Nova solicitação
            </Button>
          )}
        </div>
      </div>

      {waiting > 0 && filter !== 'done' && filter !== 'canceled' && (
        <p className="mb-3 rounded-lg bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset">
          {waiting === 1
            ? '1 solicitação tem orçamento esperando a sua decisão.'
            : `${waiting} solicitações têm orçamento esperando a sua decisão.`}
        </p>
      )}

      {shown.length === 0 ? (
        <Card>
          <p className="px-5 py-10 text-center text-sm text-stone-500">
            {filter === 'active'
              ? 'Nada em andamento. Tudo resolvido por aqui.'
              : filter === 'done'
                ? 'Nenhuma solicitação concluída ainda.'
                : 'Nenhuma solicitação cancelada.'}
          </p>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-stone-100" aria-label="Solicitações">
            {shown.map((issue) => (
              <li key={issue.id}>
                <IssueRow issue={issue} today={today} showProperty={showProperty} />
              </li>
            ))}
          </ul>
        </Card>
      )}
    </>
  );
}

function IssueRow({ issue, today, showProperty }: { issue: Issue; today: IsoDate; showProperty: boolean }) {
  const active = isActiveIssue(issue.status);
  const quotes = quoteSummary(issue.quotes);
  return (
    <Link
      to="/app/solicitacoes/$issueId"
      params={{ issueId: issue.id }}
      className="flex items-center gap-3 px-4 py-3.5 hover:bg-stone-50/70 sm:px-5"
    >
      <CategoryIcon category={issue.category} className={cn(!active && 'opacity-60')} />
      <span className="min-w-0 flex-1">
        <span className={cn('block font-medium', active ? 'text-stone-900' : 'text-stone-600')}>{issue.title}</span>
        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-stone-500">
          <IssueStatusBadge status={issue.status} />
          {issue.kind === 'incident' && <IncidentBadge />}
          <PriorityBadge priority={issue.priority} />
          {showProperty && <span className="truncate">{issue.propertyName}</span>}
          {issue.unitName && <span className="whitespace-nowrap">de {issue.unitName}</span>}
          {active && issue.scheduledOn && (
            <span
              className={cn('inline-flex items-center gap-1 whitespace-nowrap', issue.scheduledOn < today && 'font-medium text-red-700')}
            >
              <CalendarClock className="size-3.5" aria-hidden />
              {scheduleText(issue.scheduledOn, today)}
            </span>
          )}
          {quotes && (
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <Wallet className="size-3.5" aria-hidden />
              {quotes}
            </span>
          )}
          {issue.provider && <span>{issue.provider.name}</span>}
          {!active && issue.closedAt && (
            <span>
              {issue.status === 'done' ? 'Concluída' : 'Cancelada'} em {new Date(issue.closedAt).toLocaleDateString('pt-BR')}
              {issue.status === 'done' && (issue.record ? ' · no histórico' : ' · não registrada no histórico')}
            </span>
          )}
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-stone-400" aria-hidden />
    </Link>
  );
}
