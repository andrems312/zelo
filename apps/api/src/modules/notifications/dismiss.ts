import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { notifications } from '../../db/schema';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

type Subject = { taskId: string } | { equipmentId: string } | { recordId: string } | { documentId: string } | { expenseId: string } | { policyId: string } | { leaseId: string };

/**
 * Marca como lidos os avisos pendentes que perderam o sentido (tarefa pausada, equipamento fora
 * de uso, serviço anulado, documento arquivado, conta paga). Nada é apagado: o aviso continua na central,
 * como lido, para todos os membros. Com `dueDate`, só os avisos daquele vencimento.
 */
export async function dismissNotices(db: Executor, subject: Subject, opts: { dueDate?: string | null } = {}) {
  const [key, id] = Object.entries(subject)[0] as [keyof Subject, string];
  const column = {
    taskId: notifications.taskId,
    equipmentId: notifications.equipmentId,
    recordId: notifications.recordId,
    documentId: notifications.documentId,
    expenseId: notifications.expenseId,
    policyId: notifications.policyId,
    leaseId: notifications.leaseId,
  }[key];
  const filters: (SQL | undefined)[] = [eq(column, id), isNull(notifications.readAt)];
  if (opts.dueDate !== undefined) {
    if (opts.dueDate === null) return;
    filters.push(eq(notifications.dueDate, opts.dueDate));
  }
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(...filters));
}
