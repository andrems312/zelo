import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BadgeCheck, Ban, CalendarDays, DoorOpen, ListChecks, Pencil, ShieldCheck, Tags, Trash2, User, Wallet, Wrench } from 'lucide-react';
import { z } from 'zod';
import {
  can,
  CATEGORIES,
  DOCUMENT_UNDO_HOURS,
  RECORD_KINDS,
  formatMoney,
  isoDateSchema,
  recordInput,
  registryLabel,
  todayIn,
  voidRecordInput,
  warrantyStatus,
  type Category,
  type RecordKind,
  type ServiceRecord,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { propertyQuery, propertyTasksQuery } from '@/features/properties/queries';
import { useCurrentUser } from '@/features/auth/queries';
import { myProfessionalProfileQuery } from '@/features/professionals/queries';
import { CategoryIcon, formatIsoDate } from '@/features/properties/ui';
import { errorMessage } from '@/lib/api';
import { useForm } from '@/lib/use-form';
import { AttachmentGallery, FilePicker, InstantUpload, usePendingFiles } from './attachments';
import {
  EquipmentSelect,
  PlanTaskSelect,
  ProviderSelect,
  RecordKindSelect,
  WarrantyFields,
  centsToText,
  matchingTask,
  moneyText,
  RoomSelect,
  useEquipmentRoom,
  warrantyUntil,
  type WarrantyMode,
} from './fields';
import { recordQuery, useCountAsTask, useCreateRecord, useDeleteRecord, useUpdateRecord, useVoidRecord } from './queries';
import { SealBadge, SealPanel } from './seal';
import { WarrantyBadge } from './warranty';

/** Comprovante complementar ainda no prazo de correção. */
function withinUndo(createdAt: string) {
  return Date.now() - new Date(createdAt).getTime() < DOCUMENT_UNDO_HOURS * 3600_000;
}

type Mode = 'view' | 'edit' | 'void' | 'classify';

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
      title={
        mode === 'edit'
          ? 'Corrigir registro'
          : mode === 'void'
            ? 'Anular registro'
            : mode === 'classify'
              ? 'Classificar registro'
              : (query.data?.record.title ?? 'Registro')
      }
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
      ) : mode === 'classify' ? (
        <ClassifyForm record={query.data.record} onDone={() => setMode('view')} />
      ) : (
        <RecordDetails
          record={query.data.record}
          canEdit={can(query.data.role, 'records.edit')}
          canVoid={can(query.data.role, 'records.void') && !query.data.record.fromPreviousOwner}
          onEdit={() => setMode('edit')}
          onVoid={() => setMode('void')}
          onClassify={() => setMode('classify')}
          onDeleted={onClose}
        />
      )}
    </Dialog>
  );
}

/** Liga um serviço avulso à manutenção do plano que ele cumpriu, ou mostra a ligação que já existe. */
function PlanTaskLink({ record, canEdit }: { record: ServiceRecord; canEdit: boolean }) {
  const toast = useToast();
  const tasks = useQuery(propertyTasksQuery(record.propertyId));
  const count = useCountAsTask(record.id);
  const suggested = matchingTask(tasks.data, record.title);
  const [taskId, setTaskId] = useState(suggested?.id ?? '');
  useEffect(() => {
    if (suggested && !taskId) setTaskId(suggested.id);
  }, [suggested?.id]); // A lista de tarefas pode chegar depois do registro.

  if (record.taskId) {
    const task = tasks.data?.find((t) => t.id === record.taskId);
    return task ? (
      <p className="flex items-center gap-1.5 text-sm text-stone-600">
        <ListChecks className="size-4 text-stone-400" aria-hidden /> Conta como a manutenção “{task.title}” do plano.
      </p>
    ) : null;
  }
  // Serviço de um proprietário anterior continua como ele deixou: não passa a contar como manutenção.
  if (!canEdit || record.voided || record.fromPreviousOwner || !tasks.data?.some((t) => t.active)) return null;

  return (
    <section className="space-y-2 rounded-xl bg-stone-50 p-3" aria-labelledby="plan-task">
      <h3 id="plan-task" className="text-sm font-semibold text-stone-900">
        {suggested ? `Isso foi “${suggested.title}” do plano?` : 'Isso foi uma manutenção do plano?'}
      </h3>
      <PlanTaskSelect
        propertyId={record.propertyId}
        value={taskId}
        onChange={(t) => setTaskId(t?.id ?? '')}
        hint={`O plano conta a próxima vez a partir de ${formatIsoDate(record.performedOn)}. O serviço continua como está.`}
      />
      <Button
        size="sm"
        variant="secondary"
        disabled={!taskId}
        loading={count.isPending}
        onClick={async () => {
          try {
            await count.mutateAsync(taskId);
            toast.success('Pronto: o plano foi atualizado.');
          } catch (err) {
            toast.error(errorMessage(err));
          }
        }}
      >
        Contar como esta manutenção
      </Button>
    </section>
  );
}

