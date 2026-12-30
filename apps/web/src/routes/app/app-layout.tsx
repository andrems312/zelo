import { Link, Outlet, useNavigate } from '@tanstack/react-router';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { Bell, Briefcase, BriefcaseBusiness, Building2, CalendarDays, ChevronsUpDown, ClipboardList, Home, LogOut, Settings, type LucideIcon } from 'lucide-react';
import { NotificationBell, UnreadBadge, useUnreadNotifications } from '@/features/properties/notification-bell';
import { Avatar, Logo } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { useCurrentUser, useLogout } from '@/features/auth/queries';
import { useIsProfessional } from '@/features/professionals/queries';
import { useHasOrganization } from '@/features/organizations/queries';
import { errorMessage } from '@/lib/api';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  /** Fora da barra inferior do celular (lá o sino do topo faz esse papel). */
  desktopOnly?: boolean;
}

/**
 * Navegação principal. Cada novo módulo (Imóveis, Agenda, Garantias...) entra aqui
 * e aparece automaticamente no menu lateral e na barra inferior do celular.
 */
const NAV: NavItem[] = [
  { to: '/app', label: 'Início', icon: Home, exact: true },
  { to: '/app/imoveis', label: 'Imóveis', icon: Building2 },
  { to: '/app/solicitacoes', label: 'Solicitações', icon: ClipboardList },
  { to: '/app/agenda', label: 'Agenda', icon: CalendarDays },
  { to: '/app/notificacoes', label: 'Notificações', icon: Bell, desktopOnly: true },
  { to: '/app/configuracoes', label: 'Configurações', icon: Settings },
];

/**
 * Para o profissional, o painel de clientes entra logo depois de Imóveis. No celular ele toma o
 * lugar de Configurações na barra (que continua no menu da conta, no topo).
 */
function useNav(): NavItem[] {
  const professional = useIsProfessional();
  // Quem é de uma administradora tem a carteira logo no começo do menu.
  const organization = useHasOrganization();
  if (!professional && !organization) return NAV;
  return NAV.flatMap((item) => {
    if (item.to === '/app/configuracoes') return [{ ...item, desktopOnly: true }];
    if (item.to === '/app' && organization) return [item, { to: '/app/carteira', label: 'Carteira', icon: BriefcaseBusiness }];
    if (item.to === '/app/imoveis' && professional) return [item, { to: '/app/profissional', label: 'Clientes', icon: Briefcase }];
    if (item.to === '/app/agenda' && organization && professional) return [{ ...item, desktopOnly: true }];
    return [item];
  });
}

export function AppLayout() {
  return (
    <div className="min-h-dvh lg:pl-64">
      <Sidebar />
      <MobileTopBar />
      <main className="mx-auto w-full max-w-5xl px-4 pt-6 pb-28 sm:px-6 lg:px-10 lg:pt-10 lg:pb-12">
        <Outlet />
      </main>
      <MobileTabBar />
    </div>
  );
}

function Sidebar() {
  const unread = useUnreadNotifications();
  const nav = useNav();
  return (
    <aside className="fixed inset-y-0 left-0 hidden w-64 flex-col border-r border-stone-200 bg-white lg:flex">
      <div className="flex h-16 items-center justify-between px-5">
        <Link to="/app" className="rounded-lg">
          <Logo />
        </Link>
      </div>
      <nav aria-label="Principal" className="flex-1 space-y-1 px-3 py-4">
        {nav.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ exact: item.exact }}
            className="flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] font-medium text-stone-600 transition-colors hover:bg-stone-100 hover:text-stone-900 data-[status=active]:bg-brand-50 data-[status=active]:text-brand-800"
          >
            <item.icon className="size-5 shrink-0" aria-hidden />
            <span className="flex-1">{item.label}</span>
            {item.to === '/app/notificacoes' && (
              <>
                <UnreadBadge count={unread} className="min-w-5 px-1.5 text-[11px] leading-5" />
                {unread > 0 && <span className="sr-only">{unread} não lidas</span>}
              </>
            )}
          </Link>
        ))}
      </nav>
      <div className="border-t border-stone-200 p-3">
        <UserMenu variant="sidebar" />
      </div>
    </aside>
  );
}

function MobileTopBar() {
  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-stone-200 bg-white/90 px-4 backdrop-blur lg:hidden">
      <Link to="/app" className="rounded-lg">
        <Logo className="[&_span]:text-lg" />
      </Link>
      <div className="flex items-center gap-1">
        <NotificationBell />
        <UserMenu variant="compact" />
      </div>
    </header>
  );
}

function MobileTabBar() {
  const nav = useNav();
  return (
    <nav
      aria-label="Principal"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-stone-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden"
    >
      <ul className="mx-auto flex max-w-md">
        {nav.filter((item) => !item.desktopOnly).map((item) => (
          <li key={item.to} className="flex-1">
            <Link
              to={item.to}
              activeOptions={{ exact: item.exact }}
              className="flex flex-col items-center gap-1 py-2.5 text-[11px] font-medium text-stone-500 data-[status=active]:text-brand-700"
            >
              <item.icon className="size-[22px]" aria-hidden />
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function UserMenu({ variant }: { variant: 'sidebar' | 'compact' }) {
  const user = useCurrentUser();
  const logout = useLogout();
  const navigate = useNavigate();
  const toast = useToast();

  async function handleLogout() {
    try {
      await logout.mutateAsync();
    } catch (err) {
      toast.error(errorMessage(err));
    }
    await navigate({ to: '/entrar', replace: true });
  }

  return (
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        {variant === 'sidebar' ? (
          <button
            type="button"
            className="flex w-full items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-stone-100"
          >
            <Avatar name={user.name} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-stone-900">{user.name}</span>
              <span className="block truncate text-xs text-stone-500">{user.email}</span>
            </span>
            <ChevronsUpDown className="size-4 shrink-0 text-stone-400" aria-hidden />
          </button>
        ) : (
          <button type="button" className="rounded-full" aria-label="Menu da conta">
            <Avatar name={user.name} className="size-8 text-xs" />
          </button>
        )}
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content
          align={variant === 'sidebar' ? 'start' : 'end'}
          side={variant === 'sidebar' ? 'top' : 'bottom'}
          sideOffset={8}
          className="z-50 min-w-56 animate-fade-in rounded-xl bg-white p-1.5 shadow-pop ring-1 ring-stone-200"
        >
          <div className="px-2.5 py-2">
            <p className="truncate text-sm font-semibold text-stone-900">{user.name}</p>
            <p className="truncate text-xs text-stone-500">{user.email}</p>
          </div>
          <Dropdown.Separator className="my-1 h-px bg-stone-100" />
          <Dropdown.Item asChild>
            <Link
              to="/app/configuracoes"
              className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-stone-700 outline-none data-highlighted:bg-stone-100"
            >
              <Settings className="size-4" aria-hidden /> Configurações
            </Link>
          </Dropdown.Item>
          <Dropdown.Item
            onSelect={handleLogout}
            className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-stone-700 outline-none data-highlighted:bg-stone-100"
          >
            <LogOut className="size-4" aria-hidden /> Sair
          </Dropdown.Item>
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
