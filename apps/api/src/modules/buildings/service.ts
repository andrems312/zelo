import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  addDays,
  addMonths,
  can,
  documentValidity,
  ESSENTIAL_DOCUMENTS,
  getTemplate,
  HEALTH_WARRANTY_SOON_DAYS,
  taskStatus,
  todayIn,
  UNIT_CODE_ALPHABET,
  UNIT_CODE_DAYS,
  UNIT_CODE_LENGTH,
  unitName,
  type BuildingHealth,
  type BuildingMeeting,
  type BuildingPanel,
  type BuildingUnit,
  type InspectionKind,
  type IssuePriority,
  type ManifestBuilding,
  type MeetingKind,
  type MemberRole,
  type RiskLevel,
  type Category,
  type DocumentType,
  type IssueStatus,
  type IsoDate,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  buildingMeetings,
  buildingUnits,
  inspectionItems,
  inspections,
  issues,
  maintenanceTasks,
  properties,
  propertyDocuments,
  propertyMembers,
  serviceRecords,
  users,
} from '../../db/schema';
import { hashToken } from '../../lib/crypto';
import { errors } from '../../lib/errors';
import { listWarranties } from '../warranties/service';

type BuildingUnitRow = typeof buildingUnits.$inferSelect;

/** Código de ligação: 10 caracteres sem ambíguos (≈ 49 bits), de uso único e com prazo. */
export function generateUnitCode(): string {
  let code = '';
  for (let i = 0; i < UNIT_CODE_LENGTH; i++) code += UNIT_CODE_ALPHABET[randomInt(UNIT_CODE_ALPHABET.length)];
  return code;
}

export const unitCodeHash = (normalized: string) => hashToken(`unit:${normalized}`);

export const codeExpiresAt = (createdAt: Date) => new Date(createdAt.getTime() + UNIT_CODE_DAYS * 86_400_000);

export function toBuildingUnit(row: BuildingUnitRow, now = new Date()): BuildingUnit {
  const active = Boolean(row.linkCodeHash && row.linkCodeCreatedAt && codeExpiresAt(row.linkCodeCreatedAt) > now);
  return {
    id: row.id,
    label: row.label,
    block: row.block,
    floor: row.floor,
    linked: row.unitPropertyId !== null,
    linkedAt: row.linkedAt?.toISOString() ?? null,
    codeActive: active,
    codeExpiresAt: active ? codeExpiresAt(row.linkCodeCreatedAt!).toISOString() : null,
  };
}

/** O imóvel é um edifício (e existe)? Quem chama já conferiu o acesso. */
export async function requireBuildingKind(db: Db, propertyId: string) {
  const [row] = await db.select({ kind: properties.kind }).from(properties).where(eq(properties.id, propertyId));
  if (row?.kind !== 'building') throw errors.notFound('Edifício não encontrado.');
}

export async function isBuildingProperty(db: Db, propertyId: string) {
  const [row] = await db.select({ kind: properties.kind }).from(properties).where(eq(properties.id, propertyId));
  return row?.kind === 'building';
}

/** A ligação ativa da unidade: o edifício existe e não está na lixeira. */
export async function activeLink(db: Db, unitPropertyId: string) {
  const [row] = await db
    .select({ unit: buildingUnits, building: properties })
    .from(buildingUnits)
    .innerJoin(properties, eq(properties.id, buildingUnits.buildingId))
    .where(and(eq(buildingUnits.unitPropertyId, unitPropertyId), isNull(properties.deletedAt)));
  return row ?? null;
}

/**
 * O painel do edifício para quem é da unidade. Tudo aqui é escolhido de propósito: nada de
 * gastos, valores, prestadores, pessoas, outras unidades ou solicitações de outros moradores.
 */
