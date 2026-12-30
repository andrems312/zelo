import { and, asc, desc, eq, gte, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  addDays,
  addInterval,
  addMonths,
  DOCUMENT_SOON_DAYS,
  taskStatus,
  todayIn,
  unitName,
  WARRANTY_SOON_DAYS,
  WARRANTY_ENDING_DAYS,
  type AgendaItem,
  type WarrantyItem,
  type Category,
  type DocumentType,
  type ExpiringDocument,
  type IsoDate,
  type OpenIssueItem,
  type IssuePriority,
  type OpenIssueStatus,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  buildingUnits,
  constructionWarranties,
  equipment,
  issueQuotes,
  issues,
  maintenanceTasks,
  properties,
  propertyDocuments,
  propertyMembers,
  providers,
  serviceRecords,
} from '../../db/schema';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { activeMember, issueVisibleSql, roleCanSql, taskVisibleSql } from '../../lib/access';

/** Máximo de ocorrências futuras por tarefa (evita que tarefas semanais lotem a agenda). */
const MAX_OCCURRENCES_PER_TASK = 12;

export async function activeTasksForUser(db: Db, userId: string, propertyId?: string) {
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
      and(
        eq(propertyMembers.propertyId, maintenanceTasks.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        taskVisibleSql(propertyMembers.role, maintenanceTasks.tenantDuty),
      ),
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
  app.addHook('onRequest', requireAuth);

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
      const until = addMonths(today, req.query.months);
      const tasks = await activeTasksForUser(db, user.id, req.query.propertyId);
      // Solicitações com data marcada no período (e as que passaram da data sem ser concluídas).
      const scheduled = await openIssuesForUser(db, user.id, {
        propertyId: req.query.propertyId,
        where: and(isNotNull(issues.scheduledOn), lte(issues.scheduledOn, until)),
      });
      return { today, items: expandAgenda(tasks, today, until), issues: scheduled };
    },
  );

  /** Resumo da tela inicial: o que está atrasado e o que vence nos próximos 30 dias. */
  app.get('/overview', async (req) => {
    const { user } = currentAuth(req);
    const today = todayIn(user.timezone);
    const horizon = addDays(today, 30);
    const tasks = await activeTasksForUser(db, user.id);
    const propertyCount = await db.$count(propertyMembers, and(eq(propertyMembers.userId, user.id), activeMember()));

    const overdue = tasks.filter((t) => t.nextDueDate < today).map((t) => item(t, t.nextDueDate, today, false));
    const upcoming = tasks
      .filter((t) => t.nextDueDate >= today && t.nextDueDate <= horizon)
      .map((t) => item(t, t.nextDueDate, today, false));

    const warranties = await expiringWarranties(db, user.id, today);
    const documents = await expiringDocuments(db, user.id, today);
    const openIssues = await openIssuesForUser(db, user.id, { limit: 10 });
    const issueCount = await countOpenIssues(db, user.id);

    return {
      today,
      propertyCount,
      warranties,
      documents,
      issues: openIssues,
      totals: { issues: issueCount, tasks: tasks.length, overdue: overdue.length, next7: upcoming.filter((i) => i.dueDate <= addDays(today, 7)).length, next30: upcoming.length },
      overdue,
      upcoming,
    };
  });
};

/** Garantias (de equipamentos e de serviços) que acabam nos próximos 60 dias. */
async function expiringWarranties(db: Db, userId: string, today: IsoDate): Promise<WarrantyItem[]> {
  const until = addDays(today, WARRANTY_SOON_DAYS);
  const equip = await db
    .select({
      id: equipment.id,
      title: equipment.name,
      propertyId: properties.id,
      propertyName: properties.name,
      warrantyUntil: equipment.warrantyUntil,
    })
    .from(equipment)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, equipment.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        roleCanSql(propertyMembers.role, 'records.view'),
      ),
    )
    .innerJoin(properties, eq(properties.id, equipment.propertyId))
    .where(and(gte(equipment.warrantyUntil, today), lte(equipment.warrantyUntil, until), isNull(equipment.retiredOn)));
  const services = await db
    .select({
      id: serviceRecords.id,
      title: serviceRecords.title,
      propertyId: properties.id,
      propertyName: properties.name,
      warrantyUntil: serviceRecords.warrantyUntil,
    })
    .from(serviceRecords)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, serviceRecords.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        roleCanSql(propertyMembers.role, 'records.view'),
      ),
    )
    .innerJoin(properties, eq(properties.id, serviceRecords.propertyId))
    .where(and(gte(serviceRecords.warrantyUntil, today), lte(serviceRecords.warrantyUntil, until), isNull(serviceRecords.voidedAt)));

  // Garantias da construção: com 90 dias, tempo de vistoriar e acionar a construtora.
  const construction = await db
    .select({
      id: constructionWarranties.id,
      title: constructionWarranties.title,
      propertyId: properties.id,
      propertyName: properties.name,
      warrantyUntil: constructionWarranties.endsOn,
    })
    .from(constructionWarranties)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, constructionWarranties.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        roleCanSql(propertyMembers.role, 'documents.view'),
      ),
    )
    .innerJoin(properties, eq(properties.id, constructionWarranties.propertyId))
    .where(and(gte(constructionWarranties.endsOn, today), lte(constructionWarranties.endsOn, addDays(today, WARRANTY_ENDING_DAYS))));

  return [
    ...construction.map((w) => ({ ...w, kind: 'construction' as const })),
    ...equip.map((e) => ({ ...e, kind: 'equipment' as const, warrantyUntil: e.warrantyUntil! })),
    ...services.map((r) => ({ ...r, kind: 'service' as const, warrantyUntil: r.warrantyUntil! })),
  ].sort((a, b) => a.warrantyUntil.localeCompare(b.warrantyUntil));
}