export function RecordDetails({
  record,
  canEdit,
  canVoid,
  onEdit,
  onVoid,
  onClassify,
  onDeleted,
}: {
  record: ServiceRecord;
  canEdit: boolean;
  /** Só o proprietário anula, e só o que foi registrado no período dele. */
  canVoid: boolean;
  onEdit: () => void;
  onVoid: () => void;
  onClassify: () => void;
  onDeleted: () => void;
}) {
  const toast = useToast();
  const remove = useDeleteRecord(record.id);
  const today = todayIn();
  const open = !record.seal;
  const editable = canEdit && open;
  const sealedFiles = record.attachments.filter((a) => !a.addedAfterSeal);
  const extraFiles = record.attachments.filter((a) => a.addedAfterSeal);
  const canAddExtra = canEdit && !open && !record.voided;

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
            <dt className="sr-only">Tipo e categoria</dt>
            <dd className="text-stone-500">
              {record.kind ? `${RECORD_KINDS[record.kind]} · ` : ''}
              {CATEGORIES[record.category]}
            </dd>
            <SealBadge record={record} />
          </div>
          <div className="flex items-center gap-1.5">
            <CalendarDays className="size-4 text-stone-400" aria-hidden />
            <dt className="sr-only">Data</dt>
            <dd>Feito em {formatIsoDate(record.performedOn)}</dd>
          </div>
          {record.equipmentName && (
            <div className="flex items-center gap-1.5">
              <Wrench className="size-4 text-stone-400" aria-hidden />
              <dt className="sr-only">Equipamento</dt>
              <dd>{record.equipmentName}</dd>
            </div>
          )}
          {record.room && (
            <div className="flex items-center gap-1.5">
              <DoorOpen className="size-4 text-stone-400" aria-hidden />
              <dt className="sr-only">Ambiente</dt>
              <dd>{record.room.name}</dd>
            </div>
          )}
          <div className="flex items-center gap-1.5">
            <User className="size-4 text-stone-400" aria-hidden />
            <dt className="sr-only">Quem fez</dt>
            <dd>{record.providerName ?? record.technicalName ?? 'Feito pelo morador'}</dd>
          </div>
          {(record.technicalName || record.technicalRegistry || record.artNumber) && (
            <div className="flex items-start gap-1.5">
              <BadgeCheck className="mt-0.5 size-4 shrink-0 text-stone-400" aria-hidden />
              <dt className="sr-only">Responsável técnico</dt>
              <dd>
                Responsável técnico: {[record.technicalName, record.technicalRegistry].filter(Boolean).join(' · ') || '—'}
                {record.artNumber && <span className="block text-[13px] text-stone-500">ART/RRT nº {record.artNumber}</span>}
              </dd>
            </div>
          )}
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
        {sealedFiles.length === 0 && !editable && (
          <p className="text-sm text-stone-500">{record.seal ? 'Nenhum arquivo entrou no selo.' : 'Nenhum arquivo.'}</p>
        )}
        <AttachmentGallery attachments={sealedFiles} canDelete={editable} />
        {editable && <InstantUpload propertyId={record.propertyId} target={{ recordId: record.id }} existingCount={record.attachments.length} />}
      </section>

      {record.seal && (extraFiles.length > 0 || canAddExtra) && (
        <section className="space-y-2 rounded-xl border border-dashed border-stone-300 p-3" aria-labelledby="extra-files">
          <h3 id="extra-files" className="text-sm font-semibold text-stone-900">
            Comprovantes adicionados depois do selo
          </h3>
          <p className="text-sm text-stone-600">
            Ficam junto do registro, mas fora do selo: o que foi selado não muda. Cada um mostra o dia em que chegou.
          </p>
          <AttachmentGallery attachments={extraFiles} canDelete={(a) => canAddExtra && withinUndo(a.createdAt)} showDate />
          {canAddExtra && (
            <InstantUpload
              propertyId={record.propertyId}
              target={{ recordId: record.id }}
              existingCount={record.attachments.length}
              hint={`Nota fiscal, recibo ou foto. Dá para remover nas primeiras ${DOCUMENT_UNDO_HOURS} horas, se for engano.`}
            />
          )}
        </section>
      )}

      <PlanTaskLink record={record} canEdit={canEdit} />

      <SealPanel record={record} canEdit={canEdit && !record.voided} />

      <p className="text-xs text-stone-500">
        Registrado {record.createdByName ? `por ${record.createdByName}` : record.fromPreviousOwner ? 'por um proprietário anterior' : ''} em{' '}
        {new Date(record.createdAt).toLocaleDateString('pt-BR')}.
        {record.fromPreviousOwner && ' Registros de proprietários anteriores não podem ser anulados.'}
      </p>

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
              <>
                <Button variant="secondary" size="sm" onClick={onClassify}>
                  <Tags className="size-3.5" aria-hidden /> Classificar
                </Button>
                {canVoid && (
                  <Button variant="danger-outline" size="sm" onClick={onVoid}>
                    <Ban className="size-3.5" aria-hidden /> Anular registro
                  </Button>
                )}
              </>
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

/**
 * Tipo, equipamento e ambiente de um registro já selado. Eles organizam o histórico e ficam
 * fora do selo, então ajustá-los não altera a prova do que foi feito.
 */
export function ClassifyForm({ record, onDone }: { record: ServiceRecord; onDone: () => void }) {
  const toast = useToast();
  const update = useUpdateRecord(record.id);
  const [kind, setKind] = useState<string>(record.kind ?? '');
  const [equipmentId, setEquipmentId] = useState(record.equipmentId ?? '');
  const [roomId, setRoomId] = useState(record.room?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        try {
          await update.mutateAsync({
            kind: (kind || null) as RecordKind | null,
            equipmentId: equipmentId || null,
            roomId: roomId || null,
          });
          toast.success('Classificação salva.');
          onDone();
        } catch (err) {
          setError(errorMessage(err));
        }
      }}
    >
      <p className="text-[15px] leading-relaxed text-stone-700">
        O tipo de serviço, o equipamento e o ambiente organizam o histórico. Eles não fazem parte do selo: ajustar aqui não muda a
        prova do que foi feito, quando e por quanto.
      </p>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="grid gap-5 sm:grid-cols-2">
        <RecordKindSelect value={kind} onChange={setKind} allowEmpty={!record.kind} />
        <EquipmentSelect propertyId={record.propertyId} value={equipmentId} onChange={(id) => setEquipmentId(id)} />
      </div>
      <RoomSelect propertyId={record.propertyId} value={roomId} onChange={setRoomId} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Voltar
        </Button>
        <Button type="submit" loading={update.isPending}>
          Salvar
        </Button>
      </div>
    </form>
  );
}

