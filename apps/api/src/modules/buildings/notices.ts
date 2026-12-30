import { and, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { todayIn } from '@zelo/shared';
import type { Db } from '../../db/client';
import { buildingUnits, notifications, properties, propertyMembers, users } from '../../db/schema';
import { activeMember, activeMemberAs, roleCanSql } from '../../lib/access';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export const BUILDING_NOTICE_KINDS = ['building_document_shared', 'building_meeting_shared', 'building_request_update'] as const;

/**
 * Aviso aos moradores quando a gestão libera um documento ou uma assembleia.
 *
 * - Quem recebe: as pessoas das unidades ligadas que veem o painel (`building.view`: dono,
 *   gestão e leitor da unidade, e o inquilino), com os avisos do edifício ligados. Quem
 *   liberou não é avisado, mesmo que também more no prédio.
 * - Duplicidade: um aviso por pessoa e por item, para sempre. Esconder e liberar de novo não
 *   avisa outra vez (a chave única da tabela tem a data; a checagem abaixo não).
 * - O aviso fica no imóvel da unidade: é por ele que a central confere o acesso.
 */
export async function notifyResidents(
  db: Executor,
  n: { buildingId: string; actorId: string; documentId?: string; meetingId?: string; heldOn?: string },
) {
  const kind = n.meetingId ? ('building_meeting_shared' as const) : ('building_document_shared' as const);
  const subjectId = (n.meetingId ?? n.documentId)!;
  const building = await db.query.properties.findFirst({ where: eq(properties.id, n.buildingId), columns: { name: true, deletedAt: true } });
  if (!building || building.deletedAt) return;
  const recipients = await db
    .selectDistinctOn([propertyMembers.userId, buildingUnits.unitPropertyId], {
      userId: propertyMembers.userId,
      timezone: users.timezone,
      unitPropertyId: buildingUnits.unitPropertyId,
    })
    .from(buildingUnits)
    .innerJoin(propertyMembers, eq(propertyMembers.propertyId, buildingUnits.unitPropertyId))
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        eq(buildingUnits.buildingId, n.buildingId),
        isNotNull(buildingUnits.unitPropertyId),
        activeMember(),
        roleCanSql(propertyMembers.role, 'building.view'),
        eq(users.buildingNotices, true),
        ne(propertyMembers.userId, n.actorId),
        sql`not exists (select 1 from ${notifications} x where x.user_id = ${propertyMembers.userId}
          and x.subject_id = ${subjectId}::uuid and x.kind = ${kind})`,
      ),
    );
  if (!recipients.length) return;
  const now = new Date();
  await db
    .insert(notifications)
    .values(
      recipients.map((r) => ({
        userId: r.userId,
        propertyId: r.unitPropertyId!,
        subjectId,
        documentId: n.documentId ?? null,
        meetingId: n.meetingId ?? null,
        kind,
        dueDate: todayIn(r.timezone, now),
        data: { buildingId: n.buildingId, buildingName: building.name, ...(n.heldOn ? { heldOn: n.heldOn } : {}) },
      })),
    )
    .onConflictDoNothing();
}

/** O item deixou de ser liberado (ou foi arquivado): os avisos não lidos saem da frente. */
export async function retractResidentNotices(db: Executor, by: { documentId?: string; meetingId?: string }) {
  const target = by.meetingId ? eq(notifications.meetingId, by.meetingId) : eq(notifications.documentId, by.documentId!);
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(target, inArray(notifications.kind, [...BUILDING_NOTICE_KINDS]), isNull(notifications.readAt)));
}

/**
 * Filtro de leitura dos avisos do edifício, na central e no e-mail: só enquanto a unidade
 * segue ligada àquele edifício, a pessoa segue vendo o painel e o item segue liberado.
 * Os outros tipos de aviso passam direto.
 */
export function buildingNoticeVisibleSql(): SQL {
  return sql`(${notifications.kind} not in ('building_document_shared', 'building_meeting_shared', 'building_request_update') or (
    exists (select 1 from building_units bu join properties b on b.id = bu.building_id and b.deleted_at is null
      where bu.unit_property_id = ${notifications.propertyId} and bu.building_id = (${notifications.data}->>'buildingId')::uuid)
    and exists (select 1 from property_members bm where bm.property_id = ${notifications.propertyId}
      and bm.user_id = ${notifications.userId} and ${activeMemberAs('bm')} and ${roleCanSql(sql.raw('bm.role'), 'building.view')})
    and (${notifications.documentId} is null or exists (select 1 from property_documents d
      where d.id = ${notifications.documentId} and d.residents_visible and d.archived_at is null))
    and (${notifications.meetingId} is null or exists (select 1 from building_meetings mt
      where mt.id = ${notifications.meetingId} and mt.residents_visible))
  ))`;
}
