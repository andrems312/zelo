import { and, asc, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Category, CondoApproval, IsoDate, PhotoStage, Renovation, RenovationStatus } from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, expenses, propertyDocuments, providers, renovationRooms, renovations, rooms, serviceRecords } from '../../db/schema';
import { currentPeriodExpense } from '../finance/service';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

const artDoc = alias(propertyDocuments, 'art_doc');
const condoDoc = alias(propertyDocuments, 'condo_doc');

/** Reformas prontas para a API, com ambientes, o realizado (pago e a pagar) e as fotos por etapa. */
export async function loadRenovations(db: Executor, where: SQL | undefined): Promise<Renovation[]> {
  const rows = await db
    .select({
      r: renovations,
      providerName: providers.name,
      artTitle: artDoc.title,
      condoTitle: condoDoc.title,
      recordSealedAt: serviceRecords.sealedAt,
    })
    .from(renovations)
    .leftJoin(providers, eq(providers.id, renovations.providerId))
    .leftJoin(artDoc, eq(artDoc.id, renovations.artDocumentId))
    .leftJoin(condoDoc, eq(condoDoc.id, renovations.condoDocumentId))
    .leftJoin(serviceRecords, eq(serviceRecords.id, renovations.recordId))
    .where(where)
    .orderBy(
      sql`case ${renovations.status} when 'in_progress' then 0 when 'planning' then 1 when 'done' then 2 else 3 end`,
      sql`coalesce(${renovations.finishedOn}, ${renovations.startedOn}, ${renovations.plannedStartOn}) desc nulls last`,
      asc(renovations.createdAt),
    );
  if (rows.length === 0) return [];
  const ids = rows.map((x) => x.r.id);
  const recordIds = rows.map((x) => x.r.recordId).filter((id): id is string => Boolean(id));

  const [roomRows, money, photos, recordPhotos] = await Promise.all([
    db
      .select({ renovationId: renovationRooms.renovationId, id: rooms.id, name: rooms.name })
      .from(renovationRooms)
      .innerJoin(rooms, eq(rooms.id, renovationRooms.roomId))
      .where(inArray(renovationRooms.renovationId, ids))
      .orderBy(asc(rooms.name)),
    db
      .select({
        renovationId: expenses.renovationId,
        paid: sql<number>`coalesce(sum(${expenses.amountCents}) filter (where ${expenses.paidOn} is not null), 0)`.mapWith(Number),
        pending: sql<number>`coalesce(sum(${expenses.amountCents}) filter (where ${expenses.paidOn} is null), 0)`.mapWith(Number),
      })
      .from(expenses)
      // Pagamentos de um dono anterior são dinheiro de outra pessoa: não entram na conta.
      .where(and(inArray(expenses.renovationId, ids), currentPeriodExpense))
      .groupBy(expenses.renovationId),
    db
      .select({ renovationId: attachments.renovationId, stage: attachments.stage, n: sql<number>`count(*)`.mapWith(Number) })
      .from(attachments)
      .where(inArray(attachments.renovationId, ids))
      .groupBy(attachments.renovationId, attachments.stage),
    recordIds.length
      ? db
          .select({ recordId: attachments.recordId, stage: attachments.stage, n: sql<number>`count(*)`.mapWith(Number) })
          .from(attachments)
          .where(and(inArray(attachments.recordId, recordIds), isNotNull(attachments.stage)))
          .groupBy(attachments.recordId, attachments.stage)
      : Promise.resolve([]),
  ]);

  return rows.map(({ r, providerName, artTitle, condoTitle, recordSealedAt }) => {
    const m = money.find((x) => x.renovationId === r.id);
    const counts: Record<PhotoStage, number> = { before: 0, during: 0, after: 0 };
    for (const p of photos) if (p.renovationId === r.id && p.stage) counts[p.stage as PhotoStage] += p.n;
    for (const p of recordPhotos) if (p.recordId === r.recordId && p.stage) counts[p.stage as PhotoStage] += p.n;
    return {
      id: r.id,
      propertyId: r.propertyId,
      title: r.title,
      scope: r.scope,
      category: r.category as Category,
      status: r.status as RenovationStatus,
      plannedStartOn: r.plannedStartOn,
      plannedEndOn: r.plannedEndOn,
      startedOn: r.startedOn,
      finishedOn: r.finishedOn,
      budgetCents: r.budgetCents,
      paidCents: m?.paid ?? 0,
      pendingCents: m?.pending ?? 0,
      rooms: roomRows.filter((x) => x.renovationId === r.id).map(({ id, name }) => ({ id, name })),
      provider: r.providerId && providerName ? { id: r.providerId, name: providerName } : null,
      technicalName: r.technicalName,
      technicalRegistry: r.technicalRegistry,
      artNumber: r.artNumber,
      artDocument: r.artDocumentId && artTitle ? { id: r.artDocumentId, title: artTitle } : null,
      condoApproval: r.condoApproval as CondoApproval,
      condoDocument: r.condoDocumentId && condoTitle ? { id: r.condoDocumentId, title: condoTitle } : null,
      condoDecidedOn: r.condoDecidedOn,
      notes: r.notes,
      record: r.recordId ? { id: r.recordId, sealedAt: recordSealedAt?.toISOString() ?? null } : null,
      photoCounts: counts,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

/** O texto do serviço no Histórico: o escopo e quem respondeu tecnicamente pela obra. */
export function renovationRecordText(
  r: { scope: string | null; technicalName: string | null; technicalRegistry: string | null; artNumber: string | null; condoApproval: string },
  roomNames: string[],
  notes: string | null | undefined,
) {
  const lines = [
    r.scope,
    roomNames.length ? `Ambientes: ${roomNames.join(', ')}.` : null,
    r.technicalName ? `Responsável técnico: ${r.technicalName}${r.technicalRegistry ? ` (${r.technicalRegistry})` : ''}.` : null,
    r.artNumber ? `ART/RRT nº ${r.artNumber}.` : null,
    r.condoApproval === 'approved' ? 'Aprovada pelo condomínio.' : null,
    notes,
  ];
  return lines.filter(Boolean).join('\n') || null;
}

/**
 * O serviço da reforma foi excluído (no prazo de correção, antes do selo): as fotos de antes e
 * depois voltam para a reforma, que volta a ficar em obra. Nada se perde.
 */
export async function reopenRenovation(tx: Executor, renovationId: string, recordId: string) {
  await tx
    .update(attachments)
    .set({ recordId: null, renovationId })
    .where(and(eq(attachments.recordId, recordId), isNotNull(attachments.stage)));
  await tx
    .update(renovations)
    .set({ status: 'in_progress', finishedOn: null, recordId: null, updatedAt: new Date() })
    .where(eq(renovations.id, renovationId));
}

export function todayGuard(date: IsoDate | null | undefined, today: IsoDate) {
  return Boolean(date && date > today);
}
