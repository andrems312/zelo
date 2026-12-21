import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { PROPERTY_IDENTITY_KEYS, propertyInput, taskInput, todayIn, updatePropertyInput } from '@zelo/shared';
import { maintenanceTasks, properties, propertyMembers } from '../../db/schema';
import { requirePropertyRole } from '../../lib/access';
import { errors } from '../../lib/errors';
import { queryBoolean } from '../../lib/sanitize';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { addCatalogTasks, getPropertySummary, listPropertiesForUser, syncFeatureTasks, toTask } from './service';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';

const idParams = z.object({ id: z.uuid() });

export const propertyRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  app.get('/', async (req) => {
    const { user } = currentAuth(req);
    return { properties: await listPropertiesForUser(db, user.id, todayIn(user.timezone)) };
  });

  /** Cria o imóvel, o vínculo de proprietário e o plano de manutenção, tudo numa transação. */
  app.post('/', { schema: { body: propertyInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const today = todayIn(user.timezone);
    const input = req.body;

    const count = await db.$count(propertyMembers, eq(propertyMembers.userId, user.id));
    if (count >= 50) throw errors.forbidden('Limite de 50 imóveis por conta atingido.');

    const property = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(properties)
        .values({
          name: input.name,
          kind: input.kind,
          city: input.city ?? null,
          state: input.state ?? null,
          builtYear: input.builtYear ?? null,
          handoverDate: input.handoverDate ?? null,
          features: [...new Set(input.features)],
          ...Object.fromEntries(PROPERTY_IDENTITY_KEYS.map((k) => [k, input[k] ?? null])),
          createdById: user.id,
        })
        .returning();
      await tx.insert(propertyMembers).values({ propertyId: created!.id, userId: user.id, role: 'owner' });
      await addCatalogTasks(tx, created!, today);
      return created!;
    });

    const summary = await getPropertySummary(db, user.id, property.id, today);
    return reply.status(201).send({ property: summary });
  });

  app.get('/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'viewer', { history: true });
    return { property: await getPropertySummary(db, user.id, req.params.id, todayIn(user.timezone)) };
  });

  app.patch('/:id', { schema: { params: idParams, body: updatePropertyInput } }, async (req) => {
    const { user } = currentAuth(req);
    const today = todayIn(user.timezone);
    await requirePropertyRole(db, user.id, req.params.id, 'editor');
    const input = req.body;

    await db.transaction(async (tx) => {
      const [before] = await tx
        .select({ features: properties.features })
        .from(properties)
        .where(eq(properties.id, req.params.id))
        .for('update');
      const [updated] = await tx
        .update(properties)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.kind !== undefined && { kind: input.kind }),
          ...(input.city !== undefined && { city: input.city }),
          ...(input.state !== undefined && { state: input.state }),
          ...(input.builtYear !== undefined && { builtYear: input.builtYear }),
          ...(input.handoverDate !== undefined && { handoverDate: input.handoverDate }),
          ...(input.features !== undefined && { features: [...new Set(input.features)] }),
          ...Object.fromEntries(PROPERTY_IDENTITY_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]])),
        })
        .where(eq(properties.id, req.params.id))
        .returning();
      if (input.features !== undefined) await syncFeatureTasks(tx, updated!, today, before?.features ?? []);
    });

    return { property: await getPropertySummary(db, user.id, req.params.id, today) };
  });

  app.delete('/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'owner');
    await deleteWithFiles(db, storage, 'property_deleted', async (tx) => {
      await tx.delete(properties).where(eq(properties.id, req.params.id));
      return { files: [{ prefix: `properties/${req.params.id}` }], result: null };
    });
    return reply.status(204).send();
  });

  app.get(
    '/:id/tasks',
    { schema: { params: idParams, querystring: z.object({ includeInactive: queryBoolean }) } },
    async (req) => {
      const { user } = currentAuth(req);
      await requirePropertyRole(db, user.id, req.params.id, 'viewer');
      const rows = await db
        .select()
        .from(maintenanceTasks)
        .where(
          and(
            eq(maintenanceTasks.propertyId, req.params.id),
            req.query.includeInactive ? undefined : eq(maintenanceTasks.active, true),
          ),
        )
        .orderBy(asc(maintenanceTasks.nextDueDate), asc(maintenanceTasks.title));
      const today = todayIn(user.timezone);
      return { tasks: rows.map((r) => toTask(r, today)) };
    },
  );

  /** Tarefa personalizada, fora do catálogo. */
  app.post('/:id/tasks', { schema: { params: idParams, body: taskInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'editor');
    const count = await db.$count(maintenanceTasks, eq(maintenanceTasks.propertyId, req.params.id));
    if (count >= 300) throw errors.forbidden('Limite de 300 tarefas por imóvel atingido.');
    const [row] = await db
      .insert(maintenanceTasks)
      .values({ ...req.body, description: req.body.description ?? null, propertyId: req.params.id })
      .returning();
    return reply.status(201).send({ task: toTask(row!, todayIn(user.timezone)) });
  });
};
