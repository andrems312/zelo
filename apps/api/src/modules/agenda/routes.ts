import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  addDays,
  addInterval,
  addMonths,
  taskStatus,
  todayIn,
  type AgendaItem,
  type Category,
  type IsoDate,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { maintenanceTasks, properties, propertyMembers } from '../../db/schema';
import { currentAuth, requireAuth } from '../../plugins/auth';

/** Máximo de ocorrências futuras por tarefa (evita que tarefas semanais lotem a agenda). */
const MAX_OCCURRENCES_PER_TASK = 12;

async function activeTasksForUser(db: Db, userId: string, propertyId?: string) {
  return db
    .select({
      id: maintenanceTasks.id,
      propertyId: maintenanceTasks.propertyId,
      propertyName: properties.name,
      title: maintenanceTasks.title,
      category: maintenanceTasks.category,
      intervalValue: maintenanceTasks.intervalValue,
      intervalUnit: maintenanceTasks.intervalUnit,
      nextDueDate: maintenanceTasks.nextDueDate,
    })
    .from(maintenanceTasks)
    .innerJoin(properties, eq(properties.id, maintenanceTasks.propertyId))
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, maintenanceTasks.propertyId), eq(propertyMembers.userId, userId)),
    )
    .where(and(eq(maintenanceTasks.active, true), propertyId ? eq(maintenanceTasks.propertyId, propertyId) : undefined))
    .orderBy(asc(maintenanceTasks.nextDueDate));
}

type ActiveTask = Awaited<ReturnType<typeof activeTasksForUser>>[number];

function item(t: ActiveTask, dueDate: IsoDate, today: IsoDate, projected: boolean): AgendaItem {
  return {
    taskId: t.id,
    propertyId: t.propertyId,
    propertyName: t.propertyName,
    title: t.title,
    category: t.category as Category,
    dueDate,
    status: taskStatus(dueDate, today),
    projected,
  };
}

/** Expande a recorrência: a próxima data real e as seguintes, projetadas, até `until`. */
export function expandAgenda(tasks: ActiveTask[], today: IsoDate, until: IsoDate): AgendaItem[] {
  const items: AgendaItem[] = [];
  for (const t of tasks) {
    if (t.nextDueDate > until) continue;
    items.push(item(t, t.nextDueDate, today, false));
    // Projeções partem da próxima data (ou de hoje, se estiver atrasada).
    let cursor = t.nextDueDate < today ? today : t.nextDueDate;
    for (let i = 0; i < MAX_OCCURRENCES_PER_TASK; i++) {
      cursor = addInterval(cursor, t.intervalValue, t.intervalUnit);
      if (cursor > until) break;
      items.push(item(t, cursor, today, true));
    }
  }
  return items.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title));
}

export const agendaRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('preHandler', requireAuth);

  app.get(
    '/agenda',
    {
      schema: {
        querystring: z.object({
          months: z.coerce.number().int().min(1).max(12).default(6),
          propertyId: z.uuid().optional(),
        }),
      },
    },
    async (req) => {
      const { user } = currentAuth(req);
      const today = todayIn(user.timezone);
      const tasks = await activeTasksForUser(db, user.id, req.query.propertyId);
      return { today, items: expandAgenda(tasks, today, addMonths(today, req.query.months)) };
    },
  );

  /** Resumo da tela inicial: o que está atrasado e o que vence nos próximos 30 dias. */
  app.get('/overview', async (req) => {
    const { user } = currentAuth(req);
    const today = todayIn(user.timezone);
    const horizon = addDays(today, 30);
    const tasks = await activeTasksForUser(db, user.id);
    const propertyCount = await db.$count(propertyMembers, eq(propertyMembers.userId, user.id));

    const overdue = tasks.filter((t) => t.nextDueDate < today).map((t) => item(t, t.nextDueDate, today, false));
    const upcoming = tasks
      .filter((t) => t.nextDueDate >= today && t.nextDueDate <= horizon)
      .map((t) => item(t, t.nextDueDate, today, false));

    return {
      today,
      propertyCount,
      totals: { tasks: tasks.length, overdue: overdue.length, next7: upcoming.filter((i) => i.dueDate <= addDays(today, 7)).length, next30: upcoming.length },
      overdue,
      upcoming,
    };
  });
};
