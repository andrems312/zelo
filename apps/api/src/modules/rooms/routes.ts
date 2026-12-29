import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  createRoomsInput,
  MAX_ROOMS_PER_PROPERTY,
  reorderRoomsInput,
  roomInput,
  updateRoomInput,
  type Permission,
  type Room,
  type RoomKind,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { equipment, issues, rooms, serviceRecords, type RoomRow } from '../../db/schema';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';

const idParams = z.object({ id: z.uuid() });

/** Ambientes com o que há em cada um: equipamentos em uso, serviços válidos e solicitações abertas. */
async function listRooms(db: Db, propertyId: string, onlyId?: string): Promise<Room[]> {
  // Qualificado à mão: numa consulta de uma tabela só, o Drizzle escreveria só "id", que nas
  // subconsultas seria o id da outra tabela.
  const roomId = sql.raw('"rooms"."id"');
  const rows = await db
    .select({
      r: rooms,
      equipment: sql<number>`(select count(*) from ${equipment} e where e.room_id = ${roomId} and e.retired_on is null)`.mapWith(
        Number,
      ),
      records: sql<number>`(select count(*) from ${serviceRecords} s where s.room_id = ${roomId} and s.voided_at is null)`.mapWith(
        Number,
      ),
      lastServiceOn: sql<
        string | null
      >`(select max(s.performed_on)::text from ${serviceRecords} s where s.room_id = ${roomId} and s.voided_at is null)`,
      openIssues: sql<number>`(select count(*) from ${issues} i where i.room_id = ${roomId} and i.resolved_at is null)`.mapWith(
        Number,
      ),
    })
    .from(rooms)
    .where(and(eq(rooms.propertyId, propertyId), onlyId ? eq(rooms.id, onlyId) : undefined))
    .orderBy(asc(rooms.position), asc(rooms.name));
  return rows.map(({ r, equipment, records, lastServiceOn, openIssues }) => ({
    ...toRoom(r),
    counts: { equipment, records, openIssues },
    lastServiceOn,
  }));
}

function toRoom(r: RoomRow): Omit<Room, 'counts' | 'lastServiceOn'> {
  return {
    id: r.id,
    propertyId: r.propertyId,
    name: r.name,
    kind: r.kind as RoomKind,
    floor: r.floor,
    notes: r.notes,
    position: r.position,
  };
}

const sameName = (a: string, b: string) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }) === 0;

/** Ambientes do imóvel: organizam equipamentos, serviços e solicitações por lugar. */
export const roomRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  async function requireRoom(userId: string, id: string, permission: Permission) {
    const row = await db.query.rooms.findFirst({ where: eq(rooms.id, id) });
    return (await requireItemPermission(db, userId, row, permission, 'Ambiente não encontrado.')).item;
  }

  async function existing(propertyId: string) {
    return db.select({ id: rooms.id, name: rooms.name, position: rooms.position }).from(rooms).where(eq(rooms.propertyId, propertyId));
  }

  function assertUniqueName(list: { id: string; name: string }[], name: string, exceptId?: string) {
    if (list.some((r) => r.id !== exceptId && sameName(r.name, name))) {
      throw new AppError('VALIDATION_ERROR', 'Já existe um ambiente com esse nome.', {
        name: 'Use outro nome (ex.: "Banheiro da suíte").',
      });
    }
  }

  app.get('/properties/:id/rooms', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'rooms.view');
    return { rooms: await listRooms(db, req.params.id) };
  });

  app.post('/properties/:id/rooms', { schema: { params: idParams, body: roomInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'rooms.edit');
    const list = await existing(propertyId);
    if (list.length >= MAX_ROOMS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_ROOMS_PER_PROPERTY} ambientes por imóvel atingido.`);
    }
    assertUniqueName(list, req.body.name);
    const [row] = await db
      .insert(rooms)
      .values({
        propertyId,
        name: req.body.name,
        kind: req.body.kind,
        floor: req.body.floor ?? null,
        notes: req.body.notes ?? null,
        position: Math.max(-1, ...list.map((r) => r.position)) + 1,
      })
      .returning({ id: rooms.id });
    return reply.status(201).send({ room: (await listRooms(db, propertyId, row!.id))[0]! });
  });

  /** Vários de uma vez (os sugeridos no cadastro). Nomes que já existem são pulados. */
  app.post('/properties/:id/rooms/batch', { schema: { params: idParams, body: createRoomsInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'rooms.edit');
    const list = await existing(propertyId);
    const fresh: { name: string; kind: RoomKind }[] = [];
    for (const room of req.body.rooms) {
      if (![...list, ...fresh].some((r) => sameName(r.name, room.name))) fresh.push(room);
    }
    if (list.length + fresh.length > MAX_ROOMS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_ROOMS_PER_PROPERTY} ambientes por imóvel atingido.`);
    }
    const start = Math.max(-1, ...list.map((r) => r.position)) + 1;
    if (fresh.length) {
      await db.insert(rooms).values(fresh.map((r, i) => ({ propertyId, name: r.name, kind: r.kind, position: start + i })));
    }
    return reply.status(201).send({ rooms: await listRooms(db, propertyId) });
  });

  app.post('/properties/:id/rooms/order', { schema: { params: idParams, body: reorderRoomsInput } }, async (req) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'rooms.edit');
    const ids = [...new Set(req.body.ids)];
    const owned = ids.length
      ? await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.propertyId, propertyId), inArray(rooms.id, ids)))
      : [];
    if (owned.length !== ids.length) throw new AppError('VALIDATION_ERROR', 'Ambiente não encontrado.');
    await db.transaction(async (tx) => {
      for (const [position, id] of ids.entries()) await tx.update(rooms).set({ position }).where(eq(rooms.id, id));
    });
    return { rooms: await listRooms(db, propertyId) };
  });

  app.patch('/rooms/:id', { schema: { params: idParams, body: updateRoomInput } }, async (req) => {
    const { user } = currentAuth(req);
    const room = await requireRoom(user.id, req.params.id, 'rooms.edit');
    if (req.body.name !== undefined) assertUniqueName(await existing(room.propertyId), req.body.name, room.id);
    await db.update(rooms).set(req.body).where(eq(rooms.id, room.id));
    return { room: (await listRooms(db, room.propertyId, room.id))[0]! };
  });

  /** Equipamentos, serviços e solicitações do ambiente ficam no imóvel, só sem ambiente. */
  app.delete('/rooms/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const room = await requireRoom(user.id, req.params.id, 'rooms.edit');
    await db.delete(rooms).where(eq(rooms.id, room.id));
    return reply.status(204).send();
  });
};
