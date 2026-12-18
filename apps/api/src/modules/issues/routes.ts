import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  inferIssueStatus,
  issueInput,
  MAX_ISSUES_PER_PROPERTY,
  resolveIssueInput,
  todayIn,
  updateIssueInput,
  type Category,
  type Issue,
  type IssueStatus,
  type RecordKind,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { equipment, issues, providers, serviceRecords, users, type IssueRow } from '../../db/schema';
import { requireItemRole, requirePropertyRole } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { assertWarrantyAfter, resolveEquipment, resolveProvider } from '../records/service';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ status: z.enum(['open', 'resolved', 'all']).default('all') });

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Pendências do imóvel. As abertas vêm primeiro (as com data marcada mais próxima no topo),
 * depois as resolvidas, da mais recente para a mais antiga.
 */
export async function loadIssues(db: Executor, where: SQL | undefined): Promise<Issue[]> {
  const creator = alias(users, 'creator');
  const rows = await db
    .select({
      i: issues,
      providerName: providers.name,
      equipmentName: equipment.name,
      createdByName: creator.name,
      performedOn: serviceRecords.performedOn,
      kind: serviceRecords.kind,
    })
    .from(issues)
    .leftJoin(providers, eq(providers.id, issues.providerId))
    .leftJoin(equipment, eq(equipment.id, issues.equipmentId))
    .leftJoin(creator, eq(creator.id, issues.createdById))
    .leftJoin(serviceRecords, eq(serviceRecords.id, issues.recordId))
    .where(where)
    .orderBy(
      sql`${issues.resolvedAt} is not null`,
      sql`case when ${issues.resolvedAt} is null then ${issues.scheduledOn} end asc nulls last`,
      desc(issues.resolvedAt),
      desc(issues.createdAt),
    );
  return rows.map((r) => toIssue(r.i, r));
}

function toIssue(
  i: IssueRow,
  extra: {
    providerName: string | null;
    equipmentName: string | null;
    createdByName: string | null;
    performedOn: string | null;
    kind: string | null;
  },
): Issue {
  return {
    id: i.id,
    propertyId: i.propertyId,
    title: i.title,
    description: i.description,
    category: i.category as Category,
    status: i.status as IssueStatus,
    provider: i.providerId && extra.providerName ? { id: i.providerId, name: extra.providerName } : null,
    equipment: i.equipmentId && extra.equipmentName ? { id: i.equipmentId, name: extra.equipmentName } : null,
    quoteCents: i.quoteCents,
    scheduledOn: i.scheduledOn,
    createdAt: i.createdAt.toISOString(),
    createdByName: extra.createdByName,
    resolved: i.resolvedAt
      ? {
          at: i.resolvedAt.toISOString(),
          recordId: i.recordId,
          performedOn: extra.performedOn,
          kind: (extra.kind as RecordKind | null) ?? null,
        }
      : null,
  };
}

function assertScheduled(status: IssueStatus, scheduledOn: string | null) {
  if (status === 'scheduled' && !scheduledOn) {
    throw new AppError('VALIDATION_ERROR', 'Informe a data marcada.', { scheduledOn: 'Informe a data marcada.' });
  }
}

/** Uma pendência resolvida virou registro: só muda pelo registro (ou excluindo-o, o que a reabre). */
function assertOpen(issue: { resolvedAt: Date | null }) {
  if (issue.resolvedAt) {
    throw new AppError('CONFLICT', 'Esta pendência já foi resolvida e virou um registro no histórico.');
  }
}

/**
 * Situação de uma pendência reaberta (o registro dela foi excluído): volta para o ponto em
 * que estava, pelo que ela tem de dados.
 */
export const REOPENED_STATUS = sql`case
  when ${issues.scheduledOn} is not null then 'scheduled'
  when ${issues.quoteCents} is not null then 'quoted'
  else 'open' end`;

