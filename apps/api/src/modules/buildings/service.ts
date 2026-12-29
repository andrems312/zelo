import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  taskStatus,
  UNIT_CODE_ALPHABET,
  UNIT_CODE_DAYS,
  UNIT_CODE_LENGTH,
  unitName,
  type BuildingPanel,
  type BuildingUnit,
  type Category,
  type DocumentType,
  type IssueStatus,
  type IsoDate,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  buildingUnits,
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