const formSchema = recordInput.extend({
  kind: z.string().optional(),
  equipmentId: z.string().optional(),
  roomId: z.string().optional(),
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
  defaults,
  onDone,
  onCancel,
}: {
  record?: ServiceRecord;
  propertyId: string;
  /** Valores iniciais de um serviço novo (ex.: aberto a partir da ficha de um equipamento). */
  defaults?: { equipmentId?: string; roomId?: string; category?: Category };
  onDone: (record: ServiceRecord) => void;
  onCancel: () => void;
}) {
  const toast = useToast();
  const today = todayIn();
  const create = useCreateRecord(propertyId);
  const update = useUpdateRecord(record?.id ?? '');
  const pending = usePendingFiles();
  const fromTask = Boolean(record?.completionId);
  // Serviço novo que já conta como uma manutenção do plano ("isso foi a revisão do aquecedor").
  const [taskId, setTaskId] = useState('');
  const tasks = useQuery({ ...propertyTasksQuery(propertyId), enabled: !record });
  const equipmentRoom = useEquipmentRoom(propertyId);
  // O profissional do imóvel assina o serviço novo: nome e registro já vêm do perfil.
  const me = useCurrentUser();
  const property = useQuery(propertyQuery(propertyId));
  const profile = useQuery(myProfessionalProfileQuery);
  const signs = !record && property.data?.role === 'professional' && profile.data;

  const form = useForm({
    schema: formSchema,
    initial: {
      title: record?.title ?? '',
      performedOn: record?.performedOn ?? today,
      category: record?.category ?? defaults?.category ?? 'other',
      // Serviço avulso novo: quase sempre um conserto. Registros antigos sem tipo continuam sem tipo.
      kind: record ? (record.kind ?? '') : 'repair',
      equipmentId: record?.equipmentId ?? defaults?.equipmentId ?? '',
      roomId: record?.room?.id ?? defaults?.roomId ?? '',
      providerId: record?.providerId ?? '',
      costCents: centsToText(record?.costCents ?? null),
      warrantyMode: record?.warrantyUntil ? 'date' : 'none',
      warrantyDate: record?.warrantyUntil ?? '',
      description: record?.description ?? '',
      technicalName: record?.technicalName ?? (signs ? me.name : ''),
      technicalRegistry: record?.technicalRegistry ?? (signs ? (registryLabel(signs) ?? '') : ''),
      artNumber: record?.artNumber ?? '',
    },
    onSubmit: async ({ warrantyMode, warrantyDate, providerId, kind, equipmentId, roomId, ...data }) => {
      const input = {
        ...data,
        kind: (kind || null) as RecordKind | null,
        equipmentId: equipmentId || null,
        roomId: roomId || null,
        providerId: providerId || null,
        warrantyUntil: warrantyUntil(warrantyMode as WarrantyMode, warrantyDate, data.performedOn),
      };
      if (record) {
        const saved = await update.mutateAsync(input);
        toast.success('Registro corrigido.');
        onDone(saved);
        return;
      }
      const saved = await create.mutateAsync({ ...input, taskId: taskId || null });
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
        <RecordKindSelect
          value={form.values.kind ?? ''}
          onChange={(k) => form.setValue('kind', k)}
          error={form.errors.kind}
          allowEmpty={Boolean(record && !record.kind)}
        />
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <EquipmentSelect
          propertyId={propertyId}
          value={form.values.equipmentId ?? ''}
          error={form.errors.equipmentId}
          onChange={(id, category) => {
            form.setValue('equipmentId', id);
            // Ainda em "Outros": assume a categoria do equipamento.
            if (category && form.values.category === 'other') form.setValue('category', category);
            // Sem ambiente: assume o do equipamento.
            if (id && !form.values.roomId) form.setValue('roomId', equipmentRoom(id));
          }}
        />
        <SelectField label="Categoria" {...form.field('category')}>
          {Object.entries(CATEGORIES).map(([key, text]) => (
            <option key={key} value={key}>
              {text}
            </option>
          ))}
        </SelectField>
      </div>
      <RoomSelect propertyId={propertyId} value={form.values.roomId ?? ''} onChange={(id) => form.setValue('roomId', id)} />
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
      <details className="group rounded-lg ring-1 ring-stone-200 ring-inset" open={Boolean(record?.technicalName || record?.artNumber || signs)}>
        <summary className="cursor-pointer list-none px-3.5 py-3 text-sm font-medium text-stone-800 select-none [&::-webkit-details-marker]:hidden">
          <span className="inline-flex items-center gap-1.5">
            <BadgeCheck className="size-4 text-brand-700" aria-hidden /> Responsável técnico e ART/RRT
            <span className="font-normal text-stone-500">(opcional)</span>
          </span>
        </summary>
        <div className="grid gap-4 border-t border-stone-100 px-3.5 pt-3 pb-4 sm:grid-cols-3">
          <Field label="Nome" autoComplete="off" {...form.field('technicalName')} />
          <Field label="Registro" autoComplete="off" placeholder="CREA-SP 5061234567" {...form.field('technicalRegistry')} />
          <Field label="Nº da ART ou RRT" autoComplete="off" {...form.field('artNumber')} />
          <p className="text-[13px] leading-snug text-stone-500 sm:col-span-3">Entram no selo do serviço: depois de selado, não mudam mais.</p>
        </div>
      </details>
      {!record && (
        <PlanTaskSelect
          propertyId={propertyId}
          value={taskId}
          onChange={(t) => {
            setTaskId(t?.id ?? '');
            // Ainda no padrão do serviço avulso: assume o que a manutenção do plano é.
            if (t && form.values.kind === 'repair') form.setValue('kind', 'maintenance');
            if (t && form.values.category === 'other') form.setValue('category', t.category);
          }}
          hint={
            !taskId && matchingTask(tasks.data, form.values.title ?? '')
              ? `Parece ser “${matchingTask(tasks.data, form.values.title ?? '')!.title}” do plano. Se for, escolha aqui e o plano anda junto.`
              : undefined
          }
        />
      )}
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

export function NewRecordDialog({
  propertyId,
  open,
  onClose,
  defaults,
}: {
  propertyId: string;
  open: boolean;
  onClose: () => void;
  defaults?: { equipmentId?: string; roomId?: string; category?: Category };
}) {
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
        defaults={defaults}
        onDone={() => {
          setKey((k) => k + 1);
          onClose();
        }}
        onCancel={onClose}
      />
    </Dialog>
  );
}