/** Documentos não arquivados já vencidos ou que vencem nos próximos 60 dias. */
async function expiringDocuments(db: Db, userId: string, today: IsoDate): Promise<ExpiringDocument[]> {
  const rows = await db
    .select({
      id: propertyDocuments.id,
      propertyId: properties.id,
      propertyName: properties.name,
      type: propertyDocuments.type,
      title: propertyDocuments.title,
      expiresOn: propertyDocuments.expiresOn,
    })
    .from(propertyDocuments)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, propertyDocuments.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        roleCanSql(propertyMembers.role, 'documents.view'),
      ),
    )
    .innerJoin(properties, eq(properties.id, propertyDocuments.propertyId))
    .where(and(isNull(propertyDocuments.archivedAt), lte(propertyDocuments.expiresOn, addDays(today, DOCUMENT_SOON_DAYS))))
    .orderBy(asc(propertyDocuments.expiresOn))
    .limit(20);
  return rows.map((r) => ({ ...r, type: r.type as DocumentType, expiresOn: r.expiresOn! }));
}

/** Solicitações em andamento, as com data marcada mais próxima primeiro. */
export async function openIssuesForUser(
  db: Db,
  userId: string,
  opts: { propertyId?: string; where?: ReturnType<typeof and>; limit?: number } = {},
): Promise<OpenIssueItem[]> {
  const rows = await db
    .select({
      id: issues.id,
      propertyId: properties.id,
      propertyName: properties.name,
      title: issues.title,
      category: issues.category,
      status: issues.status,
      scheduledOn: issues.scheduledOn,
      priority: issues.priority,
      // O inquilino acompanha a solicitação, mas não o valor do orçamento.
      quoteCents: sql<number | null>`case when ${roleCanSql(propertyMembers.role, 'finance.view')} then ${issueQuotes.amountCents} end`.mapWith(
        (v) => (v == null ? null : Number(v)),
      ),
      providerName: providers.name,
      unitLabel: buildingUnits.label,
      unitBlock: buildingUnits.block,
    })
    .from(issues)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, issues.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        issueVisibleSql(propertyMembers.role, issues.createdById, userId),
      ),
    )
    .innerJoin(properties, eq(properties.id, issues.propertyId))
    .leftJoin(providers, eq(providers.id, issues.providerId))
    .leftJoin(issueQuotes, and(eq(issueQuotes.issueId, issues.id), eq(issueQuotes.status, 'approved')))
    .leftJoin(buildingUnits, eq(buildingUnits.id, issues.buildingUnitId))
    .where(and(isNull(issues.resolvedAt), opts.propertyId ? eq(issues.propertyId, opts.propertyId) : undefined, opts.where))
    .orderBy(
      sql`case when ${issues.priority} = 'high' then 0 else 1 end`,
      sql`${issues.scheduledOn} asc nulls last`,
      desc(issues.createdAt),
    )
    .limit(opts.limit ?? 200);
  return rows.map(({ unitLabel, unitBlock, ...r }) => ({
    ...r,
    category: r.category as Category,
    status: r.status as OpenIssueStatus,
    priority: r.priority as IssuePriority,
    unitName: unitLabel ? unitName({ label: unitLabel, block: unitBlock }) : null,
  }));
}

async function countOpenIssues(db: Db, userId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(issues)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, issues.propertyId),
        eq(propertyMembers.userId, userId),
        activeMember(),
        issueVisibleSql(propertyMembers.role, issues.createdById, userId),
      ),
    )
    .where(isNull(issues.resolvedAt));
  return row?.n ?? 0;
}
