import {
  Outlet,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
  useRouterState,
  type ErrorComponentProps,
} from '@tanstack/react-router';
import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { buttonClass } from '@/components/ui/button';
import { FullPageSpinner } from '@/components/ui/spinner';
import { meQuery } from '@/features/auth/queries';
import { titleForPath } from '@/lib/page-title';
import { ForgotPasswordPage } from '@/routes/auth/forgot-password';
import { LoginPage, safeRedirect } from '@/routes/auth/login';
import { RegisterPage } from '@/routes/auth/register';
import { ResetPasswordPage } from '@/routes/auth/reset-password';
import { VerifyEmailPage } from '@/routes/auth/verify-email';
import { LandingPage } from '@/routes/landing';
import { NotFoundPage, PrivacyPage, TermsPage } from '@/routes/legal';

// A área logada é baixada só quando o usuário entra nela: a página inicial e o login
// carregam rápido mesmo em celulares com rede fraca.
const AppLayout = lazyRouteComponent(() => import('@/routes/app/app-layout'), 'AppLayout');
const HomePage = lazyRouteComponent(() => import('@/routes/app/home'), 'HomePage');
const SettingsPage = lazyRouteComponent(() => import('@/routes/app/settings'), 'SettingsPage');
const PropertiesPage = lazyRouteComponent(() => import('@/routes/app/properties/list'), 'PropertiesPage');
const NewPropertyPage = lazyRouteComponent(() => import('@/routes/app/properties/new'), 'NewPropertyPage');
const PropertyDetailPage = lazyRouteComponent(() => import('@/routes/app/properties/detail'), 'PropertyDetailPage');
const AgendaPage = lazyRouteComponent(() => import('@/routes/app/agenda'), 'AgendaPage');
const TransferPage = lazyRouteComponent(() => import('@/routes/app/transfer'), 'TransferPage');
const NotificationsPage = lazyRouteComponent(() => import('@/routes/app/notifications'), 'NotificationsPage');
const RequestsPage = lazyRouteComponent(() => import('@/routes/app/requests'), 'RequestsPage');
const RequestDetailPage = lazyRouteComponent(() => import('@/routes/app/request-detail'), 'RequestDetailPage');
const RenovationDetailPage = lazyRouteComponent(() => import('@/routes/app/renovation-detail'), 'RenovationDetailPage');
const InspectionDetailPage = lazyRouteComponent(() => import('@/routes/app/inspection-detail'), 'InspectionDetailPage');
const ProfessionalPage = lazyRouteComponent(() => import('@/routes/app/professional'), 'ProfessionalPage');
const ConnectPage = lazyRouteComponent(() => import('@/routes/app/connect'), 'ConnectPage');
const ImportNewPage = lazyRouteComponent(() => import('@/routes/app/import-new'), 'ImportNewPage');
const ImportReviewPage = lazyRouteComponent(() => import('@/routes/app/import-review'), 'ImportReviewPage');
const InvitePage = lazyRouteComponent(() => import('@/routes/public/invite'), 'InvitePage');
const OrgInvitePage = lazyRouteComponent(() => import('@/routes/public/org-invite'), 'OrgInvitePage');
const BuildingInvitePage = lazyRouteComponent(() => import('@/routes/public/building-invite'), 'BuildingInvitePage');
const PortfolioPage = lazyRouteComponent(() => import('@/routes/app/portfolio'), 'PortfolioPage');
const VerifyDossierPage = lazyRouteComponent(() => import('@/routes/public/verify-dossier'), 'VerifyDossierPage');
const VerifyDossierFormPage = lazyRouteComponent(() => import('@/routes/public/verify-dossier'), 'VerifyDossierFormPage');

interface RouterContext {
  queryClient: QueryClient;
}

/** Raiz: mantém o título da aba em dia com a tela atual. */
function Root() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    const title = titleForPath(pathname);
    if (title) document.title = title;
  }, [pathname]);
  return <Outlet />;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Root,
  notFoundComponent: NotFoundPage,
  errorComponent: RootError,
});

/** Telas de acesso: quem já está logado vai direto para o app. */
async function redirectIfAuthenticated({ context, search }: { context: RouterContext; search: { redirect?: string } }) {
  const user = await context.queryClient.ensureQueryData(meQuery);
  if (user) throw redirect({ to: safeRedirect(search.redirect) });
}

const landingRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: LandingPage });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/entrar',
  validateSearch: z.object({ redirect: z.string().optional(), reset: z.boolean().optional() }),
  beforeLoad: redirectIfAuthenticated,
  component: LoginPage,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/criar-conta',
  validateSearch: z.object({ redirect: z.string().optional(), email: z.string().max(254).optional() }),
  beforeLoad: redirectIfAuthenticated,
  component: RegisterPage,
});

const forgotRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/esqueci-senha',
  component: ForgotPasswordPage,
});

const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/redefinir-senha',
  validateSearch: z.object({ token: z.string().optional() }),
  component: ResetPasswordPage,
});

const verifyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/verificar-email',
  validateSearch: z.object({ token: z.string().optional() }),
  component: VerifyEmailPage,
});

/** Link do e-mail de convite ou transferência: funciona com ou sem login. */
const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/convite',
  validateSearch: z.object({ token: z.string().optional() }),
  component: InvitePage,
});

/** Link do convite para a equipe de uma administradora. */
const orgInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/convite-administradora',
  validateSearch: z.object({ token: z.string().optional() }),
  component: OrgInvitePage,
});

