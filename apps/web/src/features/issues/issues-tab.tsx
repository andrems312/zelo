import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CheckCircle2, ChevronDown, ClipboardList, Plus, Wallet, Wrench } from 'lucide-react';
import { z } from 'zod';
import {
  CATEGORIES,
  ISSUE_STATUSES,
  OPEN_ISSUE_STATUSES,
  RECORD_KINDS,
  formatMoney,
  isoDateSchema,
  issueInput,
  todayIn,
  type Category,
  type IsoDate,
  type Issue,
  type IssueStatus,
  type RecordKind,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert, Card } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { CategoryIcon, EmptyState, formatIsoDate } from '@/features/properties/ui';
import { FilePicker, usePendingFiles } from '@/features/records/attachments';
import {
  EquipmentSelect,
  ProviderSelect,
  RecordKindSelect,
  WarrantyFields,
  centsToText,
  moneyText,
  warrantyUntil,
  type WarrantyMode,
} from '@/features/records/fields';
import { RecordDialog } from '@/features/records/record-dialog';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';
import { issuesQuery, useDeleteIssue, useResolveIssue, useSaveIssue } from './queries';

const STATUS_STYLE: Record<IssueStatus, string> = {
  open: 'bg-stone-100 text-stone-700 ring-stone-200',
  quoted: 'bg-sky-50 text-sky-800 ring-sky-200',
  scheduled: 'bg-amber-50 text-amber-800 ring-amber-200',
  resolved: 'bg-brand-50 text-brand-800 ring-brand-200',
};

/** Situação da pendência, sempre com o texto (a cor só reforça). */
export function IssueStatusBadge({ status, className }: { status: IssueStatus; className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset',
        STATUS_STYLE[status],
        className,
      )}
    >
      {ISSUE_STATUSES[status]}
    </span>
  );
}

/** "Marcada para 12/jan", ou o aviso de que a data passou sem a pendência ser resolvida. */
export function scheduleText(scheduledOn: IsoDate, today: IsoDate) {
  if (scheduledOn < today) return `Data marcada passou (${formatIsoDate(scheduledOn)})`;
  if (scheduledOn === today) return 'Marcada para hoje';
  return `Marcada para ${formatIsoDate(scheduledOn)}`;
}

