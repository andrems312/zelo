import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, Home, Lock, UserPlus, XCircle } from 'lucide-react';
import { ROLE_DESCRIPTION, ROLE_LABEL } from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { meQuery, useLogout } from '@/features/auth/queries';
import { invitePreviewQuery, useAcceptInvite } from '@/features/sharing/queries';
import { errorMessage } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { AuthLayout } from '@/routes/auth/auth-layout';

/** Aberta pelo link do e-mail de convite ou de transferência. */
export function InvitePage() {
  const { token } = useSearch({ from: '/convite' });
  const navigate = useNavigate();
  const me = useQuery(meQuery);
  const preview = useQuery({ ...invitePreviewQuery(token ?? ''), enabled: Boolean(token) });
  const accept = useAcceptInvite();
  const logout = useLogout();

  if (!token || preview.isError) {
    return (
      <AuthLayout title="Convite indisponível">
        <div className="flex gap-3 rounded-lg bg-red-50 p-4 text-sm text-red-900 ring-1 ring-red-200 ring-inset">
          <XCircle className="size-5 shrink-0" aria-hidden />
          <p>
            {preview.isError ? errorMessage(preview.error) : 'O link está incompleto.'} Peça a quem convidou você para
            enviar um novo convite.
          </p>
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
  const isTransfer = invite.kind === 'transfer';
  const here = `/convite?token=${encodeURIComponent(token)}`;
  const user = me.data;
  const sameEmail = user?.email === invite.email;

  async function onAccept() {
    try {
      const { propertyId } = await accept.mutateAsync(token!);
      await navigate({ to: '/app/imoveis/$propertyId', params: { propertyId }, replace: true });
    } catch {
      /* a mensagem aparece abaixo */
    }
  }

  return (
    <AuthLayout
      title={isTransfer ? 'Um imóvel está sendo transferido para você' : 'Você recebeu um convite'}
      subtitle={
        isTransfer
          ? `${invite.invitedByName ?? 'O proprietário'} quer passar para você o histórico de manutenção deste imóvel.`
          : `${invite.invitedByName ?? 'Alguém'} quer compartilhar com você o histórico de manutenção deste imóvel.`
      }
    >
      <div className="rounded-xl bg-white p-5 ring-1 ring-stone-200">
        <div className="flex items-start gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
            {isTransfer ? <ArrowRightLeft className="size-5" aria-hidden /> : <Home className="size-5" aria-hidden />}
          </span>
          <div className="min-w-0">
            <p className="truncate text-lg font-semibold text-stone-900">{invite.propertyName}</p>
            <p className="text-sm text-stone-500">
              {[invite.propertyCity, invite.propertyState].filter(Boolean).join(' / ') || 'Imóvel no Zelo'} ·{' '}
              {invite.recordsCount} {invite.recordsCount === 1 ? 'serviço selado' : 'serviços selados'}
            </p>
          </div>
        </div>
        <div className="mt-4 border-t border-stone-100 pt-4 text-sm text-stone-700">
          {isTransfer ? (
            <ul className="list-disc space-y-1 pl-4">
              <li>você passa a ser o proprietário do registro, com plano, histórico, fotos e garantias;</li>
              <li>os selos continuam válidos: o histórico segue comprovável;</li>
              <li>
                {invite.keepAccess
                  ? 'o proprietário anterior continua com acesso só de leitura (você pode remover depois);'
                  : 'o proprietário anterior deixa de ter acesso;'}
              </li>
              <li>as demais pessoas com acesso são removidas.</li>
            </ul>
          ) : (
            <p>
              <strong>{ROLE_LABEL[invite.role]}:</strong>{' '}
              {invite.role === 'owner' ? '' : ROLE_DESCRIPTION[invite.role]}
            </p>
          )}
          <p className="mt-3 text-[13px] text-stone-500">
            Para {invite.email} · expira {formatRelative(invite.expiresAt)}
          </p>
        </div>
      </div>

      <div className="mt-6 space-y-3">
        {accept.isError && <Alert tone="error">{errorMessage(accept.error)}</Alert>}
        {!user ? (
          <>
            <p className="text-sm text-stone-600">
              Para aceitar, entre ou crie uma conta com o e-mail <strong>{invite.email}</strong>.
            </p>
            <Link
              to="/criar-conta"
              search={{ redirect: here, email: invite.email }}
              className={buttonClass({ block: true, size: 'lg' })}
            >
              <UserPlus className="size-5" aria-hidden /> Criar conta grátis
            </Link>
            <Link to="/entrar" search={{ redirect: here }} className={buttonClass({ variant: 'secondary', block: true, size: 'lg' })}>
              Já tenho conta
            </Link>
          </>
        ) : sameEmail ? (
          <Button size="lg" block loading={accept.isPending} onClick={onAccept}>
            {isTransfer ? 'Aceitar a transferência' : 'Aceitar convite'}
          </Button>
        ) : (
          <>
            <Alert tone="warning" title="Conta diferente">
              Você entrou como {user.email}, mas este convite é para {invite.email}. Entre com a conta certa para
              aceitar.
            </Alert>
            <Button
              size="lg"
              block
              variant="secondary"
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
        <p className="flex items-center justify-center gap-1.5 pt-2 text-xs text-stone-500">
          <Lock className="size-3.5" aria-hidden /> Só a conta com este e-mail consegue aceitar.
        </p>
      </div>
    </AuthLayout>
  );
}
