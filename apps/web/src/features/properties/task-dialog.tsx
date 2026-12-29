import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Paperclip, ArrowLeft, ChevronRight, History, Lock, Pause, Pencil, Play, Trash2, Undo2, User, Wrench } from 'lucide-react';
import { z } from 'zod';
import {
  can,
  addInterval,
  CATEGORIES,
  getTemplate,
  completeTaskInput,
  formatInterval,
  formatMoney,
  taskInput,
  todayIn,
  type Category,
  type MaintenanceTask,
  type MemberRole,
  type TaskCompletion,
} from '@zelo/shared';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, SelectField, TextareaField } from '@/components/ui/field';
import { Alert } from '@/components/ui/misc';
import { Spinner } from '@/components/ui/spinner';
import { useToast } from '@/components/ui/toast';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useForm } from '@/lib/use-form';
import { FilePicker, usePendingFiles } from '@/features/records/attachments';
import {
  EquipmentSelect,
  ProviderSelect,
  WarrantyFields,
  centsToText,
  moneyText,
  warrantyUntil,
  type WarrantyMode,
} from '@/features/records/fields';
import { recordQuery } from '@/features/records/queries';
import { ClassifyForm, RecordDetails, RecordForm, VoidForm } from '@/features/records/record-dialog';
import {
  taskQuery,
  useCompleteTask,
  useDeleteTask,
  useUndoCompletion,
  useUpdateTask,
} from './queries';
import { CategoryIcon, DueBadge, formatIsoDate } from './ui';

type Mode = 'view' | 'complete' | 'edit' | 'record';
interface TaskDetail {
  task: MaintenanceTask;
  role: MemberRole;
  history: TaskCompletion[];
}

