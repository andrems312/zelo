import { and, asc, eq, exists, inArray, notInArray, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import type { OnboardingStatus } from '@zelo/shared';
import {
  buildingUnits,
  constructionWarranties,
  dossiers,
  equipment,
  properties,
  propertyDocuments,
  propertyInvites,
  propertyMembers,
  serviceRecords,
  users,
} from '../../db/schema';
import { propertyActiveSql } from '../../lib/access';
import { currentAuth, requireAuth } from '../../plugins/auth';

/**
 * Primeiros passos: calculados a partir do que a pessoa já fez, sem estado extra para manter em dia.
 * Só "fechar a lista" é guardado.
 */
export const onboardingRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  /** Mora de aluguel em algum imóvel do Zelo e não cadastrou um seu. */
  const rentsOnly = async (userId: string) =>
    (await db.$count(
      propertyMembers,
      and(eq(propertyMembers.userId, userId), eq(propertyMembers.role, 'tenant'), propertyActiveSql(propertyMembers.propertyId)),
    )) > 0;

  app.get('/', async (req): Promise<{ onboarding: OnboardingStatus }> => {
    const { user } = currentAuth(req);
    const mine = db
      .select({ id: propertyMembers.propertyId })
      .from(propertyMembers)
      // Ser inquilino ou o profissional de um imóvel não conta como ter cadastrado o seu.
      .where(and(eq(propertyMembers.userId, user.id), notInArray(propertyMembers.role, ['tenant', 'professional']), propertyActiveSql(propertyMembers.propertyId)));
    const owned = db
      .select({ id: propertyMembers.propertyId })
      .from(propertyMembers)
      .where(
        and(eq(propertyMembers.userId, user.id), eq(propertyMembers.role, 'owner'), propertyActiveSql(propertyMembers.propertyId)),
      );

    const [first] = await db
      .select({ id: propertyMembers.propertyId, kind: properties.kind })
      .from(propertyMembers)
      .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
      .where(and(eq(propertyMembers.userId, user.id), notInArray(propertyMembers.role, ['tenant', 'professional']), propertyActiveSql(propertyMembers.propertyId)))
      .orderBy(asc(propertyMembers.createdAt))
      .limit(1);

    const [row] = await db
      .select({
        document: sql<boolean>`${exists(db.select({ x: sql`1` }).from(propertyDocuments).where(inArray(propertyDocuments.propertyId, mine)))}`,
        record: sql<boolean>`${exists(db.select({ x: sql`1` }).from(serviceRecords).where(inArray(serviceRecords.propertyId, mine)))}`,
        equipment: sql<boolean>`${exists(db.select({ x: sql`1` }).from(equipment).where(inArray(equipment.propertyId, mine)))}`,
        shared: sql<boolean>`${exists(
          db
            .select({ x: sql`1` })
            .from(propertyMembers)
            .where(and(inArray(propertyMembers.propertyId, mine), sql`${propertyMembers.userId} <> ${user.id}`)),
        )}`,
        invited: sql<boolean>`${exists(db.select({ x: sql`1` }).from(propertyInvites).where(inArray(propertyInvites.propertyId, owned)))}`,
        dossier: sql<boolean>`${exists(db.select({ x: sql`1` }).from(dossiers).where(inArray(dossiers.propertyId, owned)))}`,
        units: sql<boolean>`${exists(db.select({ x: sql`1` }).from(buildingUnits).where(inArray(buildingUnits.buildingId, mine)))}`,
        link: sql<boolean>`${exists(
          db
            .select({ x: sql`1` })
            .from(buildingUnits)
            .where(and(inArray(buildingUnits.buildingId, mine), sql`${buildingUnits.unitPropertyId} is not null`)),
        )}`,
        residentDocs: sql<boolean>`${exists(
          db
            .select({ x: sql`1` })
            .from(propertyDocuments)
            .where(and(inArray(propertyDocuments.propertyId, mine), eq(propertyDocuments.residentsVisible, true))),
        )}`,
        warranty: sql<boolean>`${exists(
          db.select({ x: sql`1` }).from(constructionWarranties).where(inArray(constructionWarranties.propertyId, mine)),
        )}`,
      })
      .from(sql`(select 1) as one`);

    return {
      onboarding: {
        track: first?.kind === 'building' ? 'building' : !first && (await rentsOnly(user.id)) ? 'tenant' : 'home',
        done: {
          property: Boolean(first),
          email: user.emailVerifiedAt !== null,
          document: row!.document,
          record: row!.record,
          equipment: row!.equipment,
          share: row!.shared || row!.invited,
          dossier: row!.dossier,
          units: row!.units,
          residentDocs: row!.residentDocs,
          link: row!.link,
          warranty: row!.warranty,
        },
        propertyId: first?.id ?? null,
        dismissed: user.onboardingDismissedAt !== null,
      },
    };
  });

  app.post('/dismiss', async (req, reply) => {
    const { user } = currentAuth(req);
    await db.update(users).set({ onboardingDismissedAt: new Date() }).where(eq(users.id, user.id));
    return reply.status(204).send();
  });
};
