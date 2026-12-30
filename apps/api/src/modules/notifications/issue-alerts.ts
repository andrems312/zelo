import { and, eq, gte, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import {
  addDays,
  ISSUE_SCHEDULE_NOTICE_DAYS,
  NOTIFIED_ISSUE_ACTIONS,
  todayIn,
  unitName,
  RESIDENT_NOTIFIED_ACTIONS,
  type IssueEventAction,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { buildingUnits, issues, notifications, properties, propertyMembers, users } from '../../db/schema';
import { activeMember, issueVisibleSql, roleCanSql } from '../../lib/access';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];
type NewNotification = typeof notifications.$inferInsert;

/**
 * Avisos de solicitação que dependem do estado e da data (não de um acontecimento):
 *
 * - "esperando decisão": a solicitação está aguardando aprovação de orçamento. A data do
 *   aviso é o dia em que ela entrou nessa situação; se sair e voltar, é um aviso novo.
 * - "serviço marcado": a data marcada está entre hoje e daqui a 3 dias. Remarcar gera
 *   um aviso novo, para a data nova.
 *
 * Só solicitações em andamento, para cada pessoa com acesso ao imóvel, no fuso dela.
 * A chave única da tabela impede que a mesma situação gere o aviso duas vezes, então
 * isto pode rodar quantas vezes for preciso (job diário e a cada mudança).
 */
export async function issueAlertCandidates(db: Executor, now: Date = new Date(), issueId?: string): Promise<NewNotification[]> {
  const only = issueId ? eq(issues.id, issueId) : undefined;
  // `who`: quem é avisado. Decisão de orçamento é de quem vê o dinheiro (o profissional
  // vê a solicitação, mas não os orçamentos); a visita marcada avisa também o inquilino que
  // abriu a solicitação.
  const members = (q: ReturnType<typeof and>, who: 'money' | 'all') =>
    db
      .select({
        userId: users.id,
        timezone: users.timezone,
        issueId: issues.id,
        propertyId: issues.propertyId,
        priority: issues.priority,
        scheduledOn: issues.scheduledOn,
        unitLabel: buildingUnits.label,
        unitBlock: buildingUnits.block,
        // Quando entrou em "aguardando aprovação" (ou, nas antigas, a última mudança).
        since: sql<Date>`coalesce(
          (select max(e.created_at) from issue_events e
            where e.issue_id = ${issues.id} and e.action = 'status_changed' and e.data->>'to' = 'awaiting_approval'),
          ${issues.updatedAt})`.mapWith((v) => new Date(v)),
      })
      .from(issues)
      .innerJoin(
        propertyMembers,
        and(
          eq(propertyMembers.propertyId, issues.propertyId),
          activeMember(),
          who === 'money'
            ? and(roleCanSql(propertyMembers.role, 'issues.view'), roleCanSql(propertyMembers.role, 'finance.view'))
            : issueVisibleSql(propertyMembers.role, issues.createdById, propertyMembers.userId),
        ),
      )
      .innerJoin(users, eq(users.id, propertyMembers.userId))
      .leftJoin(buildingUnits, eq(buildingUnits.id, issues.buildingUnitId))
      .where(and(isNull(issues.resolvedAt), only, q));
  // Num edifício, a unidade de quem comunicou pelo painel (a gestão já vê isso na tela).
  const unitOf = (r: { unitLabel: string | null; unitBlock: string | null }) =>
    r.unitLabel ? { unitName: unitName({ label: r.unitLabel, block: r.unitBlock }) } : {};

  const awaiting = await members(eq(issues.status, 'awaiting_approval'), 'money');
  // Janela larga em UTC; o corte exato é feito no fuso de cada pessoa.
  const utcToday = todayIn('UTC', now);
  const scheduled = await members(
    and(gte(issues.scheduledOn, addDays(utcToday, -1)), lte(issues.scheduledOn, addDays(utcToday, ISSUE_SCHEDULE_NOTICE_DAYS + 1))),
    'all',
  );

  return [
    ...awaiting.map((a) => ({
      userId: a.userId,
      propertyId: a.propertyId,
      subjectId: a.issueId,
      issueId: a.issueId,
      kind: 'issue_awaiting_approval' as const,
      dueDate: todayIn(a.timezone, a.since),
      data: { priority: a.priority, ...unitOf(a) },
    })),
    ...scheduled.flatMap((s) => {
      const today = todayIn(s.timezone, now);
      const date = s.scheduledOn!;
      if (date < today || date > addDays(today, ISSUE_SCHEDULE_NOTICE_DAYS)) return [];
      return [
        {
          userId: s.userId,
          propertyId: s.propertyId,
          subjectId: s.issueId,
          issueId: s.issueId,
          kind: 'issue_scheduled' as const,
          dueDate: date,
          data: { priority: s.priority, ...unitOf(s) },
        },
      ];
    }),
  ];
}

/**
 * Depois de qualquer mudança numa solicitação: cria os avisos que passaram a valer e dá
 * como lidos os que perderam o sentido (orçamento já decidido, visita remarcada,
 * solicitação concluída ou cancelada). Assim a central não espera o job do dia seguinte.
 */
export async function refreshIssueAlerts(db: Executor, issueId: string, now: Date = new Date()) {
  const issue = await db.query.issues.findFirst({
    where: eq(issues.id, issueId),
    columns: { status: true, resolvedAt: true, scheduledOn: true },
  });
  if (!issue) return; // Excluída: os avisos foram junto (chave estrangeira).

  const stale = issue.resolvedAt
    ? inArray(notifications.kind, ['issue_awaiting_approval', 'issue_scheduled'])
    : // Os parênteses de fora importam: sem eles, o "or" escaparia do filtro desta solicitação.
      sql`((${notifications.kind} = 'issue_awaiting_approval' and ${issue.status !== 'awaiting_approval'})
        or (${notifications.kind} = 'issue_scheduled' and ${notifications.dueDate} is distinct from ${issue.scheduledOn}::date))`;
  await db
    .update(notifications)
    .set({ readAt: sql`now()` })
    .where(and(eq(notifications.issueId, issueId), isNull(notifications.readAt), stale));

  const rows = await issueAlertCandidates(db, now, issueId);
  if (rows.length) await db.insert(notifications).values(rows).onConflictDoNothing();
}

/**
 * Um acontecimento importante numa solicitação avisa as outras pessoas do imóvel (quem
 * fez não recebe aviso do que acabou de fazer). Cada acontecimento é um aviso só.
 */
export async function notifyIssueEvent(
  db: Executor,
  e: { issueId: string; eventId: string; actorId: string | null; action: IssueEventAction; data: Record<string, unknown> | null },
) {
  if (!(NOTIFIED_ISSUE_ACTIONS as readonly string[]).includes(e.action)) return;
  // Das mudanças de situação, só "em execução" interessa a quem não fez: as outras
  // acompanham orçamentos e já têm aviso próprio (ou são a conclusão e o cancelamento).
  if (e.action === 'status_changed' && e.data?.to !== 'in_progress') return;

  const issue = await db.query.issues.findFirst({
    where: eq(issues.id, e.issueId),
    columns: { propertyId: true, priority: true, kind: true, createdById: true, buildingUnitId: true },
  });
  if (!issue) return;
  const unit = issue.buildingUnitId
    ? await db.query.buildingUnits.findFirst({
        where: eq(buildingUnits.id, issue.buildingUnitId),
        columns: { label: true, block: true, unitPropertyId: true },
      })
    : undefined;
  if (unit) await notifyResidentAuthor(db, e, { ...issue, unitPropertyId: unit.unitPropertyId });
  const actor = e.actorId
    ? await db.query.users.findFirst({ where: eq(users.id, e.actorId), columns: { name: true } })
    : undefined;
  const recipients = await db
    .select({ userId: users.id, timezone: users.timezone })
    .from(propertyMembers)
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        eq(propertyMembers.propertyId, issue.propertyId),
        activeMember(),
        // O inquilino é avisado das solicitações dele, mas não de orçamentos; o profissional
        // também não (o aviso leva o valor aprovado).
        e.action === 'quote_approved'
          ? and(roleCanSql(propertyMembers.role, 'issues.view'), roleCanSql(propertyMembers.role, 'finance.view'))
          : issueVisibleSql(propertyMembers.role, sql`${issue.createdById}::uuid`, propertyMembers.userId),
        e.actorId ? ne(propertyMembers.userId, e.actorId) : undefined,
      ),
    );
  if (!recipients.length) return;

  const d = e.data ?? {};
  const data: Record<string, unknown> = { action: e.action, actorName: actor?.name ?? null, priority: issue.priority, kind: issue.kind };
  if (unit) data.unitName = unitName(unit);
  if (e.action === 'status_changed') data.to = d.to;
  if (e.action === 'quote_approved') Object.assign(data, { amountCents: d.amountCents, providerName: d.providerName });
  if (e.action === 'note' && typeof d.text === 'string') data.text = d.text.length > 200 ? `${d.text.slice(0, 199)}…` : d.text;
  if (e.action === 'canceled') data.reason = d.reason ?? null;

  const now = new Date();
  await db
    .insert(notifications)
    .values(
      recipients.map((r) => ({
        userId: r.userId,
        propertyId: issue.propertyId,
        subjectId: e.eventId,
        issueId: e.issueId,
        kind: 'issue_update' as const,
        dueDate: todayIn(r.timezone, now),
        data,
      })),
    )
    .onConflictDoNothing();
}

