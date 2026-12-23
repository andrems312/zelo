import { and, desc, eq, inArray } from 'drizzle-orm';
import { addInterval } from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  maintenanceTasks,
  notifications,
  serviceRecords,
  taskCompletions,
  type MaintenanceTaskRow,
} from '../../db/schema';
import { ownershipSince } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { assertNotSealed } from '../records/service';
import { unlinkIssueRecord } from '../issues/routes';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Desfaz uma conclusão (ex.: marcada por engano) e recalcula a próxima data da tarefa.
 * O registro de serviço ligado a ela vai junto, desde que ainda não esteja selado.
 * Devolve as chaves dos arquivos a apagar do armazenamento depois do commit.
 */
export async function undoCompletion(
  tx: Tx,
  staleTask: MaintenanceTaskRow,
  completionId: string,
  userId: string,
  { keepLinkedRecord = false }: { keepLinkedRecord?: boolean } = {},
): Promise<string[]> {
  // Relê a tarefa com trava: a conta da próxima data usa o estado atual, não o lido antes.
  const [task] = await tx.select().from(maintenanceTasks).where(eq(maintenanceTasks.id, staleTask.id)).for('update');
  if (!task) throw errors.notFound('Tarefa não encontrada.');
  const completion = await tx.query.taskCompletions.findFirst({
    where: and(eq(taskCompletions.id, completionId), eq(taskCompletions.taskId, task.id)),
  });
  if (!completion) throw errors.notFound('Registro não encontrado.');
  const record = await tx.query.serviceRecords.findFirst({ where: eq(serviceRecords.completionId, completionId) });
  // Serviço registrado à parte e depois contado como a tarefa: desfazer só desliga um do outro.
  // Os campos da ligação ficam fora do selo, então isso vale também para serviço selado.
  const unlinkOnly = keepLinkedRecord && completion.fromRecord;
  if (record && !unlinkOnly) assertNotSealed(record);
  // Desligar muda a classificação (preventivo/corretivo) do período de quem registrou.
  if (record && unlinkOnly && (await fromPreviousOwner(tx, record))) throw new AppError('CONFLICT', PREVIOUS_OWNER_RECORD);
  const files =
    record && !unlinkOnly
      ? await tx.select({ key: attachments.storageKey }).from(attachments).where(eq(attachments.recordId, record.id))
      : [];

  if (record && unlinkOnly) {
    await tx
      .update(serviceRecords)
      .set({ taskId: null, completionId: null, planned: false })
      .where(eq(serviceRecords.id, record.id));
  } else if (record) {
    // Serviço que veio de uma solicitação: ela continua concluída e registra que perdeu o vínculo.
    await unlinkIssueRecord(tx, record.id, userId);
    await tx.delete(serviceRecords).where(eq(serviceRecords.id, record.id));
  }
  const deleted = await tx
    .delete(taskCompletions)
    .where(and(eq(taskCompletions.id, completionId), eq(taskCompletions.taskId, task.id)))
    .returning();
  if (deleted.length === 0) throw errors.notFound('Registro não encontrado.');

  const [latest] = await tx
    .select({ doneOn: taskCompletions.doneOn })
    .from(taskCompletions)
    .where(eq(taskCompletions.taskId, task.id))
    .orderBy(desc(taskCompletions.doneOn))
    .limit(1);
  if (deleted[0]!.doneOn === task.lastDoneOn) {
    const restored = latest
      ? { lastDoneOn: latest.doneOn, nextDueDate: addInterval(latest.doneOn, task.intervalValue, task.intervalUnit) }
      : // Sem execuções restantes: volta para a data que a tarefa tinha antes desta conclusão.
        // (Conclusões antigas, de antes dessa informação existir, voltam para o dia em que foram feitas.)
        { lastDoneOn: null, nextDueDate: deleted[0]!.previousDueDate ?? deleted[0]!.doneOn };
    await tx.update(maintenanceTasks).set(restored).where(eq(maintenanceTasks.id, task.id));
    // A conclusão tinha marcado como lidos os avisos daquele vencimento; desfeita, a tarefa volta a
    // estar pendente e os avisos voltam a não lidos, para todos (sem novo e-mail: emailedAt fica).
    if (task.active && restored.nextDueDate !== task.nextDueDate) {
      await tx
        .update(notifications)
        .set({ readAt: null })
        .where(
          and(
            eq(notifications.taskId, task.id),
            eq(notifications.dueDate, restored.nextDueDate),
            inArray(notifications.kind, ['due_soon', 'overdue']),
          ),
        );
    }
  }
  return files.map((f) => f.key);
}

