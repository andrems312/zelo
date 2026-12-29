import { Link } from '@tanstack/react-router';
import { BadgeCheck, ChevronRight, CircleCheck, CircleDashed, CircleDot } from 'lucide-react';
import {
  can,
  PASSPORT_GROUPS,
  upToDatePercent,
  type PassportGroup,
  type PassportItem,
  type PropertySummary,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { useConfirmPropertyData } from './queries';
import { PassportRing, UpToDateChip } from './ui';

function ItemIcon({ score }: { score: number }) {
  if (score >= 1) return <CircleCheck className="size-5 shrink-0 text-brand-600" aria-hidden />;
  if (score > 0) return <CircleDot className="size-5 shrink-0 text-amber-500" aria-hidden />;
  return <CircleDashed className="size-5 shrink-0 text-stone-400" aria-hidden />;
}

function itemState(item: PassportItem) {
  return item.score >= 1 ? 'completo' : item.score > 0 ? 'em parte' : 'faltando';
}

/**
 * Uma frase com os dois números: quanto está guardado (passaporte) e como anda o plano (em dia).
 * Cada um responde uma pergunta diferente, por isso aparecem juntos e com nome.
 */
export function healthSentence(property: PropertySummary): string {
  const pending = property.passport.items.filter((i) => i.missing).length;
  const doc =
    pending === 0
      ? `Passaporte ${property.passport.percent}% completo`
      : `Passaporte ${property.passport.percent}% completo, ${pending === 1 ? 'falta 1 item' : `faltam ${pending} itens`}`;
  const upToDate = upToDatePercent(property.stats);
  const plan =
    upToDate === null
      ? property.stats.total === 0
        ? 'sem plano de manutenção ainda'
        : 'plano sem histórico ainda'
      : property.stats.overdue > 0
        ? `plano ${upToDate}% em dia (${property.stats.overdue} ${property.stats.overdue === 1 ? 'atrasada' : 'atrasadas'})`
        : `plano ${upToDate}% em dia`;
  return `${doc} · ${plan}.`;
}

function ConfirmData({ property }: { property: PropertySummary }) {
  const toast = useToast();
  const confirm = useConfirmPropertyData(property.id);
  const at = property.dataConfirmedAt;
  return (
    <div className="mt-4 flex flex-col gap-3 rounded-xl bg-stone-50 p-4 sm:flex-row sm:items-center">
      <BadgeCheck className="hidden size-6 shrink-0 text-brand-700 sm:block" aria-hidden />
      <p className="min-w-0 flex-1 text-sm text-stone-600">
        {at ? (
          <>
            Você conferiu os dados em <span className="font-medium text-stone-900">{formatDate(at)}</span>. Confira de novo
            quando algo mudar; a data entra no dossiê.
          </>
        ) : (
          'Revisou endereço, características e ambientes? Confirme: a data entra no passaporte e no dossiê.'
        )}
      </p>
      <Button
        variant="secondary"
        className="shrink-0"
        loading={confirm.isPending}
        onClick={async () => {
          try {
            await confirm.mutateAsync();
            toast.success('Dados conferidos.');
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      >
        {at ? 'Conferi de novo' : 'Conferi os dados'}
      </Button>
    </div>
  );
}

/** O que compõe o passaporte, por bloco, com atalho para a aba onde se completa cada item. */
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
  const canEdit = can(property.role, 'property.edit');
  const isOwner = can(property.role, 'dossiers.manage');
  const pending = passport.items.filter((i) => i.missing);
  const groups = [...new Set(passport.items.map((i) => i.group ?? 'documents'))] as PassportGroup[];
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
      <div className="space-y-4">
        {groups.map((g) => (
          <section key={g} aria-labelledby={`passport-${g}`}>
            <h3 id={`passport-${g}`} className="mb-1.5 text-xs font-semibold tracking-wide text-stone-500 uppercase">
              {PASSPORT_GROUPS[g]}
            </h3>
            <ul className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200" aria-label={`Itens: ${PASSPORT_GROUPS[g]}`}>
              {passport.items
                .filter((i) => (i.group ?? 'documents') === g)
                .map((item) => (
                  <li key={item.key} className="flex items-center gap-3 px-4 py-3">
                    <ItemIcon score={item.score} />
                    <span className="min-w-0 flex-1">
                      <span className={cn('block text-sm font-medium', item.missing ? 'text-stone-900' : 'text-stone-500')}>
                        {item.label}
                        <span className="sr-only"> ({itemState(item)})</span>
                      </span>
                      {item.missing && <span className="mt-0.5 block text-[13px] leading-snug text-stone-500">{item.missing}</span>}
                    </span>
                    {item.missing && canEdit && item.key !== 'data_confirmed' && (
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
          </section>
        ))}
      </div>
      {isOwner && <ConfirmData property={property} />}
    </Dialog>
  );
}
