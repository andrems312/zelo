import { Link } from '@tanstack/react-router';
import { ChevronRight, CircleCheck, CircleDashed, CircleDot } from 'lucide-react';
import type { PassportItem, PropertySummary } from '@zelo/shared';
import { Dialog } from '@/components/ui/dialog';
import { cn } from '@/lib/cn';
import { PassportRing, UpToDateChip } from './ui';

function ItemIcon({ score }: { score: number }) {
  if (score >= 1) return <CircleCheck className="size-5 shrink-0 text-brand-600" aria-hidden />;
  if (score > 0) return <CircleDot className="size-5 shrink-0 text-amber-500" aria-hidden />;
  return <CircleDashed className="size-5 shrink-0 text-stone-400" aria-hidden />;
}

function itemState(item: PassportItem) {
  return item.score >= 1 ? 'completo' : item.score > 0 ? 'em parte' : 'faltando';
}

/** O que compõe o passaporte, item por item, com atalho para a aba onde se completa cada um. */
export function PassportDialog({
  property,
  open,
  onClose,
  onLeave,
}: {
  property: PropertySummary;
  open: boolean;
  onClose: () => void;
  /** Fecha sem mexer na URL: o atalho já navega para a aba. */
  onLeave: () => void;
}) {
  const { passport } = property;
  const canEdit = property.role !== 'viewer';
  const pending = passport.items.filter((i) => i.missing);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Passaporte do imóvel"
      description="Quanto da documentação e da história do imóvel já está guardado no Zelo. É diferente de “em dia”, que olha só o plano de manutenção."
      size="lg"
    >
      <div className="mb-4 flex items-center gap-4 rounded-xl bg-stone-50 p-4">
        <PassportRing value={passport.percent} size={64} />
        <div className="min-w-0 flex-1 text-sm text-stone-600">
          <p className="font-semibold text-stone-900">
            {pending.length === 0
              ? 'Passaporte completo'
              : `${pending.length} ${pending.length === 1 ? 'item para completar' : 'itens para completar'}`}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-2">
            Plano: <UpToDateChip stats={property.stats} />
          </p>
        </div>
      </div>
      <ul className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200" aria-label="Itens do passaporte">
        {passport.items.map((item) => (
          <li key={item.key} className="flex items-center gap-3 px-4 py-3">
            <ItemIcon score={item.score} />
            <span className="min-w-0 flex-1">
              <span className={cn('block text-sm font-medium', item.missing ? 'text-stone-900' : 'text-stone-500')}>
                {item.label}
                <span className="sr-only"> ({itemState(item)})</span>
              </span>
              {item.missing && <span className="mt-0.5 block text-[13px] leading-snug text-stone-500">{item.missing}</span>}
            </span>
            {item.missing && item.actionable && canEdit && (
              <Link
                to="/app/imoveis/$propertyId"
                params={{ propertyId: property.id }}
                search={{ aba: item.target }}
                onClick={onLeave}
                className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-2 py-1 text-sm font-semibold text-brand-700 hover:bg-brand-50"
                aria-label={`Completar: ${item.label}`}
              >
                Completar <ChevronRight className="size-4" aria-hidden />
              </Link>
            )}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