export async function buildingPanel(
  db: Db,
  link: NonNullable<Awaited<ReturnType<typeof activeLink>>>,
  userId: string,
  today: IsoDate,
): Promise<BuildingPanel> {
  const buildingId = link.building.id;
  const [manager, taskRows, warranties, docRows, serviceRows, issueRows] = await Promise.all([
    db
      .select({ name: users.name })
      .from(propertyMembers)
      .innerJoin(users, eq(users.id, propertyMembers.userId))
      .where(and(eq(propertyMembers.propertyId, buildingId), eq(propertyMembers.role, 'owner'))),
    db
      .select({
        id: maintenanceTasks.id,
        title: maintenanceTasks.title,
        category: maintenanceTasks.category,
        nextDueDate: maintenanceTasks.nextDueDate,
        lastDoneOn: maintenanceTasks.lastDoneOn,
      })
      .from(maintenanceTasks)
      .where(and(eq(maintenanceTasks.propertyId, buildingId), eq(maintenanceTasks.active, true)))
      .orderBy(asc(maintenanceTasks.nextDueDate), asc(maintenanceTasks.title)),
    listWarranties(db, buildingId, today),
    db
      .select({
        id: propertyDocuments.id,
        type: propertyDocuments.type,
        title: propertyDocuments.title,
        issuedOn: propertyDocuments.issuedOn,
        expiresOn: propertyDocuments.expiresOn,
      })
      .from(propertyDocuments)
      .where(
        and(
          eq(propertyDocuments.propertyId, buildingId),
          eq(propertyDocuments.residentsVisible, true),
          isNull(propertyDocuments.archivedAt),
        ),
      )
      .orderBy(asc(propertyDocuments.type), asc(propertyDocuments.title)),
    db
      .select({
        id: serviceRecords.id,
        title: serviceRecords.title,
        category: serviceRecords.category,
        performedOn: serviceRecords.performedOn,
      })
      .from(serviceRecords)
      .where(and(eq(serviceRecords.propertyId, buildingId), isNull(serviceRecords.voidedAt)))
      .orderBy(desc(serviceRecords.performedOn), desc(serviceRecords.createdAt))
      .limit(10),
    db
      .select({
        id: issues.id,
        title: issues.title,
        status: issues.status,
        requestedOn: issues.requestedOn,
        resolvedAt: issues.resolvedAt,
      })
      .from(issues)
      .where(
        and(eq(issues.propertyId, buildingId), eq(issues.buildingUnitId, link.unit.id), eq(issues.createdById, userId)),
      )
      .orderBy(desc(issues.createdAt))
      .limit(20),
  ]);
  const meetingRows = await db
    .select()
    .from(buildingMeetings)
    .where(and(eq(buildingMeetings.propertyId, buildingId), eq(buildingMeetings.residentsVisible, true)))
    .orderBy(desc(buildingMeetings.heldOn), desc(buildingMeetings.createdAt))
    .limit(20);

  const files = docRows.length
    ? await db
        .select({
          id: attachments.id,
          documentId: attachments.documentId,
          filename: attachments.filename,
          mimeType: attachments.mimeType,
          sizeBytes: attachments.sizeBytes,
        })
        .from(attachments)
        .where(inArray(attachments.documentId, docRows.map((d) => d.id)))
        .orderBy(asc(attachments.createdAt))
    : [];

  const tasks = taskRows.map((t) => ({
    ...t,
    category: t.category as Category,
    status: taskStatus(t.nextDueDate, today),
  }));
  return {
    link: {
      unitId: link.unit.id,
      unitName: unitName(link.unit),
      linkedAt: link.unit.linkedAt!.toISOString(),
      buildingName: link.building.name,
    },
    building: {
      name: link.building.name,
      kind: link.building.kind,
      city: link.building.city,
      state: link.building.state,
      managerName: manager[0]?.name ?? null,
    },
    plan: { total: tasks.length, overdue: tasks.filter((t) => t.status === 'overdue').length, tasks },
    warranties: warranties.map((w) => ({
      id: w.id,
      system: w.system,
      title: w.title,
      endsOn: w.endsOn,
      status: w.status,
      maintenanceOverdue: w.maintenanceOverdue,
    })),
    documents: docRows.map((d) => ({
      ...d,
      type: d.type as DocumentType,
      files: files
        .filter((f) => f.documentId === d.id)
        .map(({ id, filename, mimeType, sizeBytes }) => ({ id, filename, mimeType, sizeBytes })),
    })),
    services: serviceRows.map((r) => ({ ...r, category: r.category as Category })),
    myIssues: issueRows.map((i) => ({
      ...i,
      status: i.status as IssueStatus,
      resolvedAt: i.resolvedAt?.toISOString() ?? null,
    })),
    // A ata só aparece ligada se também foi liberada: os arquivos vêm da lista de documentos.
    meetings: meetingRows.map((m) => ({
      id: m.id,
      kind: m.kind as MeetingKind,
      heldOn: m.heldOn,
      title: m.title,
      decisions: m.decisions,
      documentId: m.documentId && docRows.some((d) => d.id === m.documentId) ? m.documentId : null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Assembleias
// ---------------------------------------------------------------------------

export async function loadMeetings(db: Db, where: ReturnType<typeof eq>): Promise<BuildingMeeting[]> {
  const rows = await db
    .select({ m: buildingMeetings, docTitle: propertyDocuments.title, docVisible: propertyDocuments.residentsVisible })
    .from(buildingMeetings)
    .leftJoin(propertyDocuments, eq(propertyDocuments.id, buildingMeetings.documentId))
    .where(where)
    .orderBy(desc(buildingMeetings.heldOn), desc(buildingMeetings.createdAt));
  return rows.map(({ m, docTitle, docVisible }) => ({
    id: m.id,
    kind: m.kind as MeetingKind,
    heldOn: m.heldOn,
    title: m.title,
    agenda: m.agenda,
    decisions: m.decisions,
    document: m.documentId && docTitle !== null ? { id: m.documentId, title: docTitle, residentsVisible: Boolean(docVisible) } : null,
    residentsVisible: m.residentsVisible,
    createdAt: m.createdAt.toISOString(),
    updatedAt: m.updatedAt.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Saúde do edifício
// ---------------------------------------------------------------------------

/**
 * O resumo de saúde do edifício para quem é membro dele. Cada área só vem se o papel pode ver
 * aquilo no resto do Zelo (o profissional, por exemplo, não vê documentos sem permissão).
 */
export async function buildingHealth(db: Db, buildingId: string, role: MemberRole, today: IsoDate): Promise<BuildingHealth> {
  const showDocs = can(role, 'documents.view');
  const showInspections = can(role, 'inspections.view');
  const showIssues = can(role, 'issues.view');
  const yearAgo = addMonths(today, -12);
  const [units, taskRows, doneRecent, warranties] = await Promise.all([
    db
      .select({
        total: sql<number>`count(*)`.mapWith(Number),
        linked: sql<number>`count(${buildingUnits.unitPropertyId})`.mapWith(Number),
      })
      .from(buildingUnits)
      .where(eq(buildingUnits.buildingId, buildingId)),
    db
      .select({
        id: maintenanceTasks.id,
        title: maintenanceTasks.title,
        nextDueDate: maintenanceTasks.nextDueDate,
        templateKey: maintenanceTasks.templateKey,
      })
      .from(maintenanceTasks)
      .where(and(eq(maintenanceTasks.propertyId, buildingId), eq(maintenanceTasks.active, true)))
      .orderBy(asc(maintenanceTasks.nextDueDate), asc(maintenanceTasks.title)),
    db.$count(
      serviceRecords,
      and(eq(serviceRecords.propertyId, buildingId), isNull(serviceRecords.voidedAt), sql`${serviceRecords.performedOn} >= ${yearAgo}`),
    ),
    showDocs ? listWarranties(db, buildingId, today) : Promise.resolve(null),
  ]);
  const statuses = taskRows.map((t) => ({ ...t, status: taskStatus(t.nextDueDate, today) }));
  const overdue = statuses.filter((t) => t.status === 'overdue');

  let inspectionArea: BuildingHealth['inspections'] = null;
  if (showInspections) {
    const done = await db
      .select({ id: inspections.id, kind: inspections.kind, performedOn: inspections.performedOn })
      .from(inspections)
      .where(and(eq(inspections.propertyId, buildingId), sql`${inspections.finalizedAt} is not null`))
      .orderBy(desc(inspections.performedOn), desc(inspections.finalizedAt));
    const drafts = await db.$count(inspections, and(eq(inspections.propertyId, buildingId), isNull(inspections.finalizedAt)));
    const technical = done.find((i) => i.kind === 'technical');
    let lastTechnical: NonNullable<BuildingHealth['inspections']>['lastTechnical'] = null;
    if (technical) {
      const items = await db
        .select({ risk: inspectionItems.risk, issueId: inspectionItems.issueId, resolvedAt: issues.resolvedAt })
        .from(inspectionItems)
        .leftJoin(issues, eq(issues.id, inspectionItems.issueId))
        .where(and(eq(inspectionItems.inspectionId, technical.id), sql`${inspectionItems.risk} is not null`));
      const risks: Record<RiskLevel, number> = { critical: 0, medium: 0, minimal: 0 };
      let openFindings = 0;
      for (const it of items) {
        const r = it.risk as RiskLevel;
        if (!(r in risks)) continue;
        const open = it.issueId === null || it.resolvedAt === null;
        if (open) risks[r] += 1;
        if (open && r !== 'minimal') openFindings += 1;
      }
      lastTechnical = { id: technical.id, performedOn: technical.performedOn, risks, openFindings };
    }
    inspectionArea = {
      last: done[0] ? { id: done[0].id, kind: done[0].kind as InspectionKind, performedOn: done[0].performedOn } : null,
      lastTechnical,
      drafts,
    };
  }

  let issueArea: BuildingHealth['issues'] = null;
  if (showIssues) {
    const open = await db
      .select({
        id: issues.id,
        title: issues.title,
        status: issues.status,
        priority: issues.priority,
        requestedOn: issues.requestedOn,
        unitLabel: buildingUnits.label,
        unitBlock: buildingUnits.block,
        fromResident: sql<boolean>`${issues.buildingUnitId} is not null`,
      })
      .from(issues)
      .leftJoin(buildingUnits, eq(buildingUnits.id, issues.buildingUnitId))
      .where(and(eq(issues.propertyId, buildingId), isNull(issues.resolvedAt)))
      .orderBy(sql`case when ${issues.priority} = 'high' then 0 else 1 end`, asc(issues.requestedOn));
    const doneLast90Days = await db.$count(
      issues,
      and(
        eq(issues.propertyId, buildingId),
        eq(issues.status, 'done'),
        sql`${issues.resolvedAt} >= ${new Date(`${addDays(today, -90)}T00:00:00Z`).toISOString()}::timestamptz`,
      ),
    );
    issueArea = {
      open: open.length,
      highPriority: open.filter((i) => i.priority === 'high').length,
      fromResidents: open.filter((i) => i.fromResident).length,
      oldestOpenOn: open.reduce<IsoDate | null>((min, i) => (min === null || i.requestedOn < min ? i.requestedOn : min), null),
      doneLast90Days,
      openList: open.slice(0, 8).map((i) => ({
        id: i.id,
        title: i.title,
        status: i.status as IssueStatus,
        priority: i.priority as IssuePriority,
        requestedOn: i.requestedOn,
        unitName: i.unitLabel ? unitName({ label: i.unitLabel, block: i.unitBlock }) : null,
      })),
    };
  }

  let documentArea: BuildingHealth['documents'] = null;
  if (showDocs) {
    const [docs, lastMeeting] = await Promise.all([
      db
        .select({ id: propertyDocuments.id, title: propertyDocuments.title, type: propertyDocuments.type, expiresOn: propertyDocuments.expiresOn })
        .from(propertyDocuments)
        .where(and(eq(propertyDocuments.propertyId, buildingId), isNull(propertyDocuments.archivedAt)))
        .orderBy(asc(propertyDocuments.expiresOn), asc(propertyDocuments.title)),
      db
        .select({ id: buildingMeetings.id, title: buildingMeetings.title, heldOn: buildingMeetings.heldOn, kind: buildingMeetings.kind })
        .from(buildingMeetings)
        .where(eq(buildingMeetings.propertyId, buildingId))
        .orderBy(desc(buildingMeetings.heldOn))
        .limit(1),
    ]);
    const dated = docs.filter((d): d is typeof d & { expiresOn: IsoDate } => d.expiresOn !== null);
    const pick = (validity: 'expired' | 'expiring') =>
      dated
        .filter((d) => documentValidity(d.expiresOn, today) === validity)
        .map((d) => ({ id: d.id, title: d.title, type: d.type as DocumentType, expiresOn: d.expiresOn }));
    documentArea = {
      expired: pick('expired'),
      expiring: pick('expiring'),
      missingEssential: ESSENTIAL_DOCUMENTS.building
        .filter((e) => !docs.some((d) => (e.types as string[]).includes(d.type)))
        .map((e) => e.label),
      lastMeeting: lastMeeting[0] ? { ...lastMeeting[0], kind: lastMeeting[0].kind as MeetingKind } : null,
    };
  }

  const soon = addDays(today, HEALTH_WARRANTY_SOON_DAYS);
  return {
    today,
    units: units[0] ?? { total: 0, linked: 0 },
    plan: {
      total: statuses.length,
      overdue: overdue.length,
      dueSoon: statuses.filter((t) => t.status === 'due_soon').length,
      doneLast12Months: doneRecent,
      toConfirm: statuses.filter((t) => t.templateKey && getTemplate(t.templateKey)?.checkRules).length,
      overdueTasks: overdue.slice(0, 8).map(({ id, title, nextDueDate }) => ({ id, title, nextDueDate })),
    },
    warranties: warranties && {
      active: warranties.filter((w) => w.status === 'active' || w.status === 'ending').length,
      maintenanceOverdue: warranties.filter((w) => w.maintenanceOverdue).length,
      ending: warranties
        .filter((w) => w.status !== 'expired' && w.status !== 'not_started' && w.endsOn <= soon)
        .map((w) => ({ id: w.id, title: w.title, system: w.system, endsOn: w.endsOn, daysLeft: w.daysLeft })),
    },
    inspections: inspectionArea,
    issues: issueArea,
    documents: documentArea,
  };
}

// ---------------------------------------------------------------------------
// Dossiê da unidade
// ---------------------------------------------------------------------------

/**
 * O edifício no dossiê da unidade: o mesmo que o morador vê no painel, resumido, sem pessoas,
 * sem solicitações e sem valores. Os nomes (edifício e unidade) só com a identificação.
 */
export async function manifestBuilding(
  db: Db,
  unitPropertyId: string,
  issuedAt: Date,
  withNames: boolean,
): Promise<ManifestBuilding | null> {
  const link = await activeLink(db, unitPropertyId);
  if (!link) return null;
  const today = todayIn('America/Sao_Paulo', issuedAt);
  const buildingId = link.building.id;
  const [tasks, lastInspection, warranties, docs] = await Promise.all([
    db
      .select({ nextDueDate: maintenanceTasks.nextDueDate })
      .from(maintenanceTasks)
      .where(and(eq(maintenanceTasks.propertyId, buildingId), eq(maintenanceTasks.active, true))),
    db
      .select({ kind: inspections.kind, performedOn: inspections.performedOn })
      .from(inspections)
      .where(and(eq(inspections.propertyId, buildingId), sql`${inspections.finalizedAt} is not null`))
      .orderBy(desc(inspections.performedOn))
      .limit(1),
    listWarranties(db, buildingId, today),
    db
      .select({
        type: propertyDocuments.type,
        title: propertyDocuments.title,
        issuedOn: propertyDocuments.issuedOn,
        expiresOn: propertyDocuments.expiresOn,
      })
      .from(propertyDocuments)
      .where(
        and(eq(propertyDocuments.propertyId, buildingId), eq(propertyDocuments.residentsVisible, true), isNull(propertyDocuments.archivedAt)),
      )
      .orderBy(asc(propertyDocuments.type), asc(propertyDocuments.title), asc(propertyDocuments.id)),
  ]);
  return {
    name: withNames ? link.building.name : null,
    unitName: withNames ? unitName(link.unit) : null,
    linkedOn: todayIn('America/Sao_Paulo', link.unit.linkedAt!),
    plan: { total: tasks.length, overdue: tasks.filter((t) => taskStatus(t.nextDueDate, today) === 'overdue').length },
    lastInspection: lastInspection[0] ? { kind: lastInspection[0].kind as InspectionKind, performedOn: lastInspection[0].performedOn } : null,
    warranties: warranties
      .filter((w) => w.status === 'active' || w.status === 'ending')
      .map((w) => ({ system: w.system, title: w.title, endsOn: w.endsOn })),
    documents: docs.map((d) => ({ ...d, type: d.type as DocumentType })),
  };
}

/** O arquivo, se for de um documento liberado aos moradores do edifício. */
export async function residentFile(db: Db, buildingId: string, fileId: string) {
  const [row] = await db
    .select({ file: attachments })
    .from(attachments)
    .innerJoin(propertyDocuments, eq(propertyDocuments.id, attachments.documentId))
    .where(
      and(
        eq(attachments.id, fileId),
        eq(propertyDocuments.propertyId, buildingId),
        eq(propertyDocuments.residentsVisible, true),
        isNull(propertyDocuments.archivedAt),
      ),
    );
  return row?.file ?? null;
}

/** Ainda cabe no limite de unidades do edifício? */
export async function unitCount(db: Db, buildingId: string) {
  return db.$count(buildingUnits, eq(buildingUnits.buildingId, buildingId));
}

/** O código ainda está no prazo. */
export const notExpiredCode = (now = new Date()) =>
  sql`${buildingUnits.linkCodeCreatedAt} > ${new Date(now.getTime() - UNIT_CODE_DAYS * 86_400_000).toISOString()}::timestamptz`;
