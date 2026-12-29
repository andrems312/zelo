import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Camera, ChevronRight, Hammer, Plus } from 'lucide-react';
import { RENOVATION_STATUSES, budgetUse, can, formatMoney, type Renovation, type RenovationStatus } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { EmptyState, formatIsoDate } from '@/features/properties/ui';
import { propertyQuery } from '@/features/properties/queries';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { RenovationDialog } from './forms';
import { renovationsQuery } from './queries';

const STATUS_STYLE: Record<RenovationStatus, string> = {
  planning: 'bg-sky-50 text-sky-800 ring-sky-200',
  in_progress: 'bg-amber-50 text-amber-900 ring-amber-200',
  done: 'bg-brand-50 text-brand-800 ring-brand-200',
  canceled: 'bg-stone-100 text-stone-600 ring-stone-200',
};

export function RenovationStatusBadge({ status }: { status: RenovationStatus }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', STATUS_STYLE[status])}>
      {RENOVATION_STATUSES[status]}
    </span>
  );
}

/** Barra do planejado × realizado: pago cheio, a pagar listrado, sobre o orçamento. */
export function BudgetBar({ renovation: r, className }: { renovation: Renovation; className?: string }) {
  const use = budgetUse(r);
  const scale = Math.max(r.budgetCents ?? 0, r.paidCents + r.pendingCents, 1);
  const over = use !== null && use.remaining < 0;
  return (
    <div className={className}>
      <div className="flex items-baseline justify-between gap-3 text-[13px]">
        <span className="text-stone-600">
          <strong className="text-stone-900">{formatMoney(r.paidCents)}</strong> pago
          {r.pendingCents > 0 && ` · ${formatMoney(r.pendingCents)} a pagar`}
        </span>
        <span className={cn('shrink-0', over ? 'font-semibold text-red-700' : 'text-stone-500')}>
          {r.budgetCents ? `de ${formatMoney(r.budgetCents)}` : 'sem orçamento'}
        </span>
      </div>
      <div
        className="relative mt-1.5 h-2 overflow-hidden rounded-full bg-stone-100"
        role="img"
        aria-label={use ? `${use.percent}% do orçamento comprometido` : 'Sem orçamento definido'}
      >
        <div
          className="absolute inset-y-0 left-0 rounded-full"
          style={{
            width: `${((r.paidCents + r.pendingCents) / scale) * 100}%`,
            background: 'repeating-linear-gradient(45deg, #d6d3d1 0 4px, #e7e5e4 4px 8px)',
          }}
        />
        <div
          className={cn('absolute inset-y-0 left-0 rounded-full', over ? 'bg-red-600' : r.budgetCents ? 'bg-brand-600' : 'bg-stone-400')}
          style={{ width: `${(r.paidCents / scale) * 100}%` }}
        />
      </div>
      {over && <p className="mt-1 text-[13px] font-medium text-red-700">Passou {formatMoney(-use.remaining)} do orçamento.</p>}
    </div>
  );
}

function period(r: Renovation) {
  if (r.status === 'done' && r.finishedOn) return `Concluída em ${formatIsoDate(r.finishedOn)}`;
  if (r.startedOn) return `Em obra desde ${formatIsoDate(r.startedOn)}${r.plannedEndOn ? ` · fim previsto ${formatIsoDate(r.plannedEndOn)}` : ''}`;
  if (r.plannedStartOn) return `Começa em ${formatIsoDate(r.plannedStartOn)}${r.plannedEndOn ? ` · até ${formatIsoDate(r.plannedEndOn)}` : ''}`;
  return null;
}

/** Aba Reformas do imóvel: as obras em andamento primeiro, depois as planejadas e as concluídas. */
export function RenovationsTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(renovationsQuery(propertyId));
  const [creating, setCreating] = useState(false);
  // Orçamento e pagamentos são do financeiro: o profissional acompanha a obra sem os valores.
  const property = useQuery(propertyQuery(propertyId));
  const showMoney = property.data ? can(property.data.role, 'finance.view') : false;

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando reformas" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  return (
    <>
      {list.data.length === 0 ? (
        <Card>
          <EmptyState
            icon={Hammer}
            title="Planeje a obra e guarde a prova dela"
            action={
              canEdit && (
                <Button onClick={() => setCreating(true)}>
                  <Plus className="size-4" aria-hidden /> Nova reforma
                </Button>
              )
            }
          >
            Escopo, ambientes, orçamento e pagamentos, o responsável técnico com a ART e a aprovação do condomínio. Ao concluir,
            a reforma vira um serviço selado no Histórico, com as fotos de antes e depois: valoriza o imóvel na hora de vender.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-3">
          {canEdit && (
            <div className="flex justify-end">
              <Button variant="secondary" size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-4" aria-hidden /> Nova reforma
              </Button>
            </div>
          )}
          <ul className="grid gap-3 lg:grid-cols-2" aria-label="Reformas">
            {list.data.map((r) => (
              <li key={r.id}>
                <Link
                  to="/app/reformas/$renovationId"
                  params={{ renovationId: r.id }}
                  className="block rounded-xl bg-white px-5 py-4 shadow-card ring-1 ring-stone-200/70 hover:ring-brand-300"
                >
                  <span className="flex items-start gap-3">
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold text-stone-900">{r.title}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-stone-500">
                        <RenovationStatusBadge status={r.status} />
                        {r.rooms.length > 0 && <span>{r.rooms.map((x) => x.name).join(', ')}</span>}
                      </span>
                    </span>
                    <ChevronRight className="mt-1 size-4 shrink-0 text-stone-400" aria-hidden />
                  </span>
                  {period(r) && <span className="mt-2 block text-[13px] text-stone-600">{period(r)}</span>}
                  {showMoney && r.status !== 'canceled' && <BudgetBar renovation={r} className="mt-3" />}
                  {r.photoCounts.before + r.photoCounts.during + r.photoCounts.after > 0 && (
                    <span className="mt-2 inline-flex items-center gap-1 text-[13px] text-stone-500">
                      <Camera className="size-3.5" aria-hidden />
                      {r.photoCounts.before} antes · {r.photoCounts.during} durante · {r.photoCounts.after} depois
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {creating && <RenovationDialog propertyId={propertyId} onClose={() => setCreating(false)} />}
    </>
  );
}
