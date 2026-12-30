import { useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { BellRing, Building2, CheckCheck, ClipboardList, FileText, ReceiptText, ShieldCheck, Wrench, type LucideIcon } from 'lucide-react';
import {
  NOTIFICATION_CATEGORIES,
  addDays,
  describeNotification,
  todayIn,
  type AppNotification,
  type IsoDate,
  type NotificationCategory,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Alert, Card, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import {
  notificationsQuery,
  useMarkNotificationUnread,
  useMarkNotificationsRead,
  type NotificationPage,
} from '@/features/properties/queries';
import { TaskDialog } from '@/features/properties/task-dialog';
import { EmptyState } from '@/features/properties/ui';
import { RecordDialog } from '@/features/records/record-dialog';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatRelative } from '@/lib/format';

type ReadFilter = 'all' | 'unread' | 'read';

const CATEGORY_ICON: Record<NotificationCategory, LucideIcon> = {
  maintenance: Wrench,
  requests: ClipboardList,
  warranty: ShieldCheck,
  documents: FileText,
  finance: ReceiptText,
  building: Building2,
};

const PAGE = 30;

/**
 * Central de notificações: o que aconteceu e o que pede atenção, em todos os imóveis.
 * Os avisos são gerados no servidor (job diário e na hora de cada mudança), então chegam
 * mesmo com o navegador fechado.
 */
export function NotificationsPage() {
  const [category, setCategory] = useState<NotificationCategory | null>(null);
  const [state, setState] = useState<ReadFilter>('all');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openTask, setOpenTask] = useState<string | null>(null);
  const [openRecord, setOpenRecord] = useState<string | null>(null);
  const navigate = useNavigate();
  const toast = useToast();
  const markRead = useMarkNotificationsRead();
  const markUnread = useMarkNotificationUnread();
  const summary = useQuery(notificationsQuery);

  const list = useInfiniteQuery({
    queryKey: ['notifications', 'list', { category, state }],
    initialPageParam: 0,
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ state, limit: String(PAGE), offset: String(pageParam) });
      if (category) q.set('category', category);
      return api<NotificationPage>('GET', `/notifications?${q}`);
    },
    getNextPageParam: (last) => last.nextOffset ?? undefined,
  });

  const items = useMemo(() => list.data?.pages.flatMap((p) => p.notifications) ?? [], [list.data]);
  const today = todayIn();
  const groups = useMemo(() => groupByDay(items, today), [items, today]);
  const unread = summary.data?.unread ?? 0;
  const byCategory = summary.data?.unreadByCategory;

  async function read(input: { ids?: string[]; category?: NotificationCategory }, message?: string) {
    try {
      await markRead.mutateAsync(input);
      setSelected(new Set());
      if (message) toast.success(message);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  /** Abre o que o aviso trata, e o aviso passa a contar como lido. */
  function open(n: AppNotification) {
    if (!n.readAt) void read({ ids: [n.id] });
    // Novidade do edifício: abre o painel do edifício na própria unidade.
    if (n.category === 'building') void navigate({ to: '/app/imoveis/$propertyId', params: { propertyId: n.propertyId }, search: { aba: 'edificio' } });
    else if (n.issueId) void navigate({ to: '/app/solicitacoes/$issueId', params: { issueId: n.issueId } });
    else if (n.taskId) setOpenTask(n.taskId);
    else if (n.recordId) setOpenRecord(n.recordId);
    else
      void navigate({
        to: '/app/imoveis/$propertyId',
        params: { propertyId: n.propertyId },
        search: { aba: n.leaseId ? 'locacao' : n.expenseId ? 'gastos' : n.policyId ? 'seguros' : n.documentId ? 'documentos' : 'equipamentos' },
      });
  }

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const filtered = category !== null || state !== 'all';
  const unreadHere = category ? (byCategory?.[category] ?? 0) : unread;

  return (
    <>
      <PageHeader
        title="Notificações"
        description="O que pede atenção e o que aconteceu nos seus imóveis, num lugar só."
        action={
          unreadHere > 0 && (
            <Button
              variant="secondary"
              loading={markRead.isPending && selected.size === 0}
              onClick={() =>
                read(category ? { category } : {}, category ? `${NOTIFICATION_CATEGORIES[category]}: tudo lido.` : 'Tudo marcado como lido.')
              }
            >
              <CheckCheck className="size-4" aria-hidden />
              {category ? `Marcar ${NOTIFICATION_CATEGORIES[category].toLowerCase()} como lidas` : 'Marcar todas como lidas'}
            </Button>
          )
        }
      />

      <div className="mb-5 space-y-3">
        <div role="group" aria-label="Filtrar por categoria" className="flex flex-wrap gap-1.5">
          <Chip active={category === null} onClick={() => setCategory(null)} count={unread}>
            Todas
          </Chip>
          {(Object.keys(NOTIFICATION_CATEGORIES) as NotificationCategory[]).map((c) => (
            <Chip key={c} active={category === c} onClick={() => setCategory(c)} count={byCategory?.[c] ?? 0}>
              {NOTIFICATION_CATEGORIES[c]}
            </Chip>
          ))}
        </div>
        <div role="group" aria-label="Filtrar por leitura" className="inline-flex rounded-lg bg-stone-100 p-0.5">
          {(
            [
              ['all', 'Todas'],
              ['unread', 'Não lidas'],
              ['read', 'Lidas'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={state === key}
              onClick={() => setState(key)}
              className={cn(
                'rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                state === key ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-600 hover:text-stone-900',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {selected.size > 0 && (
        <div className="sticky top-16 z-20 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg bg-brand-800 px-4 py-2.5 text-sm text-white shadow-pop lg:top-4">
          <span>{selected.size === 1 ? '1 selecionada' : `${selected.size} selecionadas`}</span>
          <div className="flex gap-2">
            <button type="button" className="font-semibold text-white/80 hover:text-white" onClick={() => setSelected(new Set())}>
              Limpar
            </button>
            <Button size="sm" variant="secondary" loading={markRead.isPending} onClick={() => read({ ids: [...selected] }, 'Marcadas como lidas.')}>
              Marcar como lidas
            </Button>
          </div>
        </div>
      )}

      {list.isPending ? (
        <div className="flex justify-center py-16 text-brand-700">
          <Spinner className="size-6" label="Carregando notificações" />
        </div>
      ) : list.isError ? (
        <Alert tone="error">{errorMessage(list.error)}</Alert>
      ) : items.length === 0 ? (
        <Card>
          {filtered ? (
            <EmptyState
              icon={state === 'unread' ? CheckCheck : BellRing}
              title={state === 'unread' ? 'Tudo lido por aqui' : 'Nada neste filtro'}
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    setCategory(null);
                    setState('all');
                  }}
                >
                  Ver todas as notificações
                </Button>
              }
            >
              {state === 'unread'
                ? 'Você está em dia. Quando algo precisar de atenção, aparece aqui.'
                : 'Nenhuma notificação com esses filtros.'}
            </EmptyState>
          ) : (
            <EmptyState icon={BellRing} title="Nenhuma notificação ainda">
              Aqui aparecem as manutenções que vencem em 7 dias ou atrasaram, as garantias que acabam em 30 dias, os documentos
              que vencem em 60 dias, os orçamentos esperando decisão, os serviços marcados para os próximos dias e o que as
              outras pessoas fazem nas solicitações dos imóveis compartilhados.
            </EmptyState>
          )}
        </Card>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => (
            <section key={g.key} aria-labelledby={`notif-${g.key}`}>
              <h2 id={`notif-${g.key}`} className="mb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                {g.title}
              </h2>
              <Card>
                <ul className="divide-y divide-stone-100">
                  {g.items.map((n) => (
                    <NotificationRow
                      key={n.id}
                      n={n}
                      today={today}
                      selected={selected.has(n.id)}
                      onToggle={() => toggle(n.id)}
                      onOpen={() => open(n)}
                      onRead={() => read({ ids: [n.id] })}
                      onUnread={() => markUnread.mutate(n.id)}
                    />
                  ))}
                </ul>
              </Card>
            </section>
          ))}
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="secondary" loading={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
                Ver mais antigas
              </Button>
            </div>
          )}
        </div>
      )}

      <TaskDialog taskId={openTask} onClose={() => setOpenTask(null)} />
      <RecordDialog recordId={openRecord} onClose={() => setOpenRecord(null)} />
    </>
  );
}

function Chip({ active, count, onClick, children }: { active: boolean; count: number; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium ring-1 ring-inset transition-colors',
        active ? 'bg-brand-700 text-white ring-brand-700' : 'bg-white text-stone-600 ring-stone-200 hover:bg-stone-50 hover:text-stone-900',
      )}
    >
      {children}
      {count > 0 && (
        <span className={cn('rounded-full px-1.5 text-xs font-semibold', active ? 'bg-white/20' : 'bg-red-50 text-red-700')}>
          {count}
          <span className="sr-only"> não lidas</span>
        </span>
      )}
    </button>
  );
}

