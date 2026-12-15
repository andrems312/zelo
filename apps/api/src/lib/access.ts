import { and, eq } from 'drizzle-orm';
import type { MemberRole } from '@zelo/shared';
import type { Db } from '../db/client';
import { maintenanceTasks, propertyMembers, type MaintenanceTaskRow } from '../db/schema';
import { errors } from './errors';

const RANK: Record<MemberRole, number> = { viewer: 1, editor: 2, owner: 3 };

/**
 * Garante que o usuário tem pelo menos `minRole` no imóvel.
 * Quem não é membro recebe 404 (e não 403), para não revelar que o imóvel existe.
 */
export async function requirePropertyRole(db: Db, userId: string, propertyId: string, minRole: MemberRole) {
  const member = await db.query.propertyMembers.findFirst({
    where: and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, userId)),
  });
  if (!member) throw errors.notFound('Imóvel não encontrado.');
  if (RANK[member.role] < RANK[minRole]) {
    throw errors.forbidden(
      minRole === 'owner'
        ? 'Só o proprietário pode fazer isso.'
        : 'Você tem acesso só de leitura a este imóvel.',
    );
  }
  return member;
}

/** Busca a tarefa e confere o acesso ao imóvel dela numa única etapa. */
export async function requireTaskRole(
  db: Db,
  userId: string,
  taskId: string,
  minRole: MemberRole,
): Promise<{ task: MaintenanceTaskRow; role: MemberRole }> {
  const task = await db.query.maintenanceTasks.findFirst({ where: eq(maintenanceTasks.id, taskId) });
  if (!task) throw errors.notFound('Tarefa não encontrada.');
  try {
    const member = await requirePropertyRole(db, userId, task.propertyId, minRole);
    return { task, role: member.role };
  } catch (err) {
    // Mesmo comportamento para tarefa inexistente e tarefa de imóvel alheio.
    if ((err as { code?: string }).code === 'NOT_FOUND') throw errors.notFound('Tarefa não encontrada.');
    throw err;
  }
}

/**
 * Confere o acesso a qualquer item que pertença a um imóvel (registro, anexo, equipamento...).
 * Item inexistente e item de imóvel alheio dão a mesma resposta 404.
 */
export async function requireItemRole<T extends { propertyId: string }>(
  db: Db,
  userId: string,
  item: T | undefined,
  minRole: MemberRole,
  notFoundMessage: string,
): Promise<{ item: T; role: MemberRole }> {
  if (!item) throw errors.notFound(notFoundMessage);
  try {
    const member = await requirePropertyRole(db, userId, item.propertyId, minRole);
    return { item, role: member.role };
  } catch (err) {
    if ((err as { code?: string }).code === 'NOT_FOUND') throw errors.notFound(notFoundMessage);
    throw err;
  }
}
