import { z } from 'zod';
import { isoDateSchema, todayIn, type Issue, type IssueDetail, type RecordKind } from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Field, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { useToast } from '@/components/ui/toast';
import { FilePicker, usePendingFiles } from '@/features/records/attachments';
import {
  ProviderSelect,
  RecordKindSelect,
  WarrantyFields,
  centsToText,
  moneyText,
  warrantyUntil,
  type WarrantyMode,
} from '@/features/records/fields';
import { useForm } from '@/lib/use-form';
import { useResolveIssue } from './queries';

const resolveForm = z.object({
  performedOn: isoDateSchema,
  kind: z.string(),
  providerId: z.string().optional(),
  costCents: moneyText,
  warrantyMode: z.string(),
  warrantyDate: z.string().optional(),
  notes: z.string().max(4000, 'Observação longa demais.').optional(),
});

/**
 * Registrar no histórico: o mesmo registro de serviço do resto do Zelo (tipo, valor pago,
 * garantia, comprovante). O valor vem do orçamento aprovado, mas quem confirma é a pessoa:
 * é só aqui que o gasto passa a contar.
 */
export function ResolveForm({ issue, onDone, onCancel }: { issue: Issue | IssueDetail; onDone: () => void; onCancel: () => void }) {
  const toast = useToast();
  const today = todayIn();
  const resolve = useResolveIssue(issue.id);
  const pending = usePendingFiles();
  const approved = issue.quotes.approved;
  const approvedProvider = 'quoteList' in issue ? issue.quoteList.find((q) => q.id === approved?.id)?.provider?.id : undefined;
  const form = useForm({
    schema: resolveForm,
    initial: {
      // A visita marcada que já aconteceu é o melhor palpite para a data do serviço.
      performedOn: issue.scheduledOn && issue.scheduledOn <= today ? issue.scheduledOn : today,
      kind: 'repair',
      providerId: approvedProvider ?? issue.provider?.id ?? '',
      costCents: centsToText(approved?.amountCents ?? null),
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
      const failed = await pending.uploadAll(issue.propertyId, { recordId });
      if (failed) {
        toast.error(
          `Serviço registrado, mas ${failed === 1 ? 'um arquivo não foi enviado' : `${failed} arquivos não foram enviados`}. Abra o registro no histórico para tentar de novo.`,
        );
      } else toast.success('Pronto: o serviço está no histórico do imóvel.');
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
          propertyId={issue.propertyId}
          value={form.values.providerId ?? ''}
          onChange={(id) => form.setValue('providerId', id)}
          error={form.errors.providerId}
        />
        <Field
          label="Valor pago (R$)"
          inputMode="decimal"
          placeholder="0,00"
          hint={approved ? 'Veio do orçamento aprovado: ajuste se pagou outro valor.' : undefined}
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
        <Button variant="secondary" onClick={onCancel}>
          Voltar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Registrar no histórico
        </Button>
      </div>
    </form>
  );
}
