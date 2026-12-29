import { and, eq, inArray, isNotNull, isNull, lte, gte, ne, sql } from 'drizzle-orm';
import {
  can,
  seesWholeProperty,
  TECHNICAL_RENOVATION_CATEGORIES,
  todayIn,
  addDays,
  buildInitialPlan,
  DUE_SOON_DAYS,
  passportScore,
  PROPERTY_IDENTITY_KEYS,
  taskStatus,
  templatesFor,
  type Category,
  type IsoDate,
  type MaintenanceTask,
  type MemberRole,
  type PassportInput,
  type PropertyIdentity,
  type PropertySummary,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  equipment,
  inspections,
  insurancePolicies,
  maintenanceTasks,
  properties,
  propertyDocuments,
  propertyInvites,
  propertyMembers,
  renovations,
  rooms,
  serviceRecords,
  type MaintenanceTaskRow,
  type Property,
} from '../../db/schema';
import { historyOnlySql, taskVisibleSql } from '../../lib/access';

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
    estimatedCostCents: row.estimatedCostCents,
    tenantDuty: row.tenantDuty,
    active: row.active,
    status: taskStatus(row.nextDueDate, today),
  };
}

/** Cria as tarefas do catálogo que ainda não existem no imóvel (útil ao criar e ao marcar novas características). */
export async function addCatalogTasks(
  tx: Tx | Db,
  property: Pick<Property, 'id' | 'kind' | 'features' | 'handoverDate' | 'state'>,
  today: IsoDate,
) {
  const existing = await tx
    .select({ key: maintenanceTasks.templateKey })
    .from(maintenanceTasks)
    .where(and(eq(maintenanceTasks.propertyId, property.id), isNotNull(maintenanceTasks.templateKey)));
  const have = new Set(existing.map((r) => r.key));
  const missing = templatesFor(property.kind, property.features).filter((t) => !have.has(t.key));
  if (missing.length === 0) return 0;

  const plan = buildInitialPlan(missing, today, property.handoverDate, property.state);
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
  const applicable = new Set(templatesFor(property.kind, property.features).map((t) => t.key));
  const wasApplicable = new Set(templatesFor(property.kind, previousFeatures).map((t) => t.key));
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
      historyUntil: sql<string | null>`case when ${historyOnlySql(propertyMembers)} then (
        select max(hi.accepted_at) from ${propertyInvites} hi
        where hi.property_id = ${propertyMembers.propertyId} and hi.kind = 'transfer'
          and hi.invited_by_id = ${propertyMembers.userId} and hi.accepted_at >= ${propertyMembers.createdAt}
      ) end`.mapWith((v) => (v == null ? null : new Date(v).toISOString())),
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
    // O inquilino conta só as tarefas que são dele.
    .leftJoin(
      maintenanceTasks,
      and(eq(maintenanceTasks.propertyId, properties.id), taskVisibleSql(propertyMembers.role, maintenanceTasks.tenantDuty)),
    )
    .where(
      and(
        eq(propertyMembers.userId, userId),
        isNull(properties.deletedAt),
        onlyPropertyId ? eq(propertyMembers.propertyId, onlyPropertyId) : undefined,
      ),
    )
    .groupBy(properties.id, propertyMembers.propertyId, propertyMembers.userId, propertyMembers.role, propertyMembers.createdAt)
    .orderBy(properties.createdAt);

  const content = await passportContent(
    db,
    rows.map((r) => r.property.id),
    today,
  );
  return rows.map((r) => {
    if (!seesWholeProperty(r.role)) {
      // Inquilino: o endereço e as tarefas dele; sem matrícula, passaporte (documentos) nem pessoas.
      const p = { ...r.property, registryNumber: null, registryOffice: null, municipalTaxId: null };
      return toSummary(p, r.role, { ...r, memberCount: 0 });
    }
    const summary = toSummary(r.property, r.role, { ...r, ...(content.get(r.property.id) ?? emptyContent()), today });
    if (!r.historyUntil) return summary;
    // Ex-proprietário: nada do estado atual (plano, passaporte, pessoas) do imóvel que vendeu.
    const empty = toSummary(r.property, r.role, { total: 0, overdue: 0, dueSoon: 0, nextDueDate: null, memberCount: 0 });
    return { ...empty, historyUntil: r.historyUntil };
  });
}

