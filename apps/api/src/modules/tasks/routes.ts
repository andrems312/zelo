import { and, count, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { addInterval, completeTaskInput, todayIn, updateTaskInput, type TaskCompletion } from '@zelo/shared';
import { attachments, maintenanceTasks, serviceRecords, taskCompletions, users } from '../../db/schema';
import { fromPreviousOwnerSql, periodName, requireTaskPermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { toTask } from '../properties/service';
import { assertWarrantyAfter, resolveEquipment, resolveProvider } from '../records/service';
import { applyCompletion, assertTaskActive, undoCompletion } from './service';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { dismissNotices } from '../notifications/dismiss';

const idParams = z.object({ id: z.uuid() });

export const taskRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  app.get('/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { task, role } = await requireTaskPermission(db, user.id, req.params.id, 'plan.view');
    const history = await db
      .select({
        id: taskCompletions.id,
        doneOn: taskCompletions.doneOn,
        notes: taskCompletions.notes,
        fromRecord: taskCompletions.fromRecord,
        fromPreviousOwner: fromPreviousOwnerSql(
          taskCompletions.propertyId,
          sql`coalesce(${serviceRecords.createdAt}, ${taskCompletions.createdAt})`,
        ),
        createdAt: taskCompletions.createdAt,
        createdByName: periodName(users.name, taskCompletions.propertyId, taskCompletions.createdAt, taskCompletions.createdById, null),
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
          fromRecord: h.fromRecord,
          fromPreviousOwner: Boolean(h.fromPreviousOwner),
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
    const { task } = await requireTaskPermission(db, user.id, req.params.id, 'plan.edit');
    const changes = { ...req.body };
    // Mudou a frequência sem informar a data: a próxima vez passa a contar da última execução.
    const intervalValue = changes.intervalValue ?? task.intervalValue;
    const intervalUnit = changes.intervalUnit ?? task.intervalUnit;
    const intervalChanged = intervalValue !== task.intervalValue || intervalUnit !== task.intervalUnit;
    if (intervalChanged && changes.nextDueDate === undefined && task.lastDoneOn) {
      changes.nextDueDate = addInterval(task.lastDoneOn, intervalValue, intervalUnit);
    }
    const row = await db.transaction(async (tx) => {
      const [updated] = await tx.update(maintenanceTasks).set(changes).where(eq(maintenanceTasks.id, task.id)).returning();
      // Pausada, nenhum aviso dela vale mais; com outra data, os avisos do vencimento antigo não valem.
      if (!updated!.active) await dismissNotices(tx, { taskId: task.id });
      else if (updated!.nextDueDate !== task.nextDueDate) await dismissNotices(tx, { taskId: task.id }, { dueDate: task.nextDueDate });
      return updated!;
    });
    return { task: toTask(row, todayIn(user.timezone)) };
  });

  app.delete('/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { task } = await requireTaskPermission(db, user.id, req.params.id, 'plan.edit');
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
    const { task } = await requireCompletion(user.id, req.params.id, req.body);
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
      assertTaskActive(current);
      const { task: row, completion } = await applyCompletion(tx, current, {
        doneOn,
        notes: notes ?? null,
        createdById: user.id,
      });
      const [record] = await tx
        .insert(serviceRecords)
        .values({
          propertyId: current.propertyId,
          taskId: current.id,
          completionId: completion.id,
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
      return { row, completion, recordId: record!.id };
    });

    return reply.status(201).send({
      task: toTask(updated.row, today),
      completionId: updated.completion.id,
      recordId: updated.recordId,
    });
  });

  /**
   * Quem pode marcar a tarefa como feita: quem edita o plano ou, numa tarefa que o contrato passou
   * ao inquilino, o próprio inquilino. Ele registra só a data e uma observação: valor, prestador,
   * equipamento e garantia são do proprietário (o dinheiro e o histórico técnico são dele).
   */
  async function requireCompletion(userId: string, taskId: string, body: { providerId?: string | null; equipmentId?: string | null; costCents?: number | null; warrantyUntil?: string | null }) {
    try {
      return await requireTaskPermission(db, userId, taskId, 'plan.edit');
    } catch (err) {
      if ((err as { code?: string }).code !== 'FORBIDDEN') throw err;
      const found = await requireTaskPermission(db, userId, taskId, 'tenancy.view');
      if (!found.task.tenantDuty) throw errors.forbidden('Esta manutenção é com o proprietário.');
      if (body.providerId || body.equipmentId || body.costCents || body.warrantyUntil) {
        throw new AppError('VALIDATION_ERROR', 'Registre só a data e uma observação; o resto é com o proprietário.');
      }
      return found;
    }
  }

  /** Desfaz um registro de execução (ex.: marcado por engano) e recalcula a próxima data. */
  app.delete(
    '/:id/completions/:completionId',
    { schema: { params: idParams.extend({ completionId: z.uuid() }) } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const { task } = await requireTaskPermission(db, user.id, req.params.id, 'plan.edit');
      await deleteWithFiles(db, storage, 'completion_undone', async (tx) => ({
        files: fileTargets(await undoCompletion(tx, task, req.params.completionId, user.id, { keepLinkedRecord: true })),
        result: null,
      }));
      return reply.status(204).send();
    },
  );
};
