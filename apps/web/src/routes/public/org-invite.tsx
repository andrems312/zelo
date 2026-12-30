import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Briefcase, Lock, UserPlus, XCircle } from 'lucide-react';
import { ORG_ROLE_HINTS, ORG_ROLES } from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { meQuery, useLogout } from '@/features/auth/queries';
import { orgInvitePreviewQuery, useAcceptOrgInvite } from '@/features/organizations/queries';
import { errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { AuthLayout } from '@/routes/auth/auth-layout';

/** Aberta pelo link do convite para a equipe de uma administradora. */
export function OrgInvitePage() {
  const { token } = useSearch({ from: '/convite-administradora' });
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const preview = useQuery({ ...orgInvitePreviewQuery(token ?? ''), enabled: Boolean(token) });
  const accept = useAcceptOrgInvite();
  const logout = useLogout();

  if (!token || preview.isError) {
    return (
      <AuthLayout title="Convite indisponível">
        <div className="flex gap-3 rounded-lg bg-red-50 p-4 text-sm text-red-900 ring-1 ring-red-200 ring-inset">
          <XCircle className="size-5 shrink-0" aria-hidden />
          <p>{preview.isError ? errorMessage(preview.error) : 'O link está incompleto.'} Peça um novo convite a quem administra a equipe.</p>
        </div>
        <Link to={me.data ? '/app' : '/'} className={buttonClass({ block: true, size: 'lg', className: 'mt-6' })}>
          {me.data ? 'Ir para o Zelo' : 'Conhecer o Zelo'}
        </Link>
      </AuthLayout>
    );
  }
  if (preview.isPending || me.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center text-brand-700">
        <Spinner className="size-8" label="Carregando convite" />
      </div>
    );
  }
  const invite = preview.data;
  const here = `/convite-administradora?token=${encodeURIComponent(token)}`;
  const user = me.data;
  const sameEmail = user?.email === invite.email;

  return (
    <AuthLayout title={`Equipe de ${invite.organizationName}`}>
      <div className="space-y-4">
        <div className="flex gap-3 rounded-lg bg-stone-50 p-4 text-sm text-stone-700 ring-1 ring-stone-200 ring-inset">
          <Briefcase className="size-5 shrink-0 text-brand-700" aria-hidden />
          <div>
            <p>
              {invite.invitedByName ?? 'A administradora'} convidou você como <strong>{ORG_ROLES[invite.role].toLowerCase()}</strong>.{' '}
              {ORG_ROLE_HINTS[invite.role]}
            </p>
            <p className="mt-1 text-[13px] text-stone-500">O convite vence {formatRelative(invite.expiresAt)}.</p>
          </div>
        </div>
        <div className="flex gap-3 rounded-lg bg-stone-50 p-4 text-sm text-stone-700 ring-1 ring-stone-200 ring-inset">
          <Lock className="size-5 shrink-0 text-brand-700" aria-hidden />
          <p>Você verá só os edifícios que os síndicos liberarem para a administradora, nunca as unidades dos moradores.</p>
        </div>
        {!user ? (
          <>
            <p className="text-sm text-stone-600">
              Para aceitar, entre ou crie uma conta com o e-mail <strong>{invite.email}</strong>.
            </p>
            <Link to="/criar-conta" search={{ redirect: here, email: invite.email }} className={buttonClass({ block: true, size: 'lg' })}>
              <UserPlus className="size-5" aria-hidden /> Criar conta grátis
            </Link>
            <Link to="/entrar" search={{ redirect: here }} className={buttonClass({ variant: 'secondary', block: true, size: 'lg' })}>
              Já tenho conta
            </Link>
          </>
        ) : sameEmail ? (
          <>
            {accept.isError && <Alert tone="error">{errorMessage(accept.error)}</Alert>}
            <Button
              block
              size="lg"
              loading={accept.isPending}
              onClick={async () => {
                try {
                  const { organizationId } = await accept.mutateAsync(token);
                  await navigate({ to: '/app/carteira', search: { org: organizationId }, replace: true });
                } catch {
                  /* a mensagem aparece acima */
                }
              }}
            >
              Entrar na equipe
            </Button>
          </>
        ) : (
          <>
            <Alert tone="warning">
              Este convite é para {invite.email}, mas você entrou como {user.email}.
            </Alert>
            <Button
              variant="secondary"
              block
              size="lg"
              loading={logout.isPending}
              onClick={async () => {
                await logout.mutateAsync();
                await navigate({ to: '/entrar', search: { redirect: here } });
              }}
            >
              Sair e entrar com {invite.email}
            </Button>
          </>
        )}
      </div>
    </AuthLayout>
  );
}
