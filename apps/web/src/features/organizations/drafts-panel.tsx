import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clock, PencilLine, Plus, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import {
  BR_STATES,
  DECLINE_REASONS,
  DRAFT_STATUS,
  MANAGEMENT_ACCESS,
  orgCan,
  type BuildingDraft,
  type BuildingDraftData,
  type BuildingDraftStatus,
  type ManagementAccess,
  type Organization,
} from '@zelo/shared';
import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { ApiError, errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatDate, formatRelative } from '@/lib/format';
import {
  buildingDraftsQuery,
  useCancelBuildingDraft,
  useCreateBuildingDraft,
  useResendBuildingDraft,
  useUpdateBuildingDraft,
} from './queries';

const TONE: Record<BuildingDraftStatus, string> = {
  pending: 'bg-amber-50 text-amber-900 ring-amber-200',
  expired: 'bg-stone-100 text-stone-700 ring-stone-200',
  accepted: 'bg-brand-50 text-brand-800 ring-brand-200',
  declined: 'bg-red-50 text-red-800 ring-red-200',
  canceled: 'bg-stone-100 text-stone-600 ring-stone-200',
};

export function DraftStatus({ status }: { status: BuildingDraftStatus }) {
  return (
    <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset', TONE[status])}>
      {DRAFT_STATUS[status]}
    </span>
  );
}

export function addressLine(d: BuildingDraftData) {
  const street = [d.street, d.streetNumber].filter(Boolean).join(', ');
  const city = [d.city, d.state].filter(Boolean).join('/');
  return [street, d.neighborhood, city].filter(Boolean).join(' · ');
}

/** Aviso no painel: pré-cadastros esperando o síndico, sem dados do condomínio. */
export function PendingDraftsNotice({ org, count }: { org: Organization; count: number }) {
  if (!count) return null;
  return (
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
      <p className="flex items-center gap-2 text-sm text-stone-700">
        <Clock className="size-4 text-amber-700" aria-hidden />
        {count === 1 ? '1 edifício aguarda' : `${count} edifícios aguardam`} a confirmação do síndico. Eles entram no painel quando forem aceitos.
      </p>
      <Link to="/app/carteira" search={{ org: org.id, aba: 'edificios' }} className="text-sm font-medium text-brand-700 hover:underline">
        Ver pré-cadastros
      </Link>
    </Card>
  );
}

