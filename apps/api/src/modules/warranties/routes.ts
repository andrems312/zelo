import { and, count, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  MAX_WARRANTIES_PER_PROPERTY,
  todayIn,
  updateWarrantyInput,
  warrantyEnd,
  warrantyInput,
  type ConstructionWarranty,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { constructionWarranties, constructionWarrantyTasks, maintenanceTasks, propertyDocuments } from '../../db/schema';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { AppError } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { listWarranties } from './service';

const idParams = z.object({ id: z.uuid() });
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Documento e manutenções precisam ser do mesmo imóvel. */
async function checkRefs(db: Db | Tx, propertyId: string, documentId: string | null | undefined, taskIds: string[] | undefined) {
  if (documentId) {
    const doc = await db.query.propertyDocuments.findFirst({
      where: and(eq(propertyDocuments.id, documentId), eq(propertyDocuments.propertyId, propertyId)),
      columns: { id: true },
    });
    if (!doc) throw new AppError('VALIDATION_ERROR', 'Documento não encontrado neste imóvel.');
  }
  if (taskIds?.length) {
    const found = await db
      .select({ id: maintenanceTasks.id })
      .from(maintenanceTasks)
      .where(and(eq(maintenanceTasks.propertyId, propertyId), inArray(maintenanceTasks.id, taskIds)));
    if (found.length !== new Set(taskIds).size) throw new AppError('VALIDATION_ERROR', 'Manutenção não encontrada no plano deste imóvel.');
  }
}

async function setTasks(tx: Tx, warrantyId: string, taskIds: string[]) {
  await tx.delete(constructionWarrantyTasks).where(eq(constructionWarrantyTasks.warrantyId, warrantyId));
  const unique = [...new Set(taskIds)];
  if (unique.length) await tx.insert(constructionWarrantyTasks).values(unique.map((taskId) => ({ warrantyId, taskId })));
}

export const warrantyRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  const one = async (propertyId: string, id: string, tz: string) =>
    (await listWarranties(db, propertyId, todayIn(tz), [id]))[0]!;

  app.get('/properties/:id/warranties', { schema: { params: idParams } }, async (req): Promise<{ warranties: ConstructionWarranty[] }> => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'documents.view');
    return { warranties: await listWarranties(db, req.params.id, todayIn(user.timezone)) };
  });

  app.post('/properties/:id/warranties', { schema: { params: idParams, body: warrantyInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'documents.edit');
    const { taskIds, ...input } = req.body;
    const [{ n }] = (await db
      .select({ n: count() })
      .from(constructionWarranties)
      .where(eq(constructionWarranties.propertyId, propertyId))) as [{ n: number }];
    if (n >= MAX_WARRANTIES_PER_PROPERTY) throw new AppError('CONFLICT', `Limite de ${MAX_WARRANTIES_PER_PROPERTY} garantias por imóvel.`);
    await checkRefs(db, propertyId, input.documentId, taskIds);
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(constructionWarranties)
        .values({ ...input, propertyId, endsOn: warrantyEnd(input.startsOn, input.months), createdById: user.id })
        .returning({ id: constructionWarranties.id });
      await setTasks(tx, row!.id, taskIds);
      return row!.id;
    });
    return reply.status(201).send({ warranty: await one(propertyId, id, user.timezone) });
  });

  app.patch('/warranties/:id', { schema: { params: idParams, body: updateWarrantyInput } }, async (req) => {
    const { user } = currentAuth(req);
    const row = await db.query.constructionWarranties.findFirst({ where: eq(constructionWarranties.id, req.params.id) });
    const { item } = await requireItemPermission(db, user.id, row, 'documents.edit', 'Garantia não encontrada.');
    const { taskIds, ...input } = req.body;
    await checkRefs(db, item.propertyId, input.documentId, taskIds);
    const startsOn = input.startsOn ?? item.startsOn;
    const months = input.months ?? item.months;
    await db.transaction(async (tx) => {
      await tx
        .update(constructionWarranties)
        .set({ ...input, endsOn: warrantyEnd(startsOn, months), updatedAt: new Date() })
        .where(eq(constructionWarranties.id, item.id));
      if (taskIds) await setTasks(tx, item.id, taskIds);
    });
    return { warranty: await one(item.propertyId, item.id, user.timezone) };
  });

  app.delete('/warranties/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const row = await db.query.constructionWarranties.findFirst({ where: eq(constructionWarranties.id, req.params.id) });
    const { item } = await requireItemPermission(db, user.id, row, 'documents.edit', 'Garantia não encontrada.');
    await db.delete(constructionWarranties).where(eq(constructionWarranties.id, item.id));
    return reply.status(204).send();
  });
};

