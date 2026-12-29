import { and, asc, eq, gte, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  addDays,
  budgetInput,
  expenseInput,
  MAX_EXPENSES_PER_PROPERTY,
  MAX_RECURRING_PER_PROPERTY,
  payExpenseInput,
  recurringInput,
  todayIn,
  updateExpenseInput,
  updateRecurringInput,
  type Permission,
} from '@zelo/shared';
import { attachments, budgets, expenses, recurringExpenses } from '../../db/schema';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { ownershipSince, requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { dismissNotices } from '../notifications/dismiss';
import {
  currentPeriodExpense,
  enqueueExpenseFiles,
  expenseFiles,
  financeOverview,
  materializeBills,
  nextDueByRule,
  toExpense,
  toRecurring,
} from './service';

const idParams = z.object({ id: z.uuid() });
const yearQuery = z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() });

function assertNotFuture(date: string | null | undefined, today: string, field: string) {
  if (date && date > today) {
    throw new AppError('VALIDATION_ERROR', 'O pagamento não pode estar no futuro.', { [field]: 'Use hoje ou uma data passada.' });
  }
}

function assertEndsAfter(firstDueOn: string, endsOn: string | null | undefined) {
  if (endsOn && endsOn < firstDueOn) {
    throw new AppError('VALIDATION_ERROR', 'O fim não pode ser antes do primeiro vencimento.', {
      endsOn: 'Escolha uma data depois do primeiro vencimento.',
    });
  }
}

