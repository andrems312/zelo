import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import type { AgendaItem, OpenIssueItem } from '@zelo/shared';
import { buttonClass } from '@/components/ui/button';
import { SelectField } from '@/components/ui/field';
import { Alert, Card, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { agendaQuery, propertiesQuery } from '@/features/properties/queries';
import { TaskDialog } from '@/features/properties/task-dialog';
import { IssueStatusBadge } from '@/features/issues/issues-tab';
import { CategoryIcon, DueBadge, EmptyState, formatIsoDate, formatMonth } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';

export function AgendaPage() {
  const [months, setMonths] = useState(6);
  const [propertyId, setPropertyId] = useState('');
  const [openTask, setOpenTask] = useState<string | null>(null);
  const properties = useQuery(propertiesQuery);
  const agenda = useQuery(agendaQuery(months, propertyId || undefined));
  const multiple = (properties.data?.length ?? 0) > 1;

  const sections = useMemo(() => {
    if (!agenda.data) return [];
    const today = agenda.data.today;
    // Manutenções e pendências com data marcada, na mesma linha do tempo.
    const entries: Entry[] = [
      ...agenda.data.items.map((item) => ({ kind: 'task' as const, date: item.dueDate, late: item.status === 'overdue', item })),
      ...agenda.data.issues.map((issue) => ({ kind: 'issue' as const, date: issue.scheduledOn!, late: issue.scheduledOn! < today, issue })),
    ].sort((a, b) => a.date.localeCompare(b.date));
    const overdue = entries.filter((e) => e.late);
    const byMonth = new Map<string, Entry[]>();
    for (const entry of entries.filter((e) => !e.late)) {
      const key = entry.date.slice(0, 7);
      byMonth.set(key, [...(byMonth.get(key) ?? []), entry]);
    }
    return [
      ...(overdue.length ? [{ key: 'overdue', title: 'Atrasadas', items: overdue }] : []),
      ...[...byMonth.entries()].map(([key, items]) => ({ key, title: formatMonth(key), items })),
    ];
  }, [agenda.data]);

  return (
    <>
      <PageHeader title="Agenda" description="Tudo o que vem pela frente, mês a mês." />

      <div className="mb-6 grid gap-3 sm:flex sm:items-end">
        {multiple && (
          <SelectField
            label="Imóvel"
            className="sm:w-64"
            value={propertyId}
            onChange={(e) => setPropertyId(e.target.value)}
          >
            <option value="">Todos os imóveis</option>
            {properties.data!.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </SelectField>
        )}
        <SelectField
          label="Período"
          className="sm:w-48"
          value={String(months)}
          onChange={(e) => setMonths(Number(e.target.value))}
        >
          <option value="3">Próximos 3 meses</option>
          <option value="6">Próximos 6 meses</option>
          <option value="12">Próximos 12 meses</option>
        </SelectField>
      </div>

      {agenda.isPending ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando agenda" />
        </div>
      ) : agenda.isError ? (
        <Alert tone="error">{errorMessage(agenda.error)}</Alert>
      ) : sections.length === 0 ? (
        <Card>
          <EmptyState
            icon={CalendarDays}
            title="Nada na agenda"
            action={
              properties.data?.length === 0 && (
                <Link to="/app/imoveis/novo" className={buttonClass()}>
                  Cadastrar imóvel
                </Link>
              )
            }
          >
            {properties.data?.length === 0
              ? 'Cadastre um imóvel para receber o plano de manutenção.'
              : 'Nenhuma manutenção prevista neste período.'}
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-6">
          {sections.map((section) => (
            <section key={section.key} aria-labelledby={`agenda-${section.key}`}>
              <h2
                id={`agenda-${section.key}`}
                className={cn(
                  'mb-2 text-xs font-semibold tracking-wide uppercase',
                  section.key === 'overdue' ? 'text-red-700' : 'text-stone-500',
                )}
              >
                {section.title}
              </h2>
              <Card>
                <ul className="divide-y divide-stone-100">
                  {section.items.map((entry) =>
                    entry.kind === 'issue' ? (
                      <IssueEntry
                        key={`issue-${entry.issue.id}`}
                        issue={entry.issue}
                        late={entry.late}
                        showProperty={multiple && !propertyId}
                      />
                    ) : (
                    <li key={`${entry.item.taskId}-${entry.date}`}>
                      <button
                        type="button"
                        onClick={() => setOpenTask(entry.item.taskId)}
                        className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50 sm:px-5"
                      >
                        <div className="w-11 shrink-0 text-center">
                          <p className="text-lg leading-none font-bold text-stone-900">{entry.item.dueDate.slice(8)}</p>
                          <p className="mt-1 text-[11px] text-stone-500 uppercase">
                            {formatIsoDate(entry.item.dueDate, false).split(' ')[1]}
                          </p>
                        </div>
                        <CategoryIcon category={entry.item.category} className="hidden sm:grid" />
                        <div className="min-w-0 flex-1">
                          <p className={cn('font-medium', entry.item.projected ? 'text-stone-600' : 'text-stone-900')}>
                            {entry.item.title}
                          </p>
                          <p className="mt-0.5 truncate text-sm text-stone-500">
                            {(multiple && !propertyId) && `${entry.item.propertyName} · `}
                            {entry.item.projected ? 'Previsão pela recorrência' : 'Próxima vez'}
                          </p>
                        </div>
                        {!entry.item.projected && agenda.data && (
                          <DueBadge date={entry.item.dueDate} status={entry.item.status} today={agenda.data.today} />
                        )}
                      </button>
                    </li>
                    ),
                  )}
                </ul>
              </Card>
            </section>
          ))}
        </div>
      )}

      <TaskDialog taskId={openTask} onClose={() => setOpenTask(null)} />
    </>
  );
}

type Entry =
  | { kind: 'task'; date: string; late: boolean; item: AgendaItem }
  | { kind: 'issue'; date: string; late: boolean; issue: OpenIssueItem };

/** Pendência com data marcada: leva à aba Pendências do imóvel. */
function IssueEntry({ issue, late, showProperty }: { issue: OpenIssueItem; late: boolean; showProperty: boolean }) {
  const date = issue.scheduledOn!;
  return (
    <li>
      <Link
        to="/app/imoveis/$propertyId"
        params={{ propertyId: issue.propertyId }}
        search={{ aba: 'pendencias' }}
        className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50 sm:px-5"
      >
        <div className="w-11 shrink-0 text-center">
          <p className="text-lg leading-none font-bold text-stone-900">{date.slice(8)}</p>
          <p className="mt-1 text-[11px] text-stone-500 uppercase">{formatIsoDate(date, false).split(' ')[1]}</p>
        </div>
        <CategoryIcon category={issue.category} className="hidden sm:grid" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-stone-900">{issue.title}</p>
          <p className={cn('mt-0.5 truncate text-sm', late ? 'font-medium text-red-700' : 'text-stone-500')}>
            {showProperty && `${issue.propertyName} · `}
            {late ? 'Pendência: a data marcada passou' : 'Pendência com data marcada'}
            {issue.providerName && ` · ${issue.providerName}`}
          </p>
        </div>
        <IssueStatusBadge status={issue.status} />
      </Link>
    </li>
  );
}
