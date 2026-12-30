import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  connectProfessionalInput,
  MAX_MEMBERS_PER_PROPERTY,
  professionalProfileInput,
  todayIn,
  type ProfessionalDashboard,
} from '@zelo/shared';
import { professionalProfiles, properties, propertyMembers, users } from '../../db/schema';
import { requirePermission } from '../../lib/access';
import { audit } from '../../lib/audit';
import { professionalConnectedMessage } from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { generateConnectCode, professionalClients, toMyProfile, toProfessionalCard } from './service';

const idParams = z.object({ id: z.uuid() });

/**
 * Área do profissional. O perfil é autocadastro: qualquer conta pode criar o seu. O acesso aos
 * imóveis continua nas mãos do proprietário, que convida pelo e-mail ou usa o código de conexão
 * que o profissional passou.
 */
export const professionalRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, mailer, config } = app;
  app.addHook('onRequest', requireAuth);

  const findProfile = (userId: string) => db.query.professionalProfiles.findFirst({ where: eq(professionalProfiles.userId, userId) });

  /** Um código novo, sem repetir um que já existe (a chance é mínima, mas o índice é único). */
  async function freshCode() {
    for (;;) {
      const code = generateConnectCode();
      const taken = await db.query.professionalProfiles.findFirst({ where: eq(professionalProfiles.connectCode, code), columns: { userId: true } });
      if (!taken) return code;
    }
  }

  app.get('/professional/profile', async (req) => {
    const { user } = currentAuth(req);
    const row = await findProfile(user.id);
    return { profile: row ? toMyProfile(row) : null };
  });

  app.put('/professional/profile', { schema: { body: professionalProfileInput } }, async (req) => {
    const { user } = currentAuth(req);
    const b = req.body;
    const values = {
      profession: b.profession,
      council: b.council,
      registryNumber: b.council === 'none' ? null : (b.registryNumber ?? null),
      registryState: b.council === 'none' ? null : (b.registryState ?? null),
      company: b.company ?? null,
      phone: b.phone ?? null,
      specialties: b.specialties ?? null,
    };
    const existing = await findProfile(user.id);
    const [row] = existing
      ? await db.update(professionalProfiles).set(values).where(eq(professionalProfiles.userId, user.id)).returning()
      : await db
          .insert(professionalProfiles)
          .values({ userId: user.id, ...values, connectCode: await freshCode() })
          .returning();
    return { profile: toMyProfile(row!) };
  });

  /** Troca o código (passou para a pessoa errada). Quem já deu acesso continua com acesso. */
  app.post('/professional/profile/code', async (req) => {
    const { user } = currentAuth(req);
    if (!(await findProfile(user.id))) throw errors.notFound('Crie o perfil profissional primeiro.');
    const [row] = await db
      .update(professionalProfiles)
      .set({ connectCode: await freshCode() })
      .where(eq(professionalProfiles.userId, user.id))
      .returning();
    return { profile: toMyProfile(row!) };
  });

  app.get('/professional/dashboard', async (req): Promise<ProfessionalDashboard> => {
    const { user } = currentAuth(req);
    const [row, clients] = await Promise.all([findProfile(user.id), professionalClients(db, user.id, todayIn(user.timezone))]);
    const all = clients.flatMap((c) => c.properties);
    return {
      profile: row ? toMyProfile(row) : null,
      clients,
      totals: {
        properties: all.length,
        overdue: all.reduce((s, p) => s + p.overdue, 0),
        openIssues: all.reduce((s, p) => s + p.openIssues, 0),
        draftInspections: all.reduce((s, p) => s + p.draftInspections, 0),
      },
    };
  });

  /**
   * O proprietário confere quem é o dono do código antes de dar acesso. O código vai no corpo,
   * não na URL, para não ficar em históricos; a taxa baixa impede tentar códigos às cegas.
   */
  app.post(
    '/professional/lookup',
    { schema: { body: connectProfessionalInput }, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req) => {
      const { user } = currentAuth(req);
      const row = await db
        .select({ profile: professionalProfiles, name: users.name })
        .from(professionalProfiles)
        .innerJoin(users, eq(users.id, professionalProfiles.userId))
        .where(eq(professionalProfiles.connectCode, req.body.code))
        .limit(1);
      const found = row[0];
      if (!found) throw errors.notFound('Nenhum profissional com esse código. Confira com quem passou.');
      return { professional: toProfessionalCard(found.name, found.profile), isYou: found.profile.userId === user.id };
    },
  );

  /** Dá acesso ao imóvel, como profissional, a quem passou o código. */
  app.post(
    '/properties/:id/professionals',
    { schema: { params: idParams, body: connectProfessionalInput }, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      await requirePermission(db, user.id, propertyId, 'members.manage');
      const found = await db
        .select({ profile: professionalProfiles, name: users.name, email: users.email })
        .from(professionalProfiles)
        .innerJoin(users, eq(users.id, professionalProfiles.userId))
        .where(eq(professionalProfiles.connectCode, req.body.code))
        .limit(1);
      const pro = found[0];
      if (!pro) throw errors.notFound('Nenhum profissional com esse código. Confira com quem passou.');
      if (pro.profile.userId === user.id) throw new AppError('CONFLICT', 'Esse é o seu próprio código.', { code: 'É o seu código.' });

      const property = await db.transaction(async (tx) => {
        // A mesma trava dos convites: evita passar do limite com cliques simultâneos.
        const [p] = await tx.select().from(properties).where(eq(properties.id, propertyId)).for('update');
        const current = await tx
          .select({ userId: propertyMembers.userId, organizationId: propertyMembers.organizationId })
          .from(propertyMembers)
          .where(eq(propertyMembers.propertyId, propertyId));
        if (current.some((m) => m.userId === pro.profile.userId)) {
          throw new AppError('CONFLICT', 'Essa pessoa já tem acesso a este imóvel. Para mudar o papel dela, use a lista de pessoas.', {
            code: 'Já tem acesso.',
          });
        }
        if (current.filter((m) => !m.organizationId).length >= MAX_MEMBERS_PER_PROPERTY) {
          throw errors.forbidden(`Um imóvel pode ter até ${MAX_MEMBERS_PER_PROPERTY} pessoas com acesso.`);
        }
        await tx.insert(propertyMembers).values({ propertyId, userId: pro.profile.userId, role: 'professional' });
        return p!;
      });
      await audit(db, req, 'property_professional_connected', { userId: user.id, subject: propertyId, metadata: { professionalId: pro.profile.userId } });
      await mailer.send(professionalConnectedMessage(pro.email, user.name, property.name, `${config.APP_URL}/app/profissional`));
      return reply.status(201).send({ professional: toProfessionalCard(pro.name, pro.profile) });
    },
  );

  /** Quem é o profissional de cada imóvel do proprietário (para mostrar na lista de pessoas). */
  app.get('/properties/:id/professionals', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'records.view');
    const rows = await db
      .select({ profile: professionalProfiles, name: users.name })
      .from(propertyMembers)
      .innerJoin(users, eq(users.id, propertyMembers.userId))
      .innerJoin(professionalProfiles, eq(professionalProfiles.userId, propertyMembers.userId))
      .where(and(eq(propertyMembers.propertyId, req.params.id), eq(propertyMembers.role, 'professional')));
    return { professionals: rows.map((r) => toProfessionalCard(r.name, r.profile)) };
  });
};