function NotificationRow({
  n,
  today,
  selected,
  onToggle,
  onOpen,
  onRead,
  onUnread,
}: {
  n: AppNotification;
  today: IsoDate;
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onRead: () => void;
  onUnread: () => void;
}) {
  const { headline, detail, urgent } = describeNotification(n, today);
  const Icon = CATEGORY_ICON[n.category];
  const unread = !n.readAt;
  return (
    <li className={cn('relative flex items-start gap-3 px-4 py-3.5 sm:px-5', unread && 'bg-brand-50/40', urgent && unread && 'bg-red-50/50')}>
      {urgent && unread && <span className="absolute inset-y-0 left-0 w-1 bg-red-500" aria-hidden />}
      <input
        type="checkbox"
        className="mt-3 size-4 shrink-0 rounded border-stone-300 text-brand-700 focus:ring-brand-600"
        checked={selected}
        onChange={onToggle}
        aria-label={`Selecionar: ${headline}`}
      />
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-start gap-3 text-left">
        <span
          className={cn(
            'grid size-10 shrink-0 place-items-center rounded-xl',
            urgent && unread ? 'bg-red-100 text-red-700' : unread ? 'bg-brand-100 text-brand-800' : 'bg-stone-100 text-stone-500',
          )}
        >
          <Icon className="size-5" aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className={cn('text-[15px]', unread ? 'font-semibold text-stone-900' : 'font-medium text-stone-600')}>
              {headline}
            </span>
            {urgent && unread && (
              <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800 ring-1 ring-red-200 ring-inset">
                Urgente
              </span>
            )}
          </span>
          {detail && <span className="mt-0.5 line-clamp-2 block text-sm text-stone-600">{detail}</span>}
          <span className="mt-1 block text-xs text-stone-500">
            {n.propertyName} · {NOTIFICATION_CATEGORIES[n.category]} · {formatRelative(n.createdAt)}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-2 pt-2">
        {unread && <span className="size-2.5 rounded-full bg-brand-600" aria-label="Não lida" role="img" />}
        <button
          type="button"
          onClick={unread ? onRead : onUnread}
          className="hidden rounded-md px-2 py-1 text-xs font-semibold text-stone-500 hover:bg-stone-100 hover:text-stone-900 sm:block"
        >
          {unread ? 'Marcar como lida' : 'Marcar como não lida'}
        </button>
      </div>
    </li>
  );
}

/** Hoje, ontem, últimos 7 dias e mais antigas, pelo dia em que o aviso chegou (horário de Brasília). */
function groupByDay(items: AppNotification[], today: IsoDate) {
  const yesterday = addDays(today, -1);
  const week = addDays(today, -7);
  const order = [
    { key: 'today', title: 'Hoje' },
    { key: 'yesterday', title: 'Ontem' },
    { key: 'week', title: 'Últimos 7 dias' },
    { key: 'older', title: 'Mais antigas' },
  ];
  const buckets = new Map<string, AppNotification[]>(order.map((o) => [o.key, []]));
  for (const n of items) {
    const day = todayIn(undefined, new Date(n.createdAt));
    const key = day >= today ? 'today' : day === yesterday ? 'yesterday' : day > week ? 'week' : 'older';
    buckets.get(key)!.push(n);
  }
  return order.map((o) => ({ ...o, items: buckets.get(o.key)! })).filter((g) => g.items.length > 0);
}