/** O que está quebrado ou pendente no imóvel, do orçamento até virar registro no histórico. */
export function IssuesTab({ propertyId, canEdit }: { propertyId: string; canEdit: boolean }) {
  const list = useQuery(issuesQuery(propertyId));
  const [editing, setEditing] = useState<Issue | 'new' | null>(null);
  const [resolving, setResolving] = useState<Issue | null>(null);
  const [showResolved, setShowResolved] = useState(false);
  const [openRecord, setOpenRecord] = useState<string | null>(null);
  const today = todayIn();

  if (list.isPending) {
    return (
      <div className="flex justify-center py-16 text-brand-700">
        <Spinner className="size-6" label="Carregando pendências" />
      </div>
    );
  }
  if (list.isError) return <Alert tone="error">{errorMessage(list.error)}</Alert>;

  const open = list.data.filter((i) => !i.resolved);
  const resolved = list.data.filter((i) => i.resolved);
  const current = editing && editing !== 'new' ? (list.data.find((i) => i.id === editing.id) ?? editing) : null;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-stone-600">
          {open.length === 0
            ? 'Nenhuma pendência em aberto.'
            : `${open.length} ${open.length === 1 ? 'pendência em aberto' : 'pendências em aberto'}`}
        </p>
        {canEdit && (
          <Button variant="secondary" size="sm" onClick={() => setEditing('new')}>
            <Plus className="size-4" aria-hidden /> Nova pendência
          </Button>
        )}
      </div>

      {open.length === 0 ? (
        <Card>
          <EmptyState icon={ClipboardList} title="Algo quebrou ou precisa de conserto?">
            Anote aqui o vazamento, a tomada solta ou a infiltração. Acompanhe o orçamento e a data marcada com o
            prestador; ao resolver, o serviço entra no histórico do imóvel, com comprovante.
          </EmptyState>
        </Card>
      ) : (
        <Card>
          <ul className="divide-y divide-stone-100" aria-label="Pendências em aberto">
            {open.map((issue) => (
              <li key={issue.id} className="flex items-center gap-3 px-4 py-3.5 sm:px-5">
                <button
                  type="button"
                  onClick={() => setEditing(issue)}
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                >
                  <CategoryIcon category={issue.category} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-stone-900">{issue.title}</span>
                    <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-stone-500">
                      <IssueStatusBadge status={issue.status} />
                      {issue.scheduledOn && (
                        <span className={cn('inline-flex items-center gap-1 whitespace-nowrap', issue.scheduledOn < today && 'font-medium text-red-700')}>
                          <CalendarClock className="size-3.5" aria-hidden />
                          {scheduleText(issue.scheduledOn, today)}
                        </span>
                      )}
                      {issue.quoteCents !== null && (
                        <span className="inline-flex items-center gap-1 whitespace-nowrap">
                          <Wallet className="size-3.5" aria-hidden />
                          Orçamento {formatMoney(issue.quoteCents)}
                        </span>
                      )}
                      {issue.provider && <span>{issue.provider.name}</span>}
                      {issue.equipment && <span>{issue.equipment.name}</span>}
                    </span>
                  </span>
                </button>
                {canEdit && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="shrink-0"
                    aria-label={`Resolver "${issue.title}"`}
                    onClick={() => setResolving(issue)}
                  >
                    Resolver
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {resolved.length > 0 && (
        <div className="mt-6">
          <button
            type="button"
            onClick={() => setShowResolved((v) => !v)}
            aria-expanded={showResolved}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-stone-600 hover:text-stone-900"
          >
            <ChevronDown className={cn('size-4 transition-transform', showResolved && 'rotate-180')} aria-hidden />
            Resolvidas ({resolved.length})
          </button>
          {showResolved && (
            <Card className="mt-3">
              <ul className="divide-y divide-stone-100" aria-label="Pendências resolvidas">
                {resolved.map((issue) => (
                  <li key={issue.id}>
                    <button
                      type="button"
                      disabled={!issue.resolved?.recordId}
                      onClick={() => issue.resolved?.recordId && setOpenRecord(issue.resolved.recordId)}
                      className="flex w-full items-center gap-3 px-4 py-3.5 text-left hover:bg-stone-50/70 sm:px-5"
                    >
                      <CheckCircle2 className="size-5 shrink-0 text-brand-600" aria-hidden />
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-stone-700">{issue.title}</span>
                        <span className="mt-0.5 block text-sm text-stone-500">
                          {issue.resolved?.performedOn ? `Resolvida em ${formatIsoDate(issue.resolved.performedOn)}` : 'Resolvida'}
                          {issue.resolved?.kind && ` · ${RECORD_KINDS[issue.resolved.kind]}`}
                          {issue.resolved?.recordId && ' · ver no histórico'}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}

      <Dialog
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
        size="lg"
        title={current ? current.title : 'Nova pendência'}
        description={current ? undefined : 'O que precisa de conserto. Você completa o orçamento e a data depois.'}
      >
        {editing && (
          <IssueForm
            key={current?.id ?? 'new'}
            propertyId={propertyId}
            issue={current}
            canEdit={canEdit}
            onDone={() => setEditing(null)}
            onResolve={() => {
              setResolving(current);
              setEditing(null);
            }}
          />
        )}
      </Dialog>

      <Dialog
        open={resolving !== null}
        onOpenChange={(o) => !o && setResolving(null)}
        size="lg"
        title="Resolver pendência"
        description={resolving ? `"${resolving.title}" vira um registro no histórico do imóvel.` : undefined}
      >
        {resolving && (
          <ResolveForm key={resolving.id} propertyId={propertyId} issue={resolving} onDone={() => setResolving(null)} />
        )}
      </Dialog>

      <RecordDialog recordId={openRecord} onClose={() => setOpenRecord(null)} />
    </>
  );
}

const issueForm = issueInput.extend({
  status: z.enum(OPEN_ISSUE_STATUSES),
  providerId: z.string().optional(),
  equipmentId: z.string().optional(),
  quoteCents: moneyText,
  scheduledOn: z.string().optional(),
  description: z.string().max(2000, 'Descrição longa demais.').optional(),
});

function IssueForm({
  propertyId,
  issue,
  canEdit,
  onDone,
  onResolve,
}: {
  propertyId: string;
  issue: Issue | null;
  canEdit: boolean;
  onDone: () => void;
  onResolve: () => void;
}) {
  const toast = useToast();
  const save = useSaveIssue(propertyId, issue?.id);
  const remove = useDeleteIssue();
  const form = useForm({
    schema: issueForm,
    initial: {
      title: issue?.title ?? '',
      category: issue?.category ?? 'other',
      status: (issue?.status === 'resolved' ? 'open' : issue?.status) ?? 'open',
      providerId: issue?.provider?.id ?? '',
      equipmentId: issue?.equipment?.id ?? '',
      quoteCents: centsToText(issue?.quoteCents ?? null),
      scheduledOn: issue?.scheduledOn ?? '',
      description: issue?.description ?? '',
    },
    onSubmit: async ({ providerId, equipmentId, scheduledOn, quoteCents, ...data }) => {
      await save.mutateAsync({
        ...data,
        providerId: providerId || null,
        equipmentId: equipmentId || null,
        scheduledOn: scheduledOn || null,
        quoteCents: quoteCents ?? null,
      });
      toast.success(issue ? 'Pendência atualizada.' : 'Pendência anotada.');
      onDone();
    },
  });
  const disabled = !canEdit;

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <fieldset disabled={disabled} className="space-y-5">
        <Field label="O que precisa de conserto" placeholder="Ex.: Vazamento embaixo da pia da cozinha" {...form.field('title')} />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="Situação" {...form.field('status')}>
            {OPEN_ISSUE_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ISSUE_STATUSES[s]}
              </option>
            ))}
          </SelectField>
          <SelectField label="Categoria" {...form.field('category')}>
            {Object.entries(CATEGORIES).map(([key, text]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="Orçamento (R$)"
            inputMode="decimal"
            placeholder="0,00"
            {...form.field('quoteCents')}
            onChange={(e) => {
              form.setValue('quoteCents', e.target.value);
              // Recebeu orçamento: passa a "orçada" (se ainda estava só aberta).
              if (e.target.value && form.values.status === 'open') form.setValue('status', 'quoted');
            }}
          />
          <Field
            label="Data marcada"
            type="date"
            {...form.field('scheduledOn')}
            onChange={(e) => {
              form.setValue('scheduledOn', e.target.value);
              // Marcou a visita: passa a "agendada".
              if (e.target.value && form.values.status !== 'scheduled') form.setValue('status', 'scheduled');
            }}
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <ProviderSelect
            propertyId={propertyId}
            label="Prestador"
            emptyLabel="Ainda não definido"
            value={form.values.providerId ?? ''}
            onChange={(id) => form.setValue('providerId', id)}
            error={form.errors.providerId}
          />
          <EquipmentSelect
            propertyId={propertyId}
            value={form.values.equipmentId ?? ''}
            error={form.errors.equipmentId}
            onChange={(id, category) => {
              form.setValue('equipmentId', id);
              if (category && form.values.category === 'other') form.setValue('category', category as Category);
            }}
          />
        </div>
        <TextareaField label="Detalhes (opcional)" rows={3} placeholder="Onde fica, desde quando, o que o prestador disse…" {...form.field('description')} />
      </fieldset>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
        {issue && canEdit && (
          <Button
            variant="danger-outline"
            className="sm:mr-auto"
            loading={remove.isPending}
            onClick={async () => {
              if (!window.confirm(`Descartar "${issue.title}"? Use quando não vai mais ser feito.`)) return;
              try {
                await remove.mutateAsync(issue.id);
                toast.success('Pendência descartada.');
                onDone();
              } catch (err) {
                toast.error(errorMessage(err));
              }
            }}
          >
            Descartar
          </Button>
        )}
        <Button variant="secondary" onClick={onDone} className={issue && canEdit ? '' : 'sm:ml-auto'}>
          {canEdit ? 'Cancelar' : 'Fechar'}
        </Button>
        {canEdit && issue && (
          <Button variant="secondary" onClick={onResolve}>
            <Wrench className="size-4" aria-hidden /> Resolver
          </Button>
        )}
        {canEdit && (
          <Button type="submit" loading={form.submitting}>
            {issue ? 'Salvar' : 'Anotar pendência'}
          </Button>
        )}
      </div>
    </form>
  );
}

const resolveForm = z.object({
  performedOn: isoDateSchema,
  kind: z.string(),
  providerId: z.string().optional(),
  costCents: moneyText,
  warrantyMode: z.string(),
  warrantyDate: z.string().optional(),
  notes: z.string().max(4000, 'Observação longa demais.').optional(),
});

function ResolveForm({ propertyId, issue, onDone }: { propertyId: string; issue: Issue; onDone: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const resolve = useResolveIssue(issue.id);
  const pending = usePendingFiles();
  const form = useForm({
    schema: resolveForm,
    initial: {
      // A visita marcada que já aconteceu é o melhor palpite para a data do serviço.
      performedOn: issue.scheduledOn && issue.scheduledOn <= today ? issue.scheduledOn : today,
      kind: 'repair',
      providerId: issue.provider?.id ?? '',
      costCents: centsToText(issue.quoteCents),
      warrantyMode: 'none',
      warrantyDate: '',
      notes: issue.description ?? '',
    },
    onSubmit: async ({ warrantyMode, warrantyDate, providerId, kind, costCents, ...data }) => {
      const { recordId } = await resolve.mutateAsync({
        ...data,
        kind: kind as RecordKind,
        providerId: providerId || null,
        costCents: costCents ?? null,
        warrantyUntil: warrantyUntil(warrantyMode as WarrantyMode, warrantyDate, data.performedOn),
      });
      const failed = await pending.uploadAll(propertyId, { recordId });
      if (failed) {
        toast.error(
          `Pendência resolvida, mas ${failed === 1 ? 'um arquivo não foi enviado' : `${failed} arquivos não foram enviados`}. Abra o registro no histórico para tentar de novo.`,
        );
      } else toast.success('Pendência resolvida e registrada no histórico.');
      onDone();
    },
  });

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Quando foi feito" type="date" max={today} {...form.field('performedOn')} />
        <RecordKindSelect value={form.values.kind} onChange={(k) => form.setValue('kind', k)} error={form.errors.kind} />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <ProviderSelect
          propertyId={propertyId}
          value={form.values.providerId ?? ''}
          onChange={(id) => form.setValue('providerId', id)}
          error={form.errors.providerId}
        />
        <Field
          label="Valor pago (R$)"
          inputMode="decimal"
          placeholder="0,00"
          hint={issue.quoteCents !== null ? 'Veio do orçamento: ajuste se pagou outro valor.' : undefined}
          {...form.field('costCents')}
        />
      </div>
      <WarrantyFields
        label="Garantia do serviço"
        mode={form.values.warrantyMode as WarrantyMode}
        date={form.values.warrantyDate ?? ''}
        onMode={(m) => form.setValue('warrantyMode', m)}
        onDate={(d) => form.setValue('warrantyDate', d)}
        error={form.errors.warrantyUntil}
        hint="Contada a partir da data do serviço. Avisamos 30 dias antes de acabar."
      />
      <TextareaField label="Detalhes (opcional)" rows={3} placeholder="O que foi feito, peças trocadas…" {...form.field('notes')} />
      <FilePicker
        pending={pending}
        disabled={form.submitting}
        label="Anexar comprovante"
        hint="Nota fiscal, recibo ou foto do serviço pronto: é o que conta no passaporte do imóvel."
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Resolver e registrar
        </Button>
      </div>
    </form>
  );
}
