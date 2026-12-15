import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';
import type { AgendaItem } from '@zelo/shared';
import { buttonClass } from '@/components/ui/button';
import { SelectField } from '@/components/ui/field';
import { Alert, Card, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { agendaQuery, propertiesQuery } from '@/features/properties/queries';
import { TaskDialog } from '@/features/properties/task-dialog';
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
    const overdue = agenda.data.items.filter((i) => i.status === 'overdue');
    const byMonth = new Map<string, AgendaItem[]>();
    for (const item of agenda.data.items.filter((i) => i.status !== 'overdue')) {
      const key = item.dueDate.slice(0, 7);
      byMonth.set(key, [...(byMonth.get(key) ?? []), item]);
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
                  {section.items.map((item) => (
                    <li key={`${item.taskId}-${item.dueDate}`}>
                      <button
                        type="button"
                        onClick={() => setOpenTask(item.taskId)}
                        className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50 sm:px-5"
                      >
                        <div className="w-11 shrink-0 text-center">
                          <p className="text-lg leading-none font-bold text-stone-900">{item.dueDate.slice(8)}</p>
                          <p className="mt-1 text-[11px] text-stone-500 uppercase">
                            {formatIsoDate(item.dueDate, false).split(' ')[1]}
                          </p>
                        </div>
                        <CategoryIcon category={item.category} className="hidden sm:grid" />
                        <div className="min-w-0 flex-1">
                          <p className={cn('font-medium', item.projected ? 'text-stone-600' : 'text-stone-900')}>
                            {item.title}
                          </p>
                          <p className="mt-0.5 truncate text-sm text-stone-500">
                            {(multiple && !propertyId) && `${item.propertyName} · `}
                            {item.projected ? 'Previsão pela recorrência' : 'Próxima vez'}
                          </p>
                        </div>
                        {!item.projected && agenda.data && (
                          <DueBadge date={item.dueDate} status={item.status} today={agenda.data.today} />
                        )}
                      </button>
                    </li>
                  ))}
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
