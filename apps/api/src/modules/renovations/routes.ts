import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  can,
  completeRenovationInput,
  MAX_PAYMENTS_PER_RENOVATION,
  MAX_RENOVATIONS_PER_PROPERTY,
  photoStageSchema,
  renovationInput,
  renovationPaymentInput,
  todayIn,
  updateRenovationInput,
  type Permission,
  type Renovation,
  type RenovationDetail,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, expenses, propertyDocuments, propertyMembers, renovationRooms, renovations, rooms, serviceRecords } from '../../db/schema';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { currentPeriodExpense, enqueueExpenseFiles, expenseFiles, toExpense } from '../finance/service';
import { resolveProvider, toAttachment } from '../records/service';
import { loadRenovations, renovationRecordText } from './service';

const idParams = z.object({ id: z.uuid() });
type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

function future(field: string, label: string): never {
  throw new AppError('VALIDATION_ERROR', `${label} não pode estar no futuro.`, { [field]: 'Use hoje ou uma data passada.' });
}

export const renovationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  /** Orçamento e pagamentos são do financeiro: quem não o vê (o profissional) recebe a reforma sem valores. */
  async function seesMoney(userId: string, propertyId: string) {
    const m = await db.query.propertyMembers.findFirst({
      where: and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, userId)),
      columns: { role: true },
    });
    return Boolean(m && can(m.role, 'finance.view'));
  }
  async function present<T extends Renovation>(userId: string, propertyId: string, r: T): Promise<T> {
    return (await seesMoney(userId, propertyId)) ? r : withoutMoney(r);
  }

  async function requireRenovation(userId: string, id: string, permission: Permission) {
    const row = await db.query.renovations.findFirst({ where: eq(renovations.id, id) });
    return (await requireItemPermission(db, userId, row, permission, 'Reforma não encontrada.')).item;
  }

  /** Documento (ART, aprovação do condomínio) e ambientes têm de ser deste imóvel. */
  async function resolveDocument(propertyId: string, documentId: string | null | undefined, field: string) {
    if (!documentId) return documentId;
    const doc = await db.query.propertyDocuments.findFirst({
      where: and(eq(propertyDocuments.id, documentId), eq(propertyDocuments.propertyId, propertyId)),
      columns: { id: true },
    });
    if (!doc) throw new AppError('VALIDATION_ERROR', 'Documento não encontrado neste imóvel.', { [field]: 'Escolha um documento deste imóvel.' });
    return doc.id;
  }

  async function resolveRooms(propertyId: string, roomIds: string[] | undefined) {
    if (!roomIds) return undefined;
    const unique = [...new Set(roomIds)];
    if (unique.length === 0) return [];
    const found = await db
      .select({ id: rooms.id })
      .from(rooms)
      .where(and(eq(rooms.propertyId, propertyId), inArray(rooms.id, unique)));
    if (found.length !== unique.length) {
      throw new AppError('VALIDATION_ERROR', 'Ambiente não encontrado.', { roomIds: 'Escolha ambientes deste imóvel.' });
    }
    return unique;
  }

  async function setRooms(tx: Executor, renovationId: string, roomIds: string[]) {
    await tx.delete(renovationRooms).where(eq(renovationRooms.renovationId, renovationId));
    if (roomIds.length) await tx.insert(renovationRooms).values(roomIds.map((roomId) => ({ renovationId, roomId })));
  }

  function assertDates(b: { plannedStartOn?: string | null; plannedEndOn?: string | null; startedOn?: string | null }, today: string) {
    if (b.plannedStartOn && b.plannedEndOn && b.plannedEndOn < b.plannedStartOn) {
      throw new AppError('VALIDATION_ERROR', 'O fim previsto não pode ser antes do início.', { plannedEndOn: 'Escolha uma data depois do início.' });
    }
    if (b.startedOn && b.startedOn > today) future('startedOn', 'O início da obra');
  }

  const byId = async (id: string) => (await loadRenovations(db, eq(renovations.id, id)))[0]!;

  async function detail(id: string, today: string): Promise<RenovationDetail> {
    const base = await byId(id);
    const [payments, files] = await Promise.all([
      db
        .select()
        .from(expenses)
        .where(and(eq(expenses.renovationId, id), currentPeriodExpense))
        .orderBy(asc(expenses.dueOn), asc(expenses.createdAt)),
      // As da reforma e, depois de concluída, as de antes e depois que foram para o serviço.
      db
        .select()
        .from(attachments)
        .where(
          base.record
            ? or(eq(attachments.renovationId, id), and(eq(attachments.recordId, base.record.id), isNotNull(attachments.stage)))
            : eq(attachments.renovationId, id),
        )
        .orderBy(asc(attachments.createdAt)),
    ]);
    const paymentFiles = await expenseFiles(db, payments.map((e) => e.id));
    return { ...base, payments: payments.map((e) => toExpense(e, today, paymentFiles)), attachments: files.map(toAttachment) };
  }

  app.get('/properties/:id/renovations', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const member = await requirePermission(db, user.id, req.params.id, 'renovations.view');
    const list = await loadRenovations(db, eq(renovations.propertyId, req.params.id));
    return { renovations: can(member.role, 'finance.view') ? list : list.map(withoutMoney) };
  });

  app.post('/properties/:id/renovations', { schema: { params: idParams, body: renovationInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    const member = await requirePermission(db, user.id, propertyId, 'renovations.edit');
    if ((await db.$count(renovations, eq(renovations.propertyId, propertyId))) >= MAX_RENOVATIONS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_RENOVATIONS_PER_PROPERTY} reformas por imóvel atingido.`);
    }
    const b = req.body;
    assertDates(b, todayIn(user.timezone));
    const { providerId } = await resolveProvider(db, propertyId, b.providerId);
    const roomIds = (await resolveRooms(propertyId, b.roomIds)) ?? [];
    const artDocumentId = (await resolveDocument(propertyId, b.artDocumentId, 'artDocumentId')) ?? null;
    const condoDocumentId = (await resolveDocument(propertyId, b.condoDocumentId, 'condoDocumentId')) ?? null;
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(renovations)
        .values({
          propertyId,
          title: b.title,
          scope: b.scope ?? null,
          category: b.category,
          status: b.status,
          plannedStartOn: b.plannedStartOn ?? null,
          plannedEndOn: b.plannedEndOn ?? null,
          startedOn: b.startedOn ?? (b.status === 'in_progress' ? todayIn(user.timezone) : null),
          budgetCents: can(member.role, 'finance.edit') ? (b.budgetCents ?? null) : null,
          providerId,
          technicalName: b.technicalName ?? null,
          technicalRegistry: b.technicalRegistry ?? null,
          artNumber: b.artNumber ?? null,
          artDocumentId,
          condoApproval: b.condoApproval,
          condoDocumentId,
          condoDecidedOn: b.condoDecidedOn ?? null,
          notes: b.notes ?? null,
          createdById: user.id,
        })
        .returning({ id: renovations.id });
      await setRooms(tx, row!.id, roomIds);
      return row!.id;
    });
    return reply.status(201).send({ renovation: await present(user.id, propertyId, await byId(id)) });
  });

  app.get('/renovations/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.view');
    return { renovation: await present(user.id, item.propertyId, await detail(item.id, todayIn(user.timezone))) };
  });

  app.patch('/renovations/:id', { schema: { params: idParams, body: updateRenovationInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.edit');
    if (item.status === 'canceled') throw new AppError('CONFLICT', 'Esta reforma foi cancelada. Reabra para editar.');
    const { roomIds: rawRooms, status, ...b } = req.body;
    // O orçamento é do financeiro: quem não lança despesas não o muda.
    if (b.budgetCents !== undefined && !(await seesMoney(user.id, item.propertyId))) delete b.budgetCents;
    if (status && item.status === 'done') {
      throw new AppError('CONFLICT', 'A reforma já foi concluída. Para reabrir, exclua o serviço dela no Histórico (antes do selo).');
    }
    const today = todayIn(user.timezone);
    assertDates(
      {
        plannedStartOn: b.plannedStartOn !== undefined ? b.plannedStartOn : item.plannedStartOn,
        plannedEndOn: b.plannedEndOn !== undefined ? b.plannedEndOn : item.plannedEndOn,
        startedOn: b.startedOn,
      },
      today,
    );
    const provider = b.providerId !== undefined ? await resolveProvider(db, item.propertyId, b.providerId) : undefined;
    const roomIds = await resolveRooms(item.propertyId, rawRooms);
    const artDocumentId = await resolveDocument(item.propertyId, b.artDocumentId, 'artDocumentId');
    const condoDocumentId = await resolveDocument(item.propertyId, b.condoDocumentId, 'condoDocumentId');
    await db.transaction(async (tx) => {
      await tx
        .update(renovations)
        .set({
          ...b,
          ...(provider && { providerId: provider.providerId }),
          ...(artDocumentId !== undefined && { artDocumentId }),
          ...(condoDocumentId !== undefined && { condoDocumentId }),
          ...(status && { status }),
          // Começou a obra: a data de início vem junto, se ninguém informou outra.
          ...(status === 'in_progress' && !item.startedOn && b.startedOn === undefined && { startedOn: today }),
          updatedAt: new Date(),
        })
        .where(eq(renovations.id, item.id));
      if (roomIds) await setRooms(tx, item.id, roomIds);
    });
    return { renovation: await present(user.id, item.propertyId, await byId(item.id)) };
  });

  /**
   * Concluir: vira um serviço no Histórico (tipo Reforma), com o total pago, o escopo, o
   * responsável técnico e as fotos de antes e depois. Ele é selado no prazo normal; até lá,
   * excluir o serviço devolve as fotos e reabre a reforma.
   */
  app.post('/renovations/:id/complete', { schema: { params: idParams, body: completeRenovationInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.edit');
    await requirePermission(db, user.id, item.propertyId, 'records.edit');
    const b = req.body;
    const today = todayIn(user.timezone);
    if (b.finishedOn > today) future('finishedOn', 'A data de conclusão');
    if (item.startedOn && b.finishedOn < item.startedOn) {
      throw new AppError('VALIDATION_ERROR', 'A conclusão não pode ser antes do início da obra.', { finishedOn: 'Escolha uma data depois do início.' });
    }
    if (b.warrantyUntil && b.warrantyUntil < b.finishedOn) {
      throw new AppError('VALIDATION_ERROR', 'A garantia termina antes da conclusão.', { warrantyUntil: 'Escolha uma data depois da conclusão.' });
    }
    const recordId = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(renovations).where(eq(renovations.id, item.id)).for('update');
      if (!current || current.status === 'done' || current.recordId) throw new AppError('CONFLICT', 'Esta reforma já foi concluída.');
      if (current.status === 'canceled') throw new AppError('CONFLICT', 'Esta reforma foi cancelada. Reabra para concluir.');
      const [paid] = await tx
        .select({ cents: sql<number>`coalesce(sum(${expenses.amountCents}), 0)`.mapWith(Number) })
        .from(expenses)
        // O valor da obra: o pago e o que já está lançado a pagar (a parcela final paga depois
        // não poderia mais entrar no serviço selado). O financeiro conta só os pagamentos.
        .where(and(eq(expenses.renovationId, current.id), currentPeriodExpense));
      const roomRows = await tx
        .select({ id: rooms.id, name: rooms.name })
        .from(renovationRooms)
        .innerJoin(rooms, eq(rooms.id, renovationRooms.roomId))
        .where(eq(renovationRooms.renovationId, current.id))
        .orderBy(asc(rooms.name));
      const provider = await resolveProvider(tx, current.propertyId, current.providerId);
      const [record] = await tx
        .insert(serviceRecords)
        .values({
          propertyId: current.propertyId,
          planned: false,
          kind: 'renovation',
          title: current.title,
          description: renovationRecordText(current, roomRows.length > 1 ? roomRows.map((r) => r.name) : [], b.notes),
          category: current.category,
          performedOn: b.finishedOn,
          ...provider,
          costCents: paid?.cents ? paid.cents : null,
          warrantyUntil: b.warrantyUntil ?? null,
          roomId: roomRows.length === 1 ? roomRows[0]!.id : null,
          renovationId: current.id,
          // O responsável técnico da obra vai para o serviço (e para o selo).
          technicalName: current.technicalName,
          technicalRegistry: current.technicalRegistry,
          artNumber: current.artNumber,
          createdById: user.id,
        })
        .returning({ id: serviceRecords.id });
      // Antes e depois vão para o serviço (e entram no selo); as de durante ficam na reforma.
      await tx
        .update(attachments)
        .set({ recordId: record!.id, renovationId: null })
        .where(and(eq(attachments.renovationId, current.id), inArray(attachments.stage, ['before', 'after'])));
      await tx
        .update(renovations)
        .set({
          status: 'done',
          finishedOn: b.finishedOn,
          startedOn: current.startedOn ?? b.finishedOn,
          recordId: record!.id,
          updatedAt: new Date(),
        })
        .where(eq(renovations.id, current.id));
      return record!.id;
    });
    return reply.status(201).send({ renovation: await present(user.id, item.propertyId, await detail(item.id, today)), recordId });
  });

  app.post('/renovations/:id/cancel', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.edit');
    if (item.status === 'done') throw new AppError('CONFLICT', 'A reforma já foi concluída.');
    await db.update(renovations).set({ status: 'canceled', updatedAt: new Date() }).where(eq(renovations.id, item.id));
    return { renovation: await present(user.id, item.propertyId, await byId(item.id)) };
  });

  app.post('/renovations/:id/reopen', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.edit');
    if (item.status !== 'canceled') throw new AppError('CONFLICT', 'Só uma reforma cancelada pode ser reaberta.');
    await db
      .update(renovations)
      .set({ status: item.startedOn ? 'in_progress' : 'planning', updatedAt: new Date() })
      .where(eq(renovations.id, item.id));
    return { renovation: await present(user.id, item.propertyId, await byId(item.id)) };
  });

  /**
   * Excluir só a reforma que não aconteceu: sem pagamento feito e sem serviço no Histórico.
   * As contas a pagar dela saem junto; fotos e papéis também.
   */
  app.delete('/renovations/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.edit');
    if (item.status === 'done' || item.recordId) {
      throw new AppError('CONFLICT', 'A reforma concluída faz parte do histórico do imóvel e não pode ser excluída.');
    }
    const paid = await db.$count(expenses, and(eq(expenses.renovationId, item.id), isNotNull(expenses.paidOn)));
    if (paid > 0) {
      throw new AppError('CONFLICT', 'Esta reforma tem pagamentos feitos. Cancele em vez de excluir: o dinheiro gasto continua nos gastos.');
    }
    await deleteWithFiles(db, storage, 'renovation_deleted', async (tx) => {
      const files = await tx.select({ key: attachments.storageKey }).from(attachments).where(eq(attachments.renovationId, item.id));
      await enqueueExpenseFiles(tx, and(eq(expenses.renovationId, item.id), isNull(expenses.paidOn)));
      await tx.delete(expenses).where(and(eq(expenses.renovationId, item.id), isNull(expenses.paidOn)));
      await tx.delete(renovations).where(eq(renovations.id, item.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });

  /** Pagamento da obra: uma despesa da categoria Reforma (paga, ou a pagar com aviso). */
  app.post('/renovations/:id/payments', { schema: { params: idParams, body: renovationPaymentInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireRenovation(user.id, req.params.id, 'renovations.edit');
    await requirePermission(db, user.id, item.propertyId, 'finance.edit');
    if (item.status === 'canceled') throw new AppError('CONFLICT', 'Esta reforma foi cancelada. Reabra para lançar pagamentos.');
    if ((await db.$count(expenses, eq(expenses.renovationId, item.id))) >= MAX_PAYMENTS_PER_RENOVATION) {
      throw errors.forbidden(`Limite de ${MAX_PAYMENTS_PER_RENOVATION} pagamentos por reforma atingido.`);
    }
    const b = req.body;
    if (b.paidOn && b.paidOn > todayIn(user.timezone)) future('paidOn', 'O pagamento');
    const [row] = await db
      .insert(expenses)
      .values({
        propertyId: item.propertyId,
        renovationId: item.id,
        title: b.title,
        category: 'renovation',
        amountCents: b.amountCents,
        dueOn: b.dueOn,
        paidOn: b.paidOn ?? null,
        createdById: user.id,
      })
      .returning();
    return reply.status(201).send({ expense: toExpense(row!, todayIn(user.timezone)) });
  });

  /** Etapa de uma foto da reforma (antes, durante, depois). Não vale para a que já está selada. */
  app.patch('/attachments/:id/stage', { schema: { params: idParams, body: z.object({ stage: photoStageSchema }) } }, async (req) => {
    const { user } = currentAuth(req);
    const row = await db.query.attachments.findFirst({ where: eq(attachments.id, req.params.id) });
    const { item } = await requireItemPermission(db, user.id, row, 'renovations.edit', 'Arquivo não encontrado.');
    if (!item.renovationId) throw new AppError('CONFLICT', 'Só as fotos de uma reforma em andamento têm etapa.');
    const work = await db.query.renovations.findFirst({ where: eq(renovations.id, item.renovationId), columns: { status: true } });
    // Concluída: antes e depois já foram para o serviço; mudar a etapa agora não teria efeito.
    if (work?.status === 'done') throw new AppError('CONFLICT', 'A reforma já foi concluída.');
    const [updated] = await db.update(attachments).set({ stage: req.body.stage }).where(eq(attachments.id, item.id)).returning();
    return { attachment: toAttachment(updated!) };
  });
};

/** A reforma sem valores (orçamento, pago, pagamentos), para quem não vê o financeiro. */
export function withoutMoney<T extends Renovation>(r: T): T {
  const base = { ...r, budgetCents: null, paidCents: 0, pendingCents: 0 };
  return ('payments' in r ? { ...base, payments: [] } : base) as T;
}
