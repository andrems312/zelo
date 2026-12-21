import { useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowRightLeft, CheckCircle2, Home, Lock, Scale, UserPlus, XCircle } from 'lucide-react';
import { formatDossierCode, ROLE_DESCRIPTION, ROLE_LABEL } from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { meQuery, useLogout } from '@/features/auth/queries';
import { invitePreviewQuery, useAcceptInvite, useDeclineInvite } from '@/features/sharing/queries';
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
  const decline = useDeclineInvite();
  const logout = useLogout();
  const [confirmed, setConfirmed] = useState(false);
  const [askDecline, setAskDecline] = useState(false);

  if (decline.isSuccess) {
    return (
      <AuthLayout title="Pedido recusado">
        <div className="flex gap-3 rounded-lg bg-stone-50 p-4 text-sm text-stone-700 ring-1 ring-stone-200 ring-inset">
          <CheckCircle2 className="size-5 shrink-0 text-brand-700" aria-hidden />
          <p>Avisamos quem enviou. Nada mudou no imóvel e o link deixou de funcionar.</p>
        </div>
        <Link to={me.data ? '/app' : '/'} className={buttonClass({ block: true, size: 'lg', className: 'mt-6' })}>
          {me.data ? 'Ir para o Zelo' : 'Conhecer o Zelo'}
        </Link>
      </AuthLayout>
    );
  }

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
      const { propertyId } = await accept.mutateAsync({ token: token!, confirmTransfer: isTransfer ? confirmed : undefined });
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
            <>
              <p className="font-semibold text-stone-900">O que você recebe</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4">
                <li>
                  {invite.recordsCount} {invite.recordsCount === 1 ? 'serviço selado' : 'serviços selados'}, com fotos e
                  comprovantes; os selos continuam válidos
                </li>
                {invite.handover && (
                  <>
                    <li>
                      {invite.handover.documents} {invite.handover.documents === 1 ? 'documento' : 'documentos'} e{' '}
                      {invite.handover.equipment} {invite.handover.equipment === 1 ? 'equipamento' : 'equipamentos'}, com
                      garantias
                    </li>
                    <li>
                      {invite.handover.openRequests}{' '}
                      {invite.handover.openRequests === 1 ? 'solicitação em andamento' : 'solicitações em andamento'}, o plano
                      de manutenção e os gastos registrados
                    </li>
                    {invite.handover.dossier && (
                      <li>
                        o dossiê{' '}
                        <Link
                          to="/verificar/$code"
                          params={{ code: invite.handover.dossier.code }}
                          className="font-medium text-brand-700 hover:underline"
                        >
                          {formatDossierCode(invite.handover.dossier.code)}
                        </Link>
                        , que você pode conferir antes de aceitar
                      </li>
                    )}
                  </>
                )}
              </ul>
              <p className="mt-3 font-semibold text-stone-900">O que muda</p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4">
                <li>você passa a ser o proprietário do imóvel no Zelo, com controle total;</li>
                <li>
                  {invite.keepAccess
                    ? 'o proprietário anterior continua vendo o histórico de serviços até hoje, só para consulta (você pode remover depois);'
                    : 'o proprietário anterior deixa de ter acesso;'}
                </li>
                {invite.handover && invite.handover.otherMembers > 0 && (
                  <li>
                    {invite.handover.otherMembers === 1
                      ? 'a outra pessoa com acesso é removida'
                      : `as outras ${invite.handover.otherMembers} pessoas com acesso são removidas`}
                    ; você pode convidar quem quiser depois.
                  </li>
                )}
              </ul>
              <p className="mt-3 flex gap-2 text-[13px] text-stone-500">
                <Scale className="mt-0.5 size-4 shrink-0" aria-hidden />
                Isto transfere o histórico digital no Zelo. Não substitui escritura, registro em cartório ou outros
                procedimentos legais da compra.
              </p>
            </>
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
          <>
            {isTransfer && (
              <Checkbox
                label="Revisei o que vou receber e quero ser o proprietário deste imóvel no Zelo."
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
            )}
            <Button size="lg" block loading={accept.isPending} disabled={isTransfer && !confirmed} onClick={onAccept}>
              {isTransfer ? 'Aceitar a transferência' : 'Aceitar convite'}
            </Button>
          </>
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
        <Button size="lg" block variant="ghost" onClick={() => setAskDecline(true)}>
          {isTransfer ? 'Recusar a transferência' : 'Recusar convite'}
        </Button>
        <p className="flex items-center justify-center gap-1.5 pt-2 text-xs text-stone-500">
          <Lock className="size-3.5" aria-hidden /> Só a conta com este e-mail consegue aceitar.
        </p>
      </div>
      <Dialog
        open={askDecline}
        onOpenChange={setAskDecline}
        title={isTransfer ? 'Recusar a transferência?' : 'Recusar o convite?'}
        description={`${invite.invitedByName ?? 'Quem enviou'} será avisado e o link deixa de funcionar. Para receber depois, será preciso um novo pedido.`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setAskDecline(false)}>
              Voltar
            </Button>
            <Button
              variant="danger"
              loading={decline.isPending}
              onClick={async () => {
                try {
                  await decline.mutateAsync(token);
                } catch {
                  setAskDecline(false);
                }
              }}
            >
              Recusar
            </Button>
          </>
        }
      >
        {decline.isError && <Alert tone="error">{errorMessage(decline.error)}</Alert>}
      </Dialog>
    </AuthLayout>
  );
}
