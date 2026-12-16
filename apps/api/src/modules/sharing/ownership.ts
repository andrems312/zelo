import { and, asc, eq, isNotNull } from 'drizzle-orm';
import type { OwnershipEvent } from '@zelo/shared';
import type { Db } from '../../db/client';
import { properties, propertyInvites } from '../../db/schema';

/**
 * As passagens de dono do imóvel no Zelo, da mais antiga para a mais recente: o cadastro
 * e cada transferência aceita, como as averbações numa matrícula. Só datas: quem foi dono
 * antes não aparece para quem veio depois.
 */
export async function ownershipHistory(db: Db, propertyId: string): Promise<OwnershipEvent[]> {
  const [property, transfers] = await Promise.all([
    db.query.properties.findFirst({ where: eq(properties.id, propertyId), columns: { createdAt: true } }),
    db
      .select({ acceptedAt: propertyInvites.acceptedAt })
      .from(propertyInvites)
      .where(
        and(
          eq(propertyInvites.propertyId, propertyId),
          eq(propertyInvites.kind, 'transfer'),
          isNotNull(propertyInvites.acceptedAt),
        ),
      )
      .orderBy(asc(propertyInvites.acceptedAt), asc(propertyInvites.id)),
  ]);
  if (!property) return [];
  return [
    { kind: 'registered', at: property.createdAt.toISOString() },
    ...transfers.map((t) => ({ kind: 'transferred' as const, at: t.acceptedAt!.toISOString() })),
  ];
}