/** Pré-cadastros da administradora, na aba "Edifícios e equipe". */
export function DraftsCard({ org }: { org: Organization }) {
  const drafts = useQuery(buildingDraftsQuery(org.id));
  const admin = orgCan(org.myRole, 'org.buildings');
  const [editing, setEditing] = useState<BuildingDraft | 'new' | null>(null);
  const [canceling, setCanceling] = useState<BuildingDraft | null>(null);
  const resend = useResendBuildingDraft(org.id);
  const toast = useToast();
  const [showClosed, setShowClosed] = useState(false);

  const list = drafts.data ?? [];
  const open = list.filter((d) => d.status === 'pending' || d.status === 'expired');
  const closed = list.filter((d) => d.status !== 'pending' && d.status !== 'expired');

  return (
    <Card>
      <CardHeader
        title={`Aguardando o síndico (${open.length})`}
        description="Edifícios que a administradora pré-cadastrou. Só entram na carteira quando o síndico confere os dados e aceita; até lá, não há acesso a nada do condomínio."
        action={
          admin && (
            <Button size="sm" onClick={() => setEditing('new')}>
              <Plus className="size-4" aria-hidden /> Pré-cadastrar edifício
            </Button>
          )
        }
      />
      {drafts.isPending ? (
        <Spinner className="mx-auto mb-5 size-5 text-brand-700" label="Carregando" />
      ) : drafts.isError ? (
        <div className="px-5 pb-5">
          <Alert tone="error">{errorMessage(drafts.error)}</Alert>
        </div>
      ) : open.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-stone-500">Nenhum pré-cadastro em aberto.</p>
      ) : (
        <ul className="divide-y divide-stone-100">
          {open.map((d) => (
            <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3.5">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 font-semibold text-stone-900">
                  {d.data.name} <DraftStatus status={d.status} />
                </p>
                <p className="text-[13px] text-stone-500">
                  {addressLine(d.data) || 'Sem endereço'}
                  {d.unitsCount > 0 && ` · ${d.unitsCount} unidades`} · pede {d.proposedAccess === 'editor' ? 'gestão' : 'consulta'}
                </p>
                <p className="text-[13px] text-stone-600">
                  {d.managerName ? `Convite para ${d.managerName}${d.managerEmail ? ` (${d.managerEmail})` : ''}` : 'Convite enviado ao síndico'}
                  {' · '}
                  {d.status === 'expired' ? `venceu ${formatRelative(d.expiresAt)}` : `vence ${formatRelative(d.expiresAt)}`}
                  {d.sentCount > 1 && ` · enviado ${d.sentCount} vezes`}
                </p>
              </div>
              {admin && (
                <div className="flex gap-1">
                  {d.status === 'pending' && (
                    <Button variant="secondary" size="sm" onClick={() => setEditing(d)}>
                      <PencilLine className="size-4" aria-hidden /> Corrigir
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={resend.isPending && resend.variables === d.id}
                    onClick={async () => {
                      try {
                        await resend.mutateAsync(d.id);
                        toast.success('Convite reenviado com um link novo.');
                      } catch (e) {
                        toast.error(errorMessage(e));
                      }
                    }}
                  >
                    <RefreshCw className="size-4" aria-hidden /> Reenviar
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setCanceling(d)}>
                    Cancelar
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {closed.length > 0 && (
        <div className="border-t border-stone-100 px-5 py-3">
          <button type="button" className="text-sm font-medium text-brand-700 hover:underline" onClick={() => setShowClosed((v) => !v)}>
            {showClosed ? 'Esconder encerrados' : `Ver encerrados (${closed.length})`}
          </button>
          {showClosed && (
            <ul className="mt-2 space-y-2">
              {closed.map((d) => (
                <li key={d.id} className="text-sm">
                  <span className="font-medium text-stone-800">{d.data.name}</span> <DraftStatus status={d.status} />
                  <span className="block text-[13px] text-stone-500">
                    {d.endedAt && formatDate(d.endedAt)}
                    {d.status === 'declined' && d.declineReason && ` · ${DECLINE_REASONS[d.declineReason]}`}
                    {d.status === 'accepted' && (d.linkedExisting ? ' · o síndico usou o edifício que já tinha no Zelo' : ' · o síndico criou o edifício')}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {editing && <DraftDialog org={org} draft={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {canceling && <CancelDialog org={org} draft={canceling} onClose={() => setCanceling(null)} />}
    </Card>
  );
}

const num = (v: FormDataEntryValue | null) => {
  const s = String(v ?? '').trim();
  return s === '' ? null : Number(s);
};
const text = (v: FormDataEntryValue | null) => String(v ?? '').trim() || null;

function DraftDialog({ org, draft, onClose }: { org: Organization; draft: BuildingDraft | null; onClose: () => void }) {
  const create = useCreateBuildingDraft(org.id);
  const update = useUpdateBuildingDraft(org.id);
  const toast = useToast();
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const d = draft?.data;
  const pending = create.isPending || update.isPending;

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const from = num(f.get('fromFloor'));
    const to = num(f.get('toFloor'));
    const per = num(f.get('perFloor'));
    const data: BuildingDraftData = {
      name: String(f.get('name') ?? '').trim(),
      street: text(f.get('street')),
      streetNumber: text(f.get('streetNumber')),
      neighborhood: text(f.get('neighborhood')),
      postalCode: text(f.get('postalCode')),
      city: text(f.get('city')),
      state: (text(f.get('state')) as BuildingDraftData['state']) ?? null,
      builtYear: num(f.get('builtYear')),
      units: from !== null && to !== null && per !== null ? { fromFloor: from, toFloor: to, perFloor: per } : null,
    };
    const input = {
      data,
      managerName: String(f.get('managerName') ?? '').trim(),
      managerEmail: String(f.get('managerEmail') ?? '').trim(),
      proposedAccess: f.get('proposedAccess') as ManagementAccess,
      message: text(f.get('message')),
    };
    setFields({});
    setError(null);
    try {
      if (draft) {
        await update.mutateAsync({ id: draft.id, ...input });
        toast.success(input.managerEmail !== draft.managerEmail ? 'Dados corrigidos e convite enviado ao novo e-mail.' : 'Dados corrigidos. O síndico vê a versão nova no mesmo link.');
      } else {
        await create.mutateAsync(input);
        toast.success('Pré-cadastro feito e convite enviado ao síndico.');
      }
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields);
      setError(errorMessage(err));
      requestAnimationFrame(() => document.getElementById('draft-error')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
    }
  }

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(o) => !o && onClose()}
      title={draft ? `Corrigir ${draft.data.name}` : 'Pré-cadastrar edifício'}
      description="Só dados básicos, que o síndico vai conferir. O edifício não fica ativo e a administradora não acessa nada até ele aceitar."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="draft-form" loading={pending}>
            {draft ? 'Salvar correção' : 'Enviar convite ao síndico'}
          </Button>
        </>
      }
    >
      <form id="draft-form" onSubmit={submit} className="space-y-5" noValidate>
        {error && (
          <div id="draft-error">
            <Alert tone="error">{error}</Alert>
          </div>
        )}
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold text-stone-900">Edifício</legend>
          <Field label="Nome do edifício" name="name" required defaultValue={d?.name} error={fields['data.name']} placeholder="Edifício Aroeira" />
          <div className="grid gap-3 sm:grid-cols-[1fr_7rem]">
            <Field label="Rua" name="street" defaultValue={d?.street ?? ''} error={fields['data.street']} />
            <Field label="Número" name="streetNumber" defaultValue={d?.streetNumber ?? ''} error={fields['data.streetNumber']} />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Bairro" name="neighborhood" defaultValue={d?.neighborhood ?? ''} />
            <Field label="CEP" name="postalCode" inputMode="numeric" defaultValue={d?.postalCode ?? ''} error={fields['data.postalCode']} />
          </div>
          <div className="grid gap-3 sm:grid-cols-[1fr_6rem_7rem]">
            <Field label="Cidade" name="city" defaultValue={d?.city ?? ''} />
            <SelectField label="UF" name="state" defaultValue={d?.state ?? ''}>
              <option value="">—</option>
              {BR_STATES.map((uf) => (
                <option key={uf}>{uf}</option>
              ))}
            </SelectField>
            <Field label="Ano" name="builtYear" inputMode="numeric" defaultValue={d?.builtYear ?? ''} error={fields['data.builtYear']} />
          </div>
          <div>
            <p className="text-sm font-medium text-stone-800">Unidades (opcional)</p>
            <div className="mt-1.5 grid grid-cols-3 gap-3">
              <Field label="Do andar" name="fromFloor" inputMode="numeric" defaultValue={d?.units?.fromFloor ?? ''} error={fields['data.units.fromFloor']} />
              <Field label="Até o andar" name="toFloor" inputMode="numeric" defaultValue={d?.units?.toFloor ?? ''} error={fields['data.units.toFloor']} />
              <Field label="Por andar" name="perFloor" inputMode="numeric" defaultValue={d?.units?.perFloor ?? ''} error={fields['data.units.perFloor']} />
            </div>
            <p className="mt-1 text-[13px] text-stone-500">Só a numeração (Apto 11, 12…). Nenhum dado de morador.</p>
          </div>
        </fieldset>
        <fieldset className="space-y-3">
          <legend className="mb-1 text-sm font-semibold text-stone-900">Síndico</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nome do síndico" name="managerName" required defaultValue={draft?.managerName ?? ''} error={fields.managerName} />
            <Field
              label="E-mail do síndico"
              name="managerEmail"
              type="email"
              required
              defaultValue={draft?.managerEmail ?? ''}
              error={fields.managerEmail}
              hint={draft ? 'Trocar o e-mail invalida o link anterior.' : undefined}
            />
          </div>
          <SelectField label="Acesso que a administradora pede" name="proposedAccess" defaultValue={draft?.proposedAccess ?? 'editor'} hint="O síndico decide no aceite.">
            {(Object.keys(MANAGEMENT_ACCESS) as ManagementAccess[]).map((a) => (
              <option key={a} value={a}>
                {MANAGEMENT_ACCESS[a]}
              </option>
            ))}
          </SelectField>
          <TextareaField label="Mensagem ao síndico (opcional)" name="message" rows={2} maxLength={500} defaultValue={draft?.message ?? ''} />
        </fieldset>
        <p className="flex gap-2 rounded-lg bg-stone-50 p-3 text-[13px] text-stone-600 ring-1 ring-stone-200 ring-inset">
          <ShieldAlert className="size-4 shrink-0 text-brand-700" aria-hidden />
          Use só dados que a administradora tem por relação com o condomínio. O nome e o e-mail do síndico servem apenas para este convite e são apagados se ele recusar, se o convite for cancelado ou 30 dias depois de vencer.
        </p>
      </form>
    </Dialog>
  );
}

function CancelDialog({ org, draft, onClose }: { org: Organization; draft: BuildingDraft; onClose: () => void }) {
  const cancel = useCancelBuildingDraft(org.id);
  const toast = useToast();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Cancelar o pré-cadastro de ${draft.data.name}?`}
      description="O link enviado ao síndico deixa de valer e o contato dele é apagado. O registro do pré-cadastro fica no histórico."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Voltar
          </Button>
          <Button
            variant="danger"
            loading={cancel.isPending}
            onClick={async () => {
              try {
                await cancel.mutateAsync(draft.id);
                toast.success('Pré-cadastro cancelado.');
                onClose();
              } catch (e) {
                toast.error(errorMessage(e));
              }
            }}
          >
            <XCircle className="size-4" aria-hidden /> Cancelar convite
          </Button>
        </>
      }
    />
  );
}

