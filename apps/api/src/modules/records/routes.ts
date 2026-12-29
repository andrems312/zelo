import { and, eq, isNull, lt } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  CLASSIFICATION_FIELDS,
  countAsTaskInput,
  createRecordInput,
  todayIn,
  updateRecordInput,
  voidRecordInput,
  type Permission,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, maintenanceTasks, serviceRecords } from '../../db/schema';
import { ownershipSince, requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { unlinkIssueRecord } from '../issues/routes';
import { resolveRoom, roomForNewItem } from '../rooms/service';
import { countRecordAsTask, undoCompletion } from '../tasks/service';
import { sealRecord, verifyProperty } from './seal';
import {
  assertNotSealed,
  assertWarrantyAfter,
  loadRecord,
  loadRecords,
  onlyUntil,
  resolveEquipment,
  resolveProvider,
} from './service';
import { reopenRenovation } from '../renovations/service';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { dismissNotices } from '../notifications/dismiss';

const idParams = z.object({ id: z.uuid() });
export const MAX_RECORDS_PER_PROPERTY = 5000;

/** Histórico de serviços do imóvel, com selo de integridade. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Trava o registro e garante que ele continua aberto (sem selo) dentro da transação. */
async function lockUnsealed(tx: Tx, recordId: string) {
  const [locked] = await tx
    .select({ sealedAt: serviceRecords.sealedAt })
    .from(serviceRecords)
    .where(eq(serviceRecords.id, recordId))
    .for('update');
  if (!locked) throw errors.notFound('Registro não encontrado.');
  assertNotSealed(locked);
}

export const recordRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  async function requireRecord(userId: string, id: string, permission: Permission, history = false) {
    const row = await db.query.serviceRecords.findFirst({ where: eq(serviceRecords.id, id) });
    const access = await requireItemPermission(db, userId, row, permission, 'Registro não encontrado.', { history });
    // Ex-proprietário: só os serviços registrados até a venda.
    if (access.historyUntil && access.item.createdAt >= access.historyUntil) throw errors.notFound('Registro não encontrado.');
    return Object.assign(access.item, { role: access.role, historyUntil: access.historyUntil });
  }

  function assertNotFuture(performedOn: string | undefined, timezone: string) {
    if (performedOn && performedOn > todayIn(timezone)) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode estar no futuro.', {
        performedOn: 'A data não pode estar no futuro.',
      });
    }
  }

  app.get('/properties/:id/records', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const me = await requirePermission(db, user.id, req.params.id, 'records.view', { history: true });
    const records = await loadRecords(
      db,
      and(
        eq(serviceRecords.propertyId, req.params.id),
        me.historyUntil ? lt(serviceRecords.createdAt, me.historyUntil) : undefined,
      ),
      1000,
      user.id,
    );
    return { records: me.historyUntil ? records.map((r) => onlyUntil(r, me.historyUntil!)) : records };
  });

  /** Serviço avulso, fora do plano (ex.: troca de um chuveiro). */
  app.post('/properties/:id/records', { schema: { params: idParams, body: createRecordInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'records.edit');
    assertNotFuture(req.body.performedOn, user.timezone);
    assertWarrantyAfter(req.body.performedOn, req.body.warrantyUntil);
    const count = await db.$count(serviceRecords, eq(serviceRecords.propertyId, req.params.id));
    if (count >= MAX_RECORDS_PER_PROPERTY) throw errors.forbidden('Limite de registros deste imóvel atingido.');

    const { providerId, equipmentId, roomId, taskId, ...rest } = req.body;
    const provider = await resolveProvider(db, req.params.id, providerId);
    const equipmentRef = (await resolveEquipment(db, req.params.id, equipmentId)) ?? null;
    const roomRef = await roomForNewItem(db, req.params.id, roomId, equipmentRef);
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(serviceRecords)
        .values({
          ...rest,
          kind: rest.kind ?? null,
          equipmentId: equipmentRef,
          roomId: roomRef,
          description: rest.description ?? null,
          costCents: rest.costCents ?? null,
          warrantyUntil: rest.warrantyUntil ?? null,
          ...provider,
          propertyId: req.params.id,
          createdById: user.id,
        })
        .returning({ id: serviceRecords.id });
      if (taskId) await countRecordAsTask(tx, row!.id, taskId, user.id);
      return row!.id;
    });
    return reply.status(201).send({ record: await loadRecord(db, id, user.id) });
  });

  /**
   * "Isso foi a manutenção do plano": o serviço passa a contar como uma execução da tarefa,
   * e o plano anda a partir da data dele. Vale também para serviço já selado (a ligação fica
   * fora do selo). Desfazer pela tarefa só desliga os dois; o serviço continua no histórico.
   */
  app.post('/records/:id/count-as-task', { schema: { params: idParams, body: countAsTaskInput } }, async (req) => {
    const { user } = currentAuth(req);
    const record = await requireRecord(user.id, req.params.id, 'records.edit');
    await db.transaction((tx) => countRecordAsTask(tx, record.id, req.body.taskId, user.id));
    return { record: await loadRecord(db, record.id, user.id) };
  });

  /** Refaz as contas de todos os selos e confere cada arquivo. Pesado: limite próprio. */
  app.get(
    '/properties/:id/records/verify',
    { schema: { params: idParams }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'records.view');
      return { report: await verifyProperty(db, storage, req.params.id) };
    },
  );

  app.get('/records/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const record = await requireRecord(user.id, req.params.id, 'records.view', true);
    const loaded = await loadRecord(db, record.id, user.id);
    return { record: record.historyUntil ? onlyUntil(loaded, record.historyUntil) : loaded, role: record.role };
  });

  app.patch('/records/:id', { schema: { params: idParams, body: updateRecordInput } }, async (req) => {
    const { user } = currentAuth(req);
    const record = await requireRecord(user.id, req.params.id, 'records.edit');
    const equipmentId = await resolveEquipment(db, record.propertyId, req.body.equipmentId);
    const roomId = await resolveRoom(db, record.propertyId, req.body.roomId);
    const keys = Object.keys(req.body).filter((k) => req.body[k as keyof typeof req.body] !== undefined);
    // Tipo, equipamento e ambiente ficam fora do selo: podem ser ajustados a qualquer momento.
    if (keys.every((k) => (CLASSIFICATION_FIELDS as readonly string[]).includes(k))) {
      if (keys.length > 0) {
        await db
          .update(serviceRecords)
          .set({ kind: req.body.kind, equipmentId, roomId })
          .where(eq(serviceRecords.id, record.id));
      }
      return { record: await loadRecord(db, record.id, user.id) };
    }
    assertNotSealed(record);
    assertNotFuture(req.body.performedOn, user.timezone);
    assertWarrantyAfter(req.body.performedOn ?? record.performedOn, req.body.warrantyUntil);
    const { providerId, equipmentId: _equipment, roomId: _room, ...rest } = req.body;
    // Registro de uma tarefa: a data também é a da conclusão (que define a próxima vez).
    if (record.completionId && rest.performedOn && rest.performedOn !== record.performedOn) {
      throw new AppError(
        'VALIDATION_ERROR',
        'Para mudar a data de uma manutenção do plano, desfaça a conclusão e marque de novo.',
        { performedOn: 'Desfaça a conclusão para mudar a data.' },
      );
    }
    const provider = providerId !== undefined ? await resolveProvider(db, record.propertyId, providerId) : {};
    await db.transaction(async (tx) => {
      // O job de selagem pode ter selado o registro desde a checagem acima: confere de novo com trava.
      await lockUnsealed(tx, record.id);
      await tx
        .update(serviceRecords)
        .set({ ...rest, ...provider, equipmentId, roomId })
        .where(eq(serviceRecords.id, record.id));
    });
    return { record: await loadRecord(db, record.id, user.id) };
  });

  app.delete('/records/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const record = await requireRecord(user.id, req.params.id, 'records.edit');
    assertNotSealed(record);
    await deleteWithFiles(db, storage, 'record_deleted', async (tx) => {
      await lockUnsealed(tx, record.id);
      if (record.completionId && record.taskId) {
        const task = await tx.query.maintenanceTasks.findFirst({ where: eq(maintenanceTasks.id, record.taskId) });
        if (task) return { files: fileTargets(await undoCompletion(tx, task, record.completionId, user.id)), result: null };
      }
      // Serviço de uma reforma: as fotos voltam para ela, que volta a ficar em obra.
      if (record.renovationId) await reopenRenovation(tx, record.renovationId, record.id);
      const files = await tx
        .select({ key: attachments.storageKey })
        .from(attachments)
        .where(eq(attachments.recordId, record.id));
      // Registro que veio de uma solicitação: ela continua concluída e só perde o vínculo.
      await unlinkIssueRecord(tx, record.id, user.id);
      await tx.delete(serviceRecords).where(eq(serviceRecords.id, record.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });

  /** Sela agora, sem esperar o prazo automático. */
  app.post('/records/:id/seal', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const record = await requireRecord(user.id, req.params.id, 'records.edit');
    await db.transaction((tx) => sealRecord(tx, record.id));
    return { record: await loadRecord(db, record.id, user.id) };
  });

  /**
   * Anula um registro selado (ex.: lançado no imóvel errado). Ele continua no histórico,
   * marcado como anulado e com o motivo: apagar quebraria a corrente de selos.
   */
  app.post('/records/:id/void', { schema: { params: idParams, body: voidRecordInput } }, async (req) => {
    const { user } = currentAuth(req);
    // Anular muda como o serviço aparece nos gastos e nos dossiês: só o proprietário, e só no
    // período dele. O que um proprietário anterior registrou continua como ele deixou.
    const record = await requireRecord(user.id, req.params.id, 'records.void');
    if (!record.sealedAt) {
      throw new AppError('CONFLICT', 'Este registro ainda não foi selado: você pode corrigir ou excluir diretamente.');
    }
    const since = await ownershipSince(db, record.propertyId);
    if (since && record.createdAt < since) {
      throw new AppError(
        'CONFLICT',
        'Este serviço foi registrado por um proprietário anterior e não pode ser anulado. Ele continua no histórico como foi selado.',
      );
    }
    if (record.voidedAt) throw new AppError('CONFLICT', 'Este registro já foi anulado.');
    // A condição `voided_at is null` evita anular duas vezes em requisições simultâneas.
    const updated = await db.transaction(async (tx) => {
      const rows = await tx
        .update(serviceRecords)
        .set({ voidedAt: new Date(), voidReason: req.body.reason, voidedById: user.id })
        .where(and(eq(serviceRecords.id, record.id), isNull(serviceRecords.voidedAt)))
        .returning({ id: serviceRecords.id });
      // O serviço anulado deixa de ser o registro da solicitação de onde veio, e a garantia dele
      // deixa de valer: o aviso de vencimento perde o sentido.
      if (rows.length) {
        await unlinkIssueRecord(tx, record.id, user.id);
        await dismissNotices(tx, { recordId: record.id });
      }
      return rows;
    });
    if (updated.length === 0) throw new AppError('CONFLICT', 'Este registro já foi anulado.');
    return { record: await loadRecord(db, record.id, user.id) };
  });
};
