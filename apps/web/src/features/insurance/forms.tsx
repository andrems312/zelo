import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { z } from 'zod';
import {
  CLAIM_STATUSES,
  COMMON_COVERAGES,
  POLICY_KINDS,
  addMonths,
  isoDateSchema,
  parseMoney,
  todayIn,
  type ClaimStatus,
  type InsuranceClaim,
  type InsurancePolicy,
  type Issue,
  type PolicyKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Checkbox, Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { issuesQuery } from '@/features/issues/queries';
import { centsToText, moneyText } from '@/features/records/fields';
import { documentsQuery } from '@/features/records/queries';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { useDeletePolicy, useOpenClaim, useSavePolicy, useUpdateClaim } from './queries';

function Actions({
  onCancel,
  submitLabel,
  submitting,
  danger,
}: {
  onCancel: () => void;
  submitLabel: string;
  submitting: boolean;
  danger?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
      {danger}
      <Button variant="secondary" onClick={onCancel} className={danger ? '' : 'sm:ml-auto'}>
        Cancelar
      </Button>
      <Button type="submit" loading={submitting}>
        {submitLabel}
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Apólice
// ---------------------------------------------------------------------------

const policyForm = z.object({
  kind: z.string(),
  insurer: z.string().trim().min(2, 'Informe a seguradora.').max(80, 'Use no máximo 80 caracteres.'),
  policyNumber: z.string().max(60, 'Número longo demais.').optional(),
  startsOn: isoDateSchema,
  endsOn: isoDateSchema,
  premiumCents: moneyText,
  deductibleCents: moneyText,
  assistancePhone: z.string().max(40, 'Telefone longo demais.').optional(),
  broker: z.string().max(120, 'Nome longo demais.').optional(),
  documentId: z.string().optional(),
  notes: z.string().max(2000, 'Observação longa demais.').optional(),
  toFinance: z.boolean(),
  premiumPaid: z.string(),
  installments: z.string(),
  firstDueOn: isoDateSchema,
});

interface CoverageRow {
  key: number;
  name: string;
  limit: string;
}

export function PolicyDialog({ propertyId, policy, onClose }: { propertyId: string; policy?: InsurancePolicy; onClose: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const save = useSavePolicy(propertyId, policy?.id);
  const remove = useDeletePolicy();
  const docs = useQuery(documentsQuery(propertyId));
  const [coverages, setCoverages] = useState<CoverageRow[]>(
    (policy?.coverages ?? []).map((c, i) => ({
      key: i,
      name: c.name,
      limit: centsToText(c.limitCents),
    })),
  );
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const form = useForm({
    schema: policyForm,
    initial: {
      kind: policy?.kind ?? 'home',
      insurer: policy?.insurer ?? '',
      policyNumber: policy?.policyNumber ?? '',
      startsOn: policy?.startsOn ?? today,
      endsOn: policy?.endsOn ?? addMonths(today, 12),
      premiumCents: centsToText(policy?.premiumCents ?? null),
      deductibleCents: centsToText(policy?.deductibleCents ?? null),
      assistancePhone: policy?.assistancePhone ?? '',
      broker: policy?.broker ?? '',
      documentId: policy?.document?.id ?? '',
      notes: policy?.notes ?? '',
      toFinance: false,
      premiumPaid: 'paid',
      installments: '1',
      firstDueOn: today,
    },
    onSubmit: async ({
      toFinance,
      premiumPaid,
      installments,
      firstDueOn,
      kind,
      policyNumber,
      assistancePhone,
      broker,
      documentId,
      notes,
      ...data
    }) => {
      const parsed = coverages
        .filter((c) => c.name.trim())
        .map((c) => ({
          name: c.name.trim(),
          limitCents: c.limit.trim() ? parseMoney(c.limit) : null,
        }));
      if (parsed.some((c) => c.limitCents !== null && Number.isNaN(c.limitCents))) {
        setCoverageError('Informe os limites como 20.000,00, ou deixe em branco.');
        return;
      }
      setCoverageError(null);
      await save.mutateAsync({
        ...data,
        kind: kind as PolicyKind,
        policyNumber: policyNumber || null,
        assistancePhone: assistancePhone || null,
        broker: broker || null,
        documentId: documentId || null,
        notes: notes || null,
        coverages: parsed,
        ...(!policy &&
          toFinance && {
            premiumToFinance: {
              paid: premiumPaid === 'paid',
              installments: premiumPaid === 'paid' ? 1 : Number(installments),
              firstDueOn,
            },
          }),
      });
      toast.success(policy ? 'Apólice atualizada.' : toFinance ? 'Apólice cadastrada e prêmio lançado em Gastos.' : 'Apólice cadastrada.');
      onClose();
    },
  });
  const unused = COMMON_COVERAGES.filter((c) => !coverages.some((r) => r.name === c));
  const addCoverage = (name = '') => setCoverages((rows) => [...rows, { key: Date.now() + rows.length, name, limit: '' }]);
  const docOptions = (docs.data ?? []).filter((d) => !d.archivedAt || d.id === policy?.document?.id);

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={policy ? 'Editar apólice' : 'Nova apólice'}
      description={
        policy
          ? undefined
          : 'Os dados que você procura na hora do aperto: a assistência 24 horas, o que está coberto e a franquia. Avisamos 30 dias antes de vencer.'
      }
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Seguradora" autoComplete="off" placeholder="Ex.: Porto Seguro" {...form.field('insurer')} />
          <SelectField label="Tipo" {...form.field('kind')}>
            {Object.entries(POLICY_KINDS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Início da vigência" type="date" {...form.field('startsOn')} />
          <Field label="Fim da vigência" type="date" {...form.field('endsOn')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Assistência 24h (opcional)" type="tel" autoComplete="off" placeholder="0800 …" {...form.field('assistancePhone')} />
          <Field label="Número da apólice (opcional)" autoComplete="off" {...form.field('policyNumber')} />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Prêmio total (R$, opcional)"
            inputMode="decimal"
            placeholder="0,00"
            hint="O valor do seguro no ano."
            {...form.field('premiumCents')}
          />
          <Field
            label="Franquia (R$, opcional)"
            inputMode="decimal"
            placeholder="0,00"
            hint="A parte do prejuízo que fica com você."
            {...form.field('deductibleCents')}
          />
        </div>

        <fieldset>
          <legend className="text-sm font-medium text-stone-800">Coberturas</legend>
          <p className="mt-0.5 text-[13px] text-stone-500">O que a apólice cobre e até quanto. O limite é opcional.</p>
          <ul className="mt-3 space-y-2">
            {coverages.map((c, i) => (
              <li key={c.key} className="flex items-center gap-2">
                <input
                  aria-label={`Cobertura ${i + 1}`}
                  value={c.name}
                  onChange={(e) => setCoverages((rows) => rows.map((r) => (r.key === c.key ? { ...r, name: e.target.value } : r)))}
                  className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand-600 focus:ring-brand-600"
                  placeholder="Nome da cobertura"
                />
                <input
                  aria-label={`Limite da cobertura ${i + 1} (R$)`}
                  value={c.limit}
                  inputMode="decimal"
                  onChange={(e) => setCoverages((rows) => rows.map((r) => (r.key === c.key ? { ...r, limit: e.target.value } : r)))}
                  className="w-28 rounded-lg border border-stone-300 px-3 py-2 text-right text-sm tabular-nums focus:border-brand-600 focus:ring-brand-600"
                  placeholder="Limite"
                />
                <button
                  type="button"
                  onClick={() => setCoverages((rows) => rows.filter((r) => r.key !== c.key))}
                  className="rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                  aria-label={`Remover ${c.name || 'cobertura'}`}
                >
                  <X className="size-4" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          {coverageError && <p className="mt-2 text-sm text-red-700">{coverageError}</p>}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {unused.slice(0, coverages.length ? 4 : 8).map((name) => (
              <button
                key={name}
                type="button"
                onClick={() => addCoverage(name)}
                className="rounded-full bg-stone-100 px-2.5 py-1 text-[13px] text-stone-700 hover:bg-stone-200"
              >
                + {name}
              </button>
            ))}
            <button
              type="button"
              onClick={() => addCoverage()}
              className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[13px] font-medium text-brand-700 hover:bg-brand-50"
            >
              <Plus className="size-3.5" aria-hidden /> Outra
            </button>
          </div>
        </fieldset>

        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Documento da apólice (opcional)" hint="O PDF guardado em Documentos." {...form.field('documentId')}>
            <option value="">Nenhum</option>
            {docOptions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </SelectField>
          <Field label="Corretor (opcional)" autoComplete="off" {...form.field('broker')} />
        </div>
        <TextareaField label="Observações (opcional)" rows={2} {...form.field('notes')} />

        {!policy && (
          <div className="rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200 ring-inset">
            <Checkbox label="Lançar o prêmio em Gastos" {...form.checkbox('toFinance')} />
            {form.values.toFinance && (
              <div className="mt-4 space-y-4">
                <SelectField label="Pagamento" {...form.field('premiumPaid')}>
                  <option value="paid">Já paguei, à vista</option>
                  <option value="installments">Em parcelas a pagar</option>
                </SelectField>
                <div className="grid gap-4 sm:grid-cols-2">
                  {form.values.premiumPaid === 'installments' && (
                    <SelectField label="Parcelas" {...form.field('installments')}>
                      {Array.from({ length: 12 }, (_, i) => (
                        <option key={i + 1} value={i + 1}>
                          {i + 1}× mensais
                        </option>
                      ))}
                    </SelectField>
                  )}
                  <Field
                    label={form.values.premiumPaid === 'paid' ? 'Pago em' : 'Primeira parcela vence em'}
                    type="date"
                    max={form.values.premiumPaid === 'paid' ? today : undefined}
                    {...form.field('firstDueOn')}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        <Actions
          onCancel={onClose}
          submitting={form.submitting}
          submitLabel={policy ? 'Salvar' : 'Cadastrar apólice'}
          danger={
            policy && (
              <Button
                variant="danger-outline"
                className="sm:mr-auto"
                loading={remove.isPending}
                onClick={async () => {
                  if (!window.confirm(`Excluir a apólice da ${policy.insurer}? As parcelas já lançadas em Gastos continuam.`)) return;
                  try {
                    await remove.mutateAsync(policy.id);
                    toast.success('Apólice excluída.');
                    onClose();
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }}
              >
                Excluir
              </Button>
            )
          }
        />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Abrir sinistro
// ---------------------------------------------------------------------------

const claimForm = z.object({
  policyId: z.string().min(1, 'Escolha a apólice.'),
  issueId: z.string().optional(),
  claimNumber: z.string().max(60, 'Número longo demais.').optional(),
  openedOn: isoDateSchema,
  claimedCents: moneyText,
  notes: z.string().max(2000, 'Observação longa demais.').optional(),
});

/** Abrir sinistro: liga a ocorrência à apólice. Só ocorrências ainda sem sinistro aparecem. */
export function OpenClaimDialog({
  propertyId,
  policies,
  claims,
  issueId,
  onClose,
  onOpened,
}: {
  propertyId: string;
  policies: InsurancePolicy[];
  claims: InsuranceClaim[];
  /** Ocorrência já escolhida (a partir da página dela). */
  issueId?: string;
  onClose: () => void;
  onOpened?: (claim: InsuranceClaim) => void;
}) {
  const toast = useToast();
  const today = todayIn();
  const open = useOpenClaim(propertyId);
  const issues = useQuery(issuesQuery(propertyId));
  const taken = new Set(claims.map((c) => c.issue?.id).filter(Boolean));
  const incidents = (issues.data ?? []).filter((i: Issue) => i.kind === 'incident' && (!taken.has(i.id) || i.id === issueId));
  const usable = policies.filter((p) => p.status !== 'future');
  const form = useForm({
    schema: claimForm,
    initial: {
      policyId: usable.length === 1 ? usable[0]!.id : '',
      issueId: issueId ?? '',
      claimNumber: '',
      openedOn: today,
      claimedCents: '',
      notes: '',
    },
    onSubmit: async ({ issueId: chosen, claimNumber, notes, ...data }) => {
      const claim = await open.mutateAsync({
        ...data,
        issueId: chosen || null,
        claimNumber: claimNumber || null,
        notes: notes || null,
      });
      toast.success('Sinistro registrado. Anote cada resposta da seguradora na linha do tempo dele, em Seguros.');
      onOpened?.(claim);
      onClose();
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Abrir sinistro"
      description="Depois de comunicar a seguradora (pelo telefone ou aplicativo dela), anote aqui o número do sinistro para acompanhar a análise e a indenização."
    >
      <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
        {form.formError && <Alert tone="error">{form.formError}</Alert>}
        <SelectField label="Apólice" {...form.field('policyId')}>
          <option value="">Escolha a apólice</option>
          {usable.map((p) => (
            <option key={p.id} value={p.id}>
              {p.insurer}
              {p.policyNumber ? ` · ${p.policyNumber}` : ''}
              {p.status === 'expired' ? ' (vencida)' : ''}
            </option>
          ))}
        </SelectField>
        {!issueId && (
          <SelectField label="Ocorrência" hint="O que aconteceu, com a hora, os danos e as fotos." {...form.field('issueId')}>
            <option value="">{incidents.length ? 'Escolha a ocorrência' : 'Nenhuma ocorrência registrada'}</option>
            {incidents.map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
          </SelectField>
        )}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field label="Número do sinistro (opcional)" autoComplete="off" {...form.field('claimNumber')} />
          <Field label="Aberto em" type="date" max={today} {...form.field('openedOn')} />
        </div>
        <Field
          label="Valor do prejuízo (R$, opcional)"
          inputMode="decimal"
          placeholder="0,00"
          hint="Quanto você pediu à seguradora, pelos orçamentos de conserto."
          {...form.field('claimedCents')}
        />
        <TextareaField label="Observações (opcional)" rows={2} {...form.field('notes')} />
        <Actions onCancel={onClose} submitting={form.submitting} submitLabel="Registrar sinistro" />
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Andamento do sinistro
// ---------------------------------------------------------------------------

const progressForm = z.object({
  status: z.string(),
  claimNumber: z.string().max(60, 'Número longo demais.').optional(),
  approvedCents: moneyText,
  paidCents: moneyText,
  paidOn: z.string().optional(),
});

export function ClaimProgressForm({ claim, onDone }: { claim: InsuranceClaim; onDone: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const update = useUpdateClaim(claim.id);
  const form = useForm({
    schema: progressForm,
    initial: {
      status: claim.status,
      claimNumber: claim.claimNumber ?? '',
      approvedCents: centsToText(claim.approvedCents),
      paidCents: centsToText(claim.paidCents ?? claim.approvedCents),
      paidOn: claim.paidOn ?? today,
    },
    onSubmit: async ({ status, claimNumber, approvedCents, paidCents, paidOn }) => {
      const s = status as ClaimStatus;
      await update.mutateAsync({
        status: s,
        claimNumber: claimNumber || null,
        ...((s === 'approved' || s === 'paid') && { approvedCents }),
        ...(s === 'paid' ? { paidCents, paidOn: paidOn || null } : { paidCents: null, paidOn: null }),
      });
      toast.success(s === 'paid' ? 'Indenização registrada: ela entrou em Gastos como recebimento.' : 'Sinistro atualizado.');
      onDone();
    },
  });
  const s = form.values.status as ClaimStatus;

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-4">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Situação" {...form.field('status')}>
          {Object.entries(CLAIM_STATUSES).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </SelectField>
        <Field label="Número do sinistro" autoComplete="off" {...form.field('claimNumber')} />
      </div>
      {(s === 'approved' || s === 'paid') && (
        <Field label="Valor aprovado (R$)" inputMode="decimal" placeholder="0,00" {...form.field('approvedCents')} />
      )}
      {s === 'paid' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Valor recebido (R$)"
            inputMode="decimal"
            placeholder="0,00"
            hint="Já descontada a franquia."
            {...form.field('paidCents')}
          />
          <Field label="Recebido em" type="date" max={today} {...form.field('paidOn')} />
        </div>
      )}
      {claim.status === 'paid' && s !== 'paid' && (
        <Alert tone="warning">O recebimento de R$ {centsToText(claim.paidCents)} sai de Gastos.</Alert>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Salvar andamento
        </Button>
      </div>
    </form>
  );
}
