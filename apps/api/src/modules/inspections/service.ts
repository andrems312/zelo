import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  DEFAULT_CHECKLIST,
  GENERAL_ITEMS,
  GENERAL_ROOM_NAME,
  INSPECTION_REOPEN_HOURS,
  type InspectionDetail,
  type InspectionItem,
  type InspectionKind,
  type InspectionStatus,
  type InspectionSummary,
  type ItemCondition,
  type RiskLevel,
  type RoomKind,
  TECHNICAL_ROOM_NAME,
  TECHNICAL_SYSTEMS,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, inspectionItems, inspections, leases, rooms, users, type InspectionRow } from '../../db/schema';
import { toAttachment } from '../records/service';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

const ackUser = alias(users, 'ack_user');

/** Vistorias com as contagens de itens, problemas e fotos (para listas e cartões). */
export async function loadInspections(db: Executor, where: SQL | undefined): Promise<InspectionSummary[]> {
  const rows = await db
    .select({
      i: inspections,
      tenantName: leases.tenantName,
      ackName: ackUser.name,
      itemCount: sql<number>`(select count(*) from ${inspectionItems} ii where ii.inspection_id = ${inspections.id})`.mapWith(Number),
      filledCount: sql<number>`(select count(*) from ${inspectionItems} ii where ii.inspection_id = ${inspections.id} and ii.condition is not null)`.mapWith(
        Number,
      ),
      problemCount: sql<number>`(select count(*) from ${inspectionItems} ii where ii.inspection_id = ${inspections.id} and ii.condition in ('damaged', 'missing'))`.mapWith(
        Number,
      ),
      photoCount: sql<number>`(select count(*) from ${attachments} a join ${inspectionItems} ii on ii.id = a.inspection_item_id where ii.inspection_id = ${inspections.id})`.mapWith(
        Number,
      ),
      risks: sql<Record<string, number> | null>`(select json_object_agg(r.risk, r.n) from (select ii.risk, count(*)::int n from ${inspectionItems} ii where ii.inspection_id = ${inspections.id} and ii.risk is not null group by ii.risk) r)`,
    })
    .from(inspections)
    .leftJoin(leases, eq(leases.id, inspections.leaseId))
    .leftJoin(ackUser, eq(ackUser.id, inspections.tenantAckById))
    .where(where)
    .orderBy(desc(inspections.performedOn), desc(inspections.createdAt));
  return rows.map((r) => toSummary(r.i, r));
}

function toSummary(
  i: InspectionRow,
  r: {
    tenantName: string | null;
    ackName: string | null;
    itemCount: number;
    filledCount: number;
    problemCount: number;
    photoCount: number;
    risks: Record<string, number> | null;
  },
): InspectionSummary {
  return {
    id: i.id,
    propertyId: i.propertyId,
    leaseId: i.leaseId,
    tenantName: r.tenantName,
    kind: i.kind as InspectionKind,
    status: i.status as InspectionStatus,
    performedOn: i.performedOn,
    inspectorName: i.inspectorName,
    technicalRegistry: i.technicalRegistry,
    artNumber: i.artNumber,
    itemCount: r.itemCount,
    filledCount: r.filledCount,
    problemCount: r.problemCount,
    photoCount: r.photoCount,
    riskCounts: { critical: r.risks?.critical ?? 0, medium: r.risks?.medium ?? 0, minimal: r.risks?.minimal ?? 0 },
    fingerprint: i.fingerprint,
    finalizedAt: i.finalizedAt?.toISOString() ?? null,
    tenantAck: i.tenantAckAt ? { at: i.tenantAckAt.toISOString(), note: i.tenantAckNote, name: r.ackName } : null,
    createdAt: i.createdAt.toISOString(),
  };
}

export async function loadItems(db: Executor, inspectionId: string): Promise<InspectionItem[]> {
  const items = await db
    .select()
    .from(inspectionItems)
    .where(eq(inspectionItems.inspectionId, inspectionId))
    .orderBy(asc(inspectionItems.position), asc(inspectionItems.createdAt));
  const files = items.length
    ? await db
        .select()
        .from(attachments)
        .where(
          inArray(
            attachments.inspectionItemId,
            items.map((i) => i.id),
          ),
        )
        .orderBy(asc(attachments.createdAt))
    : [];
  return items.map((i) => ({
    id: i.id,
    roomId: i.roomId,
    roomName: i.roomName,
    label: i.label,
    condition: (i.condition as ItemCondition | null) ?? null,
    notes: i.notes,
    risk: (i.risk as RiskLevel | null) ?? null,
    issueId: i.issueId,
    position: i.position,
    attachments: files.filter((f) => f.inspectionItemId === i.id).map(toAttachment),
  }));
}

