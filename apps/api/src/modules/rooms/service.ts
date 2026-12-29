import { and, eq } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { equipment, rooms } from '../../db/schema';
import { AppError } from '../../lib/errors';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** Confere que o ambiente é do imóvel. `undefined` (campo ausente) passa adiante sem mudar nada. */
export async function resolveRoom(db: Executor, propertyId: string, roomId: string | null | undefined) {
  if (!roomId) return roomId;
  const item = await db.query.rooms.findFirst({
    where: and(eq(rooms.id, roomId), eq(rooms.propertyId, propertyId)),
    columns: { id: true },
  });
  if (!item) throw new AppError('VALIDATION_ERROR', 'Ambiente não encontrado.', { roomId: 'Escolha um ambiente da lista.' });
  return item.id;
}

/**
 * Ambiente de um item novo: o escolhido ou, sem escolha, o do equipamento ligado a ele
 * (o conserto do chuveiro fica no banheiro onde o chuveiro está).
 */
export async function roomForNewItem(
  db: Executor,
  propertyId: string,
  roomId: string | null | undefined,
  equipmentId: string | null | undefined,
): Promise<string | null> {
  if (roomId !== undefined) return (await resolveRoom(db, propertyId, roomId)) ?? null;
  if (!equipmentId) return null;
  const item = await db.query.equipment.findFirst({ where: eq(equipment.id, equipmentId), columns: { roomId: true } });
  return item?.roomId ?? null;
}
