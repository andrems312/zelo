import { and, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  kindsOf,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_KIND_CATEGORY,
  type AppNotification,
  type NotificationCategory,
  type NotificationKind,
} from '@zelo/shared';
import {
  buildingMeetings,
  equipment,
  expenses,
  insurancePolicies,
  leases,
  constructionWarranties,
  issues,
  maintenanceTasks,
  notifications,
  properties,
  propertyDocuments,
  propertyMembers,
  serviceRecords,
} from '../../db/schema';
import { subjectTitle } from './reminders';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { activeMemberAs } from '../../lib/access';
import { buildingNoticeVisibleSql } from '../buildings/notices';

const categoryEnum = z.enum(Object.keys(NOTIFICATION_CATEGORIES) as [NotificationCategory, ...NotificationCategory[]]);
const listQuery = z.object({
  category: categoryEnum.optional(),
  state: z.enum(['all', 'unread', 'read']).default('all'),
  /** Quantos pular: a página seguinte começa em `nextOffset`. */
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const readBody = z
  .object({
    ids: z.array(z.uuid()).min(1).max(200).optional(),
    category: categoryEnum.optional(),
  })
  .default({});

/**
 * Central de notificações. Cada pessoa vê só os próprios avisos e, deles, só os dos
 * imóveis a que ainda tem acesso (o vínculo com o imóvel é conferido em toda consulta).
 */
export const notificationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  /** Avisos da pessoa em imóveis a que ela tem acesso. */
  const visible = (userId: string) =>
    and(
      eq(notifications.userId, userId),
      sql`exists (select 1 from ${propertyMembers} m where m.property_id = ${notifications.propertyId} and m.user_id = ${userId} and ${activeMemberAs('m')})`,
      buildingNoticeVisibleSql(),
    );

  const byCategory = (category: NotificationCategory | undefined): SQL | undefined =>
    category ? inArray(notifications.kind, kindsOf(category)) : undefined;

  app.get('/', { schema: { querystring: listQuery } }, async (req) => {
    const { user } = currentAuth(req);
    const { category, state, offset, limit } = req.query;
    const rows = await db
      .select({
        id: notifications.id,
        kind: notifications.kind,
        taskId: notifications.taskId,
        equipmentId: notifications.equipmentId,
        recordId: notifications.recordId,
        documentId: notifications.documentId,
        issueId: notifications.issueId,
        expenseId: notifications.expenseId,
        policyId: notifications.policyId,
        leaseId: notifications.leaseId,
        meetingId: notifications.meetingId,
        propertyId: notifications.propertyId,
        propertyName: properties.name,
        title: subjectTitle,
        dueDate: notifications.dueDate,
        data: notifications.data,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
      })
      .from(notifications)
      .innerJoin(properties, eq(properties.id, notifications.propertyId))
      .leftJoin(maintenanceTasks, eq(maintenanceTasks.id, notifications.taskId))
      .leftJoin(equipment, eq(equipment.id, notifications.equipmentId))
      .leftJoin(serviceRecords, eq(serviceRecords.id, notifications.recordId))
      .leftJoin(propertyDocuments, eq(propertyDocuments.id, notifications.documentId))
      .leftJoin(issues, eq(issues.id, notifications.issueId))
      .leftJoin(expenses, eq(expenses.id, notifications.expenseId))
      .leftJoin(insurancePolicies, eq(insurancePolicies.id, notifications.policyId))
      .leftJoin(leases, eq(leases.id, notifications.leaseId))
      .leftJoin(constructionWarranties, eq(constructionWarranties.id, notifications.warrantyId))
      .leftJoin(buildingMeetings, eq(buildingMeetings.id, notifications.meetingId))
      .where(
        and(
          visible(user.id),
          byCategory(category),
          state === 'unread' ? isNull(notifications.readAt) : state === 'read' ? isNotNull(notifications.readAt) : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit + 1)
      .offset(offset);

    // Não lidas por categoria (para o contador do menu e dos filtros), numa consulta só.
    const counts = await db
      .select({ kind: notifications.kind, n: sql<number>`count(*)`.mapWith(Number) })
      .from(notifications)
      .where(and(visible(user.id), isNull(notifications.readAt)))
      .groupBy(notifications.kind);
    const unreadByCategory = Object.fromEntries(Object.keys(NOTIFICATION_CATEGORIES).map((c) => [c, 0])) as Record<
      NotificationCategory,
      number
    >;
    for (const c of counts) unreadByCategory[NOTIFICATION_KIND_CATEGORY[c.kind as NotificationKind]] += c.n;

    const page = rows.slice(0, limit);
    return {
      unread: counts.reduce((sum, c) => sum + c.n, 0),
      unreadByCategory,
      nextOffset: rows.length > limit ? offset + limit : null,
      notifications: page.map(
        (r): AppNotification => ({
          ...r,
          kind: r.kind as NotificationKind,
          category: NOTIFICATION_KIND_CATEGORY[r.kind as NotificationKind],
          data: r.data ?? null,
          readAt: r.readAt?.toISOString() ?? null,
          createdAt: r.createdAt.toISOString(),
        }),
      ),
    };
  });

  /** Marca como lidas: as escolhidas (`ids`), as de uma categoria, ou todas. */
  app.post('/read', { schema: { body: readBody } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { ids, category } = req.body;
    await db
      .update(notifications)
      .set({ readAt: sql`now()` })
      .where(
        and(
          eq(notifications.userId, user.id),
          isNull(notifications.readAt),
          ids ? inArray(notifications.id, ids) : undefined,
          byCategory(category),
        ),
      );
    return reply.status(204).send();
  });

  /** Volta a marcar como não lida (para lembrar depois). */
  app.post('/:id/unread', { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await db
      .update(notifications)
      .set({ readAt: null })
      .where(and(eq(notifications.id, req.params.id), eq(notifications.userId, user.id)));
    return reply.status(204).send();
  });

  // Atalhos mantidos por compatibilidade.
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
