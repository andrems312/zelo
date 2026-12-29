import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, FileText, MessageSquare, Pencil, Phone, Plus, ShieldCheck, Siren } from 'lucide-react';
import { z } from 'zod';
import {
  CLAIM_STATUSES,
  ISSUE_UNDO_HOURS,
  OPEN_CLAIM_STATUSES,
  POLICY_KINDS,
  diffDays,
  formatMoney,
  todayIn,
  type ClaimEvent,
  type ClaimStatus,
  type InsuranceClaim,
  type InsurancePolicy,
  type PolicyStatus,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { TextareaField } from '@/components/ui/field';
import { Alert, Card, CardHeader } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { occurredText } from '@/features/issues/ui';
import { EmptyState, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';
import { ClaimProgressForm, OpenClaimDialog, PolicyDialog } from './forms';
import { claimQuery, insuranceQuery, useClaimNote, useDeleteClaim } from './queries';

const badge = 'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset';

const POLICY_STATUS: Record<PolicyStatus, { label: string; className: string }> = {
  active: {
    label: 'Vigente',
    className: 'bg-brand-50 text-brand-800 ring-brand-200',
  },
  expiring: {
    label: 'Vence em breve',
    className: 'bg-amber-50 text-amber-900 ring-amber-200',
  },
  expired: {
    label: 'Vencida',
    className: 'bg-stone-100 text-stone-600 ring-stone-200',
  },
  future: {
    label: 'Ainda não começou',
    className: 'bg-sky-50 text-sky-800 ring-sky-200',
  },
};

const CLAIM_STYLE: Record<ClaimStatus, string> = {
  opened: 'bg-sky-50 text-sky-800 ring-sky-200',
  in_review: 'bg-amber-50 text-amber-900 ring-amber-200',
  approved: 'bg-violet-50 text-violet-800 ring-violet-200',
  denied: 'bg-red-50 text-red-800 ring-red-200',
  paid: 'bg-brand-50 text-brand-800 ring-brand-200',
  withdrawn: 'bg-stone-100 text-stone-600 ring-stone-200',
};

export function ClaimStatusBadge({ status }: { status: ClaimStatus }) {
  return <span className={cn(badge, CLAIM_STYLE[status])}>{CLAIM_STATUSES[status]}</span>;
}

type DialogState = { kind: 'policy'; policy?: InsurancePolicy } | { kind: 'claim' } | { kind: 'detail'; id: string } | null;

/** Aba Seguros do imóvel: apólices (com a assistência à mão) e sinistros, do aviso à indenização. */
export function InsuranceTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const query = useQuery(insuranceQuery(propertyId));
  const [dialog, setDialog] = useState<DialogState>(null);
  const close = () => setDialog(null);

  if (query.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando seguros" />
      </div>
    );
  }
  if (query.isError) return <Alert tone="error">{errorMessage(query.error)}</Alert>;
  const { policies, claims } = query.data;
  const current = policies.filter((p) => p.status !== 'expired');
  const past = policies.filter((p) => p.status === 'expired');

  return (
    <div className="space-y-6">
      {policies.length === 0 ? (
        <Card>
          <EmptyState
            icon={ShieldCheck}
            title="O seguro do imóvel, à mão quando precisar"
            action={
              canEdit && (
                <Button onClick={() => setDialog({ kind: 'policy' })}>
                  <Plus className="size-4" aria-hidden /> Cadastrar apólice
                </Button>
              )
            }
          >
            Guarde o telefone da assistência 24 horas, as coberturas e a franquia. Avisamos 30 dias antes de vencer. Se algo acontecer, a
            ocorrência vira sinistro e a indenização entra nos gastos.
          </EmptyState>
        </Card>
      ) : (
        <section aria-labelledby="policies-title" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="policies-title" className="text-base font-semibold text-stone-900">
              Apólices
            </h2>
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'policy' })}>
                <Plus className="size-4" aria-hidden /> Nova apólice
              </Button>
            )}
          </div>
          {current.length === 0 && <Alert tone="warning">Nenhuma apólice vigente. Se o seguro foi renovado, cadastre a nova.</Alert>}
          <div className="grid gap-3 lg:grid-cols-2">
            {current.map((p) => (
              <PolicyCard
                key={p.id}
                policy={p}
                propertyId={propertyId}
                canEdit={canEdit}
                onEdit={() => setDialog({ kind: 'policy', policy: p })}
              />
            ))}
          </div>
          {past.length > 0 && (
            <details className="group">
              <summary className="cursor-pointer text-sm font-medium text-stone-600 hover:text-stone-900">
                {past.length === 1 ? '1 apólice vencida' : `${past.length} apólices vencidas`}
              </summary>
              <div className="mt-3 grid gap-3 lg:grid-cols-2">
                {past.map((p) => (
                  <PolicyCard
                    key={p.id}
                    policy={p}
                    propertyId={propertyId}
                    canEdit={canEdit}
                    onEdit={() => setDialog({ kind: 'policy', policy: p })}
                  />
                ))}
              </div>
            </details>
          )}
        </section>
      )}

      {policies.length > 0 && (
        <Card>
          <CardHeader
            title="Sinistros"
            description="Cada pedido de indenização, com o que a seguradora respondeu."
            action={
              canEdit && (
                <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'claim' })}>
                  <Siren className="size-4" aria-hidden /> Abrir sinistro
                </Button>
              )
            }
          />
          {claims.length === 0 ? (
            <p className="px-5 py-6 text-sm text-stone-500 sm:px-6">
              Nenhum sinistro. Se algo acontecer, registre a ocorrência em Solicitações, com hora, danos e fotos, e abra o sinistro a partir
              dela.
            </p>
          ) : (
            <ul className="divide-y divide-stone-100">
              {claims.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setDialog({ kind: 'detail', id: c.id })}
                    className="flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-stone-50 sm:px-6"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-stone-900">
                        {c.issue?.title ?? `Sinistro ${c.claimNumber ?? ''}`.trim()}
                      </span>
                      <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-stone-500">
                        <ClaimStatusBadge status={c.status} />
                        <span>{c.policy.insurer}</span>
                        <span>aberto em {formatIsoDate(c.openedOn)}</span>
                        {c.status === 'paid' && c.paidCents !== null && (
                          <span className="font-medium text-brand-700">+ {formatMoney(c.paidCents)}</span>
                        )}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-stone-400" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {dialog?.kind === 'policy' && (
        <PolicyDialog key={dialog.policy?.id ?? 'new'} propertyId={propertyId} policy={dialog.policy} onClose={close} />
      )}
      {dialog?.kind === 'claim' && (
        <OpenClaimDialog
          propertyId={propertyId}
          policies={policies}
          claims={claims}
          onClose={close}
          onOpened={(c) => setTimeout(() => setDialog({ kind: 'detail', id: c.id }), 0)}
        />
      )}
      {dialog?.kind === 'detail' && <ClaimDialog key={dialog.id} id={dialog.id} canEdit={canEdit} onClose={close} />}
    </div>
  );
}