/**
 * Grava uma execução da tarefa e recalcula a próxima data a partir do dia em que foi feita.
 * Uma execução antiga (anterior à última) entra no histórico sem mudar a próxima data.
 * A tarefa precisa estar travada (`for update`) pela transação de quem chama.
 */
export async function applyCompletion(
  tx: Tx,
  current: MaintenanceTaskRow,
  values: { doneOn: string; notes: string | null; createdById: string; fromRecord?: boolean },
) {
  const [completion] = await tx
    .insert(taskCompletions)
    .values({
      taskId: current.id,
      propertyId: current.propertyId,
      doneOn: values.doneOn,
      notes: values.notes,
      previousDueDate: current.nextDueDate,
      fromRecord: values.fromRecord ?? false,
      createdById: values.createdById,
    })
    .returning();

  const isLatest = !current.lastDoneOn || values.doneOn >= current.lastDoneOn;
  if (!isLatest) return { task: current, completion: completion! };
  const [task] = await tx
    .update(maintenanceTasks)
    .set({ lastDoneOn: values.doneOn, nextDueDate: addInterval(values.doneOn, current.intervalValue, current.intervalUnit) })
    .where(eq(maintenanceTasks.id, current.id))
    .returning();
  // Avisos pendentes sobre este vencimento deixam de fazer sentido.
  await tx
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.taskId, current.id), eq(notifications.dueDate, current.nextDueDate)));
  return { task: task!, completion: completion! };
}

const PREVIOUS_OWNER_RECORD =
  'Este serviço foi registrado por um proprietário anterior e continua como ele deixou: a ligação com o plano não muda.';

/** O serviço é de um período de proprietário anterior? (mesma regra da anulação) */
async function fromPreviousOwner(tx: Tx, record: { propertyId: string; createdAt: Date }) {
  const since = await ownershipSince(tx as unknown as Db, record.propertyId);
  return since !== null && record.createdAt < since;
}

/** Tarefa pausada não recebe execuções: o plano dela está parado até ser reativada. */
export function assertTaskActive(task: { active: boolean }) {
  if (!task.active) throw new AppError('CONFLICT', 'Esta tarefa está pausada. Reative para registrar a manutenção.');
}

/**
 * "Isso foi a manutenção do plano": um serviço registrado à parte passa a contar como uma
 * execução da tarefa, na data em que foi feito. O serviço não muda (título, valor, arquivos e
 * selo ficam como estão); ele só ganha a ligação com a tarefa e passa a contar como preventivo.
 * Um serviço conta como no máximo uma execução.
 */
export async function countRecordAsTask(tx: Tx, recordId: string, taskId: string, userId: string) {
  // Trava o serviço: dois pedidos ao mesmo tempo não geram duas execuções.
  const [record] = await tx.select().from(serviceRecords).where(eq(serviceRecords.id, recordId)).for('update');
  if (!record) throw errors.notFound('Registro não encontrado.');
  if (record.voidedAt) throw new AppError('CONFLICT', 'Este registro foi anulado e não conta mais como manutenção.');
  if (record.completionId || record.taskId) {
    throw new AppError('CONFLICT', 'Este serviço já conta como uma manutenção do plano.');
  }
  if (await fromPreviousOwner(tx, record)) throw new AppError('CONFLICT', PREVIOUS_OWNER_RECORD);
  const [current] = await tx
    .select()
    .from(maintenanceTasks)
    .where(and(eq(maintenanceTasks.id, taskId), eq(maintenanceTasks.propertyId, record.propertyId)))
    .for('update');
  if (!current) {
    throw new AppError('VALIDATION_ERROR', 'Tarefa não encontrada.', { taskId: 'Escolha uma manutenção do plano deste imóvel.' });
  }
  assertTaskActive(current);
  const { completion } = await applyCompletion(tx, current, {
    doneOn: record.performedOn,
    notes: null,
    createdById: userId,
    fromRecord: true,
  });
  await tx
    .update(serviceRecords)
    .set({ taskId: current.id, completionId: completion.id, planned: true })
    .where(eq(serviceRecords.id, record.id));
}
