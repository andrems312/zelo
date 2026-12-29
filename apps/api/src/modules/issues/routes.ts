import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  can,
  cancelIssueInput,
  isActiveIssue,
  issueInput,
  issueNoteInput,
  issueQuoteInput,
  ISSUE_UNDO_HOURS,
  MAX_EVENTS_PER_ISSUE,
  MAX_ISSUES_PER_PROPERTY,
  MAX_QUOTES_PER_ISSUE,
  resolveIssueInput,
  todayIn,
  unitName,
  updateIssueInput,
  type ActiveIssueStatus,
  type Category,
  type Issue,
  type IssueDetail,
  type IssueEventAction,
  type IssueKind,
  type IncidentCause,
  type IssuePriority,
  type IssueStatus,
  type QuoteStatus,
  type RecordKind,
  type Permission,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  buildingUnits,
  equipment,
  issueEvents,
  insuranceClaims,
  issueQuotes,
  issues,
  properties,
  propertyMembers,
  providers,
  rooms,
  serviceRecords,
  users,
  type IssueRow,
} from '../../db/schema';
import { activeMemberAs, issueVisibleSql, periodName, requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { assertWarrantyAfter, resolveEquipment, resolveProvider, toAttachment } from '../records/service';
import { resolveRoom, roomForNewItem } from '../rooms/service';
import { notifyIssueEvent, refreshIssueAlerts } from '../notifications/issue-alerts';
import { loadClaims } from '../insurance/service';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';

const idParams = z.object({ id: z.uuid() });
const quoteParams = z.object({ id: z.uuid(), quoteId: z.uuid() });
/** active = em andamento; closed = concluídas e canceladas. */
const listQuery = z.object({
  status: z.enum(['active', 'open', 'done', 'canceled', 'closed', 'resolved', 'all']).default('all'),
  propertyId: z.uuid().optional(),
  kind: z.enum(['request', 'incident']).optional(),
});

/** Ocorrência não pode ter acontecido no futuro (5 minutos de folga para relógios diferentes). */
function assertOccurredAt(occurredAt: string | null | undefined) {
  if (occurredAt && new Date(occurredAt).getTime() > Date.now() + 5 * 60 * 1000) {
    throw new AppError('VALIDATION_ERROR', 'A ocorrência não pode estar no futuro.', { occurredAt: 'Use agora ou um momento passado.' });
  }
}

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** Registra um acontecimento na linha do tempo da solicitação. */
export async function logIssueEvent(
  db: Executor,
  issueId: string,
  userId: string | null,
  action: IssueEventAction,
  data: Record<string, unknown> | null = null,
) {
  // clock_timestamp(), e não now(): vários acontecimentos na mesma transação ficam na ordem certa.
  const [event] = await db
    .insert(issueEvents)
    .values({ issueId, userId, action, data, createdAt: sql`clock_timestamp()` })
    .returning({ id: issueEvents.id });
  // Os importantes viram aviso para as outras pessoas do imóvel, na mesma transação.
  await notifyIssueEvent(db, { issueId, eventId: event!.id, actorId: userId, action, data });
}

/**
 * O registro de uma solicitação foi excluído (ainda sem selo) ou anulado: a solicitação
 * continua concluída (o serviço aconteceu) e só perde o vínculo; dá para registrar de novo.
 */
export async function unlinkIssueRecord(tx: Executor, recordId: string, userId: string) {
  const unlinked = await tx
    .update(issues)
    .set({ recordId: null })
    .where(eq(issues.recordId, recordId))
    .returning({ id: issues.id });
  for (const i of unlinked) await logIssueEvent(tx, i.id, userId, 'record_unlinked');
}

const creator = alias(users, 'creator');
const approvedQuote = alias(issueQuotes, 'approved_quote');
const approvedProvider = alias(providers, 'approved_provider');

/** Filtro de situação da lista. */
function statusFilter(status: z.infer<typeof listQuery>['status']): SQL | undefined {
  switch (status) {
    case 'active':
    case 'open':
      return sql`${issues.resolvedAt} is null`;
    case 'closed':
    case 'resolved':
      return sql`${issues.resolvedAt} is not null`;
    case 'done':
    case 'canceled':
      return eq(issues.status, status);
    default:
      return undefined;
  }
}

/**
 * Solicitações com o resumo dos orçamentos. As em andamento primeiro (urgentes no topo,
 * depois pela data marcada), em seguida as encerradas, da mais recente para a mais antiga.
 */
export async function loadIssues(db: Executor, where: SQL | undefined): Promise<Issue[]> {
  const rows = await db
    .select({
      i: issues,
      propertyName: properties.name,
      providerName: providers.name,
      equipmentName: equipment.name,
      roomName: rooms.name,
      createdByName: periodName(creator.name, issues.propertyId, issues.createdAt, issues.createdById, null),
      unitLabel: buildingUnits.label,
      unitBlock: buildingUnits.block,
      recordPerformedOn: serviceRecords.performedOn,
      recordKind: serviceRecords.kind,
      approvedId: approvedQuote.id,
      approvedCents: approvedQuote.amountCents,
      approvedProviderName: sql<string | null>`coalesce(${approvedQuote.providerName}, ${approvedProvider.name})`,
      quoteCount: sql<number>`(select count(*) from ${issueQuotes} q where q.issue_id = ${issues.id})`.mapWith(Number),
      pendingCount:
        sql<number>`(select count(*) from ${issueQuotes} q where q.issue_id = ${issues.id} and q.status = 'pending')`.mapWith(
          Number,
        ),
      lowestCents: sql<
        number | null
      >`(select min(q.amount_cents) from ${issueQuotes} q where q.issue_id = ${issues.id} and q.status <> 'rejected')`.mapWith(
        (v) => (v === null ? null : Number(v)),
      ),
    })
    .from(issues)
    .innerJoin(properties, eq(properties.id, issues.propertyId))
    .leftJoin(providers, eq(providers.id, issues.providerId))
    .leftJoin(equipment, eq(equipment.id, issues.equipmentId))
    .leftJoin(rooms, eq(rooms.id, issues.roomId))
    .leftJoin(creator, eq(creator.id, issues.createdById))
    .leftJoin(buildingUnits, eq(buildingUnits.id, issues.buildingUnitId))
    .leftJoin(serviceRecords, eq(serviceRecords.id, issues.recordId))
    .leftJoin(approvedQuote, and(eq(approvedQuote.issueId, issues.id), eq(approvedQuote.status, 'approved')))
    .leftJoin(approvedProvider, eq(approvedProvider.id, approvedQuote.providerId))
    .where(where)
    .orderBy(
      sql`${issues.resolvedAt} is not null`,
      sql`case when ${issues.resolvedAt} is null and ${issues.priority} = 'high' then 0 else 1 end`,
      sql`case when ${issues.resolvedAt} is null then ${issues.scheduledOn} end asc nulls last`,
      desc(issues.resolvedAt),
      desc(issues.createdAt),
    );
  return rows.map((r) => toIssue(r.i, r));
}

function toIssue(
  i: IssueRow,
  x: {
    propertyName: string;
    providerName: string | null;
    equipmentName: string | null;
    roomName: string | null;
    createdByName: string | null;
    unitLabel: string | null;
    unitBlock: string | null;
    recordPerformedOn: string | null;
    recordKind: string | null;
    approvedId: string | null;
    approvedCents: number | null;
    approvedProviderName: string | null;
    quoteCount: number;
    pendingCount: number;
    lowestCents: number | null;
  },
): Issue {
  return {
    id: i.id,
    propertyId: i.propertyId,
    propertyName: x.propertyName,
    kind: i.kind as IssueKind,
    occurredAt: i.occurredAt?.toISOString() ?? null,
    incidentCause: (i.incidentCause as IncidentCause | null) ?? null,
    damages: i.damages,
    title: i.title,
    description: i.description,
    category: i.category as Category,
    status: i.status as IssueStatus,
    priority: i.priority as IssuePriority,
    requestedOn: i.requestedOn,
    provider: i.providerId && x.providerName ? { id: i.providerId, name: x.providerName } : null,
    equipment: i.equipmentId && x.equipmentName ? { id: i.equipmentId, name: x.equipmentName } : null,
    room: i.roomId && x.roomName ? { id: i.roomId, name: x.roomName } : null,
    scheduledOn: i.scheduledOn,
    createdAt: i.createdAt.toISOString(),
    createdByName: x.createdByName,
    unitName: x.unitLabel ? unitName({ label: x.unitLabel, block: x.unitBlock }) : null,
    closedAt: i.resolvedAt?.toISOString() ?? null,
    quotes: {
      count: x.quoteCount,
      pending: x.pendingCount,
      lowestCents: x.lowestCents,
      approved:
        x.approvedId && x.approvedCents !== null
          ? { id: x.approvedId, amountCents: x.approvedCents, providerName: x.approvedProviderName }
          : null,
    },
    record:
      i.recordId && x.recordPerformedOn && x.recordKind
        ? { id: i.recordId, performedOn: x.recordPerformedOn, kind: x.recordKind as RecordKind }
        : null,
  };
}

/** Solicitação encerrada (concluída ou cancelada) não muda mais, a não ser pelos botões próprios. */
/** Excluir só vale para o que foi aberto por engano, nas primeiras horas. Depois, cancelar. */
function assertDeletable(issue: { createdAt: Date }) {
  if (Date.now() - issue.createdAt.getTime() >= ISSUE_UNDO_HOURS * 60 * 60 * 1000) {
    throw new AppError(
      'CONFLICT',
      `Esta solicitação já faz parte da memória do imóvel e só podia ser excluída nas primeiras ${ISSUE_UNDO_HOURS} horas. Cancele se ela não vai mais ser feita: a linha do tempo, os orçamentos e os arquivos continuam guardados.`,
    );
  }
}

function assertActive(issue: { status: string; resolvedAt: Date | null }) {
  if (issue.resolvedAt || !isActiveIssue(issue.status as IssueStatus)) {
    throw new AppError(
      'CONFLICT',
      issue.status === 'canceled'
        ? 'Esta solicitação foi cancelada. Reabra para continuar.'
        : 'Esta solicitação já foi concluída.',
    );
  }
}

/**
 * Situação depois de mudar um orçamento. Só mexe nas situações que dependem de orçamento:
 * se o serviço já está em execução, continua.
 */
async function quoteDrivenStatus(tx: Executor, issueId: string, current: IssueStatus): Promise<ActiveIssueStatus | null> {
  if (!['open', 'awaiting_quote', 'awaiting_approval', 'approved'].includes(current)) return null;
  const quotes = await tx.select({ status: issueQuotes.status }).from(issueQuotes).where(eq(issueQuotes.issueId, issueId));
  if (quotes.some((q) => q.status === 'approved')) return 'approved';
  if (quotes.some((q) => q.status === 'pending')) return 'awaiting_approval';
  return current === 'open' ? 'open' : 'awaiting_quote';
}

async function setStatus(tx: Executor, issue: { id: string; status: string }, to: IssueStatus, userId: string) {
  if (issue.status === to) return;
  await tx.update(issues).set({ status: to }).where(eq(issues.id, issue.id));
  await logIssueEvent(tx, issue.id, userId, 'status_changed', { from: issue.status, to });
}

/** Trava a solicitação para mudar orçamentos e situação sem corrida. */
async function lockIssue(tx: Executor, id: string) {
  const [row] = await tx.select().from(issues).where(eq(issues.id, id)).for('update');
  if (!row) throw errors.notFound('Solicitação não encontrada.');
  return row;
}

const FIELD_LABELS: Record<string, string> = {
  title: 'título',
  description: 'descrição',
  category: 'categoria',
  priority: 'prioridade',
  requestedOn: 'data do pedido',
  providerId: 'prestador',
  equipmentId: 'equipamento',
  roomId: 'ambiente',
  scheduledOn: 'data marcada',
  kind: 'tipo',
  occurredAt: 'quando aconteceu',
  incidentCause: 'causa',
  damages: 'danos',
};

export const issueRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  async function requireIssue(userId: string, id: string, permission: Permission) {
    const row = await db.query.issues.findFirst({ where: eq(issues.id, id) });
    return (await requireItemPermission(db, userId, row, permission, 'Solicitação não encontrada.')).item;
  }

  async function one(id: string) {
    const [issue] = await loadIssues(db, eq(issues.id, id));
    return issue!;
  }

  /** O papel da pessoa no imóvel decide se a resposta leva valores (orçamentos, sinistro). */
  async function seesMoney(userId: string, propertyId: string) {
    const m = await db.query.propertyMembers.findFirst({
      where: and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, userId)),
      columns: { role: true },
    });
    return Boolean(m && can(m.role, 'finance.view'));
  }

  /** A solicitação como a pessoa pode ver: sem orçamentos e sinistro para quem não vê o financeiro. */
  async function present<T extends Issue>(userId: string, propertyId: string, issue: T): Promise<T> {
    return (await seesMoney(userId, propertyId)) ? issue : withoutMoney(issue);
  }

  /**
   * Acesso a uma solicitação. Quem vê (ou edita) as solicitações do imóvel passa direto; o
   * inquilino (`issues.report`) só alcança as que ele mesmo abriu, e as dos outros não existem
   * para ele (404). `reporter` diz que a resposta sai sem orçamentos, valores e histórico.
   */
  async function requireIssueAccess(userId: string, id: string, mode: 'view' | 'edit') {
    const row = await db.query.issues.findFirst({ where: eq(issues.id, id) });
    const { item, role } = await requireItemPermission(db, userId, row, 'property.view', 'Solicitação não encontrada.');
    if (can(role, mode === 'view' ? 'issues.view' : 'issues.edit')) return { item, reporter: false };
    if (can(role, 'issues.report')) {
      if (item.createdById !== userId) throw errors.notFound('Solicitação não encontrada.');
      return { item, reporter: true };
    }
    throw errors.forbidden('Você tem acesso só de leitura a este imóvel.');
  }

  async function detail(id: string, reporter = false): Promise<IssueDetail> {
    if (reporter) return forReporter(await detail(id));
    const base = await one(id);
    const [quotes, events, files, claims] = await Promise.all([
      db
        .select({ q: issueQuotes, providerName: providers.name })
        .from(issueQuotes)
        .leftJoin(providers, eq(providers.id, issueQuotes.providerId))
        .where(eq(issueQuotes.issueId, id))
        .orderBy(asc(issueQuotes.amountCents), asc(issueQuotes.createdAt)),
      db
        .select({
          e: issueEvents,
          userName: periodName(users.name, issues.propertyId, issueEvents.createdAt, issueEvents.userId, null),
        })
        .from(issueEvents)
        .innerJoin(issues, eq(issues.id, issueEvents.issueId))
        .leftJoin(users, eq(users.id, issueEvents.userId))
        .where(eq(issueEvents.issueId, id))
        .orderBy(desc(issueEvents.createdAt), desc(issueEvents.id)),
      db.select().from(attachments).where(eq(attachments.issueId, id)).orderBy(asc(attachments.createdAt)),
      base.kind === 'incident' ? loadClaims(db, and(eq(insuranceClaims.issueId, id))) : Promise.resolve([]),
    ]);
    const claim = claims[0];
    return {
      ...base,
      claim: claim ? { id: claim.id, status: claim.status, insurer: claim.policy.insurer } : null,
      quoteList: quotes.map(({ q, providerName }) => {
        // O nome da época do orçamento; o atual só para orçamentos antigos sem a cópia.
        const name = q.providerName ?? providerName;
        return {
          id: q.id,
          provider: name ? { id: q.providerId, name } : null,
          amountCents: q.amountCents,
          description: q.description,
          estimatedDays: q.estimatedDays,
          quotedOn: q.quotedOn,
          status: q.status as QuoteStatus,
          decidedAt: q.decidedAt?.toISOString() ?? null,
          createdAt: q.createdAt.toISOString(),
        };
      }),
      events: events.map(({ e, userName }) => ({
        id: e.id,
        action: e.action as IssueEventAction,
        data: e.data ?? null,
        at: e.createdAt.toISOString(),
        userName,
      })),
      attachments: files.map(toAttachment),
    };
  }

  /** Visão geral: as solicitações de todos os imóveis da pessoa. */
  app.get('/issues', { schema: { querystring: listQuery } }, async (req) => {
    const { user } = currentAuth(req);
    const { status, propertyId, kind } = req.query;
    const member = sql`exists (select 1 from property_members m where m.property_id = ${issues.propertyId} and m.user_id = ${user.id}
      and ${activeMemberAs('m')} and ${issueVisibleSql(sql.raw('m.role'), issues.createdById, user.id)})`;
    const [list, roles] = await Promise.all([
      loadIssues(
        db,
        and(member, propertyId ? eq(issues.propertyId, propertyId) : undefined, statusFilter(status), kind ? eq(issues.kind, kind) : undefined),
      ),
      db.select({ propertyId: propertyMembers.propertyId, role: propertyMembers.role }).from(propertyMembers).where(eq(propertyMembers.userId, user.id)),
    ]);
    const money = new Set(roles.filter((r) => can(r.role, 'finance.view')).map((r) => r.propertyId));
    return { issues: list.map((i) => (money.has(i.propertyId) ? i : withoutMoney(i))) };
  });

  app.get('/properties/:id/issues', { schema: { params: idParams, querystring: listQuery } }, async (req) => {
    const { user } = currentAuth(req);
    const member = await requirePermission(db, user.id, req.params.id, 'property.view');
    const all = can(member.role, 'issues.view');
    if (!all && !can(member.role, 'issues.report')) throw errors.forbidden('Você não tem acesso às solicitações deste imóvel.');
    const { status, kind } = req.query;
    const list = await loadIssues(
      db,
      and(
        eq(issues.propertyId, req.params.id),
        all ? undefined : eq(issues.createdById, user.id),
        statusFilter(status),
        kind ? eq(issues.kind, kind) : undefined,
      ),
    );
    return { issues: !all ? list.map(forReporterSummary) : can(member.role, 'finance.view') ? list : list.map(withoutMoney) };
  });

  app.get('/issues/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, reporter } = await requireIssueAccess(user.id, req.params.id, 'view');
    return { issue: await present(user.id, item.propertyId, await detail(item.id, reporter)) };
  });

  app.post('/properties/:id/issues', { schema: { params: idParams, body: issueInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    const member = await requirePermission(db, user.id, propertyId, 'property.view');
    // O inquilino abre a solicitação; prestador, data e situação ficam com o proprietário.
    const reporter = !can(member.role, 'issues.edit');
    if (reporter && !can(member.role, 'issues.report')) throw errors.forbidden('Você tem acesso só de leitura a este imóvel.');
    if ((await db.$count(issues, eq(issues.propertyId, propertyId))) >= MAX_ISSUES_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_ISSUES_PER_PROPERTY} solicitações por imóvel atingido.`);
    }
    const b = reporter ? { ...req.body, providerId: null, status: undefined, scheduledOn: null } : req.body;
    assertOccurredAt(b.occurredAt);
    const incident = b.kind === 'incident';
    const { providerId } = await resolveProvider(db, propertyId, b.providerId);
    const equipmentId = (await resolveEquipment(db, propertyId, b.equipmentId)) ?? null;
    const roomId = await roomForNewItem(db, propertyId, b.roomId, equipmentId);
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(issues)
        .values({
          propertyId,
          title: b.title,
          description: b.description ?? null,
          category: b.category,
          priority: b.priority,
          requestedOn: b.requestedOn ?? todayIn(user.timezone),
          status: b.status ?? 'open',
          providerId,
          equipmentId,
          roomId,
          scheduledOn: b.scheduledOn ?? null,
          kind: b.kind,
          // Os dados da ocorrência só valem para ocorrências.
          occurredAt: incident ? new Date(b.occurredAt ?? Date.now()) : null,
          incidentCause: incident ? (b.incidentCause ?? null) : null,
          damages: incident ? (b.damages ?? null) : null,
          createdById: user.id,
        })
        .returning({ id: issues.id });
      await logIssueEvent(tx, row!.id, user.id, 'created');
      return row!.id;
    });
    await refreshIssueAlerts(db, id);
    const created = await present(user.id, propertyId, await one(id));
    return reply.status(201).send({ issue: reporter ? forReporterSummary(created) : created });
  });

  app.patch('/issues/:id', { schema: { params: idParams, body: updateIssueInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, reporter } = await requireIssueAccess(user.id, req.params.id, 'edit');
    assertActive(item);
    const b = req.body;
    if (reporter && (b.status !== undefined || b.providerId !== undefined || b.scheduledOn !== undefined || b.requestedOn !== undefined)) {
      throw errors.forbidden('Situação, prestador e data marcada ficam com o proprietário.');
    }
    const patch: Partial<typeof issues.$inferInsert> = {};
    if (b.title !== undefined) patch.title = b.title;
    if (b.description !== undefined) patch.description = b.description ?? null;
    if (b.category !== undefined) patch.category = b.category;
    if (b.priority !== undefined) patch.priority = b.priority;
    if (b.requestedOn !== undefined) patch.requestedOn = b.requestedOn;
    if (b.scheduledOn !== undefined) patch.scheduledOn = b.scheduledOn;
    if (b.providerId !== undefined) patch.providerId = (await resolveProvider(db, item.propertyId, b.providerId)).providerId;
    if (b.equipmentId !== undefined) patch.equipmentId = (await resolveEquipment(db, item.propertyId, b.equipmentId)) ?? null;
    if (b.roomId !== undefined) patch.roomId = (await resolveRoom(db, item.propertyId, b.roomId)) ?? null;
    assertOccurredAt(b.occurredAt);
    const kind = b.kind ?? (item.kind as IssueKind);
    if (b.kind !== undefined) patch.kind = b.kind;
    if (kind === 'incident') {
      if (b.occurredAt !== undefined) patch.occurredAt = b.occurredAt ? new Date(b.occurredAt) : item.occurredAt ?? new Date();
      else if (!item.occurredAt) patch.occurredAt = new Date();
      if (b.incidentCause !== undefined) patch.incidentCause = b.incidentCause;
      if (b.damages !== undefined) patch.damages = b.damages ?? null;
    } else if (b.kind === 'request') {
      Object.assign(patch, { occurredAt: null, incidentCause: null, damages: null });
    }

    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      const value = (v: unknown) => (v instanceof Date ? v.getTime() : v);
      const changed = Object.keys(patch).filter(
        (k) => value((patch as Record<string, unknown>)[k]) !== value((current as Record<string, unknown>)[k]),
      );
      if (changed.length) {
        await tx.update(issues).set(patch).where(eq(issues.id, current.id));
        await logIssueEvent(tx, current.id, user.id, 'updated', { fields: changed.map((k) => FIELD_LABELS[k] ?? k) });
      }
      if (b.status !== undefined) await setStatus(tx, current, b.status, user.id);
    });
    await refreshIssueAlerts(db, item.id);
    const updated = await present(user.id, item.propertyId, await one(item.id));
    return { issue: reporter ? forReporterSummary(updated) : updated };
  });

  // -------------------------------------------------------------------------
  // Acompanhamento
  // -------------------------------------------------------------------------

  /** Observação na linha do tempo. Vale também depois de encerrada (ex.: "voltou a pingar"). */
  app.post('/issues/:id/notes', { schema: { params: idParams, body: issueNoteInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item, reporter } = await requireIssueAccess(user.id, req.params.id, 'edit');
    if ((await db.$count(issueEvents, eq(issueEvents.issueId, item.id))) >= MAX_EVENTS_PER_ISSUE) {
      throw errors.forbidden('Esta solicitação já tem observações demais.');
    }
    await logIssueEvent(db, item.id, user.id, 'note', { text: req.body.text });
    return reply.status(201).send({ issue: await present(user.id, item.propertyId, await detail(item.id, reporter)) });
  });

  app.post('/issues/:id/quotes', { schema: { params: idParams, body: issueQuoteInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    // Orçamento é dinheiro do dono: quem não mexe no financeiro (o profissional) não vê nem decide.
    await requirePermission(db, user.id, item.propertyId, 'finance.edit');
    assertActive(item);
    const b = req.body;
    const { providerId, providerName } = await resolveProvider(db, item.propertyId, b.providerId);
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      if ((await tx.$count(issueQuotes, eq(issueQuotes.issueId, current.id))) >= MAX_QUOTES_PER_ISSUE) {
        throw new AppError('VALIDATION_ERROR', `Cada solicitação aceita até ${MAX_QUOTES_PER_ISSUE} orçamentos.`);
      }
      await tx.insert(issueQuotes).values({
        issueId: current.id,
        providerId,
        providerName,
        amountCents: b.amountCents,
        description: b.description ?? null,
        estimatedDays: b.estimatedDays ?? null,
        quotedOn: b.quotedOn ?? todayIn(user.timezone),
        createdById: user.id,
      });
      await logIssueEvent(tx, current.id, user.id, 'quote_added', { amountCents: b.amountCents, providerName });
      const next = await quoteDrivenStatus(tx, current.id, current.status as IssueStatus);
      if (next) await setStatus(tx, current, next, user.id);
    });
    await refreshIssueAlerts(db, item.id);
    return reply.status(201).send({ issue: await present(user.id, item.propertyId, await detail(item.id)) });
  });

  /**
   * Aprovar um orçamento: os outros que ainda aguardavam decisão ficam rejeitados, e o
   * prestador do aprovado passa a ser o da solicitação.
   */
  app.post('/issues/:id/quotes/:quoteId/approve', { schema: { params: quoteParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    // Orçamento é dinheiro do dono: quem não mexe no financeiro (o profissional) não vê nem decide.
    await requirePermission(db, user.id, item.propertyId, 'finance.edit');
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      const quote = await tx.query.issueQuotes.findFirst({
        where: and(eq(issueQuotes.id, req.params.quoteId), eq(issueQuotes.issueId, current.id)),
      });
      if (!quote) throw errors.notFound('Orçamento não encontrado.');
      if (quote.status === 'approved') return;
      const now = new Date();
      const others = await tx
        .update(issueQuotes)
        .set({ status: 'rejected', decidedAt: now })
        .where(and(eq(issueQuotes.issueId, current.id), sql`${issueQuotes.status} in ('pending', 'approved')`))
        .returning({ id: issueQuotes.id });
      await tx.update(issueQuotes).set({ status: 'approved', decidedAt: now }).where(eq(issueQuotes.id, quote.id));
      const provider = quote.providerId
        ? await tx.query.providers.findFirst({ where: eq(providers.id, quote.providerId), columns: { name: true } })
        : undefined;
      if (quote.providerId && quote.providerId !== current.providerId) {
        await tx.update(issues).set({ providerId: quote.providerId }).where(eq(issues.id, current.id));
      }
      await logIssueEvent(tx, current.id, user.id, 'quote_approved', {
        amountCents: quote.amountCents,
        providerName: quote.providerName ?? provider?.name ?? null,
        othersRejected: others.filter((o) => o.id !== quote.id).length,
      });
      const next = await quoteDrivenStatus(tx, current.id, current.status as IssueStatus);
      if (next) await setStatus(tx, current, next, user.id);
    });
    await refreshIssueAlerts(db, item.id);
    return { issue: await present(user.id, item.propertyId, await detail(item.id)) };
  });

  /** Rejeitar (também desfaz uma aprovação, se a pessoa mudou de ideia). */
  app.post('/issues/:id/quotes/:quoteId/reject', { schema: { params: quoteParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    // Orçamento é dinheiro do dono: quem não mexe no financeiro (o profissional) não vê nem decide.
    await requirePermission(db, user.id, item.propertyId, 'finance.edit');
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      const [quote] = await tx
        .update(issueQuotes)
        .set({ status: 'rejected', decidedAt: new Date() })
        .where(and(eq(issueQuotes.id, req.params.quoteId), eq(issueQuotes.issueId, current.id)))
        .returning();
      if (!quote) throw errors.notFound('Orçamento não encontrado.');
      const provider = quote.providerId
        ? await tx.query.providers.findFirst({ where: eq(providers.id, quote.providerId), columns: { name: true } })
        : undefined;
      await logIssueEvent(tx, current.id, user.id, 'quote_rejected', {
        amountCents: quote.amountCents,
        providerName: quote.providerName ?? provider?.name ?? null,
      });
      const next = await quoteDrivenStatus(tx, current.id, current.status as IssueStatus);
      if (next) await setStatus(tx, current, next, user.id);
    });
    await refreshIssueAlerts(db, item.id);
    return { issue: await present(user.id, item.propertyId, await detail(item.id)) };
  });

  app.delete('/issues/:id/quotes/:quoteId', { schema: { params: quoteParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    // Orçamento é dinheiro do dono: quem não mexe no financeiro (o profissional) não vê nem decide.
    await requirePermission(db, user.id, item.propertyId, 'finance.edit');
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      const [quote] = await tx
        .delete(issueQuotes)
        .where(and(eq(issueQuotes.id, req.params.quoteId), eq(issueQuotes.issueId, current.id)))
        .returning();
      if (!quote) throw errors.notFound('Orçamento não encontrado.');
      await logIssueEvent(tx, current.id, user.id, 'quote_removed', { amountCents: quote.amountCents });
      const next = await quoteDrivenStatus(tx, current.id, current.status as IssueStatus);
      if (next) await setStatus(tx, current, next, user.id);
    });
    await refreshIssueAlerts(db, item.id);
    return { issue: await present(user.id, item.propertyId, await detail(item.id)) };
  });

  // -------------------------------------------------------------------------
  // Encerramento
  // -------------------------------------------------------------------------

  /** Concluir sem registrar no histórico (dá para registrar depois). */
  app.post('/issues/:id/complete', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      await tx.update(issues).set({ status: 'done', resolvedAt: new Date() }).where(eq(issues.id, current.id));
      await logIssueEvent(tx, current.id, user.id, 'completed', { from: current.status });
    });
    await refreshIssueAlerts(db, item.id);
    return { issue: await present(user.id, item.propertyId, await one(item.id)) };
  });

  /**
   * Registrar no histórico: grava o serviço feito como registro (que depois é selado como
   * qualquer outro) e liga a solicitação a ele. Conclui a solicitação, se ainda estava em
   * andamento. Só acontece por este pedido explícito: concluir não cria registro sozinho.
   */
  app.post('/issues/:id/resolve', { schema: { params: idParams, body: resolveIssueInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    const b = req.body;
    if (b.performedOn > todayIn(user.timezone)) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode estar no futuro.', {
        performedOn: 'A data não pode estar no futuro.',
      });
    }
    assertWarrantyAfter(b.performedOn, b.warrantyUntil);
    const provider = await resolveProvider(db, item.propertyId, b.providerId !== undefined ? b.providerId : item.providerId);
    const equipmentId =
      (await resolveEquipment(db, item.propertyId, b.equipmentId !== undefined ? b.equipmentId : item.equipmentId)) ?? null;

    const recordId = await db.transaction(async (tx) => {
      // Trava a solicitação: dois "registrar" ao mesmo tempo geram um registro só.
      const current = await lockIssue(tx, item.id);
      if (current.status === 'canceled') {
        throw new AppError('CONFLICT', 'Esta solicitação foi cancelada. Reabra para continuar.');
      }
      if (current.recordId) throw new AppError('CONFLICT', 'Esta solicitação já está registrada no histórico.');
      const [record] = await tx
        .insert(serviceRecords)
        .values({
          propertyId: current.propertyId,
          planned: false,
          kind: b.kind,
          equipmentId,
          roomId: current.roomId,
          title: current.title,
          description: b.notes ?? current.description,
          category: current.category,
          performedOn: b.performedOn,
          ...provider,
          costCents: b.costCents ?? null,
          warrantyUntil: b.warrantyUntil ?? null,
          createdById: user.id,
        })
        .returning({ id: serviceRecords.id });
      const wasActive = !current.resolvedAt;
      await tx
        .update(issues)
        .set({ status: 'done', resolvedAt: current.resolvedAt ?? new Date(), recordId: record!.id })
        .where(eq(issues.id, current.id));
      if (wasActive) await logIssueEvent(tx, current.id, user.id, 'completed', { from: current.status });
      await logIssueEvent(tx, current.id, user.id, 'registered', { recordId: record!.id, costCents: b.costCents ?? null });
      return record!.id;
    });
    await refreshIssueAlerts(db, item.id);
    return reply.status(201).send({ issue: await present(user.id, item.propertyId, await one(item.id)), recordId });
  });

  app.post('/issues/:id/cancel', { schema: { params: idParams, body: cancelIssueInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, reporter } = await requireIssueAccess(user.id, req.params.id, 'edit');
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      await tx.update(issues).set({ status: 'canceled', resolvedAt: new Date() }).where(eq(issues.id, current.id));
      await logIssueEvent(tx, current.id, user.id, 'canceled', { from: current.status, reason: req.body.reason ?? null });
    });
    await refreshIssueAlerts(db, item.id);
    const canceled = await present(user.id, item.propertyId, await one(item.id));
    return { issue: reporter ? forReporterSummary(canceled) : canceled };
  });

  /** Uma cancelada pode voltar; a situação é a que os orçamentos indicam. */
  app.post('/issues/:id/reopen', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'issues.edit');
    await db.transaction(async (tx) => {
      const current = await lockIssue(tx, item.id);
      if (current.status !== 'canceled') throw new AppError('CONFLICT', 'Só uma solicitação cancelada pode ser reaberta.');
      const status = (await quoteDrivenStatus(tx, current.id, 'open')) ?? 'open';
      await tx.update(issues).set({ status, resolvedAt: null }).where(eq(issues.id, current.id));
      await logIssueEvent(tx, current.id, user.id, 'reopened', { to: status });
    });
    await refreshIssueAlerts(db, item.id);
    return { issue: await present(user.id, item.propertyId, await one(item.id)) };
  });

  /**
   * Excluir de vez (anotada por engano). Só em andamento; o normal é cancelar, que guarda
   * o motivo na linha do tempo. Leva junto os orçamentos e os arquivos.
   */
  app.delete('/issues/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item } = await requireIssueAccess(user.id, req.params.id, 'edit');
    assertActive(item);
    assertDeletable(item);
    await deleteWithFiles(db, storage, 'issue_deleted', async (tx) => {
      const current = await lockIssue(tx, item.id);
      assertActive(current);
      assertDeletable(current);
      const files = await tx
        .select({ key: attachments.storageKey })
        .from(attachments)
        .where(eq(attachments.issueId, current.id));
      await tx.delete(issues).where(eq(issues.id, current.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });
};

/** O que o inquilino acompanha na linha do tempo: nada de orçamentos, valores e histórico. */
const REPORTER_EVENTS: ReadonlySet<IssueEventAction> = new Set([
  'created',
  'updated',
  'status_changed',
  'note',
  'file_added',
  'file_removed',
  'completed',
  'canceled',
  'reopened',
]);

/** A solicitação como o inquilino vê: quem vem e quando, sem orçamentos nem o serviço no histórico. */
export function forReporterSummary<T extends Issue>(issue: T): T {
  return { ...issue, quotes: { count: 0, pending: 0, lowestCents: null, approved: null }, record: null };
}

/**
 * Sem os valores: orçamentos, eventos de orçamento e sinistro. É como o profissional vê as
 * solicitações (ele cuida do serviço; o dinheiro é do dono).
 */
export function withoutMoney<T extends Issue>(issue: T): T {
  const base = { ...issue, quotes: { count: 0, pending: 0, lowestCents: null, approved: null } };
  if (!('quoteList' in issue)) return base;
  const d = issue as unknown as IssueDetail;
  return {
    ...base,
    claim: null,
    quoteList: [],
    events: d.events.filter((e) => !e.action.startsWith('quote_') && e.action !== 'claim_opened'),
  } as unknown as T;
}

function forReporter(issue: IssueDetail): IssueDetail {
  return {
    ...forReporterSummary(issue),
    claim: null,
    quoteList: [],
    events: issue.events.filter((e) => REPORTER_EVENTS.has(e.action)),
  };
}