type PassportContent = Required<
  Pick<PassportInput, 'documents' | 'equipment' | 'records' | 'rooms' | 'insurance' | 'renovations' | 'inspections'>
>;
const EMPTY_CONTENT: Pick<PassportInput, 'documents' | 'equipment' | 'records'> = {
  documents: [],
  equipment: { active: 0, withFiles: 0 },
  records: { total: 0, withFiles: 0 },
};
function emptyContent(): PassportContent {
  return {
    documents: [],
    equipment: { active: 0, withFiles: 0 },
    records: { total: 0, withFiles: 0 },
    rooms: 0,
    insurance: { activeUntil: null, any: false },
    renovations: { technical: 0, withArt: 0 },
    inspections: { lastOn: null },
  };
}

/**
 * O que já está guardado em cada imóvel (documentos, equipamentos, serviços), em três consultas.
 * As subconsultas citam a tabela de fora pelo nome: numa consulta sem join, o Drizzle escreve só
 * "id", que dentro do `exists` seria o id do anexo.
 */
export async function passportContent(
  db: Db | Tx,
  propertyIds: string[],
  today: IsoDate,
): Promise<Map<string, PassportContent>> {
  const out = new Map<string, PassportContent>();
  if (propertyIds.length === 0) return out;
  const get = (id: string) => {
    let c = out.get(id);
    if (!c) {
      c = emptyContent();
      out.set(id, c);
    }
    return c;
  };

  const [docs, eqs, recs, roomRows, policyRows, renovationRows, inspectionRows] = await Promise.all([
    db
      .select({
        propertyId: propertyDocuments.propertyId,
        type: propertyDocuments.type,
        files: sql<number>`(select count(*) from ${attachments} a where a.document_id = property_documents.id)`.mapWith(Number),
      })
      .from(propertyDocuments)
      .where(and(inArray(propertyDocuments.propertyId, propertyIds), isNull(propertyDocuments.archivedAt))),
    db
      .select({
        propertyId: equipment.propertyId,
        active: sql<number>`count(*)`.mapWith(Number),
        withFiles: sql<number>`count(*) filter (where exists (select 1 from ${attachments} a where a.equipment_id = equipment.id))`.mapWith(
          Number,
        ),
      })
      .from(equipment)
      .where(and(inArray(equipment.propertyId, propertyIds), isNull(equipment.retiredOn)))
      .groupBy(equipment.propertyId),
    db
      .select({
        propertyId: serviceRecords.propertyId,
        total: sql<number>`count(*)`.mapWith(Number),
        withFiles: sql<number>`count(*) filter (where exists (select 1 from ${attachments} a where a.record_id = service_records.id))`.mapWith(
          Number,
        ),
      })
      .from(serviceRecords)
      .where(and(inArray(serviceRecords.propertyId, propertyIds), isNull(serviceRecords.voidedAt)))
      .groupBy(serviceRecords.propertyId),
    db
      .select({ propertyId: rooms.propertyId, count: sql<number>`count(*)`.mapWith(Number) })
      .from(rooms)
      .where(inArray(rooms.propertyId, propertyIds))
      .groupBy(rooms.propertyId),
    db
      .select({
        propertyId: insurancePolicies.propertyId,
        activeUntil: sql<string | null>`max(${insurancePolicies.endsOn}) filter (where ${lte(insurancePolicies.startsOn, today)} and ${gte(insurancePolicies.endsOn, today)})`,
      })
      .from(insurancePolicies)
      .where(inArray(insurancePolicies.propertyId, propertyIds))
      .groupBy(insurancePolicies.propertyId),
    db
      .select({
        propertyId: renovations.propertyId,
        technical: sql<number>`count(*)`.mapWith(Number),
        withArt: sql<number>`count(*) filter (where coalesce(trim(${renovations.artNumber}), '') <> '')`.mapWith(Number),
      })
      .from(renovations)
      .where(
        and(
          inArray(renovations.propertyId, propertyIds),
          inArray(renovations.status, ['in_progress', 'done']),
          inArray(renovations.category, [...TECHNICAL_RENOVATION_CATEGORIES]),
        ),
      )
      .groupBy(renovations.propertyId),
    db
      .select({ propertyId: inspections.propertyId, lastOn: sql<string>`max(${inspections.performedOn})` })
      .from(inspections)
      .where(and(inArray(inspections.propertyId, propertyIds), isNotNull(inspections.finalizedAt), ne(inspections.status, 'draft')))
      .groupBy(inspections.propertyId),
  ]);
  for (const d of docs) get(d.propertyId).documents.push({ type: d.type, files: d.files });
  for (const e of eqs) get(e.propertyId).equipment = { active: e.active, withFiles: e.withFiles };
  for (const r of recs) get(r.propertyId).records = { total: r.total, withFiles: r.withFiles };
  for (const r of roomRows) get(r.propertyId).rooms = r.count;
  for (const p of policyRows) get(p.propertyId).insurance = { activeUntil: p.activeUntil, any: true };
  for (const r of renovationRows) get(r.propertyId).renovations = { technical: r.technical, withArt: r.withArt };
  for (const i of inspectionRows) get(i.propertyId).inspections = { lastOn: i.lastOn };
  return out;
}