/** Contas, despesas, recorrências, orçamento e o panorama financeiro do imóvel. */
export const expenseRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  /** Uma despesa do período de um dono anterior não existe para quem comprou. */
  async function requireExpense(userId: string, id: string, permission: Permission) {
    const row = await db.query.expenses.findFirst({ where: eq(expenses.id, id) });
    const since = row ? await ownershipSince(db, row.propertyId) : null;
    const visible = row && (!since || row.createdAt >= since) ? row : undefined;
    return (await requireItemPermission(db, userId, visible, permission, 'Despesa não encontrada.')).item;
  }

  async function requireRule(userId: string, id: string, permission: Permission) {
    const row = await db.query.recurringExpenses.findFirst({ where: eq(recurringExpenses.id, id) });
    return (await requireItemPermission(db, userId, row, permission, 'Conta recorrente não encontrada.')).item;
  }

  /** Paga (ou com outro vencimento), a conta não precisa mais dos avisos de antes. */
  const dismissBill = (expenseId: string) => dismissNotices(db, { expenseId });

  app.get('/properties/:id/finance/overview', { schema: { params: idParams, querystring: yearQuery } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'finance.view');
    const today = todayIn(user.timezone);
    return { overview: await financeOverview(db, req.params.id, req.query.year ?? Number(today.slice(0, 4)), today) };
  });

  // -------------------------------------------------------------------------
  // Despesas e contas
  // -------------------------------------------------------------------------

  app.post('/properties/:id/expenses', { schema: { params: idParams, body: expenseInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'finance.edit');
    const today = todayIn(user.timezone);
    assertNotFuture(req.body.paidOn, today, 'paidOn');
    if ((await db.$count(expenses, eq(expenses.propertyId, propertyId))) >= MAX_EXPENSES_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_EXPENSES_PER_PROPERTY} despesas por imóvel atingido.`);
    }
    const b = req.body;
    const [row] = await db
      .insert(expenses)
      .values({
        propertyId,
        title: b.title,
        category: b.category,
        amountCents: b.amountCents,
        dueOn: b.dueOn,
        paidOn: b.paidOn ?? null,
        notes: b.notes ?? null,
        createdById: user.id,
      })
      .returning();
    return reply.status(201).send({ expense: toExpense(row!, today) });
  });

  app.patch('/expenses/:id', { schema: { params: idParams, body: updateExpenseInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireExpense(user.id, req.params.id, 'finance.edit');
    const today = todayIn(user.timezone);
    assertNotFuture(req.body.paidOn, today, 'paidOn');
    // Duas contas da mesma recorrência no mesmo dia não existem: seria a mesma conta.
    if (item.recurringId && req.body.dueOn && req.body.dueOn !== item.dueOn) {
      const clash = await db.query.expenses.findFirst({
        where: and(eq(expenses.recurringId, item.recurringId), eq(expenses.dueOn, req.body.dueOn)),
        columns: { id: true },
      });
      if (clash) throw new AppError('CONFLICT', 'Já existe uma conta desta recorrência nesse dia.');
    }
    const [row] = await db
      .update(expenses)
      .set({ ...req.body, updatedAt: new Date() })
      .where(eq(expenses.id, item.id))
      .returning();
    if (row!.paidOn || row!.dueOn !== item.dueOn) await dismissBill(item.id);
    return { expense: toExpense(row!, today, await expenseFiles(db, [row!.id])) };
  });

  app.post('/expenses/:id/pay', { schema: { params: idParams, body: payExpenseInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireExpense(user.id, req.params.id, 'finance.edit');
    const today = todayIn(user.timezone);
    assertNotFuture(req.body.paidOn, today, 'paidOn');
    if (item.paidOn) throw new AppError('CONFLICT', 'Esta conta já está paga.');
    const [row] = await db
      .update(expenses)
      .set({ paidOn: req.body.paidOn, amountCents: req.body.amountCents ?? item.amountCents, updatedAt: new Date() })
      .where(and(eq(expenses.id, item.id), isNull(expenses.paidOn)))
      .returning();
    if (!row) throw new AppError('CONFLICT', 'Esta conta já está paga.');
    await dismissBill(item.id);
    return { expense: toExpense(row, today, await expenseFiles(db, [row.id])) };
  });

  /** Desfaz um pagamento marcado por engano: volta a ser conta a pagar. */
  app.post('/expenses/:id/unpay', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireExpense(user.id, req.params.id, 'finance.edit');
    const [row] = await db.update(expenses).set({ paidOn: null, updatedAt: new Date() }).where(eq(expenses.id, item.id)).returning();
    return { expense: toExpense(row!, todayIn(user.timezone), await expenseFiles(db, [row!.id])) };
  });

  app.delete('/expenses/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireExpense(user.id, req.params.id, 'finance.edit');
    await deleteWithFiles(db, storage, 'expense_deleted', async (tx) => {
      const files = await tx.select({ key: attachments.storageKey }).from(attachments).where(eq(attachments.expenseId, item.id));
      await tx.delete(expenses).where(eq(expenses.id, item.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });

  // -------------------------------------------------------------------------
  // Contas recorrentes
  // -------------------------------------------------------------------------

  async function listRules(propertyId: string, today: string, onlyId?: string) {
    const rows = await db
      .select()
      .from(recurringExpenses)
      .where(and(eq(recurringExpenses.propertyId, propertyId), onlyId ? eq(recurringExpenses.id, onlyId) : undefined))
      .orderBy(asc(recurringExpenses.title));
    const next = await nextDueByRule(db, rows, today);
    return rows.map((r) => toRecurring(r, next.get(r.id) ?? null));
  }

  app.get('/properties/:id/recurring-expenses', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'finance.view');
    const today = todayIn(user.timezone);
    await materializeBills(db, today, req.params.id);
    return { recurring: await listRules(req.params.id, today) };
  });

  app.post('/properties/:id/recurring-expenses', { schema: { params: idParams, body: recurringInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'finance.edit');
    if ((await db.$count(recurringExpenses, eq(recurringExpenses.propertyId, propertyId))) >= MAX_RECURRING_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_RECURRING_PER_PROPERTY} contas recorrentes por imóvel atingido.`);
    }
    const b = req.body;
    assertEndsAfter(b.firstDueOn, b.endsOn);
    const today = todayIn(user.timezone);
    const [row] = await db
      .insert(recurringExpenses)
      .values({
        propertyId,
        title: b.title,
        category: b.category,
        amountCents: b.amountCents,
        intervalMonths: b.intervalMonths,
        firstDueOn: b.firstDueOn,
        endsOn: b.endsOn ?? null,
        remindDays: b.remindDays,
        notes: b.notes ?? null,
        createdById: user.id,
      })
      .returning();
    await materializeBills(db, today, propertyId);
    return reply.status(201).send({ recurring: (await listRules(propertyId, today, row!.id))[0]! });
  });

  /**
   * Mudou o valor ou o nome: as contas ainda não pagas daqui em diante acompanham. Mudou a data
   * ou a frequência: essas contas são refeitas a partir de hoje. Contas pagas nunca mudam.
   */
  app.patch('/recurring-expenses/:id', { schema: { params: idParams, body: updateRecurringInput } }, async (req) => {
    const { user } = currentAuth(req);
    const rule = await requireRule(user.id, req.params.id, 'finance.edit');
    const b = req.body;
    const today = todayIn(user.timezone);
    assertEndsAfter(b.firstDueOn ?? rule.firstDueOn, b.endsOn !== undefined ? b.endsOn : rule.endsOn);
    const scheduleChanged =
      (b.intervalMonths !== undefined && b.intervalMonths !== rule.intervalMonths) ||
      (b.firstDueOn !== undefined && b.firstDueOn !== rule.firstDueOn) ||
      (b.endsOn !== undefined && (b.endsOn ?? null) !== rule.endsOn);
    await db.transaction(async (tx) => {
      const upcoming = and(eq(expenses.recurringId, rule.id), isNull(expenses.paidOn), gte(expenses.dueOn, today));
      await tx
        .update(recurringExpenses)
        .set({ ...b, ...(scheduleChanged && { materializedUntil: addDays(today, -1) }), updatedAt: new Date() })
        .where(eq(recurringExpenses.id, rule.id));
      if (scheduleChanged) {
        await enqueueExpenseFiles(tx, upcoming);
        await tx.delete(expenses).where(upcoming);
      } else if (b.amountCents !== undefined || b.title !== undefined || b.category !== undefined) {
        await tx
          .update(expenses)
          .set({
            ...(b.amountCents !== undefined && { amountCents: b.amountCents }),
            ...(b.title !== undefined && { title: b.title }),
            ...(b.category !== undefined && { category: b.category }),
            updatedAt: new Date(),
          })
          .where(upcoming);
      }
    });
    await materializeBills(db, today, rule.propertyId);
    return { recurring: (await listRules(rule.propertyId, today, rule.id))[0]! };
  });

  /** Encerrar uma recorrência: as contas não pagas saem, as pagas ficam no histórico. */
  app.delete('/recurring-expenses/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const rule = await requireRule(user.id, req.params.id, 'finance.edit');
    await db.transaction(async (tx) => {
      await enqueueExpenseFiles(tx, and(eq(expenses.recurringId, rule.id), isNull(expenses.paidOn)));
      await tx.delete(expenses).where(and(eq(expenses.recurringId, rule.id), isNull(expenses.paidOn)));
      await tx.delete(recurringExpenses).where(eq(recurringExpenses.id, rule.id));
    });
    return reply.status(204).send();
  });

  // -------------------------------------------------------------------------
  // Orçamento
  // -------------------------------------------------------------------------

  /** Grava o orçamento do ano: categoria com valor entra ou muda; sem valor (ou zero) sai. */
  app.post('/properties/:id/budget', { schema: { params: idParams, body: budgetInput } }, async (req) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'finance.edit');
    const { year, items } = req.body;
    await db.transaction(async (tx) => {
      for (const item of items) {
        const key = and(eq(budgets.propertyId, propertyId), eq(budgets.year, year), eq(budgets.category, item.category));
        if (!item.amountCents) {
          await tx.delete(budgets).where(key);
          continue;
        }
        await tx
          .insert(budgets)
          .values({ propertyId, year, category: item.category, amountCents: item.amountCents })
          .onConflictDoUpdate({
            target: [budgets.propertyId, budgets.year, budgets.category],
            set: { amountCents: item.amountCents, updatedAt: new Date() },
          });
      }
    });
    return { overview: await financeOverview(db, propertyId, year, todayIn(user.timezone)) };
  });

  /** Despesas do ano (para a lista de lançamentos). */
  app.get('/properties/:id/expenses', { schema: { params: idParams, querystring: yearQuery } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'finance.view');
    const today = todayIn(user.timezone);
    const year = req.query.year;
    const rows = await db
      .select()
      .from(expenses)
      .where(
        and(
          eq(expenses.propertyId, req.params.id),
          currentPeriodExpense,
          year ? sql`extract(year from coalesce(${expenses.paidOn}, ${expenses.dueOn})) = ${year}` : undefined,
        ),
      )
      .orderBy(sql`coalesce(${expenses.paidOn}, ${expenses.dueOn}) desc`)
      .limit(2000);
    const files = await expenseFiles(db, rows.map((e) => e.id));
    return { expenses: rows.map((e) => toExpense(e, today, files)) };
  });
};