function PolicyCard({
  policy: p,
  propertyId,
  canEdit,
  onEdit,
}: {
  policy: InsurancePolicy;
  propertyId: string;
  canEdit: boolean;
  onEdit: () => void;
}) {
  const today = todayIn();
  const status = POLICY_STATUS[p.status];
  const daysLeft = diffDays(today, p.endsOn);
  return (
    <Card className="flex flex-col px-5 py-4">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
          <ShieldCheck className="size-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold text-stone-900">{p.insurer}</h3>
          <p className="text-[13px] text-stone-500">
            {POLICY_KINDS[p.kind]}
            {p.policyNumber && ` · nº ${p.policyNumber}`}
          </p>
        </div>
        {canEdit && (
          <Button variant="ghost" size="sm" onClick={onEdit} aria-label={`Editar apólice da ${p.insurer}`}>
            <Pencil className="size-4" aria-hidden />
          </Button>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px] text-stone-600">
        <span className={cn(badge, status.className)}>{status.label}</span>
        <span>
          {formatIsoDate(p.startsOn)} a {formatIsoDate(p.endsOn)}
          {p.status === 'expiring' && ` · ${daysLeft === 0 ? 'termina hoje' : daysLeft === 1 ? 'falta 1 dia' : `faltam ${daysLeft} dias`}`}
        </span>
      </div>
      {p.assistancePhone && (
        <a
          href={`tel:${p.assistancePhone.replace(/[^\d+]/g, '')}`}
          className="mt-3 inline-flex items-center gap-2 self-start rounded-lg bg-brand-700 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-800"
        >
          <Phone className="size-4" aria-hidden /> Assistência 24h: {p.assistancePhone}
        </a>
      )}
      {p.coverages.length > 0 && (
        <ul className="mt-3 space-y-1 text-[13px]">
          {p.coverages.map((c) => (
            <li key={c.name} className="flex justify-between gap-3">
              <span className="text-stone-700">{c.name}</span>
              {c.limitCents !== null && <span className="shrink-0 tabular-nums text-stone-500">até {formatMoney(c.limitCents)}</span>}
            </li>
          ))}
        </ul>
      )}
      <dl className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
        {p.premiumCents !== null && (
          <div>
            <dt className="inline text-stone-500">Prêmio </dt>
            <dd className="inline font-medium text-stone-800">{formatMoney(p.premiumCents)}</dd>
          </div>
        )}
        {p.deductibleCents !== null && (
          <div>
            <dt className="inline text-stone-500">Franquia </dt>
            <dd className="inline font-medium text-stone-800">{formatMoney(p.deductibleCents)}</dd>
          </div>
        )}
        {p.broker && (
          <div>
            <dt className="inline text-stone-500">Corretor </dt>
            <dd className="inline text-stone-800">{p.broker}</dd>
          </div>
        )}
      </dl>
      {p.document && (
        <Link
          to="/app/imoveis/$propertyId"
          params={{ propertyId }}
          search={{ aba: 'documentos' }}
          className="mt-3 inline-flex items-center gap-1.5 self-start text-[13px] font-medium text-brand-700 hover:underline"
        >
          <FileText className="size-3.5" aria-hidden /> {p.document.title}
        </Link>
      )}
      {p.notes && <p className="mt-2 text-[13px] whitespace-pre-line text-stone-600">{p.notes}</p>}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Sinistro: andamento e linha do tempo
// ---------------------------------------------------------------------------

function eventText(e: ClaimEvent): { text: string; quote?: string } {
  const d = e.data ?? {};
  switch (e.action) {
    case 'created':
      return {
        text: `Sinistro aberto${typeof d.insurer === 'string' ? ` na ${d.insurer}` : ''}`,
      };
    case 'status_changed':
      return {
        text: `Situação: ${CLAIM_STATUSES[d.from as ClaimStatus] ?? '?'} → ${CLAIM_STATUSES[d.to as ClaimStatus] ?? '?'}${typeof d.approvedCents === 'number' ? ` (${formatMoney(d.approvedCents)})` : ''}`,
      };
    case 'updated':
      return {
        text: `Editou ${Array.isArray(d.fields) ? (d.fields as string[]).join(', ') : 'o sinistro'}`,
      };
    case 'paid':
      return {
        text: `Indenização paga: ${typeof d.amountCents === 'number' ? formatMoney(d.amountCents) : ''}`,
      };
    case 'note':
      return {
        text: 'Observação',
        quote: typeof d.text === 'string' ? d.text : '',
      };
    default:
      return { text: 'Atualização' };
  }
}

const noteForm = z.object({
  text: z.string().trim().min(1, 'Escreva a observação.').max(2000, 'Observação longa demais.'),
});

function ClaimDialog({ id, canEdit, onClose }: { id: string; canEdit: boolean; onClose: () => void }) {
  const query = useQuery(claimQuery(id));
  const [editing, setEditing] = useState(false);
  const note = useClaimNote(id);
  const remove = useDeleteClaim();
  const toast = useToast();
  const form = useForm({
    schema: noteForm,
    initial: { text: '' },
    onSubmit: async ({ text }) => {
      await note.mutateAsync(text);
      form.reset();
    },
  });
  const c = query.data;
  const open = c ? (OPEN_CLAIM_STATUSES as readonly string[]).includes(c.status) : false;
  // Excluir só o aberto por engano, nas primeiras horas (depois, "desistência").
  const [now] = useState(() => Date.now());
  const deletable = c ? now - new Date(c.createdAt).getTime() < ISSUE_UNDO_HOURS * 3600_000 : false;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} size="lg" title={c?.issue?.title ?? 'Sinistro'}>
      {query.isPending ? (
        <div className="flex justify-center py-10 text-brand-700">
          <Spinner className="size-5" label="Carregando sinistro" />
        </div>
      ) : query.isError ? (
        <Alert tone="error">{errorMessage(query.error)}</Alert>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-2 text-sm text-stone-600">
            <ClaimStatusBadge status={c!.status} />
            <span>{c!.policy.insurer}</span>
            {c!.claimNumber && <span>· nº {c!.claimNumber}</span>}
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
            <ClaimFact label="Aberto em">{formatIsoDate(c!.openedOn)}</ClaimFact>
            {c!.issue?.occurredAt && <ClaimFact label="Aconteceu em">{occurredText(c!.issue.occurredAt)}</ClaimFact>}
            {c!.claimedCents !== null && <ClaimFact label="Valor pedido">{formatMoney(c!.claimedCents)}</ClaimFact>}
            {c!.approvedCents !== null && <ClaimFact label="Valor aprovado">{formatMoney(c!.approvedCents)}</ClaimFact>}
            {c!.paidCents !== null && c!.paidOn && (
              <ClaimFact label="Recebido">
                <span className="font-semibold text-brand-700">{formatMoney(c!.paidCents)}</span> em {formatIsoDate(c!.paidOn)}
              </ClaimFact>
            )}
          </dl>
          {c!.issue && (
            <Link
              to="/app/solicitacoes/$issueId"
              params={{ issueId: c!.issue.id }}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-700 hover:underline"
            >
              <Siren className="size-4" aria-hidden /> Ver a ocorrência, com os danos e as fotos
            </Link>
          )}

          {canEdit &&
            (editing ? (
              <div className="rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200 ring-inset">
                <ClaimProgressForm claim={c!} onDone={() => setEditing(false)} />
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => setEditing(true)}>
                  {open ? 'Atualizar andamento' : 'Corrigir andamento'}
                </Button>
                {deletable && (
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={remove.isPending}
                    onClick={async () => {
                      if (!window.confirm('Excluir este sinistro aberto por engano?')) return;
                      try {
                        await remove.mutateAsync(c!.id);
                        toast.success('Sinistro excluído.');
                        onClose();
                      } catch (err) {
                        toast.error(errorMessage(err));
                      }
                    }}
                  >
                    Excluir
                  </Button>
                )}
              </div>
            ))}

          <section aria-label="Linha do tempo do sinistro">
            <h3 className="text-sm font-semibold text-stone-900">Linha do tempo</h3>
            {canEdit && (
              <form onSubmit={form.handleSubmit} noValidate className="mt-3 space-y-2">
                <TextareaField
                  label="Nova observação"
                  rows={2}
                  placeholder="Ex.: vistoria marcada para quinta; seguradora pediu a nota do conserto"
                  {...form.field('text')}
                />
                <div className="flex justify-end">
                  <Button type="submit" size="sm" variant="secondary" loading={form.submitting}>
                    <MessageSquare className="size-4" aria-hidden /> Anotar
                  </Button>
                </div>
              </form>
            )}
            <ol className="mt-3 space-y-3 border-l border-stone-200 pl-4">
              {c!.events.map((e) => {
                const t = eventText(e);
                return (
                  <li key={e.id} className="relative text-sm">
                    <span className="absolute top-1.5 -left-[21px] size-2.5 rounded-full bg-stone-300 ring-2 ring-white" aria-hidden />
                    <p className="text-stone-800">{t.text}</p>
                    {t.quote && <p className="mt-1 rounded-lg bg-stone-50 px-3 py-2 whitespace-pre-line text-stone-700">{t.quote}</p>}
                    <p className="text-[12px] text-stone-500">
                      {new Date(e.at).toLocaleString('pt-BR', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {e.userName && ` · ${e.userName}`}
                    </p>
                  </li>
                );
              })}
            </ol>
          </section>
        </div>
      )}
    </Dialog>
  );
}

function ClaimFact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-stone-500">{label}</dt>
      <dd className="mt-0.5 text-stone-900">{children}</dd>
    </div>
  );
}
