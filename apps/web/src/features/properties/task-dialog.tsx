import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { History, Pause, Pencil, Play, Trash2, Undo2, User, Wrench } from 'lucide-react';
import { z } from 'zod';
import {
  CATEGORIES,
  completeTaskInput,
  formatInterval,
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
import { useForm } from '@/lib/use-form';
import {
  taskQuery,
  useCompleteTask,
  useDeleteTask,
  useUndoCompletion,
  useUpdateTask,
} from './queries';
import { CategoryIcon, DueBadge, formatIsoDate } from './ui';

type Mode = 'view' | 'complete' | 'edit';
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
  useEffect(() => {
    setMode(initialMode);
  }, [taskId, initialMode]);
  const query = useQuery({ ...taskQuery(taskId ?? ''), enabled: Boolean(taskId) });
  const data = query.data;

  const title =
    mode === 'complete' ? 'Registrar manutenção feita' : mode === 'edit' ? 'Editar tarefa' : (data?.task.title ?? 'Tarefa');

  return (
    <Dialog open={Boolean(taskId)} onOpenChange={(open) => !open && onClose()} title={title}>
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
      ) : (
        <TaskDetails data={data!} onComplete={() => setMode('complete')} onEdit={() => setMode('edit')} onClose={onClose} />
      )}
    </Dialog>
  );
}

function TaskDetails({
  data,
  onComplete,
  onEdit,
  onClose,
}: {
  data: TaskDetail;
  onComplete: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const { task, history, role } = data;
  const canEdit = role !== 'viewer';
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
                  <p className="text-sm font-semibold text-stone-900">Feita em {formatIsoDate(h.doneOn)}</p>
                  {h.notes && <p className="mt-0.5 text-sm text-stone-600">{h.notes}</p>}
                  {h.createdByName && <p className="mt-0.5 text-xs text-stone-500">Registrado por {h.createdByName}</p>}
                </div>
                {canEdit && (
                  <button
                    type="button"
                    className="-m-1 rounded-md p-1.5 text-stone-400 hover:bg-stone-100 hover:text-stone-700"
                    aria-label={`Desfazer registro de ${formatIsoDate(h.doneOn)}`}
                    title="Desfazer registro"
                    disabled={undo.isPending}
                    onClick={async () => {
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
                if (!window.confirm('Excluir esta tarefa e todo o histórico dela?')) return;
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

function CompleteForm({ task, onDone, onCancel }: { task: MaintenanceTask; onDone: () => void; onCancel: () => void }) {
  const today = todayIn();
  const toast = useToast();
  const complete = useCompleteTask();
  const form = useForm({
    schema: completeTaskInput.extend({ notes: z.string().max(1000, 'Observação longa demais.').optional() }),
    initial: { doneOn: today, notes: '' },
    onSubmit: async (data) => {
      const res = await complete.mutateAsync({ taskId: task.id, ...data });
      toast.success(`Registrado! Próxima vez: ${formatIsoDate(res.task.nextDueDate)}.`);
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
        placeholder="Ex.: Feito pela empresa X, trocada a boia da caixa"
        {...form.field('notes')}
      />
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

const editSchema = taskInput.extend({ intervalValue: z.coerce.number<string | number>() });

export function TaskFormFields({ form }: { form: ReturnType<typeof useTaskForm> }) {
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
        <Field label="Próxima vez" type="date" {...form.field('nextDueDate')} />
        <SelectField label="Quem faz" {...form.field('responsible')}>
          <option value="owner">Você mesmo</option>
          <option value="professional">Profissional</option>
        </SelectField>
      </div>
      <SelectField label="Categoria" {...form.field('category')}>
        {Object.entries(CATEGORIES).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </SelectField>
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
    },
    async (data) => {
      await update.mutateAsync(data);
      toast.success('Tarefa atualizada.');
      onDone();
    },
  );

  return (
    <form onSubmit={form.handleSubmit} noValidate className="space-y-5">
      {form.formError && <Alert tone="error">{form.formError}</Alert>}
      <TaskFormFields form={form} />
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
