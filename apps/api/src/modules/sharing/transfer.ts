import { and, asc, desc, eq, gt, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import {
  addDays,
  documentValidity,
  ESSENTIAL_DOCUMENTS,
  type IssueStatus,
  type MemberRole,
  type TransferAttempt,
  type TransferPreparation,
  type TransferStatus,
  warrantySummary,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  dossiers,
  equipment,
  issues,
  maintenanceTasks,
  leases,
  properties,
  propertyDocuments,
  propertyInvites,
  propertyMembers,
  serviceRecords,
  users,
  type PropertyInviteRow,
} from '../../db/schema';
import { fromPreviousOwnerSql } from '../../lib/access';

/** Garantia que acaba nos próximos 90 dias merece atenção de quem recebe. */
const WARRANTY_SOON_DAYS = 90;
/** Compromissos do plano mostrados na preparação: o que vence nos próximos 60 dias. */
const PLAN_UPCOMING_DAYS = 60;

export function transferStatus(row: PropertyInviteRow, now = new Date()): TransferStatus {
  if (row.acceptedAt) return 'accepted';
  if (row.declinedAt) return 'declined';
  if (row.revokedAt) return 'canceled';
  if (row.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'pending';
}

/**
 * Tudo o que o proprietário precisa ver antes de entregar o imóvel, em consultas agregadas
 * (nada aqui lista o histórico inteiro: os números bastam para a checklist).
 */
export async function transferPreparation(db: Db, propertyId: string, today: string): Promise<TransferPreparation> {
  const activeLease = await db.query.leases.findFirst({
    where: and(eq(leases.propertyId, propertyId), eq(leases.status, 'active')),
    columns: { tenantName: true, endsOn: true },
  });
  const [property, recordStats, docs, docFiles, equipmentRows, recordWarranties, openIssues, tasks, latest, others] =
    await Promise.all([
      db.query.properties.findFirst({ where: eq(properties.id, propertyId), columns: { kind: true } }),
      db
        .select({
          sealed: sql<number>`count(*) filter (where ${serviceRecords.sealSeq} is not null)::int`,
          unsealed: sql<number>`count(*) filter (where ${serviceRecords.sealSeq} is null)::int`,
          first: sql<string | null>`min(${serviceRecords.performedOn})::text`,
          last: sql<string | null>`max(${serviceRecords.performedOn})::text`,
        })
        .from(serviceRecords)
        .where(and(eq(serviceRecords.propertyId, propertyId), isNull(serviceRecords.voidedAt))),
      db
        .select({ id: propertyDocuments.id, type: propertyDocuments.type, title: propertyDocuments.title, expiresOn: propertyDocuments.expiresOn })
        .from(propertyDocuments)
        .where(and(eq(propertyDocuments.propertyId, propertyId), isNull(propertyDocuments.archivedAt)))
        .orderBy(asc(propertyDocuments.expiresOn)),
      db
        .selectDistinct({ documentId: attachments.documentId })
        .from(attachments)
        .where(and(eq(attachments.propertyId, propertyId), isNotNull(attachments.documentId))),
      db
        .select({
          id: equipment.id,
          warrantyUntil: equipment.warrantyUntil,
          files: sql<number>`(select count(*) from ${attachments} where ${attachments.equipmentId} = ${equipment.id})::int`,
        })
        .from(equipment)
        .where(and(eq(equipment.propertyId, propertyId), isNull(equipment.retiredOn))),
      db
        .select({ warrantyUntil: serviceRecords.warrantyUntil, sealSeq: serviceRecords.sealSeq })
        .from(serviceRecords)
        .where(
          and(
            eq(serviceRecords.propertyId, propertyId),
            isNull(serviceRecords.voidedAt),
            sql`${serviceRecords.warrantyUntil} >= ${today}`,
          ),
        ),
      db
        .select({ id: issues.id, title: issues.title, status: issues.status, scheduledOn: issues.scheduledOn })
        .from(issues)
        .where(and(eq(issues.propertyId, propertyId), isNull(issues.resolvedAt)))
        .orderBy(asc(issues.requestedOn), asc(issues.id)),
      db
        .select({ title: maintenanceTasks.title, nextDueDate: maintenanceTasks.nextDueDate })
        .from(maintenanceTasks)
        .where(and(eq(maintenanceTasks.propertyId, propertyId), eq(maintenanceTasks.active, true)))
        .orderBy(asc(maintenanceTasks.nextDueDate)),
      db
        .select()
        .from(dossiers)
        .where(
          and(
            eq(dossiers.propertyId, propertyId),
            isNull(dossiers.revokedAt),
            sql`${dossiers.expiresAt} > now()`,
            // Só os emitidos na posse de quem vende.
            sql`not ${fromPreviousOwnerSql(dossiers.propertyId, dossiers.createdAt)}`,
          ),
        )
        .orderBy(desc(dossiers.createdAt))
        .limit(1),
      db
        .select({ name: users.name, role: propertyMembers.role })
        .from(propertyMembers)
        .innerJoin(users, eq(users.id, propertyMembers.userId))
        .where(and(eq(propertyMembers.propertyId, propertyId), ne(propertyMembers.role, 'owner')))
        .orderBy(asc(users.name)),
    ]);

  const withFile = new Set(docFiles.map((f) => f.documentId));
  const essentials = ESSENTIAL_DOCUMENTS[property!.kind];
  const stats = recordStats[0]!;
  const sealedNow = stats.sealed;
  // O mesmo critério do dossiê (countsAsWarranty), separando as de serviços que o aceite vai selar.
  const warranties = warrantySummary(
    [
      ...equipmentRows.map((e) => ({ until: e.warrantyUntil, inactive: false, sealed: true })),
      ...recordWarranties.map((r) => ({ until: r.warrantyUntil, inactive: false, sealed: r.sealSeq !== null })),
    ],
    today,
    WARRANTY_SOON_DAYS,
  );
  const head = latest[0];
  // Selados contam a partir de 1; o dossiê está em dia se já inclui o último selo de hoje.
  const sealedSeq = head
    ? await db.$count(serviceRecords, and(eq(serviceRecords.propertyId, propertyId), isNotNull(serviceRecords.sealSeq)))
    : 0;

  return {
    records: { sealed: sealedNow, unsealed: stats.unsealed, first: stats.first, last: stats.last },
    documents: {
      total: docs.length,
      withoutFile: docs.filter((d) => !withFile.has(d.id)).length,
      missingEssentials: essentials
        .filter((e) => !docs.some((d) => (e.types as string[]).includes(d.type)))
        .map((e) => e.label),
      expired: docs
        .filter((d) => documentValidity(d.expiresOn, today) === 'expired')
        .map((d) => ({ title: d.title, expiresOn: d.expiresOn! })),
      expiring: docs
        .filter((d) => documentValidity(d.expiresOn, today) === 'expiring')
        .map((d) => ({ title: d.title, expiresOn: d.expiresOn! })),
    },
    equipment: { active: equipmentRows.length, withFiles: equipmentRows.filter((e) => e.files > 0).length },
    warranties,
    openRequests: openIssues.map((i) => ({ ...i, status: i.status as IssueStatus })),
    plan: {
      active: tasks.length,
      overdue: tasks.filter((t) => t.nextDueDate < today).length,
      upcoming: tasks.filter((t) => t.nextDueDate >= today && t.nextDueDate <= addDays(today, PLAN_UPCOMING_DAYS)).slice(0, 8),
    },
    latestDossier: head
      ? { id: head.id, code: head.code, createdAt: head.createdAt.toISOString(), upToDate: head.recordsCount >= sealedSeq }
      : null,
    members: others.map((m) => ({ name: m.name, role: m.role as MemberRole })),
    lease: activeLease
      ? { tenantName: activeLease.tenantName, tenantHasAccess: others.some((m) => m.role === 'tenant'), endsOn: activeLease.endsOn }
      : null,
  };
}

/** As últimas tentativas de transferência do imóvel, com a situação de cada uma. */
/** Tentativas da posse atual: só as criadas depois de `since` (o último aceite), quando houver. */
export async function transferAttempts(db: Db, propertyId: string, since: Date | null): Promise<TransferAttempt[]> {
  const rows = await db
    .select({ invite: propertyInvites, invitedByName: users.name, dossierCode: dossiers.code })
    .from(propertyInvites)
    .leftJoin(users, eq(users.id, propertyInvites.invitedById))
    .leftJoin(dossiers, eq(dossiers.id, propertyInvites.dossierId))
    .where(
      and(
        eq(propertyInvites.propertyId, propertyId),
        eq(propertyInvites.kind, 'transfer'),
        since ? gt(propertyInvites.createdAt, since) : undefined,
      ),
    )
    .orderBy(desc(propertyInvites.createdAt), desc(propertyInvites.id))
    .limit(10);
  const now = new Date();
  return rows.map(({ invite: r, invitedByName, dossierCode }) => {
    const status = transferStatus(r, now);
    return {
      id: r.id,
      email: r.email,
      status,
      keepAccess: r.keepAccess,
      createdAt: r.createdAt.toISOString(),
      expiresAt: r.expiresAt.toISOString(),
      closedAt: (r.acceptedAt ?? r.declinedAt ?? r.revokedAt)?.toISOString() ?? null,
      invitedByName,
      dossier: r.dossierId && dossierCode ? { id: r.dossierId, code: dossierCode } : null,
      handover: r.handover ?? null,
    };
  });
}

/** Contagens para o resumo da entrega (prévia do convite e registro do aceite). */
export async function handoverCounts(db: Db, propertyId: string) {
  const [documents, equipmentCount, openRequests, members] = await Promise.all([
    db.$count(propertyDocuments, and(eq(propertyDocuments.propertyId, propertyId), isNull(propertyDocuments.archivedAt))),
    db.$count(equipment, and(eq(equipment.propertyId, propertyId), isNull(equipment.retiredOn))),
    db.$count(issues, and(eq(issues.propertyId, propertyId), isNull(issues.resolvedAt))),
    db.$count(propertyMembers, and(eq(propertyMembers.propertyId, propertyId), ne(propertyMembers.role, 'owner'))),
  ]);
  return { documents, equipment: equipmentCount, openRequests, otherMembers: members };
}

/** Dossiê que pode ir junto com a entrega: do mesmo imóvel, emitido na posse de quem vende, não revogado e dentro do prazo. */
export async function usableDossier(db: Db, propertyId: string, dossierId: string, acceptingInviteId?: string) {
  // No aceite, a própria transferência já consta como aceita: a posse de quem vende começou antes dela.
  const sellerSince = sql`(select max(st.accepted_at) from ${propertyInvites} st
    where st.property_id = ${propertyId} and st.kind = 'transfer'
      ${acceptingInviteId ? sql`and st.id <> ${acceptingInviteId}` : sql``})`;
  const [row] = await db
    .select({ id: dossiers.id, code: dossiers.code })
    .from(dossiers)
    .where(
      and(
        eq(dossiers.id, dossierId),
        eq(dossiers.propertyId, propertyId),
        isNull(dossiers.revokedAt),
        sql`${dossiers.expiresAt} > now()`,
        sql`not coalesce(${dossiers.createdAt} < ${sellerSince}, false)`,
      ),
    );
  return row ?? null;
}

