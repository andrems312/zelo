import { useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Laptop, Smartphone } from 'lucide-react';
import { z } from 'zod';
import {
  PASSWORD_MIN_LENGTH,
  PROFESSIONS,
  registryLabel,
  changePasswordInput,
  deleteAccountInput,
  updateProfileInput,
  type PublicUser,
  type SessionInfo,
} from '@zelo/shared';
import { Button, buttonClass } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field } from '@/components/ui/field';
import { Alert, Card, CardHeader, PageHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { meQuery, useCurrentUser } from '@/features/auth/queries';
import { aiStatusQuery, useSetAiConsent } from '@/features/imports/queries';
import { myProfessionalProfileQuery } from '@/features/professionals/queries';
import { organizationsQuery } from '@/features/organizations/queries';
import { ProfileDialog } from '@/features/professionals/ui';
import { CalendarCard } from '@/features/auth/calendar-card';
import { propertiesQuery, trashQuery } from '@/features/properties/queries';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatRelative } from '@/lib/format';
import { useForm } from '@/lib/use-form';

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Configurações" description="Seus dados, sua segurança e sua privacidade." />
      <div className="space-y-6">
        <ProfileCard />
        <ProfessionalCard />
        <OrganizationCard />
        <NotificationsCard />
        <CalendarCard />
        <AiCard />
        <PasswordCard />
        <SessionsCard />
        <DangerZone />
      </div>
    </>
  );
}

/** Administradora de condomínios: a carteira reúne os edifícios que os síndicos liberaram. */
function OrganizationCard() {
  const orgs = useQuery(organizationsQuery);
  if (orgs.isPending) return null;
  const list = orgs.data ?? [];
  return (
    <Card>
      <CardHeader
        title="Administradora"
        description={
          list.length
            ? list.map((o) => o.name).join(', ')
            : 'Administra vários condomínios? Cadastre a administradora para acompanhar todos os edifícios numa carteira, com a sua equipe.'
        }
        action={
          <Link to="/app/carteira" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            {list.length ? 'Abrir carteira' : 'Cadastrar'}
          </Link>
        }
      />
    </Card>
  );
}

/** Autocadastro do profissional: o perfil e o código ficam no painel de clientes. */
function ProfessionalCard() {
  const profile = useQuery(myProfessionalProfileQuery);
  const [editing, setEditing] = useState(false);
  if (profile.isPending) return null;
  return (
    <Card>
      <CardHeader
        title="Área do profissional"
        description={
          profile.data
            ? `${PROFESSIONS[profile.data.profession]}${registryLabel(profile.data) ? ` · ${registryLabel(profile.data)}` : ''}`
            : 'Engenheiro, arquiteto, técnico ou vistoriador? Crie o perfil para atender clientes no Zelo, com o seu registro nos serviços e laudos.'
        }
        action={
          profile.data ? (
            <Link to="/app/profissional" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              Abrir painel
            </Link>
          ) : (
            <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>
              Criar perfil
            </Button>
          )
        }
      />
      {editing && <ProfileDialog profile={null} onClose={() => setEditing(false)} />}
    </Card>
  );
}

function ProfileCard() {
  const user = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const form = useForm({
    schema: updateProfileInput,
    initial: { name: user.name },
    onSubmit: async (data) => {
      const res = await api<{ user: PublicUser }>('PATCH', '/account/profile', data);
      qc.setQueryData(meQuery.queryKey, res.user);
      form.reset({ name: res.user.name });
      toast.success('Perfil atualizado.');
    },
  });

  return (
    <Card>
      <CardHeader title="Perfil" description="Como você aparece no Zelo." />
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5 p-5 sm:p-6">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Nome" autoComplete="name" {...form.field('name')} />
          <Field
            label="E-mail"
            value={user.email}
            disabled
            readOnly
            hint={user.emailVerified ? 'Confirmado.' : 'Ainda não confirmado.'}
          />
        </div>
        <div className="flex justify-end">
          <Button type="submit" loading={form.submitting} disabled={form.values.name.trim() === user.name}>
            Salvar
          </Button>
        </div>
      </form>
    </Card>
  );
}

