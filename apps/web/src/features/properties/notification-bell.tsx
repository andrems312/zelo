import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { cn } from '@/lib/cn';
import { notificationsQuery } from './queries';

/** Quantas não lidas, para o menu e o sino. */
export function useUnreadNotifications() {
  return useQuery(notificationsQuery).data?.unread ?? 0;
}

/** Contador vermelho de não lidas ("9+" acima de nove). */
export function UnreadBadge({ count, className }: { count: number; className?: string }) {
  if (count <= 0) return null;
  return (
    <span
      className={cn(
        'grid min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[10px] leading-4 font-bold text-white',
        className,
      )}
      aria-hidden
    >
      {count > 9 ? '9+' : count}
    </span>
  );
}

/** Sino do topo (no celular): leva à central de notificações. */
export function NotificationBell({ className }: { className?: string }) {
  const unread = useUnreadNotifications();
  return (
    <Link
      to="/app/notificacoes"
      className={cn('relative rounded-full p-2 text-stone-600 hover:bg-stone-100 hover:text-stone-900', className)}
      aria-label={unread > 0 ? `Notificações: ${unread} não lidas` : 'Notificações'}
    >
      <Bell className="size-5" aria-hidden />
      <UnreadBadge count={unread} className="absolute top-1 right-1" />
    </Link>
  );
}
