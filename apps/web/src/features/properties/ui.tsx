import type { ReactNode } from 'react';
import {
  Building,
  Building2,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Droplets,
  Flame,
  Home,
  Paintbrush,
  Plug,
  Shield,
  Sparkles,
  Bug,
  Wind,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { diffDays, upToDatePercent, type Category, type IsoDate, type PropertyKind, type TaskStatus } from '@zelo/shared';
import { cn } from '@/lib/cn';

export const CATEGORY_ICON: Record<Category, LucideIcon> = {
  hydraulic: Droplets,
  electrical: Plug,
  structure: Building2,
  finishes: Paintbrush,
  climate: Wind,
  gas: Flame,
  pests: Bug,
  leisure: Sparkles,
  security: Shield,
  other: Wrench,
};

export const KIND_ICON: Record<PropertyKind, LucideIcon> = { house: Home, apartment: Building2, building: Building };

export function CategoryIcon({ category, className }: { category: Category; className?: string }) {
  const Icon = CATEGORY_ICON[category] ?? Wrench;
  return (
    <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-600', className)}>
      <Icon className="size-5" aria-hidden />
    </span>
  );
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MONTHS_LONG = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

/** "15 mar 2027" */
export function formatIsoDate(date: IsoDate, withYear = true) {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ''}`;
}

/** "março de 2027" */
export function formatMonth(yearMonth: string) {
  const [y, m] = yearMonth.split('-').map(Number) as [number, number];
  return `${MONTHS_LONG[m - 1]} de ${y}`;
}

/** "Hoje", "Amanhã", "Em 5 dias", "Há 3 dias", "Em 2 meses". */
export function relativeDue(date: IsoDate, today: IsoDate) {
  const days = diffDays(today, date);
  if (days === 0) return 'Hoje';
  if (days === 1) return 'Amanhã';
  if (days === -1) return 'Ontem';
  const abs = Math.abs(days);
  const text =
    abs < 30 ? `${abs} dias` : abs < 365 ? `${Math.round(abs / 30)} ${Math.round(abs / 30) === 1 ? 'mês' : 'meses'}` : `${Math.round(abs / 365)} ${Math.round(abs / 365) === 1 ? 'ano' : 'anos'}`;
  return days > 0 ? `Em ${text}` : `Há ${text}`;
}

const STATUS_STYLE: Record<TaskStatus, string> = {
  overdue: 'bg-red-50 text-red-800 ring-red-200',
  due_soon: 'bg-amber-50 text-amber-900 ring-amber-200',
  scheduled: 'bg-stone-100 text-stone-700 ring-stone-200',
};

export function DueBadge({ date, status, today }: { date: IsoDate; status: TaskStatus; today: IsoDate }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset',
        STATUS_STYLE[status],
      )}
      title={formatIsoDate(date)}
    >
      {status === 'overdue' ? `Atrasada · ${relativeDue(date, today).replace('Há ', '')}` : relativeDue(date, today)}
    </span>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  children,
  action,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <span className="grid size-14 place-items-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
        <Icon className="size-7" aria-hidden />
      </span>
      <h2 className="mt-5 text-lg font-semibold text-stone-900">{title}</h2>
      {children && <p className="mt-2 max-w-sm text-[15px] leading-relaxed text-stone-600">{children}</p>}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

/** Saúde do plano: % de tarefas em dia. */
/**
 * Anel de completude do passaporte: quanto da papelada e da história do imóvel está guardado.
 * Não é um alerta (0% num imóvel novo é normal), por isso usa sempre a cor da marca.
 */
export function PassportRing({ value, size = 56, caption = false }: { value: number; size?: number; caption?: boolean }) {
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const ring = (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`Passaporte ${value}% completo`}>
      <svg viewBox={`0 0 ${size} ${size}`} className="size-full -rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth="5" className="stroke-stone-100" />
        {value > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            strokeWidth="5"
            strokeLinecap="round"
            className="stroke-brand-600 transition-[stroke-dashoffset]"
            strokeDasharray={c}
            strokeDashoffset={c * (1 - value / 100)}
          />
        )}
      </svg>
      <span className="absolute inset-0 grid place-items-center text-xs font-bold text-stone-800">{value}%</span>
    </div>
  );
  if (!caption) return ring;
  return (
    <span className="flex shrink-0 flex-col items-center gap-1">
      {ring}
      <span className="text-[11px] font-medium text-stone-500" aria-hidden>
        Passaporte
      </span>
    </span>
  );
}

/**
 * "Em dia" do plano de manutenção, com ícone e texto (nunca só a cor). Sem nenhum serviço
 * registrado, não afirma que o imóvel está em dia.
 */
export function UpToDateChip({ stats }: { stats: { total: number; overdue: number; records: number } }) {
  const value = upToDatePercent(stats);
  if (value === null) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600">
        <CircleDashed className="size-3" aria-hidden />
        {stats.total === 0 ? 'Sem plano ainda' : 'Sem histórico ainda'}
      </span>
    );
  }
  const tone =
    value >= 90
      ? { cls: 'bg-brand-50 text-brand-800', Icon: CircleCheck }
      : value >= 70
        ? { cls: 'bg-amber-50 text-amber-800', Icon: CircleAlert }
        : { cls: 'bg-red-50 text-red-800', Icon: CircleAlert };
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', tone.cls)}>
      <tone.Icon className="size-3" aria-hidden />
      {value}% em dia
    </span>
  );
}
