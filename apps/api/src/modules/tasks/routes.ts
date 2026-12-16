import { and, count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { addInterval, completeTaskInput, todayIn, updateTaskInput, type TaskCompletion } from '@zelo/shared';
import { attachments, maintenanceTasks, notifications, serviceRecords, taskCompletions, users } from '../../db/schema';
import { requireTaskRole } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { toTask } from '../properties/service';
import { assertWarrantyAfter, resolveEquipment, resolveProvider } from '../records/service';
import { undoCompletion } from './service';

const idParams = z.object({ id: z.uuid() });

export const taskRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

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
        recordId: serviceRecords.id,
        providerName: serviceRecords.providerName,
        costCents: serviceRecords.costCents,
        sealedAt: serviceRecords.sealedAt,
        voidedAt: serviceRecords.voidedAt,
        attachmentCount: count(attachments.id),
      })
      .from(taskCompletions)
      .leftJoin(users, eq(users.id, taskCompletions.createdById))
      .leftJoin(serviceRecords, eq(serviceRecords.completionId, taskCompletions.id))
      .leftJoin(attachments, eq(attachments.recordId, serviceRecords.id))
      .where(eq(taskCompletions.taskId, task.id))
      .groupBy(taskCompletions.id, users.name, serviceRecords.id)
      .orderBy(desc(taskCompletions.doneOn), desc(taskCompletions.createdAt))
      .limit(100);

    return {
      task: toTask(task, todayIn(user.timezone)),
      role,
      history: history.map(
        (h): TaskCompletion => ({
          id: h.id,
          doneOn: h.doneOn,
          notes: h.notes,
          createdAt: h.createdAt.toISOString(),
          createdByName: h.createdByName,
          record: h.recordId
            ? {
                id: h.recordId,
                providerName: h.providerName,
                costCents: h.costCents,
                attachmentCount: h.attachmentCount,
                sealed: h.sealedAt !== null,
                voided: h.voidedAt !== null,
              }
            : null,
        }),
      ),
    };
  });

  app.patch('/:id', { schema: { params: idParams, body: updateTaskInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { task } = await requireTaskRole(db, user.id, req.params.id, 'editor');
    const changes = { ...req.body };
    // Mudou a frequência sem informar a data: a próxima vez passa a contar da última execução.
    const intervalValue = changes.intervalValue ?? task.intervalValue;
    const intervalUnit = changes.intervalUnit ?? task.intervalUnit;
    const intervalChanged = intervalValue !== task.intervalValue || intervalUnit !== task.intervalUnit;
    if (intervalChanged && changes.nextDueDate === undefined && task.lastDoneOn) {
      changes.nextDueDate = addInterval(task.lastDoneOn, intervalValue, intervalUnit);
    }
    const [row] = await db
      .update(maintenanceTasks)
      .set(changes)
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
   * Cada conclusão gera um registro de serviço no histórico, onde entram fotos, custo e garantia.
   */
  app.post('/:id/complete', { schema: { params: idParams, body: completeTaskInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { task } = await requireTaskRole(db, user.id, req.params.id, 'editor');
    const today = todayIn(user.timezone);
    const { doneOn, notes, providerId, equipmentId, costCents, warrantyUntil } = req.body;
    if (doneOn > today) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode estar no futuro.', {
        doneOn: 'A data não pode estar no futuro.',
      });
    }

    assertWarrantyAfter(doneOn, warrantyUntil);
    const provider = await resolveProvider(db, task.propertyId, providerId);
    const equipmentRef = (await resolveEquipment(db, task.propertyId, equipmentId)) ?? null;

    const updated = await db.transaction(async (tx) => {
      // Trava a tarefa: dois "concluir" ao mesmo tempo (clique duplo, dois aparelhos) são
      // aplicados um depois do outro, cada um vendo a última execução já gravada.
      const [current] = await tx.select().from(maintenanceTasks).where(eq(maintenanceTasks.id, task.id)).for('update');
      if (!current) throw errors.notFound('Tarefa não encontrada.');
      const [completion] = await tx
        .insert(taskCompletions)
        .values({
          taskId: current.id,
          propertyId: current.propertyId,
          doneOn,
          notes: notes ?? null,
          previousDueDate: current.nextDueDate,
          createdById: user.id,
        })
        .returning();
      const [record] = await tx
        .insert(serviceRecords)
        .values({
          propertyId: current.propertyId,
          taskId: current.id,
          completionId: completion!.id,
          planned: true,
          kind: 'maintenance',
          equipmentId: equipmentRef,
          title: current.title,
          description: notes ?? null,
          category: current.category,
          performedOn: doneOn,
          ...provider,
          costCents: costCents ?? null,
          warrantyUntil: warrantyUntil ?? null,
          createdById: user.id,
        })
        .returning({ id: serviceRecords.id });

      // Um registro antigo (anterior à última execução) entra no histórico sem mudar a próxima data.
      const isLatest = !current.lastDoneOn || doneOn >= current.lastDoneOn;
      if (!isLatest) {
        return { row: current, completion: completion!, recordId: record!.id };
      }
      const [row] = await tx
        .update(maintenanceTasks)
        .set({ lastDoneOn: doneOn, nextDueDate: addInterval(doneOn, current.intervalValue, current.intervalUnit) })
        .where(eq(maintenanceTasks.id, current.id))
        .returning();
      // Avisos pendentes sobre este vencimento deixam de fazer sentido.
      await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(and(eq(notifications.taskId, current.id), eq(notifications.dueDate, current.nextDueDate)));
      return { row: row!, completion: completion!, recordId: record!.id };
    });

    return reply.status(201).send({
      task: toTask(updated.row, today),
      completionId: updated.completion.id,
      recordId: updated.recordId,
    });
  });

  /** Desfaz um registro de execução (ex.: marcado por engano) e recalcula a próxima data. */
  app.delete(
    '/:id/completions/:completionId',
    { schema: { params: idParams.extend({ completionId: z.uuid() }) } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const { task } = await requireTaskRole(db, user.id, req.params.id, 'editor');
      const keys = await db.transaction((tx) => undoCompletion(tx, task, req.params.completionId));
      await Promise.all(keys.map((k) => storage.delete(k)));
      return reply.status(204).send();
    },
  );
};