/** Detalhes de uma tarefa: histórico, conclusão, edição e pausa. */
export function TaskDialog({
  taskId,
  onClose,
  initialMode = 'view',
}: {
  taskId: string | null;
  onClose: () => void;
  initialMode?: Mode;
}) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [recordId, setRecordId] = useState<string | null>(null);
  useEffect(() => {
    setMode(initialMode);
  }, [taskId, initialMode]);
  const query = useQuery({ ...taskQuery(taskId ?? ''), enabled: Boolean(taskId) });
  const data = query.data;

  const title =
    mode === 'complete'
      ? 'Registrar manutenção feita'
      : mode === 'edit'
        ? 'Editar tarefa'
        : mode === 'record'
          ? 'Registro do serviço'
          : (data?.task.title ?? 'Tarefa');

  return (
    <Dialog
      open={Boolean(taskId)}
      onOpenChange={(open) => !open && onClose()}
      title={title}
      size={mode === 'complete' || mode === 'record' ? 'lg' : 'md'}
    >
      {query.isPending ? (
        <div className="flex justify-center py-10 text-brand-700">
          <Spinner className="size-6" label="Carregando tarefa" />
        </div>
      ) : query.isError ? (
        <Alert tone="error">{errorMessage(query.error)}</Alert>
      ) : mode === 'complete' ? (
        <CompleteForm task={data!.task} onDone={onClose} onCancel={() => setMode('view')} />
      ) : mode === 'edit' ? (
        <EditForm task={data!.task} onDone={() => setMode('view')} />
      ) : mode === 'record' && recordId ? (
        <InlineRecord recordId={recordId} onBack={() => setMode('view')} />
      ) : (
        <TaskDetails
          data={data!}
          onComplete={() => setMode('complete')}
          onEdit={() => setMode('edit')}
          onOpenRecord={(id) => {
            setRecordId(id);
            setMode('record');
          }}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

/** Registro de serviço aberto de dentro da tarefa, com botão para voltar. */
function InlineRecord({ recordId, onBack }: { recordId: string; onBack: () => void }) {
  const query = useQuery(recordQuery(recordId));
  const [sub, setSub] = useState<'view' | 'edit' | 'void' | 'classify'>('view');
  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900">
        <ArrowLeft className="size-4" aria-hidden /> Voltar para a tarefa
      </button>
      {query.isPending ? (
        <div className="flex justify-center py-10 text-brand-700">
          <Spinner className="size-6" label="Carregando registro" />
        </div>
      ) : query.isError ? (
        <Alert tone="error">{errorMessage(query.error)}</Alert>
      ) : sub === 'edit' ? (
        <RecordForm
          record={query.data.record}
          propertyId={query.data.record.propertyId}
          onDone={() => setSub('view')}
          onCancel={() => setSub('view')}
        />
      ) : sub === 'void' ? (
        <VoidForm record={query.data.record} onDone={() => setSub('view')} />
      ) : sub === 'classify' ? (
        <ClassifyForm record={query.data.record} onDone={() => setSub('view')} />
      ) : (
        <RecordDetails
          record={query.data.record}
          canEdit={can(query.data.role, 'records.edit')}
          canVoid={can(query.data.role, 'records.void') && !query.data.record.fromPreviousOwner}
          onEdit={() => setSub('edit')}
          onVoid={() => setSub('void')}
          onClassify={() => setSub('classify')}
          onDeleted={onBack}
        />
      )}
    </div>
  );
}

function TaskDetails({
  data,
  onComplete,
  onEdit,
  onOpenRecord,
  onClose,
}: {
  data: TaskDetail;
  onComplete: () => void;
  onEdit: () => void;
  onOpenRecord: (recordId: string) => void;
  onClose: () => void;
}) {
  const { task, history, role } = data;
  const canEdit = can(role, 'plan.edit');
  const today = todayIn();
  const toast = useToast();
  const update = useUpdateTask(task.id);
  const remove = useDeleteTask(task.id);
  const undo = useUndoCompletion(task.id);

  async function toggleActive() {
    try {
      await update.mutateAsync({ active: !task.active });
      toast.success(task.active ? 'Tarefa pausada. Ela não gera mais lembretes.' : 'Tarefa reativada.');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <CategoryIcon category={task.category} />
        <div className="min-w-0 flex-1 text-sm text-stone-600">
          <p>{CATEGORIES[task.category as Category]}</p>
          {task.templateKey && getTemplate(task.templateKey)?.checkRules && (
            <p className="mt-1 rounded-md bg-amber-50 px-2 py-1 text-[13px] text-amber-900 ring-1 ring-amber-200">
              Confirme a periodicidade: ela depende de lei municipal ou estadual, do Corpo de Bombeiros, da vigilância sanitária ou do
              responsável técnico. O intervalo do Zelo é só um ponto de partida.
            </p>
          )}
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5">
            {formatInterval(task.intervalValue, task.intervalUnit)} ·{' '}
            {task.responsible === 'owner' ? (
              <span className="inline-flex items-center gap-1">
                <User className="size-3.5" aria-hidden /> Você mesmo
              </span>
            ) : (
              <span className="inline-flex items-center gap-1">
                <Wrench className="size-3.5" aria-hidden /> Profissional
              </span>
            )}
          </p>
        </div>
      </div>

      {!task.active ? (
        <Alert tone="info" title="Tarefa pausada">
          Não aparece na agenda nem gera lembretes.
        </Alert>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-stone-50 px-4 py-3 ring-1 ring-stone-200">
          <div>
            <p className="text-xs font-medium text-stone-500">Próxima vez</p>
            <p className="font-semibold text-stone-900">{formatIsoDate(task.nextDueDate)}</p>
          </div>
          <DueBadge date={task.nextDueDate} status={task.status} today={today} />
        </div>
      )}

      {task.description && <p className="text-[15px] leading-relaxed text-stone-700">{task.description}</p>}

      {canEdit && task.active && (
        <Button size="lg" block onClick={onComplete}>
          Marcar como feita
        </Button>
      )}

      <section>
        <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-stone-900">
          <History className="size-4" aria-hidden /> Histórico
        </h3>
        {history.length === 0 ? (
          <p className="text-sm text-stone-500">
            Nenhum registro ainda. {canEdit && 'Se já fez esta manutenção, registre a data para o plano se ajustar.'}
          </p>
        ) : (
          <ul className="divide-y divide-stone-100 rounded-xl ring-1 ring-stone-200">
            {history.map((h) => (
              <li key={h.id} className="flex items-start gap-3 px-3.5 py-3">
                <div className="min-w-0 flex-1">
                  <p className={cn('text-sm font-semibold', h.record?.voided ? 'text-stone-400 line-through' : 'text-stone-900')}>
                    Feita em {formatIsoDate(h.doneOn)}
                  </p>
                  {h.notes && <p className="mt-0.5 text-sm text-stone-600">{h.notes}</p>}
                  {h.record && (h.record.providerName || h.record.costCents !== null || h.record.attachmentCount > 0) && (
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-sm text-stone-600">
                      {[h.record.providerName, h.record.costCents !== null ? formatMoney(h.record.costCents) : null]
                        .filter(Boolean)
                        .join(' · ')}
                      {h.record.attachmentCount > 0 && (
                        <span className="inline-flex items-center gap-0.5 text-stone-500">
                          <Paperclip className="size-3.5" aria-hidden /> {h.record.attachmentCount}
                        </span>
                      )}
                    </p>
                  )}
                  {h.createdByName && <p className="mt-0.5 text-xs text-stone-500">Registrado por {h.createdByName}</p>}
                  {h.record && (
                    <button
                      type="button"
                      onClick={() => onOpenRecord(h.record!.id)}
                      className="mt-1 inline-flex items-center gap-0.5 text-sm font-semibold text-brand-700 hover:underline"
                    >
                      {h.record.sealed ? 'Ver registro' : 'Ver registro e fotos'} <ChevronRight className="size-3.5" aria-hidden />
                    </button>
                  )}
                </div>
                {h.fromRecord ? (
                  // Serviço registrado à parte: desfazer só deixa de contar como esta manutenção.
                  // O de um proprietário anterior fica como ele deixou.
                  canEdit && !h.fromPreviousOwner && (
                    <button
                      type="button"
                      className="-m-1 rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                      aria-label={`Não contar mais o serviço de ${formatIsoDate(h.doneOn)} como esta manutenção`}
                      title="Não contar mais como esta manutenção (o serviço continua no histórico)"
                      disabled={undo.isPending}
                      onClick={async () => {
                        try {
                          await undo.mutateAsync(h.id);
                          toast.success('Pronto. O serviço continua no histórico.');
                        } catch (err) {
                          toast.error(errorMessage(err));
                        }
                      }}
                    >
                      <Undo2 className="size-4" />
                    </button>
                  )
                ) : h.record?.sealed ? (
                  <span className="mt-0.5 text-brand-700" title="Registro selado: não pode ser desfeito">
                    <Lock className="size-4" aria-label="Selado" />
                  </span>
                ) : (
                  canEdit && (
                    <button
                      type="button"
                      className="-m-1 rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                      aria-label={`Desfazer registro de ${formatIsoDate(h.doneOn)}`}
                      title="Desfazer registro"
                      disabled={undo.isPending}
                      onClick={async () => {
                        if (h.record && (h.record.attachmentCount > 0 || h.record.costCents !== null) &&
                          !window.confirm('Desfazer também apaga as fotos e os dados do serviço. Continuar?')) return;
                        try {
                          await undo.mutateAsync(h.id);
                          toast.success('Registro desfeito.');
                        } catch (err) {
                          toast.error(errorMessage(err));
                        }
                      }}
                    >
                      <Undo2 className="size-4" />
                    </button>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {canEdit && (
        <div className="flex flex-wrap gap-2 border-t border-stone-100 pt-4">
          <Button variant="secondary" size="sm" onClick={onEdit}>
            <Pencil className="size-3.5" aria-hidden /> Editar
          </Button>
          <Button variant="secondary" size="sm" loading={update.isPending} onClick={toggleActive}>
            {task.active ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
            {task.active ? 'Pausar' : 'Reativar'}
          </Button>
          {!task.templateKey && (
            <Button
              variant="danger-outline"
              size="sm"
              loading={remove.isPending}
              onClick={async () => {
                if (!window.confirm('Excluir esta tarefa? Os serviços já registrados continuam no histórico do imóvel.')) return;
                try {
                  await remove.mutateAsync();
                  toast.success('Tarefa excluída.');
                  onClose();
                } catch (err) {
                  toast.error(errorMessage(err));
                }
              }}
            >
              <Trash2 className="size-3.5" aria-hidden /> Excluir
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

const completeSchema = completeTaskInput.extend({
  notes: z.string().max(1000, 'Observação longa demais.').optional(),
  providerId: z.string().optional(),
  equipmentId: z.string().optional(),
  costCents: moneyText,
  warrantyMode: z.string(),
  warrantyDate: z.string().optional(),
});

function CompleteForm({ task, onDone, onCancel }: { task: MaintenanceTask; onDone: () => void; onCancel: () => void }) {
  const today = todayIn();
  const toast = useToast();
  const complete = useCompleteTask();
  const pending = usePendingFiles();
  const [details, setDetails] = useState(task.responsible === 'professional');
  const form = useForm({
    schema: completeSchema,
    initial: { doneOn: today, notes: '', providerId: '', equipmentId: '', costCents: '', warrantyMode: 'none', warrantyDate: '' },
    onSubmit: async ({ warrantyMode, warrantyDate, providerId, equipmentId, ...data }) => {
      const res = await complete.mutateAsync({
        taskId: task.id,
        ...data,
        providerId: providerId || null,
        equipmentId: equipmentId || null,
        warrantyUntil: warrantyUntil(warrantyMode as WarrantyMode, warrantyDate, data.doneOn),
      });
      const failed = pending.files.length ? await pending.uploadAll(task.propertyId, { recordId: res.recordId }) : 0;
      const next = `Próxima vez: ${formatIsoDate(res.task.nextDueDate)}.`;
      if (failed) toast.error(`Registrado, mas ${failed === 1 ? 'um arquivo não foi enviado' : `${failed} arquivos não foram enviados`}. ${next}`);
      else toast.success(`Registrado! ${next}`);
      onDone();
    },
  });

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      <p className="text-[15px] text-stone-700">{task.title}</p>
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <Field
        label="Quando foi feita?"
        type="date"
        max={today}
        hint="Pode ser uma data passada. A próxima vez é calculada a partir dela."
        {...form.field('doneOn')}
      />
      <TextareaField
        label="Observações (opcional)"
        placeholder="Ex.: trocada a boia da caixa"
        rows={2}
        {...form.field('notes')}
      />
      <EquipmentSelect
        propertyId={task.propertyId}
        value={form.values.equipmentId ?? ''}
        onChange={(id) => form.setValue('equipmentId', id)}
        error={form.errors.equipmentId}
      />
      {details ? (
        <div className="space-y-5 rounded-xl bg-stone-50 p-4 ring-1 ring-stone-200">
          <div className="grid gap-5 sm:grid-cols-2">
            <ProviderSelect
              propertyId={task.propertyId}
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
          />
          <FilePicker pending={pending} disabled={form.submitting} />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setDetails(true)}
          className="flex w-full items-center justify-between rounded-xl px-4 py-3 text-left ring-1 ring-stone-200 hover:bg-stone-50"
        >
          <span>
            <span className="block text-sm font-semibold text-stone-900">Adicionar fotos, valor e prestador</span>
            <span className="block text-sm text-stone-500">Opcional, mas vira prova de que a manutenção foi feita.</span>
          </span>
          <ChevronRight className="size-4 text-stone-400" aria-hidden />
        </button>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onCancel}>
          Voltar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Registrar
        </Button>
      </div>
    </form>
  );
}

const editSchema = taskInput.extend({ intervalValue: z.coerce.number<string | number>(), estimatedCostCents: moneyText });

export function TaskFormFields({ form, dateHint }: { form: ReturnType<typeof useTaskForm>; dateHint?: string }) {
  return (
    <>
      <Field label="Nome da tarefa" {...form.field('title')} />
      <TextareaField label="Descrição (opcional)" rows={3} {...form.field('description')} />
      <div className="grid grid-cols-[96px_1fr] gap-3">
        <Field label="A cada" inputMode="numeric" {...form.field('intervalValue')} />
        <SelectField label="Período" {...form.field('intervalUnit')}>
          <option value="week">semana(s)</option>
          <option value="month">mês(es)</option>
          <option value="year">ano(s)</option>
        </SelectField>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label="Próxima vez" type="date" hint={dateHint} {...form.field('nextDueDate')} />
        <SelectField label="Quem faz" {...form.field('responsible')}>
          <option value="owner">Você mesmo</option>
          <option value="professional">Profissional</option>
        </SelectField>
      </div>
      <div className="grid gap-5 sm:grid-cols-2">
        <SelectField label="Categoria" {...form.field('category')}>
        {Object.entries(CATEGORIES).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
        </SelectField>
        <Field
          label="Custo estimado (opcional)"
          inputMode="decimal"
          placeholder="R$ 0,00"
          hint="Quanto costuma custar cada vez: entra na previsão de gastos."
          {...form.field('estimatedCostCents')}
        />
      </div>
    </>
  );
}

export function useTaskForm(initial: z.input<typeof editSchema>, onSubmit: (data: z.output<typeof editSchema>) => Promise<void>) {
  return useForm({ schema: editSchema, initial, onSubmit });
}

function EditForm({ task, onDone }: { task: MaintenanceTask; onDone: () => void }) {
  const toast = useToast();
  const update = useUpdateTask(task.id);
  const form = useTaskForm(
    {
      title: task.title,
      description: task.description ?? '',
      category: task.category,
      responsible: task.responsible,
      intervalValue: String(task.intervalValue),
      intervalUnit: task.intervalUnit,
      nextDueDate: task.nextDueDate,
      estimatedCostCents: centsToText(task.estimatedCostCents),
    },
    async (data) => {
      await update.mutateAsync(data);
      toast.success('Tarefa atualizada.');
      onDone();
    },
  );

  // Mudou a frequência: a próxima vez passa a contar da última execução, como ao concluir.
  // Se a pessoa já mexeu na data à mão, a escolha dela fica.
  const autoDate = useRef(task.nextDueDate);
  const [recalculated, setRecalculated] = useState(false);
  const { intervalValue, intervalUnit, nextDueDate } = form.values;
  useEffect(() => {
    if (!task.lastDoneOn || nextDueDate !== autoDate.current) return;
    const value = Number(intervalValue);
    if (!Number.isInteger(value) || value < 1 || value > 120) return;
    const changed = value !== task.intervalValue || intervalUnit !== task.intervalUnit;
    const suggested = changed ? addInterval(task.lastDoneOn, value, intervalUnit) : task.nextDueDate;
    setRecalculated(changed);
    if (suggested !== nextDueDate) {
      autoDate.current = suggested;
      form.setValue('nextDueDate', suggested);
    }
    // Só reage à frequência (a data é lida, mas mudá-la à mão não deve disparar o efeito).
  }, [intervalValue, intervalUnit]);

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <TaskFormFields
        form={form}
        dateHint={
          recalculated && task.lastDoneOn
            ? `Recalculada com a nova frequência, a partir da última vez (${formatIsoDate(task.lastDoneOn)}).`
            : undefined
        }
      />
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="secondary" onClick={onDone}>
          Cancelar
        </Button>
        <Button type="submit" loading={form.submitting}>
          Salvar
        </Button>
      </div>
    </form>
  );
}