function NotificationsCard() {
  const user = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const update = useMutation({
    mutationFn: (prefs: { emailReminders?: boolean; buildingNotices?: boolean }) =>
      api<{ user: PublicUser }>('PATCH', '/account/preferences', prefs),
    onSuccess: ({ user: updated }, prefs) => {
      qc.setQueryData(meQuery.queryKey, updated);
      if (prefs.emailReminders !== undefined) {
        toast.success(updated.emailReminders ? 'Lembretes por e-mail ativados.' : 'Lembretes por e-mail desativados.');
      } else {
        toast.success(updated.buildingNotices ? 'Avisos do edifício ativados.' : 'Avisos do edifício desativados.');
      }
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Card>
      <CardHeader title="Lembretes" description="Avisamos 7 dias antes de cada manutenção e quando ela atrasa." />
      <div className="divide-y divide-stone-100">
        <PreferenceSwitch
          id="email-reminders"
          title="Resumo por e-mail"
          description={`No máximo um e-mail por dia, só quando houver algo novo.${user.emailVerified ? '' : ' Confirme seu e-mail para recebê-lo.'}`}
          on={user.emailReminders}
          disabled={update.isPending}
          onToggle={() => update.mutate({ emailReminders: !user.emailReminders })}
        />
        <PreferenceSwitch
          id="building-notices"
          title="Novidades do edifício"
          description="Para quem mora num edifício ligado ao Zelo: quando a gestão libera um documento ou uma assembleia, e quando mexe numa solicitação que você abriu. Na central e no resumo por e-mail."
          on={user.buildingNotices}
          disabled={update.isPending}
          onToggle={() => update.mutate({ buildingNotices: !user.buildingNotices })}
        />
      </div>
    </Card>
  );
}

function PreferenceSwitch(props: { id: string; title: string; description: string; on: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <div className="flex items-start justify-between gap-4 p-5 sm:p-6">
      <div>
        <p id={`${props.id}-label`} className="font-medium text-stone-900">
          {props.title}
        </p>
        <p className="mt-0.5 text-sm text-stone-600">{props.description}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={props.on}
        aria-labelledby={`${props.id}-label`}
        disabled={props.disabled}
        onClick={props.onToggle}
        className={cn(
          'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-60',
          props.on ? 'bg-brand-600' : 'bg-stone-300',
        )}
      >
        <span className={cn('inline-block size-5 rounded-full bg-white shadow transition-transform', props.on ? 'translate-x-6' : 'translate-x-1')} />
      </button>
    </div>
  );
}

/** Leitura de documentos por IA: só com autorização da pessoa, que pode retirar quando quiser. */
function AiCard() {
  const status = useQuery(aiStatusQuery());
  const consent = useSetAiConsent();
  const toast = useToast();
  if (!status.data?.enabled) return null;
  const on = status.data.consented;
  return (
    <Card>
      <CardHeader
        title="Leitura por IA"
        description={status.data.simulated ? 'Por enquanto, um simulador: nenhum documento sai do Zelo.' : 'Para sugerir o cadastro a partir de fotos e PDFs de recibos.'}
      />
      <div className="flex items-start justify-between gap-4 p-5 sm:p-6">
        <div>
          <p id="ai-consent-label" className="font-medium text-stone-900">
            Autorizo enviar documentos para leitura
          </p>
          <p className="mt-0.5 text-sm text-stone-600">
            Só os arquivos que você escolher, um de cada vez. O arquivo não fica guardado no Zelo e tudo o que a IA sugerir passa
            pela sua revisão. {status.data.usedThisMonth} de {status.data.monthlyLimit} leituras usadas neste mês.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby="ai-consent-label"
          disabled={consent.isPending}
          onClick={() =>
            consent.mutate(!on, {
              onSuccess: () => toast.success(on ? 'Autorização retirada.' : 'Leitura por IA autorizada.'),
              onError: (err) => toast.error(errorMessage(err)),
            })
          }
          className={cn(
            'relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors disabled:opacity-60',
            on ? 'bg-brand-600' : 'bg-stone-300',
          )}
        >
          <span className={cn('inline-block size-5 rounded-full bg-white shadow transition-transform', on ? 'translate-x-6' : 'translate-x-1')} />
        </button>
      </div>
    </Card>
  );
}

const passwordFormSchema = changePasswordInput
  .extend({ confirm: z.string() })
  .refine((v) => v.newPassword === v.confirm, { path: ['confirm'], error: 'As senhas não são iguais.' });

function PasswordCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const initial = { currentPassword: '', newPassword: '', confirm: '' };
  const form = useForm({
    schema: passwordFormSchema,
    initial,
    onSubmit: async ({ currentPassword, newPassword }) => {
      await api('POST', '/account/password', { currentPassword, newPassword });
      form.reset(initial);
      await qc.invalidateQueries({ queryKey: ['sessions'] });
      toast.success('Senha alterada. Os outros dispositivos foram desconectados.');
    },
  });

  return (
    <Card>
      <CardHeader title="Senha" description="Ao trocar a senha, os outros dispositivos são desconectados." />
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5 p-5 sm:p-6">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <Field
          label="Senha atual"
          type="password"
          autoComplete="current-password"
          className="sm:max-w-[calc(50%-10px)]"
          {...form.field('currentPassword')}
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Nova senha"
            type="password"
            autoComplete="new-password"
            hint={`Pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`}
            {...form.field('newPassword')}
          />
          <Field label="Repita a nova senha" type="password" autoComplete="new-password" {...form.field('confirm')} />
        </div>
        <div className="flex justify-end">
          <Button type="submit" loading={form.submitting}>
            Alterar senha
          </Button>
        </div>
      </form>
    </Card>
  );
}

function SessionsCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<{ sessions: SessionInfo[] }>('GET', '/account/sessions').then((r) => r.sessions),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api('DELETE', `/account/sessions/${id}`),
    onSuccess: () => {
      toast.success('Dispositivo desconectado.');
      return qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const revokeOthers = useMutation({
    mutationFn: () => api('POST', '/account/sessions/revoke-others'),
    onSuccess: () => {
      toast.success('Todos os outros dispositivos foram desconectados.');
      return qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const others = sessions.data?.filter((s) => !s.current).length ?? 0;

  return (
    <Card>
      <CardHeader
        title="Dispositivos conectados"
        description="Onde sua conta está aberta agora. Não reconhece algum? Desconecte."
        action={
          others > 0 && (
            <Button variant="secondary" size="sm" loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
              Desconectar os outros
            </Button>
          )
        }
      />
      {sessions.isPending ? (
        <div className="flex justify-center p-8 text-brand-700">
          <Spinner className="size-6" label="Carregando dispositivos" />
        </div>
      ) : sessions.isError ? (
        <div className="p-5 sm:p-6">
          <Alert tone="error">{errorMessage(sessions.error)}</Alert>
        </div>
      ) : (
        <ul className="divide-y divide-stone-100">
          {sessions.data.map((s) => {
            const mobile = /iOS|Android/.test(s.device);
            const Icon = mobile ? Smartphone : Laptop;
            return (
              <li key={s.id} className="flex items-center gap-4 px-5 py-4 sm:px-6">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-stone-100 text-stone-600">
                  <Icon className="size-5" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-stone-900">
                    {s.device}
                    {s.current && (
                      <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-800 ring-1 ring-brand-200">
                        Este dispositivo
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 truncate text-sm text-stone-500">
                    {s.current ? 'Ativo agora' : `Último acesso ${formatRelative(s.lastSeenAt)}`}
                    {s.ip && ` · IP ${s.ip}`}
                  </p>
                </div>
                {!s.current && (
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={revoke.isPending && revoke.variables === s.id}
                    onClick={() => revoke.mutate(s.id)}
                  >
                    Desconectar
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function DangerZone() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const properties = useQuery({ ...propertiesQuery, enabled: open });
  const trash = useQuery({ ...trashQuery, enabled: open });
  // Imóveis próprios ativos impedem a exclusão: transferir ou excluir antes.
  const owned = properties.data?.filter((p) => p.role === 'owner') ?? [];
  const participating = properties.data?.filter((p) => p.role !== 'owner').length ?? 0;
  const trashed = trash.data ?? [];
  const loading = properties.isPending || trash.isPending;
  const form = useForm({
    schema: deleteAccountInput,
    initial: { password: '' },
    onSubmit: async (data) => {
      await api('POST', '/account/delete', data);
      qc.clear();
      qc.setQueryData(meQuery.queryKey, null);
      await navigate({ to: '/', replace: true });
    },
  });

  return (
    <Card className="ring-red-200">
      <CardHeader
        title="Excluir conta"
        description="Apaga sua conta e seus dados pessoais de forma permanente."
        action={
          <Button
            variant="danger-outline"
            onClick={() => {
              form.reset();
              setOpen(true);
            }}
          >
            Excluir conta
          </Button>
        }
      />
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Excluir sua conta?"
        description="Sua conta e seus dados pessoais serão apagados e não poderão ser recuperados."
      >
        {loading ? (
          <div className="flex justify-center py-6 text-brand-700">
            <Spinner className="size-5" label="Carregando seus imóveis" />
          </div>
        ) : owned.length > 0 ? (
          <div className="space-y-5">
            <Alert
              tone="warning"
              title={owned.length === 1 ? 'Você ainda é proprietário de um imóvel' : `Você ainda é proprietário de ${owned.length} imóveis`}
            >
              Para excluir a conta, transfira cada imóvel para quem vai continuar cuidando dele, ou exclua o imóvel. Assim
              nenhum imóvel fica sem dono e ninguém perde o histórico sem aviso.
              <ul className="mt-1.5 list-disc pl-4">
                {owned.map((p) => (
                  <li key={p.id}>
                    <Link
                      to="/app/imoveis/$propertyId"
                      params={{ propertyId: p.id }}
                      search={{ aba: 'sobre' }}
                      className="font-semibold underline"
                      onClick={() => setOpen(false)}
                    >
                      {p.name}
                    </Link>
                    {p.memberCount > 1 && ` (compartilhado com ${p.memberCount - 1} ${p.memberCount === 2 ? 'pessoa' : 'pessoas'})`}
                  </li>
                ))}
              </ul>
            </Alert>
            <div className="flex justify-end">
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Entendi
              </Button>
            </div>
          </div>
        ) : (
          <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
            {form.formError && <Alert tone="error">{form.formError}</Alert>}
            <ul className="list-disc space-y-1 pl-5 text-sm text-stone-600">
              {trashed.length > 0 && (
                <li>
                  {trashed.length === 1
                    ? `O imóvel na lixeira (${trashed[0]!.name}) é apagado de vez agora.`
                    : `Os ${trashed.length} imóveis na lixeira são apagados de vez agora.`}
                </li>
              )}
              {participating > 0 && (
                <li>
                  Você sai {participating === 1 ? 'do imóvel' : `dos ${participating} imóveis`} de outras pessoas. O que você
                  registrou lá continua no histórico deles, sem o seu nome.
                </li>
              )}
              <li>
                Os PDFs dos dossiês que você emitiu em imóveis já vendidos são apagados, menos o que foi junto na entrega.
                Quem tem um código continua podendo conferir a autenticidade por 5 anos depois da emissão.
              </li>
            </ul>
            <Field label="Sua senha" type="password" autoComplete="current-password" autoFocus {...form.field('password')} />
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <Button variant="secondary" onClick={() => setOpen(false)}>
                Cancelar
              </Button>
              <Button type="submit" variant="danger" loading={form.submitting}>
                Excluir definitivamente
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </Card>
  );
}