/** Link do pré-cadastro: o síndico confere os dados e assume o edifício (ou recusa). */
const buildingInviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/convite-edificio',
  validateSearch: z.object({ token: z.string().optional() }),
  component: BuildingInvitePage,
});

/** Página pública para quem recebeu um dossiê conferir a autenticidade. */
const verifyDossierFormRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/verificar',
  component: VerifyDossierFormPage,
});
const verifyDossierRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/verificar/$code',
  component: VerifyDossierPage,
});

const termsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/termos', component: TermsPage });
const privacyRoute = createRoute({ getParentRoute: () => rootRoute, path: '/privacidade', component: PrivacyPage });

/** Área logada: sem sessão, volta para o login lembrando para onde a pessoa ia. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/app',
  beforeLoad: async ({ context, location }) => {
    const user = await context.queryClient.ensureQueryData(meQuery);
    if (!user) throw redirect({ to: '/entrar', search: { redirect: location.href } });
  },
  pendingComponent: FullPageSpinner,
  component: AppLayout,
});

const appHomeRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: HomePage });
const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: '/configuracoes', component: SettingsPage });
const propertiesRoute = createRoute({ getParentRoute: () => appRoute, path: '/imoveis', component: PropertiesPage });
const newPropertyRoute = createRoute({ getParentRoute: () => appRoute, path: '/imoveis/novo', component: NewPropertyPage });
const propertyRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/imoveis/$propertyId',
  validateSearch: z.object({
    // "pendencias" é o nome antigo da aba Solicitações: links antigos continuam funcionando.
    aba: z
      .enum([
        'plano',
        'solicitacoes',
        'pendencias',
        'historico',
        'documentos',
        'gastos',
        'seguros',
        'reformas',
        'locacao',
        'vistorias',
        'ambientes',
        'equipamentos',
        'prestadores',
        'unidades',
        'edificio',
        'saude',
        'assembleias',
        'administradora',
        'sobre',
      ])
      .transform((a) => (a === 'pendencias' ? 'solicitacoes' : a))
      .optional()
      .catch(undefined),
    /** Abre direto a janela de pessoas ou do dossiê (atalhos dos primeiros passos). */
    abrir: z.enum(['pessoas', 'dossie', 'passaporte']).optional().catch(undefined),
  }),
  component: PropertyDetailPage,
});
const transferRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/imoveis/$propertyId/transferencia',
  component: TransferPage,
});
const importNewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/imoveis/$propertyId/importar',
  validateSearch: z.object({ tipo: z.enum(['gastos', 'servicos', 'nota', 'ia']).optional().catch(undefined) }),
  component: ImportNewPage,
});
const importReviewRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/importacoes/$importId',
  component: ImportReviewPage,
});
const agendaRoute = createRoute({ getParentRoute: () => appRoute, path: '/agenda', component: AgendaPage });
const notificationsRoute = createRoute({ getParentRoute: () => appRoute, path: '/notificacoes', component: NotificationsPage });
const requestsRoute = createRoute({ getParentRoute: () => appRoute, path: '/solicitacoes', component: RequestsPage });
const requestDetailRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/solicitacoes/$issueId',
  component: RequestDetailPage,
});

const renovationRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/reformas/$renovationId',
  component: RenovationDetailPage,
});

const inspectionRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/vistorias/$inspectionId',
  component: InspectionDetailPage,
});

const portfolioRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/carteira',
  validateSearch: z.object({
    org: z.string().uuid().optional().catch(undefined),
    aba: z.enum(['painel', 'edificios', 'equipe']).optional().catch(undefined),
  }),
  component: PortfolioPage,
});
const professionalRoute = createRoute({ getParentRoute: () => appRoute, path: '/profissional', component: ProfessionalPage });
const connectRoute = createRoute({
  getParentRoute: () => appRoute,
  path: '/conectar',
  validateSearch: z.object({ codigo: z.string().max(20).optional().catch(undefined) }),
  component: ConnectPage,
});

const routeTree = rootRoute.addChildren([
  landingRoute,
  loginRoute,
  registerRoute,
  forgotRoute,
  resetRoute,
  verifyRoute,
  inviteRoute,
  orgInviteRoute,
  buildingInviteRoute,
  verifyDossierFormRoute,
  verifyDossierRoute,
  termsRoute,
  privacyRoute,
  appRoute.addChildren([
    appHomeRoute,
    settingsRoute,
    propertiesRoute,
    newPropertyRoute,
    propertyRoute,
    agendaRoute,
    requestsRoute,
    requestDetailRoute,
    renovationRoute,
    inspectionRoute,
    professionalRoute,
    portfolioRoute,
    connectRoute,
    notificationsRoute,
    transferRoute,
    importNewRoute,
    importReviewRoute,
  ]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({
    routeTree,
    context: { queryClient },
    defaultPreload: 'intent',
    defaultPendingMs: 300,
    scrollRestoration: true,
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}

function RootError({ reset }: ErrorComponentProps) {
  return (
    <div className="grid min-h-dvh place-items-center px-5 text-center">
      <div className="max-w-sm">
        <h1 className="text-2xl font-bold tracking-tight text-stone-900">Algo deu errado</h1>
        <p className="mt-3 text-stone-600">
          Não conseguimos carregar esta página. Verifique sua conexão e tente de novo.
        </p>
        <button type="button" onClick={reset} className={buttonClass({ className: 'mt-6' })}>
          Tentar de novo
        </button>
      </div>
    </div>
  );
}
