import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { addInterval, completeTaskInput, todayIn, updateTaskInput, type TaskCompletion } from '@zelo/shared';
import { maintenanceTasks, notifications, taskCompletions, users } from '../../db/schema';
import { requireTaskRole } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { toTask } from '../properties/service';

const idParams = z.object({ id: z.uuid() });

export const taskRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get('/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { task, role } = await requireTaskRole(db, user.id, req.params.id, 'viewer');
    const history = await db
      .select({
        id: taskCompletions.id,
        doneOn: taskCompletions.doneOn,
        notes: taskCompletions.notes,
        createdAt: taskCompletions.createdAt,
        createdByName: users.name,
      })
      .from(taskCompletions)
      .leftJoin(users, eq(users.id, taskCompletions.createdById))
      .where(eq(taskCompletions.taskId, task.id))
      .orderBy(desc(taskCompletions.doneOn), desc(taskCompletions.createdAt))
      .limit(100);

    return {
      task: toTask(task, todayIn(user.timezone)),
      role,
      history: history.map((h): TaskCompletion => ({ ...h, createdAt: h.createdAt.toISOString() })),
    };
  });

  app.patch('/:id', { schema: { params: idParams, body: updateTaskInput } }, async (req) => {
    const { user } = currentAuth(req);
    await requireTaskRole(db, user.id, req.params.id, 'editor');
    const [row] = await db
      .update(maintenanceTasks)
      .set(req.body)
      .where(eq(maintenanceTasks.id, req.params.id))
      .returning();
    return { task: toTask(row!, todayIn(user.timezone)) };
  });

  app.delete('/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { task } = await requireTaskRole(db, user.id, req.params.id, 'editor');
    if (task.templateKey) {
      // Tarefas do catálogo são pausadas, para não serem recriadas e para manter o histórico.
      throw new AppError('VALIDATION_ERROR', 'Tarefas do plano sugerido não podem ser excluídas. Pause a tarefa.');
    }
    await db.delete(maintenanceTasks).where(eq(maintenanceTasks.id, task.id));
    return reply.status(204).send();
  });

  /**
   * Registra que a manutenção foi feita e calcula a próxima data a partir do dia em que foi feita.
   * Aceita datas passadas ("já fiz em março"), nunca futuras.
   */
  app.post('/:id/complete', { schema: { params: idParams, body: completeTaskInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { task } = await requireTaskRole(db, user.id, req.params.id, 'editor');
    const today = todayIn(user.timezone);
    const { doneOn, notes } = req.body;
    if (doneOn > today) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode estar no futuro.', {
        doneOn: 'A data não pode estar no futuro.',
      });
    }

    const updated = await db.transaction(async (tx) => {
      const [completion] = await tx
        .insert(taskCompletions)
        .values({ taskId: task.id, propertyId: task.propertyId, doneOn, notes: notes ?? null, createdById: user.id })
        .returning();

      // Um registro antigo (anterior à última execução) entra no histórico sem mudar a próxima data.
      const isLatest = !task.lastDoneOn || doneOn >= task.lastDoneOn;
      if (!isLatest) {
        return { row: task, completion: completion! };
      }
      const [row] = await tx
        .update(maintenanceTasks)
        .set({ lastDoneOn: doneOn, nextDueDate: addInterval(doneOn, task.intervalValue, task.intervalUnit) })
        .where(eq(maintenanceTasks.id, task.id))
        .returning();
      // Avisos pendentes sobre este vencimento deixam de fazer sentido.
      await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.taskId, task.id), eq(notifications.dueDate, task.nextDueDate)));
      return { row: row!, completion: completion! };
    });

    return reply.status(201).send({ task: toTask(updated.row, today), completionId: updated.completion.id });
  });

  /** Desfaz um registro de execução (ex.: marcado por engano) e recalcula a próxima data. */
  app.delete(
    '/:id/completions/:completionId',
    { schema: { params: idParams.extend({ completionId: z.uuid() }) } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const { task } = await requireTaskRole(db, user.id, req.params.id, 'editor');
      await db.transaction(async (tx) => {
        const deleted = await tx
          .delete(taskCompletions)
          .where(and(eq(taskCompletions.id, req.params.completionId), eq(taskCompletions.taskId, task.id)))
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
                : // Sem execuções restantes: volta a vencer na data em que a desfeita foi feita.
                  { lastDoneOn: null, nextDueDate: deleted[0]!.doneOn },
            )
            .where(eq(maintenanceTasks.id, task.id));
        }
      });
      return reply.status(204).send();
    },
  );
};
