import { and, eq, inArray, isNull, ne, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  adjustRentInput,
  endLeaseInput,
  leaseInput,
  MAX_LEASES_PER_PROPERTY,
  monthLabel,
  monthOf,
  receiveRentInput,
  tenantDutiesInput,
  todayIn,
  updateLeaseInput,
  withAdjustment,
  yearMonthSchema,
  type LeaseDetail,
  type TenancyView,
} from '@zelo/shared';
import { incomes, inspections, leases, maintenanceTasks, propertyDocuments, propertyInvites, propertyMembers } from '../../db/schema';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { isBuildingProperty } from '../buildings/service';
import { loadInspections } from '../inspections/service';
import { dismissNotices } from '../notifications/dismiss';
import { toTask } from '../properties/service';
import { removeMembers } from '../sharing/routes';
import { currentIncome } from '../insurance/service';
import { leaseMonths, loadLeases } from './service';

const idParams = z.object({ id: z.uuid() });
const monthParams = z.object({ id: z.uuid(), month: yearMonthSchema });

export const leaseRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  async function requireLease(userId: string, id: string, permission: 'leases.view' | 'leases.edit') {
    const row = await db.query.leases.findFirst({ where: eq(leases.id, id) });
    return (await requireItemPermission(db, userId, row, permission, 'Contrato não encontrado.')).item;
  }

  async function resolveDocument(propertyId: string, documentId: string | null | undefined) {
    if (!documentId) return documentId;
    const doc = await db.query.propertyDocuments.findFirst({
      where: and(eq(propertyDocuments.id, documentId), eq(propertyDocuments.propertyId, propertyId)),
      columns: { id: true },
    });
    if (!doc) {
      throw new AppError('VALIDATION_ERROR', 'Documento não encontrado neste imóvel.', { contractDocumentId: 'Escolha um documento deste imóvel.' });
    }
    return doc.id;
  }

  async function detail(id: string, timezone: string): Promise<LeaseDetail> {
    const today = todayIn(timezone);
    const [lease] = await loadLeases(db, eq(leases.id, id), today);
    const row = await db.query.leases.findFirst({ where: eq(leases.id, id) });
    const [months, list] = await Promise.all([leaseMonths(db, row!, today), loadInspections(db, eq(inspections.leaseId, id))]);
    return { ...lease!, months: [...months].reverse(), inspections: list };
  }

  /** Inquilino que deixa de ter acesso: sai do imóvel, os convites do contrato caem. */
  async function endTenantAccess(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], lease: { id: string; propertyId: string; tenantUserId: string | null }) {
    if (lease.tenantUserId) {
      const member = await tx.query.propertyMembers.findFirst({
        where: and(eq(propertyMembers.propertyId, lease.propertyId), eq(propertyMembers.userId, lease.tenantUserId), eq(propertyMembers.role, 'tenant')),
      });
      if (member) await removeMembers(tx, lease.propertyId, [member.userId]);
    }
    await tx
      .update(propertyInvites)
      .set({ revokedAt: new Date() })
      .where(and(eq(propertyInvites.leaseId, lease.id), isNull(propertyInvites.acceptedAt), isNull(propertyInvites.revokedAt), isNull(propertyInvites.declinedAt)));
  }

  app.get('/properties/:id/leases', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'leases.view');
    return { leases: await loadLeases(db, eq(leases.propertyId, req.params.id), todayIn(user.timezone)) };
  });

  app.post('/properties/:id/leases', { schema: { params: idParams, body: leaseInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'leases.edit');
    if (await isBuildingProperty(db, propertyId)) {
      throw new AppError('VALIDATION_ERROR', 'O edifício não é alugado: a locação é de cada unidade.');
    }
    if ((await db.$count(leases, eq(leases.propertyId, propertyId))) >= MAX_LEASES_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_LEASES_PER_PROPERTY} contratos por imóvel atingido.`);
    }
    if (await db.$count(leases, and(eq(leases.propertyId, propertyId), eq(leases.status, 'active')))) {
      throw new AppError('CONFLICT', 'Este imóvel já tem um contrato em vigor. Encerre-o antes de cadastrar outro.');
    }
    const b = req.body;
    const contractDocumentId = (await resolveDocument(propertyId, b.contractDocumentId)) ?? null;
    const [row] = await db
      .insert(leases)
      .values({
        propertyId,
        tenantName: b.tenantName,
        tenantEmail: b.tenantEmail ?? null,
        tenantPhone: b.tenantPhone ?? null,
        startsOn: b.startsOn,
        endsOn: b.endsOn ?? null,
        firstDueOn: b.firstDueOn,
        rentSteps: [{ from: monthOf(b.firstDueOn), cents: b.rentCents }],
        adjustmentIndex: b.adjustmentIndex,
        adjustmentNotes: b.adjustmentNotes ?? null,
        guaranteeKind: b.guaranteeKind,
        guaranteeCents: b.guaranteeCents ?? null,
        guaranteeNotes: b.guaranteeNotes ?? null,
        contractDocumentId,
        notes: b.notes ?? null,
        createdById: user.id,
      })
      .returning({ id: leases.id })
      .catch((err: unknown) => {
        // Corrida com outro cadastro ao mesmo tempo: o índice garante um contrato em vigor só.
        if ((err as { code?: string }).code === '23505') {
          throw new AppError('CONFLICT', 'Este imóvel já tem um contrato em vigor. Encerre-o antes de cadastrar outro.');
        }
        throw err;
      });
    return reply.status(201).send({ lease: await detail(row!.id, user.timezone) });
  });

  app.get('/leases/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.view');
    return { lease: await detail(lease.id, user.timezone) };
  });

  app.patch('/leases/:id', { schema: { params: idParams, body: updateLeaseInput } }, async (req) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.edit');
    const b = req.body;
    const startsOn = b.startsOn ?? lease.startsOn;
    const endsOn = b.endsOn === undefined ? lease.endsOn : b.endsOn;
    const firstDueOn = b.firstDueOn ?? lease.firstDueOn;
    if (endsOn && endsOn <= startsOn) throw new AppError('VALIDATION_ERROR', 'O fim precisa ser depois do início.', { endsOn: 'O fim precisa ser depois do início.' });
    if (firstDueOn < startsOn) {
      throw new AppError('VALIDATION_ERROR', 'O primeiro vencimento não pode ser antes do início.', {
        firstDueOn: 'O primeiro vencimento não pode ser antes do início.',
      });
    }
    if (b.firstDueOn !== undefined && b.firstDueOn !== lease.firstDueOn && (await db.$count(incomes, eq(incomes.leaseId, lease.id)))) {
      throw new AppError('CONFLICT', 'Já há aluguel marcado como recebido: o primeiro vencimento não muda mais.');
    }
    const contractDocumentId = await resolveDocument(lease.propertyId, b.contractDocumentId);
    const patch: Partial<typeof leases.$inferInsert> = {};
    for (const key of ['tenantName', 'tenantEmail', 'tenantPhone', 'startsOn', 'endsOn', 'firstDueOn', 'adjustmentIndex', 'adjustmentNotes', 'guaranteeKind', 'guaranteeCents', 'guaranteeNotes', 'notes'] as const) {
      if (b[key] !== undefined) (patch as Record<string, unknown>)[key] = b[key] ?? null;
    }
    if (contractDocumentId !== undefined) patch.contractDocumentId = contractDocumentId;
    // O primeiro degrau do valor acompanha o primeiro vencimento.
    if (patch.firstDueOn && patch.firstDueOn !== lease.firstDueOn) {
      const [first, ...rest] = lease.rentSteps;
      patch.rentSteps = [{ from: monthOf(patch.firstDueOn), cents: first!.cents }, ...rest.filter((s) => s.from > monthOf(patch.firstDueOn!))];
    }
    if (Object.keys(patch).length) await db.update(leases).set(patch).where(eq(leases.id, lease.id));
    return { lease: await detail(lease.id, user.timezone) };
  });

  /** Reajuste (ou correção do valor): vale a partir do mês informado. */
  app.post('/leases/:id/adjust', { schema: { params: idParams, body: adjustRentInput } }, async (req) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.edit');
    if (lease.status !== 'active') throw new AppError('CONFLICT', 'O contrato foi encerrado.');
    const from = req.body.fromMonth < monthOf(lease.firstDueOn) ? monthOf(lease.firstDueOn) : req.body.fromMonth;
    await db
      .update(leases)
      .set({ rentSteps: withAdjustment(lease.rentSteps, { from, cents: req.body.rentCents }) })
      .where(eq(leases.id, lease.id));
    return { lease: await detail(lease.id, user.timezone) };
  });

  /** Marca o aluguel do mês como recebido: vira uma entrada no financeiro. O Zelo não cobra. */
  app.post('/leases/:id/rent', { schema: { params: idParams, body: receiveRentInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.edit');
    const today = todayIn(user.timezone);
    const b = req.body;
    if (b.receivedOn > today) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode estar no futuro.', { receivedOn: 'A data não pode estar no futuro.' });
    }
    const month = (await leaseMonths(db, lease, today)).find((m) => m.month === b.month);
    if (!month) throw new AppError('VALIDATION_ERROR', 'Esse mês não faz parte do calendário do contrato.');
    if (month.received) throw new AppError('CONFLICT', 'O aluguel deste mês já está marcado como recebido.');
    await db
      .insert(incomes)
      .values({
        propertyId: lease.propertyId,
        title: `Aluguel ${monthLabel(b.month)} · ${lease.tenantName}`,
        category: 'rent',
        amountCents: b.amountCents,
        receivedOn: b.receivedOn,
        leaseId: lease.id,
        refMonth: b.month,
        createdById: user.id,
      })
      .catch((err: unknown) => {
        if ((err as { code?: string }).code === '23505') throw new AppError('CONFLICT', 'O aluguel deste mês já está marcado como recebido.');
        throw err;
      });
    await dismissNotices(db, { leaseId: lease.id }, { dueDate: month.dueOn });
    return reply.status(201).send({ lease: await detail(lease.id, user.timezone) });
  });

  /** Desfaz o "recebido" (marcado por engano). Só os da posse atual. */
  app.delete('/leases/:id/rent/:month', { schema: { params: monthParams } }, async (req) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.edit');
    const deleted = await db
      .delete(incomes)
      .where(and(eq(incomes.leaseId, lease.id), eq(incomes.refMonth, req.params.month), currentIncome))
      .returning({ id: incomes.id });
    if (!deleted.length) throw errors.notFound('Não há recebimento marcado neste mês.');
    return { lease: await detail(lease.id, user.timezone) };
  });

  /** Encerra a locação: o inquilino perde o acesso; o contrato, os recebimentos e as vistorias ficam. */
  app.post('/leases/:id/end', { schema: { params: idParams, body: endLeaseInput } }, async (req) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.edit');
    const b = req.body;
    if (b.endedOn < lease.startsOn) {
      throw new AppError('VALIDATION_ERROR', 'O encerramento não pode ser antes do início.', { endedOn: 'O encerramento não pode ser antes do início.' });
    }
    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(leases).where(eq(leases.id, lease.id)).for('update');
      if (!current || current.status !== 'active') throw new AppError('CONFLICT', 'O contrato já foi encerrado.');
      await tx.update(leases).set({ status: 'ended', endedOn: b.endedOn, endReason: b.reason ?? null }).where(eq(leases.id, lease.id));
      await endTenantAccess(tx, current);
      await dismissNotices(tx, { leaseId: lease.id });
    });
    return { lease: await detail(lease.id, user.timezone) };
  });

  /** Excluir de vez: só um contrato sem aluguel recebido e sem vistoria finalizada (cadastrado por engano). */
  app.delete('/leases/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const lease = await requireLease(user.id, req.params.id, 'leases.edit');
    if (await db.$count(incomes, eq(incomes.leaseId, lease.id))) {
      throw new AppError('CONFLICT', 'Há aluguel marcado como recebido neste contrato. Encerre a locação em vez de excluir.');
    }
    if (await db.$count(inspections, and(eq(inspections.leaseId, lease.id), ne(inspections.status, 'draft')))) {
      throw new AppError('CONFLICT', 'Há vistoria finalizada neste contrato. Encerre a locação em vez de excluir.');
    }
    await db.transaction(async (tx) => {
      await endTenantAccess(tx, lease);
      await tx.delete(leases).where(eq(leases.id, lease.id));
    });
    return reply.status(204).send();
  });

  /**
   * Quem cuida de cada tarefa do plano durante a locação. Não há sugestão automática: o que vale
   * é o contrato, e a divisão é decisão do proprietário.
   */
  app.put('/properties/:id/tenant-duties', { schema: { params: idParams, body: tenantDutiesInput } }, async (req) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'leases.edit');
    const ids = [...new Set(req.body.tenantTaskIds)];
    if (ids.length) {
      const found = await db.$count(maintenanceTasks, and(eq(maintenanceTasks.propertyId, propertyId), inArray(maintenanceTasks.id, ids)));
      if (found !== ids.length) throw new AppError('VALIDATION_ERROR', 'Escolha tarefas deste imóvel.');
    }
    await db.transaction(async (tx) => {
      await tx
        .update(maintenanceTasks)
        .set({ tenantDuty: false })
        .where(and(eq(maintenanceTasks.propertyId, propertyId), ids.length ? notInArray(maintenanceTasks.id, ids) : undefined));
      if (ids.length) await tx.update(maintenanceTasks).set({ tenantDuty: true }).where(inArray(maintenanceTasks.id, ids));
    });
    return { tenantTaskIds: ids };
  });

  /** O que o inquilino vê do imóvel: o contrato dele, as tarefas dele e as vistorias finalizadas. */
  app.get('/properties/:id/tenancy', { schema: { params: idParams } }, async (req): Promise<{ tenancy: TenancyView | null }> => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'tenancy.view');
    const today = todayIn(user.timezone);
    const row = await db.query.leases.findFirst({
      where: and(eq(leases.propertyId, propertyId), eq(leases.tenantUserId, user.id), eq(leases.status, 'active')),
    });
    if (!row) return { tenancy: null };
    const [lease] = await loadLeases(db, eq(leases.id, row.id), today);
    const [months, tasks, list] = await Promise.all([
      leaseMonths(db, row, today),
      db
        .select()
        .from(maintenanceTasks)
        .where(and(eq(maintenanceTasks.propertyId, propertyId), eq(maintenanceTasks.tenantDuty, true), eq(maintenanceTasks.active, true)))
        .orderBy(maintenanceTasks.nextDueDate),
      loadInspections(db, and(eq(inspections.leaseId, row.id), eq(inspections.status, 'done'))),
    ]);
    return {
      tenancy: {
        lease: {
          id: lease!.id,
          status: lease!.status,
          tenantName: lease!.tenantName,
          startsOn: lease!.startsOn,
          endsOn: lease!.endsOn,
          firstDueOn: lease!.firstDueOn,
          rentCents: lease!.rentCents,
          adjustmentIndex: lease!.adjustmentIndex,
          nextAdjustmentOn: lease!.nextAdjustmentOn,
          guaranteeKind: lease!.guaranteeKind,
          // O inquilino vê se o mês foi marcado como recebido, sem o id interno da entrada.
          months: [...months].reverse().map((m) => ({ ...m, received: m.received ? { ...m.received, incomeId: '' } : null })),
        },
        tasks: tasks.map((t) => toTask(t, today)),
        inspections: list,
      },
    };
  });
};
