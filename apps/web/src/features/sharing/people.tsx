import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightLeft, Clock, Home, KeyRound, LogOut, Mail, Send, Trash2, UserPlus } from 'lucide-react';
import {
  createInviteInput,
  createTransferInput,
  MAX_MEMBERS_PER_PROPERTY,
  ROLE_DESCRIPTION,
  ROLE_LABEL,
  type InviteRole,
  type PendingInvite,
  type PropertySummary,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field } from '@/components/ui/field';
import { Alert, Avatar, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatRelative } from '@/lib/format';
import { useForm } from '@/lib/use-form';
import {
  invitesQuery,
  membersQuery,
  ownershipQuery,
  useChangeRole,
  useInvite,
  useRemoveMember,
  useRevokeInvite,
  useStartTransfer,
} from './queries';

/** Escolha do tipo de acesso em cartões, com a explicação de cada um. */
function RolePicker({ value, onChange }: { value: InviteRole; onChange: (role: InviteRole) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium text-stone-800">Tipo de acesso</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {(['editor', 'viewer'] as const).map((role) => (
          <label
            key={role}
            className={cn(
              'cursor-pointer rounded-lg p-3 ring-1 transition-colors ring-inset has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand-600',
              value === role ? 'bg-brand-50 ring-brand-500' : 'ring-stone-300 hover:bg-stone-50',
            )}
          >
            <input
              type="radio"
              name="role"
              value={role}
              checked={value === role}
              onChange={() => onChange(role)}
              className="sr-only"
            />
            <span className="block text-sm font-semibold text-stone-900">{ROLE_LABEL[role]}</span>
            <span className="mt-0.5 block text-[13px] leading-snug text-stone-600">{ROLE_DESCRIPTION[role]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function InviteForm({ propertyId, full }: { propertyId: string; full: boolean }) {
  const toast = useToast();
  const invite = useInvite(propertyId);
  const initial = { email: '', role: 'editor' as InviteRole };
  const form = useForm({
    schema: createInviteInput,
    initial,
    onSubmit: async (data) => {
      await invite.mutateAsync(data);
      toast.success(`Convite enviado para ${data.email}.`);
      form.reset(initial);
    },
  });

  if (full) {
    return (
      <Alert tone="info">
        Este imóvel já tem {MAX_MEMBERS_PER_PROPERTY} pessoas com acesso. Remova alguém para convidar outra pessoa.
      </Alert>
    );
  }

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-4">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <Field
        label="E-mail da pessoa"
        type="email"
        inputMode="email"
        autoComplete="off"
        placeholder="nome@exemplo.com"
        {...form.field('email')}
      />
      <RolePicker value={form.values.role as InviteRole} onChange={(r) => form.setValue('role', r)} />
      <div className="flex justify-end">
        <Button type="submit" loading={form.submitting}>
          <Send className="size-4" aria-hidden /> Enviar convite
        </Button>
      </div>
    </form>
  );
}

function InviteRow({ invite }: { invite: PendingInvite }) {
  const toast = useToast();
  const revoke = useRevokeInvite();
  return (
    <li className="flex items-center gap-3 py-3">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-stone-100 text-stone-500">
        {invite.kind === 'transfer' ? <ArrowRightLeft className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-stone-900">{invite.email}</span>
        <span className="block text-[13px] text-stone-500">
          {invite.kind === 'transfer' ? 'Transferência' : ROLE_LABEL[invite.role]} · expira{' '}
          {formatRelative(invite.expiresAt)}
        </span>
      </span>
      <Button
        variant="ghost"
        size="sm"
        loading={revoke.isPending}
        onClick={async () => {
          try {
            await revoke.mutateAsync(invite.id);
            toast.success(invite.kind === 'transfer' ? 'Transferência cancelada.' : 'Convite cancelado.');
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      >
        Cancelar
      </Button>
    </li>
  );
}

/** Quem tem acesso ao imóvel. O proprietário convida, muda o papel e remove; os demais veem a lista e podem sair. */
export function PeopleDialog({
  property,
  open,
  onClose,
}: {
  property: PropertySummary;
  open: boolean;
  onClose: () => void;
}) {
  const isOwner = property.role === 'owner';
  const members = useQuery({ ...membersQuery(property.id), enabled: open });
  const invites = useQuery({ ...invitesQuery(property.id), enabled: open && isOwner });
  const changeRole = useChangeRole(property.id);
  const remove = useRemoveMember(property.id);
  const toast = useToast();
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<{ userId: string; name: string } | null>(null);

  const memberInvites = invites.data?.filter((i) => i.kind === 'member') ?? [];
  const full = (members.data?.length ?? 0) >= MAX_MEMBERS_PER_PROPERTY;

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(o) => !o && onClose()}
        size="lg"
        title="Pessoas com acesso"
        description={
          isOwner
            ? 'Convide quem divide a casa com você, a administradora ou quem cuida da manutenção. Cada pessoa usa a própria conta.'
            : 'Quem acompanha este imóvel no Zelo.'
        }
      >
        {members.isPending ? (
          <div className="flex justify-center py-8 text-brand-700">
            <Spinner className="size-6" label="Carregando pessoas" />
          </div>
        ) : members.isError ? (
          <Alert tone="error">{errorMessage(members.error)}</Alert>
        ) : (
          <ul className="divide-y divide-stone-100">
            {members.data.map((m) => (
              <li key={m.userId} className="flex items-center gap-3 py-3">
                <Avatar name={m.name} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-stone-900">
                    {m.name}
                    {m.isYou && <span className="font-normal text-stone-500"> (você)</span>}
                  </span>
                  {m.email && <span className="block truncate text-[13px] text-stone-500">{m.email}</span>}
                </span>
                {isOwner && m.role !== 'owner' ? (
                  <>
                    <label className="sr-only" htmlFor={`role-${m.userId}`}>
                      Acesso de {m.name}
                    </label>
                    <select
                      id={`role-${m.userId}`}
                      value={m.role}
                      disabled={changeRole.isPending}
                      onChange={async (e) => {
                        try {
                          await changeRole.mutateAsync({ userId: m.userId, role: e.target.value as InviteRole });
                          toast.success(`${m.name} agora: ${ROLE_LABEL[e.target.value as InviteRole].toLowerCase()}.`);
                        } catch (err) {
                          toast.error(errorMessage(err));
                        }
                      }}
                      className="h-9 rounded-md bg-white pr-2 pl-2 text-sm text-stone-800 ring-1 ring-stone-300 ring-inset focus:ring-2 focus:ring-brand-600 focus:outline-none"
                    >
                      <option value="editor">{ROLE_LABEL.editor}</option>
                      <option value="viewer">{ROLE_LABEL.viewer}</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setRemoving({ userId: m.userId, name: m.name })}
                      aria-label={`Remover ${m.name}`}
                      title="Remover acesso"
                      className="grid size-9 place-items-center rounded-md text-stone-400 hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  </>
                ) : (
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2.5 py-1 text-xs font-medium',
                      m.role === 'owner' ? 'bg-brand-50 text-brand-800' : 'bg-stone-100 text-stone-600',
                    )}
                  >
                    {ROLE_LABEL[m.role]}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}

        {isOwner && (
          <>
            {memberInvites.length > 0 && (
              <section className="mt-4" aria-labelledby="pending-invites">
                <h3 id="pending-invites" className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-stone-500 uppercase">
                  <Clock className="size-3.5" aria-hidden /> Aguardando aceite
                </h3>
                <ul className="divide-y divide-stone-100">
                  {memberInvites.map((i) => (
                    <InviteRow key={i.id} invite={i} />
                  ))}
                </ul>
              </section>
            )}
            <section className="mt-5 border-t border-stone-100 pt-5" aria-labelledby="invite-title">
              <h3 id="invite-title" className="mb-3 flex items-center gap-2 text-sm font-semibold text-stone-900">
                <UserPlus className="size-4 text-brand-700" aria-hidden /> Convidar alguém
              </h3>
              <InviteForm propertyId={property.id} full={full} />
            </section>
          </>
        )}
      </Dialog>

      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={`Remover ${removing?.name ?? ''}?`}
        description="A pessoa deixa de ver o imóvel e de receber os lembretes dele. O que ela registrou continua no histórico."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemoving(null)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={async () => {
                if (!removing) return;
                try {
                  await remove.mutateAsync(removing.userId);
                  await qc.invalidateQueries({ queryKey: ['properties'] });
                  toast.success(`${removing.name} não tem mais acesso.`);
                  setRemoving(null);
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Remover acesso
            </Button>
          </>
        }
      />
    </>
  );
}

/**
 * As passagens de dono no Zelo, como as averbações de uma matrícula: o cadastro e cada
 * transferência aceita. Só datas: quem foi dono antes não aparece para quem veio depois.
 */
export function OwnershipCard({ property }: { property: PropertySummary }) {
  const history = useQuery(ownershipQuery(property.id));
  if (!history.isSuccess || history.data.length === 0) return null;
  const owners = history.data.length;

  return (
    <Card>
      <CardHeader
        title="Histórico de proprietários"
        description={
          owners === 1
            ? 'O imóvel está com o mesmo proprietário desde o cadastro no Zelo.'
            : `O histórico passou por ${owners} proprietários no Zelo, sempre com os selos intactos.`
        }
      />
      <ol className="space-y-3 px-5 py-4 sm:px-6" aria-label="Passagens de proprietário">
        {history.data.map((event, i) => {
          const Icon = event.kind === 'registered' ? Home : KeyRound;
          const current = i === owners - 1;
          return (
            <li key={`${event.kind}-${event.at}`} className="flex items-center gap-3 text-sm">
              <span
                className={cn(
                  'grid size-8 shrink-0 place-items-center rounded-full',
                  current ? 'bg-brand-50 text-brand-700' : 'bg-stone-100 text-stone-500',
                )}
              >
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-stone-900">
                  {event.kind === 'registered' ? 'Cadastrado no Zelo' : `Transferido ao ${i + 1}º proprietário`}
                </span>
                <span className="block text-[13px] text-stone-500">
                  {formatDate(event.at)}
                  {current && ' · proprietário atual'}
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

/** Transferência para o comprador, como uma passagem de escritura do histórico. */
export function TransferCard({ property }: { property: PropertySummary }) {
  const toast = useToast();
  const invites = useQuery(invitesQuery(property.id));
  const start = useStartTransfer(property.id);
  const revoke = useRevokeInvite();
  const [open, setOpen] = useState(false);
  const initial = { email: '', keepAccess: false };
  const form = useForm({
    schema: createTransferInput,
    initial,
    onSubmit: async (data) => {
      await start.mutateAsync(data);
      toast.success(`Pedido de transferência enviado para ${data.email}.`);
      form.reset(initial);
      setOpen(false);
    },
  });
  const pending = invites.data?.find((i) => i.kind === 'transfer');

  return (
    <Card>
      <CardHeader
        title="Vendeu ou vai entregar o imóvel?"
        description="Transfira o imóvel com todo o histórico, as fotos, as notas e as garantias para a conta do novo proprietário. Os selos continuam válidos."
        action={
          !pending && (
            <Button variant="secondary" onClick={() => setOpen(true)}>
              <ArrowRightLeft className="size-4" aria-hidden /> Transferir imóvel
            </Button>
          )
        }
      />
      {pending && (
        <div className="px-5 py-4 sm:px-6">
          <Alert
            tone="warning"
            title="Transferência aguardando aceite"
            action={
              <Button
                variant="secondary"
                size="sm"
                loading={revoke.isPending}
                onClick={async () => {
                  try {
                    await revoke.mutateAsync(pending.id);
                    toast.success('Transferência cancelada.');
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }}
              >
                Cancelar
              </Button>
            }
          >
            Enviada para <strong>{pending.email}</strong>. O link expira {formatRelative(pending.expiresAt)}.
            {pending.keepAccess ? ' Você continuará com acesso de leitura.' : ''}
          </Alert>
        </div>
      )}

      <Dialog
        open={open}
        onOpenChange={setOpen}
        title="Transferir imóvel"
        description="O novo proprietário recebe um e-mail e precisa aceitar com uma conta no Zelo usando esse endereço."
      >
        <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
          {form.formError && <Alert tone="error">{form.formError}</Alert>}
          <Field
            label="E-mail do novo proprietário"
            type="email"
            inputMode="email"
            autoComplete="off"
            {...form.field('email')}
          />
          <Checkbox {...form.checkbox('keepAccess')} label="Continuar vendo o histórico depois da transferência (só leitura)" />
          <Alert tone="warning" title="Quando a pessoa aceitar">
            <ul className="list-disc space-y-1 pl-4">
              <li>ela passa a ser a proprietária, com todo o histórico;</li>
              <li>as outras pessoas com acesso são removidas;</li>
              <li>{form.values.keepAccess ? 'você fica só com acesso de leitura;' : 'você deixa de ver o imóvel;'}</li>
              <li>não dá para desfazer sem que ela transfira de volta.</li>
            </ul>
          </Alert>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit" loading={form.submitting}>
              Enviar pedido de transferência
            </Button>
          </div>
        </form>
      </Dialog>
    </Card>
  );
}

/** Para quem não é o proprietário: deixar de acompanhar o imóvel. */
export function LeaveCard({ property, userId }: { property: PropertySummary; userId: string }) {
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const remove = useRemoveMember(property.id);
  const [confirm, setConfirm] = useState(false);
  return (
    <Card>
      <CardHeader
        title="Sair do imóvel"
        description="Você deixa de ver este imóvel e de receber os lembretes dele. Para voltar, precisa de um novo convite."
        action={
          <Button variant="danger-outline" onClick={() => setConfirm(true)}>
            <LogOut className="size-4" aria-hidden /> Sair do imóvel
          </Button>
        }
      />
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Sair de “${property.name}”?`}
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancelar
            </Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              onClick={async () => {
                try {
                  await remove.mutateAsync(userId);
                  toast.success('Você saiu do imóvel.');
                  await navigate({ to: '/app/imoveis', replace: true });
                  qc.removeQueries({ queryKey: ['properties', property.id] });
                  await Promise.all(
                    ['properties', 'overview', 'notifications', 'agenda'].map((key) => qc.invalidateQueries({ queryKey: [key] })),
                  );
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              Sair
            </Button>
          </>
        }
      />
    </Card>
  );
}