/** Os dados de identificação do imóvel (endereço, registro, características, origem). */
export function propertyIdentity(p: Property): PropertyIdentity {
  return Object.fromEntries(PROPERTY_IDENTITY_KEYS.map((k) => [k, p[k] ?? null])) as unknown as PropertyIdentity;
}

export function toSummary(
  p: Property,
  role: MemberRole,
  stats: { total: number; overdue: number; dueSoon: number; nextDueDate: string | null; memberCount?: number; today?: IsoDate } & Partial<PassportContent>,
): PropertySummary {
  const identity = propertyIdentity(p);
  const content = { ...EMPTY_CONTENT, ...stats };
  // Cada papel conta só o que enxerga: o profissional não vê seguros, por exemplo.
  const sees = (permission: Parameters<typeof can>[1]) => can(role, permission);
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    city: p.city,
    state: p.state,
    builtYear: p.builtYear,
    handoverDate: p.handoverDate,
    features: p.features,
    identity,
    role,
    historyUntil: null,
    memberCount: stats.memberCount ?? 1,
    createdAt: p.createdAt.toISOString(),
    stats: {
      total: stats.total,
      overdue: stats.overdue,
      dueSoon: stats.dueSoon,
      nextDueDate: stats.nextDueDate,
      records: content.records.total,
    },
    passport: passportScore({
      kind: p.kind,
      identity,
      documents: content.documents,
      equipment: content.equipment,
      records: content.records,
      today: stats.today,
      rooms: sees('rooms.view') ? stats.rooms : undefined,
      insurance: sees('insurance.view') ? stats.insurance : undefined,
      renovations: sees('renovations.view') ? stats.renovations : undefined,
      inspections: sees('inspections.view') ? stats.inspections : undefined,
      dataConfirmedOn:
        stats.today === undefined ? undefined : p.dataConfirmedAt ? todayIn('America/Sao_Paulo', p.dataConfirmedAt) : null,
    }),
    dataConfirmedAt: p.dataConfirmedAt?.toISOString() ?? null,
  };
}

export async function getPropertySummary(db: Db, userId: string, propertyId: string, today: IsoDate) {
  const [summary] = await listPropertiesForUser(db, userId, today, propertyId);
  return summary ?? null;
}
