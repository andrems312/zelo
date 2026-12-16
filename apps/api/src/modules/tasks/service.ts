import { and, desc, eq } from 'drizzle-orm';
import { addInterval } from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, maintenanceTasks, serviceRecords, taskCompletions, type MaintenanceTaskRow } from '../../db/schema';
import { errors } from '../../lib/errors';
import { assertNotSealed } from '../records/service';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Desfaz uma conclusão (ex.: marcada por engano) e recalcula a próxima data da tarefa.
 * O registro de serviço ligado a ela vai junto, desde que ainda não esteja selado.
 * Devolve as chaves dos arquivos a apagar do armazenamento depois do commit.
 */
export async function undoCompletion(tx: Tx, staleTask: MaintenanceTaskRow, completionId: string): Promise<string[]> {
  // Relê a tarefa com trava: a conta da próxima data usa o estado atual, não o lido antes.
  const [task] = await tx.select().from(maintenanceTasks).where(eq(maintenanceTasks.id, staleTask.id)).for('update');
  if (!task) throw errors.notFound('Tarefa não encontrada.');
  const record = await tx.query.serviceRecords.findFirst({ where: eq(serviceRecords.completionId, completionId) });
  if (record) assertNotSealed(record);
  const files = record
    ? await tx.select({ key: attachments.storageKey }).from(attachments).where(eq(attachments.recordId, record.id))
    : [];

  if (record) await tx.delete(serviceRecords).where(eq(serviceRecords.id, record.id));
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
    await tx
      .update(maintenanceTasks)
      .set(
        latest
          ? { lastDoneOn: latest.doneOn, nextDueDate: addInterval(latest.doneOn, task.intervalValue, task.intervalUnit) }
          : // Sem execuções restantes: volta para a data que a tarefa tinha antes desta conclusão.
            // (Conclusões antigas, de antes dessa informação existir, voltam para o dia em que foram feitas.)
            { lastDoneOn: null, nextDueDate: deleted[0]!.previousDueDate ?? deleted[0]!.doneOn },
      )
      .where(eq(maintenanceTasks.id, task.id));
  }
  return files.map((f) => f.key);
}
