import { and, asc, count, eq, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { providerInput, updateProviderInput, type Category, type Permission, type Provider } from '@zelo/shared';
import type { Db } from '../../db/client';
import { providers, serviceRecords, type ProviderRow } from '../../db/schema';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';

const idParams = z.object({ id: z.uuid() });
const MAX_PROVIDERS_PER_PROPERTY = 200;

async function listProviders(db: Db, propertyId: string, onlyId?: string): Promise<Provider[]> {
  // Estatísticas só de registros válidos (anulados não contam).
  const stats = db
    .select({
      providerId: serviceRecords.providerId,
      services: count().as('services'),
      totalCents: sql<number>`coalesce(sum(${serviceRecords.costCents}), 0)`.mapWith(Number).as('total_cents'),
      lastServiceOn: max(serviceRecords.performedOn).as('last_service_on'),
    })
    .from(serviceRecords)
    .where(and(eq(serviceRecords.propertyId, propertyId), isNull(serviceRecords.voidedAt)))
    .groupBy(serviceRecords.providerId)
    .as('stats');

  const rows = await db
    .select({ p: providers, services: stats.services, totalCents: stats.totalCents, lastServiceOn: stats.lastServiceOn })
    .from(providers)
    .leftJoin(stats, eq(stats.providerId, providers.id))
    .where(and(eq(providers.propertyId, propertyId), onlyId ? eq(providers.id, onlyId) : undefined))
    .orderBy(asc(providers.name));

  return rows.map(({ p, services, totalCents, lastServiceOn }) => ({
    ...toProvider(p),
    stats: { services: Number(services ?? 0), totalCents: Number(totalCents ?? 0), lastServiceOn: lastServiceOn ?? null },
  }));
}

function toProvider(p: ProviderRow): Omit<Provider, 'stats'> {
  return {
    id: p.id,
    propertyId: p.propertyId,
    name: p.name,
    phone: p.phone,
    email: p.email,
    specialty: p.specialty as Category | null,
    notes: p.notes,
    rating: p.rating,
  };
}

/** Prestadores de serviço de confiança do imóvel. */
export const providerRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  async function requireProvider(userId: string, id: string, permission: Permission) {
    const row = await db.query.providers.findFirst({ where: eq(providers.id, id) });
    return (await requireItemPermission(db, userId, row, permission, 'Prestador não encontrado.')).item;
  }

  app.get('/properties/:id/providers', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'providers.view');
    return { providers: await listProviders(db, req.params.id) };
  });

  app.post('/properties/:id/providers', { schema: { params: idParams, body: providerInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'providers.edit');
    if ((await db.$count(providers, eq(providers.propertyId, req.params.id))) >= MAX_PROVIDERS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_PROVIDERS_PER_PROPERTY} prestadores por imóvel atingido.`);
    }
    const b = req.body;
    const [row] = await db
      .insert(providers)
      .values({
        propertyId: req.params.id,
        name: b.name,
        phone: b.phone ?? null,
        email: b.email ?? null,
        specialty: b.specialty ?? null,
        notes: b.notes ?? null,
        rating: b.rating ?? null,
      })
      .returning();
    return reply.status(201).send({ provider: (await listProviders(db, req.params.id, row!.id))[0]! });
  });

  app.patch('/providers/:id', { schema: { params: idParams, body: updateProviderInput } }, async (req) => {
    const { user } = currentAuth(req);
    const provider = await requireProvider(user.id, req.params.id, 'providers.edit');
    await db.update(providers).set(req.body).where(eq(providers.id, provider.id));
    return { provider: (await listProviders(db, provider.propertyId, provider.id))[0]! };
  });

  /** Os registros antigos mantêm o nome do prestador (foi copiado), então a prova não muda. */
  app.delete('/providers/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const provider = await requireProvider(user.id, req.params.id, 'providers.edit');
    await db.delete(providers).where(eq(providers.id, provider.id));
    return reply.status(204).send();
  });
};