export const issueRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  async function requireIssue(userId: string, id: string, minRole: 'viewer' | 'editor') {
    const row = await db.query.issues.findFirst({ where: eq(issues.id, id) });
    return (await requireItemRole(db, userId, row, minRole, 'Pendência não encontrada.')).item;
  }

  async function one(id: string) {
    const [issue] = await loadIssues(db, eq(issues.id, id));
    return issue!;
  }

  app.get('/properties/:id/issues', { schema: { params: idParams, querystring: listQuery } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'viewer');
    const { status } = req.query;
    const filter =
      status === 'open' ? sql`${issues.resolvedAt} is null` : status === 'resolved' ? sql`${issues.resolvedAt} is not null` : undefined;
    return { issues: await loadIssues(db, and(eq(issues.propertyId, req.params.id), filter)) };
  });

  app.post('/properties/:id/issues', { schema: { params: idParams, body: issueInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePropertyRole(db, user.id, propertyId, 'editor');
    if ((await db.$count(issues, eq(issues.propertyId, propertyId))) >= MAX_ISSUES_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_ISSUES_PER_PROPERTY} pendências por imóvel atingido.`);
    }
    const b = req.body;
    const status = b.status ?? inferIssueStatus(b);
    assertScheduled(status, b.scheduledOn ?? null);
    const { providerId } = await resolveProvider(db, propertyId, b.providerId);
    const equipmentId = (await resolveEquipment(db, propertyId, b.equipmentId)) ?? null;
    const [row] = await db
      .insert(issues)
      .values({
        propertyId,
        title: b.title,
        description: b.description ?? null,
        category: b.category,
        status,
        providerId,
        equipmentId,
        quoteCents: b.quoteCents ?? null,
        scheduledOn: b.scheduledOn ?? null,
        createdById: user.id,
      })
      .returning({ id: issues.id });
    return reply.status(201).send({ issue: await one(row!.id) });
  });

  app.patch('/issues/:id', { schema: { params: idParams, body: updateIssueInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'editor');
    assertOpen(item);
    const b = req.body;
    const patch: Partial<typeof issues.$inferInsert> = {};
    if (b.title !== undefined) patch.title = b.title;
    if (b.description !== undefined) patch.description = b.description ?? null;
    if (b.category !== undefined) patch.category = b.category;
    if (b.status !== undefined) patch.status = b.status;
    if (b.quoteCents !== undefined) patch.quoteCents = b.quoteCents;
    if (b.scheduledOn !== undefined) patch.scheduledOn = b.scheduledOn;
    if (b.providerId !== undefined) patch.providerId = (await resolveProvider(db, item.propertyId, b.providerId)).providerId;
    if (b.equipmentId !== undefined) patch.equipmentId = (await resolveEquipment(db, item.propertyId, b.equipmentId)) ?? null;
    assertScheduled(
      (patch.status ?? item.status) as IssueStatus,
      patch.scheduledOn !== undefined ? patch.scheduledOn : item.scheduledOn,
    );
    if (Object.keys(patch).length) {
      // A condição `resolved_at is null` impede editar uma pendência resolvida ao mesmo tempo.
      const updated = await db
        .update(issues)
        .set(patch)
        .where(and(eq(issues.id, item.id), sql`${issues.resolvedAt} is null`))
        .returning({ id: issues.id });
      if (updated.length === 0) assertOpen({ resolvedAt: new Date() });
    }
    return { issue: await one(item.id) };
  });

  /**
   * Resolver: grava o serviço feito como registro no histórico (que depois é selado como
   * qualquer outro) e liga a pendência a ele.
   */
  app.post('/issues/:id/resolve', { schema: { params: idParams, body: resolveIssueInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'editor');
    assertOpen(item);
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
      // Trava a pendência: dois "resolver" ao mesmo tempo geram um registro só.
      const [current] = await tx.select().from(issues).where(eq(issues.id, item.id)).for('update');
      if (!current) throw errors.notFound('Pendência não encontrada.');
      assertOpen(current);
      const [record] = await tx
        .insert(serviceRecords)
        .values({
          propertyId: current.propertyId,
          planned: false,
          kind: b.kind,
          equipmentId,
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
      await tx
        .update(issues)
        .set({ status: 'resolved', resolvedAt: new Date(), recordId: record!.id })
        .where(eq(issues.id, current.id));
      return record!.id;
    });
    return reply.status(201).send({ issue: await one(item.id), recordId });
  });

  /** Pendência ainda aberta pode ser descartada; a resolvida já é parte do histórico. */
  app.delete('/issues/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireIssue(user.id, req.params.id, 'editor');
    assertOpen(item);
    const deleted = await db
      .delete(issues)
      .where(and(eq(issues.id, item.id), sql`${issues.resolvedAt} is null`))
      .returning({ id: issues.id });
    if (deleted.length === 0) assertOpen({ resolvedAt: new Date() });
    return reply.status(204).send();
  });
};

