import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { AppNotification } from '@zelo/shared';
import { equipment, maintenanceTasks, notifications, properties, propertyMembers, serviceRecords } from '../../db/schema';
import { currentAuth, requireAuth } from '../../plugins/auth';

export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get('/', async (req): Promise<{ notifications: AppNotification[]; unread: number }> => {
    const { user } = currentAuth(req);
    const rows = await db
      .select({
        id: notifications.id,
        kind: notifications.kind,
        taskId: notifications.taskId,
        equipmentId: notifications.equipmentId,
        recordId: notifications.recordId,
        propertyId: properties.id,
        title: sql<string>`coalesce(${maintenanceTasks.title}, ${equipment.name}, ${serviceRecords.title})`,
        propertyName: properties.name,
        dueDate: notifications.dueDate,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .leftJoin(maintenanceTasks, eq(maintenanceTasks.id, notifications.taskId))
      .leftJoin(equipment, eq(equipment.id, notifications.equipmentId))
      .leftJoin(serviceRecords, eq(serviceRecords.id, notifications.recordId))
      .innerJoin(
        properties,
        eq(properties.id, sql`coalesce(${maintenanceTasks.propertyId}, ${equipment.propertyId}, ${serviceRecords.propertyId})`),
      )
      // Só avisos de imóveis a que a pessoa ainda tem acesso.
      .innerJoin(
        propertyMembers,
        and(eq(propertyMembers.propertyId, properties.id), eq(propertyMembers.userId, user.id)),
      )
      .where(eq(notifications.userId, user.id))
      .orderBy(desc(notifications.createdAt))
      .limit(30);
    const unread = await db.$count(notifications, and(eq(notifications.userId, user.id), isNull(notifications.readAt)));
    return {
      unread,
      notifications: rows.map((r) => ({
        ...r,
        readAt: r.readAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  });

  app.post('/read-all', async (req, reply) => {
    const { user } = currentAuth(req);
    await db
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt)));
    return reply.status(204).send();
  });

  app.post('/:id/read', { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await db
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(and(eq(notifications.id, req.params.id), eq(notifications.userId, user.id)));
    return reply.status(204).send();
  });
};