export async function loadInspectionDetail(db: Executor, id: string): Promise<InspectionDetail | null> {
  const [summary] = await loadInspections(db, eq(inspections.id, id));
  if (!summary) return null;
  const row = await db.query.inspections.findFirst({ where: eq(inspections.id, id) });
  const [items, finalizer, entry] = await Promise.all([
    loadItems(db, id),
    row!.finalizedById ? db.query.users.findFirst({ where: eq(users.id, row!.finalizedById), columns: { name: true } }) : undefined,
    // A de saída se compara com a de entrada do mesmo contrato.
    summary.kind === 'move_out' && summary.leaseId
      ? db.query.inspections.findFirst({
          where: and(eq(inspections.leaseId, summary.leaseId), eq(inspections.kind, 'move_in'), eq(inspections.status, 'done')),
          orderBy: desc(inspections.performedOn),
          columns: { id: true },
        })
      : undefined,
  ]);
  return {
    ...summary,
    notes: row!.notes,
    finalizedByName: finalizer?.name ?? null,
    reopenable: isReopenable(row!),
    items,
    compareWithId: entry?.id ?? null,
  };
}

export function isReopenable(i: Pick<InspectionRow, 'status' | 'finalizedAt' | 'tenantAckAt'>, now = new Date()) {
  return (
    i.status === 'done' &&
    !i.tenantAckAt &&
    i.finalizedAt !== null &&
    now.getTime() - i.finalizedAt.getTime() < INSPECTION_REOPEN_HOURS * 60 * 60 * 1000
  );
}

/** Itens iniciais: os de outra vistoria (a de entrada, na saída) ou a lista sugerida por ambiente. */
export async function initialItems(
  db: Executor,
  propertyId: string,
  opts: { roomIds: string[]; fromInspectionId: string | null; technical?: boolean },
): Promise<{ roomId: string | null; roomName: string; label: string }[]> {
  if (opts.fromInspectionId) {
    const from = await db
      .select({ roomId: inspectionItems.roomId, roomName: inspectionItems.roomName, label: inspectionItems.label })
      .from(inspectionItems)
      .where(eq(inspectionItems.inspectionId, opts.fromInspectionId))
      .orderBy(asc(inspectionItems.position));
    if (from.length) return from;
  }
  const list = await db
    .select({ id: rooms.id, name: rooms.name, kind: rooms.kind })
    .from(rooms)
    .where(and(eq(rooms.propertyId, propertyId), opts.roomIds.length ? inArray(rooms.id, opts.roomIds) : undefined))
    .orderBy(asc(rooms.position), asc(rooms.name));
  const items: { roomId: string | null; roomName: string; label: string }[] = [];
  for (const room of list) {
    for (const label of DEFAULT_CHECKLIST[(room.kind as RoomKind) ?? 'other'] ?? DEFAULT_CHECKLIST.other) {
      items.push({ roomId: room.id, roomName: room.name, label });
    }
  }
  // Sem ambientes cadastrados: um bloco para o imóvel todo, que a pessoa ajusta.
  if (!list.length) for (const label of DEFAULT_CHECKLIST.other) items.push({ roomId: null, roomName: 'Imóvel', label });
  // Inspeção técnica: os sistemas do imóvel no lugar das chaves e dos medidores da locação.
  if (opts.technical) for (const label of TECHNICAL_SYSTEMS) items.push({ roomId: null, roomName: TECHNICAL_ROOM_NAME, label });
  else for (const label of GENERAL_ITEMS) items.push({ roomId: null, roomName: GENERAL_ROOM_NAME, label });
  return items;
}

/**
 * Impressão digital da vistoria: SHA-256 de um texto canônico com o que foi vistoriado (itens,
 * estados, observações) e o SHA-256 de cada foto, na ordem. Qualquer mudança, mesmo trocar uma
 * foto, muda a impressão; com o PDF e as fotos em mãos, dá para conferir.
 */
export async function computeFingerprint(db: Executor, id: string): Promise<string> {
  const row = await db.query.inspections.findFirst({ where: eq(inspections.id, id) });
  const items = await loadItems(db, id);
  // A inspeção técnica (v2) inclui o risco de cada item e o registro e a ART do responsável.
  // As outras seguem no formato v1, o mesmo das vistorias já finalizadas.
  const technical = row!.kind === 'technical';
  const canonical = JSON.stringify({
    v: technical ? 2 : 1,
    inspection: id,
    property: row!.propertyId,
    lease: row!.leaseId,
    kind: row!.kind,
    performedOn: row!.performedOn,
    inspector: row!.inspectorName,
    notes: row!.notes,
    ...(technical ? { registry: row!.technicalRegistry, art: row!.artNumber } : {}),
    items: items.map((i) => ({
      room: i.roomName,
      label: i.label,
      condition: i.condition,
      notes: i.notes,
      ...(technical ? { risk: i.risk } : {}),
      photos: i.attachments.map((a) => a.sha256),
    })),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
