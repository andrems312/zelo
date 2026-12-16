import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { notificationsQuery, useMarkNotificationsRead } from './queries';
import { TaskDialog } from './task-dialog';
import { formatIsoDate } from './ui';
import { cn } from '@/lib/cn';
import type { NotificationKind } from '@zelo/shared';

const NOTICE_VERB: Record<NotificationKind, string> = {
  overdue: 'venceu em',
  due_soon: 'vence em',
  warranty_expiring: 'garantia acaba em',
  document_expiring: 'documento vence em',
  document_expired: 'documento venceu em',
};

/** Sino com os avisos gerados pelo job diário de lembretes. */
export function NotificationBell({ className }: { className?: string }) {
  const { data } = useQuery(notificationsQuery);
  const markRead = useMarkNotificationsRead();
  const [openTask, setOpenTask] = useState<string | null>(null);
  const navigate = useNavigate();
  const unread = data?.unread ?? 0;

  return (
    <>
      <Dropdown.Root
        onOpenChange={(open) => {
          // Ao fechar a lista, os avisos vistos contam como lidos.
          if (!open && unread > 0) markRead.mutate();
        }}
      >
        <Dropdown.Trigger asChild>
          <button
            type="button"
            className={cn('relative rounded-full p-2 text-stone-600 hover:bg-stone-100 hover:text-stone-900', className)}
            aria-label={unread > 0 ? `Avisos: ${unread} não lidos` : 'Avisos'}
          >
            <Bell className="size-5" aria-hidden />
            {unread > 0 && (
              <span className="absolute top-1 right-1 grid min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] leading-4 font-bold text-white">
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="z-50 max-h-[70dvh] w-[min(360px,calc(100vw-24px))] animate-fade-in overflow-y-auto rounded-xl bg-white p-1.5 shadow-pop ring-1 ring-stone-200"
          >
            <p className="px-2.5 pt-1.5 pb-2 text-sm font-semibold text-stone-900">Avisos</p>
            {!data || data.notifications.length === 0 ? (
              <p className="px-2.5 pb-3 text-sm text-stone-500">
                Nenhum aviso ainda. Você será avisado 7 dias antes de cada manutenção, 30 dias antes do fim de cada garantia e
                60 dias antes do vencimento de cada documento.
              </p>
            ) : (
              data.notifications.map((n) => (
                <Dropdown.Item
                  key={n.id}
                  onSelect={() => {
                    if (n.taskId) setOpenTask(n.taskId);
                    else
                      void navigate({
                        to: '/app/imoveis/$propertyId',
                        params: { propertyId: n.propertyId },
                        search: { aba: n.documentId ? 'documentos' : n.equipmentId ? 'equipamentos' : 'historico' },
                      });
                  }}
                  className="flex cursor-pointer gap-3 rounded-lg px-2.5 py-2.5 outline-none data-highlighted:bg-stone-100"
                >
                  <span
                    className={cn(
                      'mt-1.5 size-2 shrink-0 rounded-full',
                      n.readAt
                        ? 'bg-transparent'
                        : n.kind === 'overdue' || n.kind === 'document_expired'
                          ? 'bg-red-500'
                          : n.kind === 'warranty_expiring'
                            ? 'bg-brand-600'
                            : 'bg-amber-500',
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-stone-900">{n.title}</span>
                    <span className="block text-xs text-stone-500">
                      {n.propertyName} ·{' '}
                      {NOTICE_VERB[n.kind]} {formatIsoDate(n.dueDate)}
                    </span>
                  </span>
                </Dropdown.Item>
              ))
            )}
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
      <TaskDialog taskId={openTask} onClose={() => setOpenTask(null)} />
    </>
  );
}
