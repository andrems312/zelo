import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import {
  addDays,
  buildInitialPlan,
  DUE_SOON_DAYS,
  PROPERTY_IDENTITY_KEYS,
  taskStatus,
  templatesFor,
  type Category,
  type IsoDate,
  type MaintenanceTask,
  type MemberRole,
  type PropertyIdentity,
  type PropertySummary,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { maintenanceTasks, properties, propertyMembers, type MaintenanceTaskRow, type Property } from '../../db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function toTask(row: MaintenanceTaskRow, today: IsoDate): MaintenanceTask {
  return {
    id: row.id,
    propertyId: row.propertyId,
    templateKey: row.templateKey,
    title: row.title,
    description: row.description,
    category: row.category as Category,
    responsible: row.responsible,
    intervalValue: row.intervalValue,
    intervalUnit: row.intervalUnit,
    nextDueDate: row.nextDueDate,
    lastDoneOn: row.lastDoneOn,
    active: row.active,
    status: taskStatus(row.nextDueDate, today),
  };
}

/** Cria as tarefas do catálogo que ainda não existem no imóvel (útil ao criar e ao marcar novas características). */
export async function addCatalogTasks(
  tx: Tx | Db,
  property: Pick<Property, 'id' | 'features' | 'handoverDate'>,
  today: IsoDate,
) {
  const existing = await tx
    .select({ key: maintenanceTasks.templateKey })
    .from(maintenanceTasks)
    .where(and(eq(maintenanceTasks.propertyId, property.id), isNotNull(maintenanceTasks.templateKey)));
  const have = new Set(existing.map((r) => r.key));
  const missing = templatesFor(property.features).filter((t) => !have.has(t.key));
  if (missing.length === 0) return 0;

  const plan = buildInitialPlan(missing, today, property.handoverDate);
  await tx.insert(maintenanceTasks).values(
    plan.map(({ template, nextDueDate }) => ({
      propertyId: property.id,
      templateKey: template.key,
      title: template.title,
      description: template.description,
      category: template.category,
      responsible: template.responsible,
      intervalValue: template.interval.value,
      intervalUnit: template.interval.unit,
      nextDueDate,
    })),
  );
  return plan.length;
}

/**
 * Ao mudar as características do imóvel: tarefas de características novas são criadas,
 * as de características removidas são pausadas (não apagadas: o histórico continua lá),
 * e as que voltam a valer são reativadas.
 */
/**
 * Ajusta o plano depois de mudar o que existe no imóvel: pausa as tarefas que deixaram de
 * fazer sentido e retoma as que voltaram a fazer. Só retoma as que *passaram* a valer nesta
 * mudança: uma tarefa que a pessoa pausou à mão continua pausada.
 */
export async function syncFeatureTasks(tx: Tx, property: Property, today: IsoDate, previousFeatures: readonly string[]) {
  const applicable = new Set(templatesFor(property.features).map((t) => t.key));
  const wasApplicable = new Set(templatesFor(previousFeatures).map((t) => t.key));
  const catalogTasks = await tx
    .select({ id: maintenanceTasks.id, key: maintenanceTasks.templateKey, active: maintenanceTasks.active })
    .from(maintenanceTasks)
    .where(and(eq(maintenanceTasks.propertyId, property.id), isNotNull(maintenanceTasks.templateKey)));

  const toPause = catalogTasks.filter((t) => t.active && !applicable.has(t.key!)).map((t) => t.id);
  const toResume = catalogTasks
    .filter((t) => !t.active && applicable.has(t.key!) && !wasApplicable.has(t.key!))
    .map((t) => t.id);
  if (toPause.length) {
    await tx.update(maintenanceTasks).set({ active: false }).where(inArray(maintenanceTasks.id, toPause));
  }
  if (toResume.length) {
    await tx.update(maintenanceTasks).set({ active: true }).where(inArray(maintenanceTasks.id, toResume));
  }
  await addCatalogTasks(tx, property, today);
}

/** Imóveis do usuário com os números do plano (total, atrasadas, vencendo em breve). */
export async function listPropertiesForUser(
  db: Db,
  userId: string,
  today: IsoDate,
  onlyPropertyId?: string,
): Promise<PropertySummary[]> {
  const soon = addDays(today, DUE_SOON_DAYS);
  const rows = await db
    .select({
      property: properties,
      role: propertyMembers.role,
      total: sql<number>`count(${maintenanceTasks.id}) filter (where ${maintenanceTasks.active})`.mapWith(Number),
      overdue: sql<number>`count(${maintenanceTasks.id}) filter (where ${maintenanceTasks.active} and ${maintenanceTasks.nextDueDate} < ${today})`.mapWith(
        Number,
      ),
      dueSoon: sql<number>`count(${maintenanceTasks.id}) filter (where ${maintenanceTasks.active} and ${maintenanceTasks.nextDueDate} >= ${today} and ${maintenanceTasks.nextDueDate} <= ${soon})`.mapWith(
        Number,
      ),
      memberCount: sql<number>`(select count(*) from ${propertyMembers} pm where pm.property_id = ${properties.id})`.mapWith(
        Number,
      ),
      nextDueDate: sql<string | null>`min(${maintenanceTasks.nextDueDate}) filter (where ${maintenanceTasks.active} and ${maintenanceTasks.nextDueDate} >= ${today})`,
    })
    .from(propertyMembers)
    .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
    .leftJoin(maintenanceTasks, eq(maintenanceTasks.propertyId, properties.id))
    .where(
      and(
        eq(propertyMembers.userId, userId),
        onlyPropertyId ? eq(propertyMembers.propertyId, onlyPropertyId) : undefined,
      ),
    )
    .groupBy(properties.id, propertyMembers.role)
    .orderBy(properties.createdAt);

  return rows.map((r) => toSummary(r.property, r.role, r));
}

/** Os dados de identificação do imóvel (endereço, registro, características, origem). */
export function propertyIdentity(p: Property): PropertyIdentity {
  return Object.fromEntries(PROPERTY_IDENTITY_KEYS.map((k) => [k, p[k] ?? null])) as unknown as PropertyIdentity;
}

export function toSummary(
  p: Property,
  role: MemberRole,
  stats: { total: number; overdue: number; dueSoon: number; nextDueDate: string | null; memberCount?: number },
): PropertySummary {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    city: p.city,
    state: p.state,
    builtYear: p.builtYear,
    handoverDate: p.handoverDate,
    features: p.features,
    identity: propertyIdentity(p),
    role,
    memberCount: stats.memberCount ?? 1,
    createdAt: p.createdAt.toISOString(),
    stats: { total: stats.total, overdue: stats.overdue, dueSoon: stats.dueSoon, nextDueDate: stats.nextDueDate },
  };
}

export async function getPropertySummary(db: Db, userId: string, propertyId: string, today: IsoDate) {
  const [summary] = await listPropertiesForUser(db, userId, today, propertyId);
  return summary ?? null;
}
