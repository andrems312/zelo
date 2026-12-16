import { asc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { equipmentInput, todayIn, updateEquipmentInput, warrantyStatus, type Attachment, type Category, type Equipment } from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, equipment, providers } from '../../db/schema';
import { requireItemRole, requirePropertyRole } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { resolveProvider, toAttachment } from '../records/service';

const idParams = z.object({ id: z.uuid() });
const MAX_EQUIPMENT_PER_PROPERTY = 300;

async function listEquipment(db: Db, where: ReturnType<typeof eq>, today: string): Promise<Equipment[]> {
  const rows = await db
    .select({ e: equipment, providerName: providers.name })
    .from(equipment)
    .leftJoin(providers, eq(providers.id, equipment.providerId))
    .where(where)
    .orderBy(asc(equipment.name));
  const ids = rows.map((r) => r.e.id);
  const files = ids.length
    ? await db.select().from(attachments).where(inArray(attachments.equipmentId, ids)).orderBy(asc(attachments.createdAt))
    : [];
  const byItem = new Map<string, Attachment[]>();
  for (const f of files) byItem.set(f.equipmentId!, [...(byItem.get(f.equipmentId!) ?? []), toAttachment(f)]);

  return rows.map(({ e, providerName }) => ({
    id: e.id,
    propertyId: e.propertyId,
    name: e.name,
    category: e.category as Category,
    brand: e.brand,
    model: e.model,
    serialNumber: e.serialNumber,
    location: e.location,
    installedOn: e.installedOn,
    warrantyUntil: e.warrantyUntil,
    warranty: warrantyStatus(e.warrantyUntil, today),
    providerId: e.providerId,
    providerName,
    notes: e.notes,
    attachments: byItem.get(e.id) ?? [],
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

/** Equipamentos do imóvel, com manual, nota fiscal e garantia. */
export const equipmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  async function requireEquipment(userId: string, id: string, minRole: 'viewer' | 'editor') {
    const row = await db.query.equipment.findFirst({ where: eq(equipment.id, id) });
    return (await requireItemRole(db, userId, row, minRole, 'Equipamento não encontrado.')).item;
  }

  app.get('/properties/:id/equipment', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'viewer');
    return { equipment: await listEquipment(db, eq(equipment.propertyId, req.params.id), todayIn(user.timezone)) };
  });

  app.post('/properties/:id/equipment', { schema: { params: idParams, body: equipmentInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'editor');
    if ((await db.$count(equipment, eq(equipment.propertyId, req.params.id))) >= MAX_EQUIPMENT_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_EQUIPMENT_PER_PROPERTY} equipamentos por imóvel atingido.`);
    }
    const { providerId, ...b } = req.body;
    checkInstalledNotFuture(todayIn(user.timezone), b.installedOn);
    checkDates(b.installedOn, b.warrantyUntil);
    const provider = await resolveProvider(db, req.params.id, providerId);
    const [row] = await db
      .insert(equipment)
      .values({
        propertyId: req.params.id,
        name: b.name,
        category: b.category,
        brand: b.brand ?? null,
        model: b.model ?? null,
        serialNumber: b.serialNumber ?? null,
        location: b.location ?? null,
        installedOn: b.installedOn ?? null,
        warrantyUntil: b.warrantyUntil ?? null,
        providerId: provider.providerId,
        notes: b.notes ?? null,
      })
      .returning({ id: equipment.id });
    const [created] = await listEquipment(db, eq(equipment.id, row!.id), todayIn(user.timezone));
    return reply.status(201).send({ equipment: created! });
  });

  app.patch('/equipment/:id', { schema: { params: idParams, body: updateEquipmentInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireEquipment(user.id, req.params.id, 'editor');
    const { providerId, ...b } = req.body;
    // Só a data enviada é checada: um registro antigo não bloqueia edições de outros campos.
    checkInstalledNotFuture(todayIn(user.timezone), b.installedOn);
    checkDates(
      b.installedOn !== undefined ? b.installedOn : item.installedOn,
      b.warrantyUntil !== undefined ? b.warrantyUntil : item.warrantyUntil,
    );
    const provider = providerId !== undefined ? { providerId: (await resolveProvider(db, item.propertyId, providerId)).providerId } : {};
    await db
      .update(equipment)
      .set({ ...b, ...provider })
      .where(eq(equipment.id, item.id));
    const [updated] = await listEquipment(db, eq(equipment.id, item.id), todayIn(user.timezone));
    return { equipment: updated! };
  });

  app.delete('/equipment/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireEquipment(user.id, req.params.id, 'editor');
    const files = await db
      .select({ key: attachments.storageKey })
      .from(attachments)
      .where(eq(attachments.equipmentId, item.id));
    await db.delete(equipment).where(eq(equipment.id, item.id));
    await Promise.all(files.map((f) => storage.delete(f.key)));
    return reply.status(204).send();
  });
};
