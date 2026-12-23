import { useState } from 'react';
import { ChevronDown, History } from 'lucide-react';
import { isIsoDate } from '@zelo/shared';
import { formatIsoDate } from '@/features/properties/ui';
import { cn } from '@/lib/cn';

/** Uma linha de um registro de alterações (equipamento ou documento). */
export interface ChangeEvent {
  id: string;
  action: string;
  changes: unknown;
  userName: string | null;
  createdAt: string;
}

export function formatChangeValue(value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'string' && isIsoDate(value)) return formatIsoDate(value);
  return String(value);
}

/**
 * "Registro de alterações", recolhido por padrão. Em "updated", mostra o antes e o depois de
 * cada campo; nas outras ações, o texto de `describe`.
 */
export function ChangeLog<E extends ChangeEvent>({
  events,
  labels,
  describe,
  format = (_field, value) => formatChangeValue(value),
}: {
  events: E[];
  labels: Record<string, string>;
  describe: (ev: E) => string | null;
  format?: (field: string, value: unknown) => string;
}) {
  const [open, setOpen] = useState(false);
  if (events.length === 0) return null;
  return (
    <section>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900"
      >
        <History className="size-4" aria-hidden />
        Registro de alterações ({events.length})
        <ChevronDown className={cn('size-4 transition-transform', !open && '-rotate-90')} aria-hidden />
      </button>
      {open && (
        <ol aria-label="Registro de alterações" className="mt-3 space-y-3 border-l border-stone-200 pl-4">
          {events.map((ev) => {
            const text = ev.action === 'updated' ? null : describe(ev);
            const changes = ev.action === 'updated' ? Object.entries((ev.changes ?? {}) as Record<string, { from: unknown; to: unknown }>) : [];
            return (
              <li key={ev.id} className="text-sm">
                {text ? (
                  <p className="text-stone-800">{text}</p>
                ) : (
                  <ul className="space-y-0.5 text-stone-800">
                    {changes.map(([field, { from, to }]) => (
                      <li key={field}>
                        {labels[field] ?? field}: <span className="text-stone-500 line-through">{format(field, from)}</span> → {format(field, to)}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-xs text-stone-500">
                  {ev.userName ?? 'Período anterior ou conta encerrada'} ·{' '}
                  {new Date(ev.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                </p>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