/**
 * O morador que abriu a solicitação pelo painel não é membro do edifício: recebe um aviso
 * próprio, no imóvel da unidade, quando a gestão inicia, conclui, cancela ou reabre. Sem os
 * comentários internos, o motivo nem o nome de quem mexeu. Só enquanto a unidade segue ligada,
 * a pessoa segue vendo o painel e deixou ligadas as novidades do edifício.
 */
async function notifyResidentAuthor(
  db: Executor,
  e: { issueId: string; eventId: string; actorId: string | null; action: IssueEventAction; data: Record<string, unknown> | null },
  issue: { propertyId: string; createdById: string | null; unitPropertyId: string | null },
) {
  if (!(RESIDENT_NOTIFIED_ACTIONS as readonly string[]).includes(e.action)) return;
  if (!issue.createdById || !issue.unitPropertyId || issue.createdById === e.actorId) return;
  const [author] = await db
    .select({ timezone: users.timezone })
    .from(propertyMembers)
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        eq(propertyMembers.propertyId, issue.unitPropertyId),
        eq(propertyMembers.userId, issue.createdById),
        activeMember(),
        roleCanSql(propertyMembers.role, 'building.view'),
        eq(users.buildingNotices, true),
        // Quem também é da gestão já recebe o aviso do edifício.
        sql`not exists (select 1 from ${propertyMembers} g where g.property_id = ${issue.propertyId} and g.user_id = ${issue.createdById})`,
      ),
    )
    .limit(1);
  if (!author) return;
  const building = await db.query.properties.findFirst({ where: eq(properties.id, issue.propertyId), columns: { name: true } });
  await db
    .insert(notifications)
    .values({
      userId: issue.createdById,
      propertyId: issue.unitPropertyId,
      subjectId: e.eventId,
      issueId: e.issueId,
      kind: 'building_request_update',
      dueDate: todayIn(author.timezone, new Date()),
      data: {
        action: e.action,
        ...(e.action === 'status_changed' ? { to: e.data?.to } : {}),
        buildingId: issue.propertyId,
        buildingName: building?.name ?? null,
      },
    })
    .onConflictDoNothing();
}
