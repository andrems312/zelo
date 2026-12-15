import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Ban, CalendarDays, Pencil, ShieldCheck, Trash2, User, Wallet } from 'lucide-react';
import { z } from 'zod';
import {
  CATEGORIES,
  formatMoney,
  isoDateSchema,
  recordInput,
  todayIn,
  voidRecordInput,
  warrantyStatus,
  type ServiceRecord,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { CategoryIcon, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { AttachmentGallery, FilePicker, InstantUpload, usePendingFiles } from './attachments';
import { ProviderSelect, WarrantyFields, centsToText, moneyText, warrantyUntil, type WarrantyMode } from './fields';
import { recordQuery, useCreateRecord, useDeleteRecord, useUpdateRecord, useVoidRecord } from './queries';
import { SealBadge, SealPanel } from './seal';
import { WarrantyBadge } from './warranty';

type Mode = 'view' | 'edit' | 'void';

/** Um registro do histórico: detalhes, fotos, selo e ações. */
export function RecordDialog({ recordId, onClose }: { recordId: string | null; onClose: () => void }) {
  const [mode, setMode] = useState<Mode>('view');
  useEffect(() => setMode('view'), [recordId]);
  const query = useQuery({ ...recordQuery(recordId ?? ''), enabled: Boolean(recordId) });

  return (
    <Dialog
      open={Boolean(recordId)}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title={mode === 'edit' ? 'Corrigir registro' : mode === 'void' ? 'Anular registro' : (query.data?.record.title ?? 'Registro')}
    >
      {query.isPending ? (
        <div className="flex justify-center py-10 text-brand-700">
          <Spinner className="size-6" label="Carregando registro" />
        </div>
      ) : query.isError ? (
        <Alert tone="error">{errorMessage(query.error)}</Alert>
      ) : mode === 'edit' ? (
        <RecordForm record={query.data.record} propertyId={query.data.record.propertyId} onDone={() => setMode('view')} onCancel={() => setMode('view')} />
      ) : mode === 'void' ? (
        <VoidForm record={query.data.record} onDone={() => setMode('view')} />
      ) : (
        <RecordDetails
          record={query.data.record}
          canEdit={query.data.role !== 'viewer'}
          onEdit={() => setMode('edit')}
          onVoid={() => setMode('void')}
          onDeleted={onClose}
        />
      )}
    </Dialog>
  );
}

export function RecordDetails({
  record,
  canEdit,
  onEdit,
  onVoid,
  onDeleted,
}: {
  record: ServiceRecord;
  canEdit: boolean;
  onEdit: () => void;
  onVoid: () => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const remove = useDeleteRecord(record.id);
  const today = todayIn();
  const open = !record.seal;
  const editable = canEdit && open;

  return (
    <div className="space-y-5">
      {record.voided && (
        <Alert tone="warning" title="Registro anulado">
          {record.voided.reason}
          <span className="mt-1 block text-xs opacity-80">
            {record.voided.byName ? `Por ${record.voided.byName} · ` : ''}
            {new Date(record.voided.at).toLocaleDateString('pt-BR')}. Ele continua no histórico para a corrente de selos ficar completa.
          </span>
        </Alert>
      )}

      <div className="flex items-start gap-3">
        <CategoryIcon category={record.category} />
        <dl className="grid min-w-0 flex-1 gap-1.5 text-sm text-stone-700">
          <div className="flex items-center gap-2">
            <dt className="sr-only">Categoria</dt>
            <dd className="text-stone-500">{CATEGORIES[record.category]}</dd>
            <SealBadge record={record} />
          </div>
          <div className="flex items-center gap-1.5">
            <CalendarDays className="size-4 text-stone-400" aria-hidden />
            <dt className="sr-only">Data</dt>
            <dd>Feito em {formatIsoDate(record.performedOn)}</dd>
          </div>
          <div className="flex items-center gap-1.5">
            <User className="size-4 text-stone-400" aria-hidden />
            <dt className="sr-only">Quem fez</dt>
            <dd>{record.providerName ?? 'Feito pelo morador'}</dd>
          </div>
          {record.costCents !== null && (
            <div className="flex items-center gap-1.5">
              <Wallet className="size-4 text-stone-400" aria-hidden />
              <dt className="sr-only">Valor</dt>
              <dd className="font-medium text-stone-900">{formatMoney(record.costCents)}</dd>
            </div>
          )}
          {record.warrantyUntil && (
            <div className="flex flex-wrap items-center gap-1.5">
              <ShieldCheck className="size-4 text-stone-400" aria-hidden />
              <dt className="sr-only">Garantia</dt>
              <dd>Garantia até {formatIsoDate(record.warrantyUntil)}</dd>
              <WarrantyBadge status={warrantyStatus(record.warrantyUntil, today)} until={record.warrantyUntil} today={today} />
            </div>
          )}
        </dl>
      </div>

      {record.description && <p className="text-[15px] leading-relaxed whitespace-pre-line text-stone-700">{record.description}</p>}

      <section className="space-y-2">
        <h3 className="text-sm font-semibold text-stone-900">Fotos e documentos</h3>
        {record.attachments.length === 0 && !editable && <p className="text-sm text-stone-500">Nenhum arquivo.</p>}
        <AttachmentGallery attachments={record.attachments} canDelete={editable} />
        {editable && <InstantUpload propertyId={record.propertyId} target={{ recordId: record.id }} existingCount={record.attachments.length} />}
      </section>

      <SealPanel record={record} canEdit={canEdit && !record.voided} />

      {record.createdByName && (
        <p className="text-xs text-stone-500">
          Registrado por {record.createdByName} em {new Date(record.createdAt).toLocaleDateString('pt-BR')}.
        </p>
      )}

      {canEdit && (
        <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-4">
          {open ? (
            <>
              <Button variant="secondary" size="sm" onClick={onEdit}>
                <Pencil className="size-3.5" aria-hidden /> Corrigir
              </Button>
              <Button
                variant="danger-outline"
                size="sm"
                loading={remove.isPending}
                onClick={async () => {
                  const msg = record.completionId
                    ? 'Excluir este registro? A manutenção volta a constar como não feita nesta data.'
                    : 'Excluir este registro e os arquivos dele?';
                  if (!window.confirm(msg)) return;
                  try {
                    await remove.mutateAsync();
                    toast.success('Registro excluído.');
                    onDeleted();
                  } catch (err) {
                    toast.error(errorMessage(err));
                  }
                }}
              >
                <Trash2 className="size-3.5" aria-hidden /> Excluir
              </Button>
            </>
          ) : (
            !record.voided && (
              <Button variant="danger-outline" size="sm" onClick={onVoid}>
                <Ban className="size-3.5" aria-hidden /> Anular registro
              </Button>
            )
          )}
        </div>
      )}
    </div>
  );
}

export function VoidForm({ record, onDone }: { record: ServiceRecord; onDone: () => void }) {
  const toast = useToast();
  const voidRecord = useVoidRecord(record.id);
  const form = useForm({
    schema: voidRecordInput,
    initial: { reason: '' },
    onSubmit: async ({ reason }) => {
      await voidRecord.mutateAsync(reason);
      toast.success('Registro anulado.');
      onDone();
    },
  });
  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      <p className="text-[15px] leading-relaxed text-stone-700">
        Um registro selado não é apagado: ele fica no histórico, marcado como anulado e com o motivo. Assim ninguém
        pode sumir com um serviço sem deixar rastro.
      </p>
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <TextareaField label="Motivo" placeholder="Ex.: lançado no imóvel errado" rows={3} {...form.field('reason')} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Voltar
        </Button>
        <Button type="submit" variant="danger" loading={form.submitting}>
          Anular registro
        </Button>
      </div>
    </form>
  );
}

const formSchema = recordInput.extend({
  description: z.string().max(4000, 'Descrição longa demais.').optional(),
  providerId: z.string().optional(),
  costCents: moneyText,
  warrantyMode: z.string(),
  warrantyDate: z.string().optional(),
  performedOn: isoDateSchema,
});

/** Criação de serviço avulso ou correção de um registro ainda aberto. */
export function RecordForm({
  record,
  propertyId,
  onDone,
  onCancel,
}: {
  record?: ServiceRecord;
  propertyId: string;
  onDone: (record: ServiceRecord) => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const today = todayIn();
  const create = useCreateRecord(propertyId);
  const update = useUpdateRecord(record?.id ?? '');
  const pending = usePendingFiles();
  const fromTask = Boolean(record?.completionId);

  const form = useForm({
    schema: formSchema,
    initial: {
      title: record?.title ?? '',
      performedOn: record?.performedOn ?? today,
      category: record?.category ?? 'other',
      providerId: record?.providerId ?? '',
      costCents: centsToText(record?.costCents ?? null),
      warrantyMode: record?.warrantyUntil ? 'date' : 'none',
      warrantyDate: record?.warrantyUntil ?? '',
      description: record?.description ?? '',
    },
    onSubmit: async ({ warrantyMode, warrantyDate, providerId, ...data }) => {
      const input = {
        ...data,
        providerId: providerId || null,
        warrantyUntil: warrantyUntil(warrantyMode as WarrantyMode, warrantyDate, data.performedOn),
      };
      if (record) {
        const saved = await update.mutateAsync(input);
        toast.success('Registro corrigido.');
        onDone(saved);
        return;
      }
      const saved = await create.mutateAsync(input);
      const failed = await pending.uploadAll(propertyId, { recordId: saved.id });
      if (failed) toast.error(`Serviço registrado, mas ${failed === 1 ? 'um arquivo não foi enviado' : `${failed} arquivos não foram enviados`}. Abra o registro para tentar de novo.`);
      else toast.success('Serviço registrado.');
      onDone(saved);
    },
  });

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <Field label="O que foi feito" placeholder="Ex.: Troca do chuveiro do banheiro social" {...form.field('title')} />
      <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="Quando"
          type="date"
          max={today}
          disabled={fromTask}
          hint={fromTask ? 'Para mudar a data, desfaça a conclusão da tarefa.' : undefined}
          {...form.field('performedOn')}
        />
        <SelectField label="Categoria" {...form.field('category')}>
          {Object.entries(CATEGORIES).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <ProviderSelect
          propertyId={propertyId}
          value={form.values.providerId ?? ''}
          onChange={(id) => form.setValue('providerId', id)}
          error={form.errors.providerId}
        />
        <Field label="Valor pago (R$)" inputMode="decimal" placeholder="0,00" {...form.field('costCents')} />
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
      <TextareaField label="Detalhes (opcional)" rows={3} placeholder="Peças trocadas, recomendações do técnico…" {...form.field('description')} />
      {!record && <FilePicker pending={pending} disabled={form.submitting} />}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onCancel}>
          Cancelar
        </Button>
        <Button type="submit" loading={form.submitting}>
          {record ? 'Salvar correção' : 'Registrar serviço'}
        </Button>
      </div>
    </form>
  );
}

export function NewRecordDialog({ propertyId, open, onClose }: { propertyId: string; open: boolean; onClose: () => void }) {
  // Remonta o formulário a cada abertura: começa sempre limpo.
  const [key, setKey] = useState(0);
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="lg"
      title="Registrar serviço"
      description="Um conserto, uma instalação ou uma reforma que não estava no plano."
    >
      <RecordForm
        key={key}
        propertyId={propertyId}
        onDone={() => {
          setKey((k) => k + 1);
          onClose();
        }}
        onCancel={onClose}
      />
    </Dialog>
  );
}
