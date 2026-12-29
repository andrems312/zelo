import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  can,
  EQUIPMENT_UNDO_HOURS,
  equipmentInput,
  retireEquipmentInput,
  todayIn,
  updateEquipmentInput,
  warrantyStatus,
  type Attachment,
  type Category,
  type Equipment,
  type EquipmentEvent,
  type EquipmentEventAction,
  type RetireReason,
  type Permission,
  type DataOrigin,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, equipment, equipmentEvents, providers, rooms, serviceRecords, users, type EquipmentRow } from '../../db/schema';
import { periodName, requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { loadRecords, resolveProvider, toAttachment } from '../records/service';
import { resolveRoom } from '../rooms/service';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { dismissNotices } from '../notifications/dismiss';

const idParams = z.object({ id: z.uuid() });
export const MAX_EQUIPMENT_PER_PROPERTY = 300;

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** Acrescenta uma linha ao registro de alterações do equipamento. */
export async function logEquipmentEvent(
  db: Executor,
  equipmentId: string,
  userId: string,
  action: EquipmentEventAction,
  changes: Record<string, unknown> | null = null,
) {
  await db.insert(equipmentEvents).values({ equipmentId, userId, action, changes });
}

export function withinUndoWindow(createdAt: Date) {
  return Date.now() - createdAt.getTime() < EQUIPMENT_UNDO_HOURS * 60 * 60 * 1000;
}

const replacedBy = alias(equipment, 'replaced_by');
const predecessor = alias(equipment, 'predecessor');

async function listEquipment(db: Db, where: SQL | undefined, today: string): Promise<Equipment[]> {
  const rows = await db
    .select({
      e: equipment,
      providerName: providers.name,
      roomName: rooms.name,
      replacedByName: replacedBy.name,
      predecessorId: predecessor.id,
      predecessorName: predecessor.name,
    })
    .from(equipment)
    .leftJoin(providers, eq(providers.id, equipment.providerId))
    .leftJoin(rooms, eq(rooms.id, equipment.roomId))
    .leftJoin(replacedBy, eq(replacedBy.id, equipment.replacedById))
    .leftJoin(predecessor, eq(predecessor.replacedById, equipment.id))
    .where(where)
    .orderBy(asc(equipment.name));
  const ids = rows.map((r) => r.e.id);
  const [files, stats] = ids.length
    ? await Promise.all([
        db.select().from(attachments).where(inArray(attachments.equipmentId, ids)).orderBy(asc(attachments.createdAt)),
        db
          .select({
            equipmentId: serviceRecords.equipmentId,
            count: sql<number>`count(*)::int`,
            lastOn: sql<string | null>`max(${serviceRecords.performedOn})`,
            totalCents: sql<number>`coalesce(sum(${serviceRecords.costCents}), 0)::bigint`,
          })
          .from(serviceRecords)
          .where(and(inArray(serviceRecords.equipmentId, ids), isNull(serviceRecords.voidedAt)))
          .groupBy(serviceRecords.equipmentId),
      ])
    : [[], []];
  const byItem = new Map<string, Attachment[]>();
  for (const f of files) byItem.set(f.equipmentId!, [...(byItem.get(f.equipmentId!) ?? []), toAttachment(f)]);
  const statsBy = new Map(stats.map((s) => [s.equipmentId!, s]));

  // Um equipamento só tem um antecessor na prática; se houver dois, fica o primeiro.
  const seen = new Set<string>();
  return rows.flatMap(({ e, providerName, roomName, replacedByName, predecessorId, predecessorName }): Equipment[] => {
    if (seen.has(e.id)) return [];
    seen.add(e.id);
    const s = statsBy.get(e.id);
    return [
      {
        id: e.id,
        propertyId: e.propertyId,
        name: e.name,
        category: e.category as Category,
        brand: e.brand,
        model: e.model,
        serialNumber: e.serialNumber,
        room: e.roomId && roomName ? { id: e.roomId, name: roomName } : null,
        location: e.location,
        installedOn: e.installedOn,
        warrantyUntil: e.warrantyUntil,
        // Fora de uso, a garantia deixa de importar (e não gera aviso).
        warranty: e.retiredOn ? 'none' : warrantyStatus(e.warrantyUntil, today),
        providerId: e.providerId,
        providerName,
        notes: e.notes,
        attachments: byItem.get(e.id) ?? [],
        createdAt: e.createdAt.toISOString(),
        origin: e.origin as DataOrigin,
        deletable: withinUndoWindow(e.createdAt),
        retired: e.retiredOn
          ? {
              on: e.retiredOn,
              reason: e.retiredReason as RetireReason,
              note: e.retiredNote,
              replacedById: e.replacedById,
              replacedByName,
            }
          : null,
        replaces: predecessorId && predecessorName ? { id: predecessorId, name: predecessorName } : null,
        services: { count: s?.count ?? 0, lastOn: s?.lastOn ?? null, totalCents: Number(s?.totalCents ?? 0) },
      },
    ];
  });
}

async function loadEvents(db: Db, equipmentId: string): Promise<EquipmentEvent[]> {
  const rows = await db
    .select({
      ev: equipmentEvents,
      userName: periodName(users.name, equipment.propertyId, equipmentEvents.createdAt, equipmentEvents.userId, null),
    })
    .from(equipmentEvents)
    .leftJoin(users, eq(users.id, equipmentEvents.userId))
    .innerJoin(equipment, eq(equipment.id, equipmentEvents.equipmentId))
    .where(eq(equipmentEvents.equipmentId, equipmentId))
    .orderBy(desc(equipmentEvents.createdAt))
    .limit(200);
  return rows.map(({ ev, userName }) => ({
    id: ev.id,
    action: ev.action as EquipmentEventAction,
    changes: ev.changes as EquipmentEvent['changes'],
    userName,
    createdAt: ev.createdAt.toISOString(),
  }));
}

function checkInstalledNotFuture(today: string, installedOn?: string | null) {
  if (installedOn && installedOn > today) {
    throw new AppError('VALIDATION_ERROR', 'A data de instalação não pode estar no futuro.', {
      installedOn: 'A data de instalação não pode estar no futuro.',
    });
  }
}

function checkDates(installedOn?: string | null, warrantyUntil?: string | null) {
  if (installedOn && warrantyUntil && warrantyUntil < installedOn) {
    throw new AppError('VALIDATION_ERROR', 'A garantia não pode acabar antes da instalação.', {
      warrantyUntil: 'A garantia não pode acabar antes da instalação.',
    });
  }
}

/** Campos comparados no registro de alterações (o prestador entra pelo nome). */
const AUDITED = ['name', 'category', 'brand', 'model', 'serialNumber', 'location', 'installedOn', 'warrantyUntil', 'notes'] as const;

/** Equipamentos do imóvel: manual, nota fiscal, garantia, serviços e o registro de alterações. */
export const equipmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  async function roomNames(ids: (string | null)[]) {
    const wanted = ids.filter((id): id is string => !!id);
    const rows = wanted.length ? await db.select({ id: rooms.id, name: rooms.name }).from(rooms).where(inArray(rooms.id, wanted)) : [];
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function requireEquipment(userId: string, id: string, permission: Permission) {
    const row = await db.query.equipment.findFirst({ where: eq(equipment.id, id) });
    return requireItemPermission(db, userId, row, permission, 'Equipamento não encontrado.');
  }

  async function one(id: string, timezone: string) {
    const [item] = await listEquipment(db, eq(equipment.id, id), todayIn(timezone));
    return item!;
  }

  /** Equipamento ativo do mesmo imóvel, para ser o substituto. */
  async function resolveReplacement(item: EquipmentRow, replacedById: string | null | undefined) {
    if (!replacedById) return null;
    const other = await db.query.equipment.findFirst({
      where: and(eq(equipment.id, replacedById), eq(equipment.propertyId, item.propertyId)),
    });
    if (!other || other.id === item.id || other.retiredOn) {
      throw new AppError('VALIDATION_ERROR', 'Escolha um equipamento em uso deste imóvel.', {
        replacedById: 'Escolha um equipamento em uso deste imóvel.',
      });
    }
    return other.id;
  }

  app.get('/properties/:id/equipment', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const member = await requirePermission(db, user.id, req.params.id, 'equipment.view');
    const list = await listEquipment(db, eq(equipment.propertyId, req.params.id), todayIn(user.timezone));
    return { equipment: can(member.role, 'records.view') ? list : list.map(asManual) };
  });

  /** A ficha completa: dados, serviços feitos nele e o registro de alterações. */
  app.get('/equipment/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, role } = await requireEquipment(user.id, req.params.id, 'equipment.view');
    // O inquilino vê o equipamento como manual: sem os serviços (e valores) do histórico do dono.
    if (!can(role, 'records.view')) return { equipment: asManual(await one(item.id, user.timezone)), records: [], events: [], role };
    const [detail, records, events] = await Promise.all([
      one(item.id, user.timezone),
      loadRecords(db, eq(serviceRecords.equipmentId, item.id), 1000, user.id),
      loadEvents(db, item.id),
    ]);
    return { equipment: detail, records, events, role };
  });

  app.post('/properties/:id/equipment', { schema: { params: idParams, body: equipmentInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'equipment.edit');
    if ((await db.$count(equipment, eq(equipment.propertyId, req.params.id))) >= MAX_EQUIPMENT_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_EQUIPMENT_PER_PROPERTY} equipamentos por imóvel atingido.`);
    }
    const { providerId, roomId, ...b } = req.body;
    checkInstalledNotFuture(todayIn(user.timezone), b.installedOn);
    checkDates(b.installedOn, b.warrantyUntil);
    const provider = await resolveProvider(db, req.params.id, providerId);
    const room = (await resolveRoom(db, req.params.id, roomId)) ?? null;
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(equipment)
        .values({
          propertyId: req.params.id,
          name: b.name,
          category: b.category,
          brand: b.brand ?? null,
          model: b.model ?? null,
          serialNumber: b.serialNumber ?? null,
          roomId: room,
          location: b.location ?? null,
          installedOn: b.installedOn ?? null,
          warrantyUntil: b.warrantyUntil ?? null,
          providerId: provider.providerId,
          notes: b.notes ?? null,
        })
        .returning({ id: equipment.id });
      await logEquipmentEvent(tx, row!.id, user.id, 'created');
      return row!.id;
    });
    return reply.status(201).send({ equipment: await one(id, user.timezone) });
  });

  app.patch('/equipment/:id', { schema: { params: idParams, body: updateEquipmentInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item } = await requireEquipment(user.id, req.params.id, 'equipment.edit');
    const { providerId, roomId, ...b } = req.body;
    // Só a data enviada é checada: um registro antigo não bloqueia edições de outros campos.
    checkInstalledNotFuture(todayIn(user.timezone), b.installedOn);
    checkDates(
      b.installedOn !== undefined ? b.installedOn : item.installedOn,
      b.warrantyUntil !== undefined ? b.warrantyUntil : item.warrantyUntil,
    );
    const provider = providerId !== undefined ? await resolveProvider(db, item.propertyId, providerId) : null;
    const room = roomId !== undefined ? ((await resolveRoom(db, item.propertyId, roomId)) ?? null) : undefined;

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of AUDITED) {
      const to = b[key];
      if (to !== undefined && (to ?? null) !== (item[key] ?? null)) changes[key] = { from: item[key] ?? null, to: to ?? null };
    }
    if (provider && provider.providerId !== item.providerId) {
      const before = item.providerId ? await db.query.providers.findFirst({ where: eq(providers.id, item.providerId) }) : null;
      changes.providerName = { from: before?.name ?? null, to: provider.providerName };
    }
    if (room !== undefined && room !== item.roomId) {
      const names = await roomNames([item.roomId, room]);
      changes.roomName = { from: names.get(item.roomId ?? '') ?? null, to: names.get(room ?? '') ?? null };
    }

    await db.transaction(async (tx) => {
      await tx
        .update(equipment)
        .set({ ...b, ...(provider && { providerId: provider.providerId }), ...(room !== undefined && { roomId: room }) })
        .where(eq(equipment.id, item.id));
      if (Object.keys(changes).length > 0) await logEquipmentEvent(tx, item.id, user.id, 'updated', changes);
    });
    return { equipment: await one(item.id, user.timezone) };
  });

  /** Tira de uso: sai da lista ativa e dos avisos, mas a história fica. */
  app.post('/equipment/:id/retire', { schema: { params: idParams, body: retireEquipmentInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item } = await requireEquipment(user.id, req.params.id, 'equipment.edit');
    if (item.retiredOn) throw new AppError('CONFLICT', 'Este equipamento já está fora de uso.');
    const { retiredOn, reason, note } = req.body;
    if (retiredOn > todayIn(user.timezone)) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode estar no futuro.', { retiredOn: 'A data não pode estar no futuro.' });
    }
    if (item.installedOn && retiredOn < item.installedOn) {
      throw new AppError('VALIDATION_ERROR', 'A data não pode ser anterior à instalação.', {
        retiredOn: 'A data não pode ser anterior à instalação.',
      });
    }
    const replacedById = await resolveReplacement(item, reason === 'replaced' ? req.body.replacedById : null);
    await db.transaction(async (tx) => {
      // A condição `retired_on is null` faz o segundo de dois pedidos simultâneos falhar,
      // em vez de gravar a mesma retirada duas vezes no registro de alterações.
      const updated = await tx
        .update(equipment)
        .set({ retiredOn, retiredReason: reason, retiredNote: note ?? null, replacedById })
        .where(and(eq(equipment.id, item.id), isNull(equipment.retiredOn)))
        .returning({ id: equipment.id });
      if (updated.length === 0) throw new AppError('CONFLICT', 'Este equipamento já está fora de uso.');
      await logEquipmentEvent(tx, item.id, user.id, 'retired', { reason, retiredOn });
      // Fora de uso, o aviso de garantia perde o sentido.
      await dismissNotices(tx, { equipmentId: item.id });
    });
    return { equipment: await one(item.id, user.timezone) };
  });

  /** Volta a usar (tirado de uso por engano). */
  app.post('/equipment/:id/reactivate', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { item } = await requireEquipment(user.id, req.params.id, 'equipment.edit');
    if (!item.retiredOn) throw new AppError('CONFLICT', 'Este equipamento já está em uso.');
    await db.transaction(async (tx) => {
      const updated = await tx
        .update(equipment)
        .set({ retiredOn: null, retiredReason: null, retiredNote: null, replacedById: null })
        .where(and(eq(equipment.id, item.id), isNotNull(equipment.retiredOn)))
        .returning({ id: equipment.id });
      if (updated.length === 0) throw new AppError('CONFLICT', 'Este equipamento já está em uso.');
      await logEquipmentEvent(tx, item.id, user.id, 'reactivated');
    });
    return { equipment: await one(item.id, user.timezone) };
  });

  /** Só para o que foi cadastrado por engano, nas primeiras 48h. Depois, tirar de uso. */
  app.delete('/equipment/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item } = await requireEquipment(user.id, req.params.id, 'equipment.edit');
    if (!withinUndoWindow(item.createdAt)) {
      throw new AppError(
        'CONFLICT',
        `Depois de ${EQUIPMENT_UNDO_HOURS} horas, um equipamento não pode ser excluído: marque como fora de uso. Assim a história dele continua no imóvel.`,
      );
    }
    await deleteWithFiles(db, storage, 'equipment_deleted', async (tx) => {
      const files = await tx
        .select({ key: attachments.storageKey })
        .from(attachments)
        .where(eq(attachments.equipmentId, item.id));
      await tx.delete(equipment).where(eq(equipment.id, item.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });
};

/** O equipamento como manual do imóvel (para quem não vê o histórico): sem os serviços e o que custaram. */
function asManual(e: Equipment): Equipment {
  return { ...e, services: { count: 0, lastOn: null, totalCents: 0 }, deletable: false };
}
