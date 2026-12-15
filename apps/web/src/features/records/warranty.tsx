import { diffDays, type IsoDate, type WarrantyStatus } from '@zelo/shared';
import { relativeDue } from '@/features/properties/ui';
import { cn } from '@/lib/cn';

const STYLE: Record<Exclude<WarrantyStatus, 'none'>, string> = {
  active: 'bg-brand-50 text-brand-800 ring-brand-200',
  expiring: 'bg-amber-50 text-amber-900 ring-amber-200',
  expired: 'bg-stone-100 text-stone-600 ring-stone-200',
};

export function warrantyText(status: WarrantyStatus, until: IsoDate | null, today: IsoDate) {
  if (status === 'none' || !until) return 'Sem garantia informada';
  if (status === 'expired') return 'Garantia encerrada';
  if (status === 'expiring') {
    const days = diffDays(today, until);
    return days === 0 ? 'Garantia acaba hoje' : `Garantia acaba ${relativeDue(until, today).toLowerCase()}`;
  }
  return 'Na garantia';
}

export function WarrantyBadge({ status, until, today, className }: { status: WarrantyStatus; until: IsoDate | null; today: IsoDate; className?: string }) {
  if (status === 'none') return null;
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset', STYLE[status], className)}>
      {warrantyText(status, until, today)}
    </span>
  );
}
