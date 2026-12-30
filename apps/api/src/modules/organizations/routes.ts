import { and, asc, count, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  assignTeamInput,
  connectOrganizationInput,
  createOrganizationInput,
  MAX_ORG_MEMBERS,
  MAX_ORGANIZATIONS_PER_USER,
  ORG_INVITE_DAYS,
  orgCan,
  orgInviteInput,
  orgInviteTokenInput,
  monthInput,
  todayIn,
  updateManagementInput,
  updateOrganizationInput,
  updateOrgMemberInput,
  type Organization,
  type OrgInvite,
  type OrgInvitePreview,
  type OrgMember,
  type OrgRole,
} from '@zelo/shared';
import {
  buildingManagements,
  managementAssignments,
  organizationInvites,
  organizationMembers,
  organizations,
  properties,
  propertyMembers,
  users,
} from '../../db/schema';
import { requirePermission } from '../../lib/access';
import { audit } from '../../lib/audit';
import { generateToken, hashToken } from '../../lib/crypto';
import { managementChangedMessage, organizationInviteMessage } from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { requireBuildingKind } from '../buildings/service';
import {
  activeManagement,
  buildingAdministration,
  endManagement,
  generateOrgCode,
  loadManagements,
  portfolio,
  requireOrgMember,
  syncManagementAccess,
  syncOrganization,
} from './service';
import { monthlyReport, renderMonthlyReportPdf } from './report';

const idParams = z.object({ id: z.uuid() });
const memberParams = z.object({ id: z.uuid(), userId: z.uuid() });
const MAX_ORG_INVITES_PER_DAY = 30;

/**
 * Administradoras (docs/ADMINISTRADORAS.md). Do lado da administradora: equipe, convites,
 * carteira e atribuições. Do lado do edifício: o síndico liga pelo código, muda o nível e
 * encerra. Nenhuma rota aqui alcança as unidades.
 */
export const organizationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, mailer, config } = app;

  async function adminEmails(organizationId: string) {
    return db
      .select({ email: users.email })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.role, 'admin')));
  }

  async function toOrganization(orgId: string, myRole: OrgRole): Promise<Organization> {
    const org = (await db.query.organizations.findFirst({ where: eq(organizations.id, orgId) }))!;
    const [b] = await db
      .select({ n: count() })
      .from(buildingManagements)
      .where(and(eq(buildingManagements.organizationId, orgId), isNull(buildingManagements.endedAt)));
    const [m] = await db.select({ n: count() }).from(organizationMembers).where(eq(organizationMembers.organizationId, orgId));
    return {
      id: org.id,
      name: org.name,
      taxId: org.taxId,
      myRole,
      connectCode: orgCan(myRole, 'org.code') ? org.connectCode : null,
      buildings: b?.n ?? 0,
      members: m?.n ?? 0,
      createdAt: org.createdAt.toISOString(),
    };
  }

  // Aceite do convite: a prévia funciona sem login (como a do convite do imóvel).
  app.get(
    '/organization-invites/preview',
    { schema: { querystring: orgInviteTokenInput }, config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (req): Promise<{ invite: OrgInvitePreview }> => {
      const [row] = await db
        .select({ invite: organizationInvites, orgName: organizations.name, invitedByName: users.name })
        .from(organizationInvites)
        .innerJoin(organizations, eq(organizations.id, organizationInvites.organizationId))
        .leftJoin(users, eq(users.id, organizationInvites.invitedById))
        .where(and(eq(organizationInvites.tokenHash, hashToken(req.query.token)), pendingOrgInvite()));
      if (!row) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
      return {
        invite: {
          organizationName: row.orgName,
          role: row.invite.role as OrgRole,
          email: row.invite.email,
          invitedByName: row.invitedByName,
          expiresAt: row.invite.expiresAt.toISOString(),
        },
      };
    },
  );

  await app.register(async (instance) => {
    const scoped = instance.withTypeProvider<ZodTypeProvider>();
    scoped.addHook('onRequest', requireAuth);

    scoped.get('/organizations', async (req): Promise<{ organizations: Organization[] }> => {
      const { user } = currentAuth(req);
      const mine = await db
        .select({ id: organizationMembers.organizationId, role: organizationMembers.role })
        .from(organizationMembers)
        .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
        .where(eq(organizationMembers.userId, user.id))
        .orderBy(asc(organizations.name));
      return { organizations: await Promise.all(mine.map((o) => toOrganization(o.id, o.role as OrgRole))) };
    });

    scoped.post('/organizations', { schema: { body: createOrganizationInput } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const [mine] = await db.select({ n: count() }).from(organizationMembers).where(eq(organizationMembers.userId, user.id));
      if ((mine?.n ?? 0) >= MAX_ORGANIZATIONS_PER_USER) {
        throw errors.forbidden(`Uma conta pode participar de até ${MAX_ORGANIZATIONS_PER_USER} administradoras.`);
      }
      const created = await db.transaction(async (tx) => {
        for (let attempt = 0; ; attempt++) {
          const [org] = await tx
            .insert(organizations)
            .values({ name: req.body.name, taxId: req.body.taxId ?? null, connectCode: generateOrgCode(), createdById: user.id })
            .onConflictDoNothing({ target: organizations.connectCode })
            .returning();
          if (org) {
            await tx.insert(organizationMembers).values({ organizationId: org.id, userId: user.id, role: 'admin' });
            return org;
          }
          if (attempt > 5) throw new AppError('CONFLICT', 'Não foi possível gerar o código. Tente de novo.');
        }
      });
      await audit(db, req, 'organization_created', { userId: user.id, subject: created.id });
      return reply.status(201).send({ organization: await toOrganization(created.id, 'admin') });
    });

    scoped.get('/organizations/:id', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const { role } = await requireOrgMember(db, user.id, req.params.id);
      return { organization: await toOrganization(req.params.id, role) };
    });

    scoped.patch('/organizations/:id', { schema: { params: idParams, body: updateOrganizationInput } }, async (req) => {
      const { user } = currentAuth(req);
      await requireOrgMember(db, user.id, req.params.id, 'org.team');
      const patch: Partial<typeof organizations.$inferInsert> = { updatedAt: new Date() };
      if (req.body.name !== undefined) patch.name = req.body.name;
      if (req.body.taxId !== undefined) patch.taxId = req.body.taxId;
      await db.update(organizations).set(patch).where(eq(organizations.id, req.params.id));
      return { organization: await toOrganization(req.params.id, 'admin') };
    });

    /** Gera outro código: o antigo deixa de valer (os edifícios já ligados continuam). */
    scoped.post('/organizations/:id/code', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      await requireOrgMember(db, user.id, req.params.id, 'org.code');
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          await db.update(organizations).set({ connectCode: generateOrgCode(), updatedAt: new Date() }).where(eq(organizations.id, req.params.id));
          break;
        } catch (e) {
          if (attempt === 5) throw e;
        }
      }
      return { organization: await toOrganization(req.params.id, 'admin') };
    });

    // ---------------------------------------------------------------------
    // Equipe
    // ---------------------------------------------------------------------

    scoped.get('/organizations/:id/members', { schema: { params: idParams } }, async (req): Promise<{ members: OrgMember[]; invites: OrgInvite[] }> => {
      const { user } = currentAuth(req);
      const { role } = await requireOrgMember(db, user.id, req.params.id);
      const admin = orgCan(role, 'org.team');
      const rows = await db
        .select({ userId: users.id, name: users.name, email: users.email, role: organizationMembers.role, joinedAt: organizationMembers.createdAt })
        .from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(eq(organizationMembers.organizationId, req.params.id))
        .orderBy(sql`case ${organizationMembers.role} when 'admin' then 0 when 'manager' then 1 else 2 end`, asc(users.name));
      const access = await db
        .select({ userId: propertyMembers.userId, n: count() })
        .from(propertyMembers)
        .where(eq(propertyMembers.organizationId, req.params.id))
        .groupBy(propertyMembers.userId);
      const accessBy = new Map(access.map((a) => [a.userId, a.n]));
      const invites = admin
        ? await db
            .select({ invite: organizationInvites, invitedByName: users.name })
            .from(organizationInvites)
            .leftJoin(users, eq(users.id, organizationInvites.invitedById))
            .where(and(eq(organizationInvites.organizationId, req.params.id), pendingOrgInvite()))
            .orderBy(desc(organizationInvites.createdAt))
        : [];
      return {
        members: rows.map((r) => ({
          userId: r.userId,
          name: r.name,
          // Os e-mails da equipe ficam com quem administra.
          email: admin || r.userId === user.id ? r.email : '',
          role: r.role as OrgRole,
          joinedAt: r.joinedAt.toISOString(),
          isYou: r.userId === user.id,
          buildings: accessBy.get(r.userId) ?? 0,
        })),
        invites: invites.map(({ invite, invitedByName }) => ({
          id: invite.id,
          email: invite.email,
          role: invite.role as OrgRole,
          invitedByName,
          expiresAt: invite.expiresAt.toISOString(),
          createdAt: invite.createdAt.toISOString(),
        })),
      };
    });

    scoped.post('/organizations/:id/invites', { schema: { params: idParams, body: orgInviteInput } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const { org } = await requireOrgMember(db, user.id, req.params.id, 'org.team');
      const { email, role } = req.body;
      const token = generateToken();
      const invite = await db.transaction(async (tx) => {
        await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, org.id)).for('update');
        const [already] = await tx
          .select({ id: users.id })
          .from(organizationMembers)
          .innerJoin(users, eq(users.id, organizationMembers.userId))
          .where(and(eq(organizationMembers.organizationId, org.id), eq(users.email, email)));
        if (already) throw new AppError('CONFLICT', 'Essa pessoa já está na equipe.', { email: 'Já está na equipe.' });
        const [members] = await tx.select({ n: count() }).from(organizationMembers).where(eq(organizationMembers.organizationId, org.id));
        if ((members?.n ?? 0) >= MAX_ORG_MEMBERS) throw errors.forbidden(`A equipe pode ter até ${MAX_ORG_MEMBERS} pessoas.`);
        const sentToday = await tx.$count(
          organizationInvites,
          and(eq(organizationInvites.invitedById, user.id), gt(organizationInvites.createdAt, sql`now() - interval '1 day'`)),
        );
        if (sentToday >= MAX_ORG_INVITES_PER_DAY) throw errors.rateLimited('Você atingiu o limite de convites por hoje. Tente de novo amanhã.');
        // Um convite pendente por e-mail: o novo substitui o anterior.
        await tx
          .update(organizationInvites)
          .set({ revokedAt: new Date() })
          .where(and(eq(organizationInvites.organizationId, org.id), eq(organizationInvites.email, email), pendingOrgInvite()));
        const [created] = await tx
          .insert(organizationInvites)
          .values({
            organizationId: org.id,
            email,
            role,
            tokenHash: hashToken(token),
            invitedById: user.id,
            expiresAt: new Date(Date.now() + ORG_INVITE_DAYS * 24 * 60 * 60 * 1000),
          })
          .returning();
        return created!;
      });
      const url = `${config.APP_URL}/convite-administradora?token=${encodeURIComponent(token)}`;
      await mailer.send(organizationInviteMessage(email, user.name, org.name, role, url));
      return reply.status(201).send({
        invite: {
          id: invite.id,
          email,
          role,
          invitedByName: user.name,
          expiresAt: invite.expiresAt.toISOString(),
          createdAt: invite.createdAt.toISOString(),
        } satisfies OrgInvite,
      });
    });

    scoped.delete('/organization-invites/:id', { schema: { params: idParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const invite = await db.query.organizationInvites.findFirst({ where: eq(organizationInvites.id, req.params.id) });
      if (!invite) throw errors.notFound('Convite não encontrado.');
      await requireOrgMember(db, user.id, invite.organizationId, 'org.team');
      await db.update(organizationInvites).set({ revokedAt: new Date() }).where(and(eq(organizationInvites.id, invite.id), pendingOrgInvite()));
      return reply.status(204).send();
    });

    scoped.post(
      '/organization-invites/accept',
      { schema: { body: orgInviteTokenInput }, config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
      async (req) => {
        const { user } = currentAuth(req);
        const result = await db.transaction(async (tx) => {
          const invite = await tx.query.organizationInvites.findFirst({
            where: and(eq(organizationInvites.tokenHash, hashToken(req.body.token)), pendingOrgInvite()),
          });
          if (!invite) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
          if (invite.email !== user.email) {
            throw errors.forbidden(`Este convite foi enviado para ${invite.email}. Entre com a conta desse e-mail para aceitá-lo.`);
          }
          await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, invite.organizationId)).for('update');
          const [consumed] = await tx
            .update(organizationInvites)
            .set({ acceptedAt: new Date(), acceptedById: user.id })
            .where(and(eq(organizationInvites.id, invite.id), isNull(organizationInvites.acceptedAt), isNull(organizationInvites.revokedAt)))
            .returning();
          if (!consumed) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
          const [mine] = await tx.select({ n: count() }).from(organizationMembers).where(eq(organizationMembers.userId, user.id));
          if ((mine?.n ?? 0) >= MAX_ORGANIZATIONS_PER_USER) {
            throw errors.forbidden(`Uma conta pode participar de até ${MAX_ORGANIZATIONS_PER_USER} administradoras.`);
          }
          const [inserted] = await tx
            .insert(organizationMembers)
            .values({ organizationId: invite.organizationId, userId: user.id, role: invite.role })
            .onConflictDoNothing()
            .returning();
          if (inserted) await syncOrganization(tx, invite.organizationId);
          return { organizationId: invite.organizationId, alreadyMember: !inserted };
        });
        await audit(db, req, 'organization_invite_accepted', { userId: user.id, subject: result.organizationId });
        return result;
      },
    );

    scoped.patch('/organizations/:id/members/:userId', { schema: { params: memberParams, body: updateOrgMemberInput } }, async (req) => {
      const { user } = currentAuth(req);
      await requireOrgMember(db, user.id, req.params.id, 'org.team');
      await db.transaction(async (tx) => {
        await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, req.params.id)).for('update');
        const target = await tx.query.organizationMembers.findFirst({
          where: and(eq(organizationMembers.organizationId, req.params.id), eq(organizationMembers.userId, req.params.userId)),
        });
        if (!target) throw errors.notFound('Essa pessoa não está na equipe.');
        if (target.role === 'admin' && req.body.role !== 'admin') await requireAnotherAdmin(tx, req.params.id, target.userId);
        await tx
          .update(organizationMembers)
          .set({ role: req.body.role })
          .where(and(eq(organizationMembers.organizationId, req.params.id), eq(organizationMembers.userId, target.userId)));
        await syncOrganization(tx, req.params.id);
      });
      await audit(db, req, 'organization_member_changed', {
        userId: user.id,
        subject: req.params.id,
        metadata: { member: req.params.userId, role: req.body.role },
      });
      return { role: req.body.role };
    });

    /** O administrador tira alguém da equipe; qualquer pessoa pode sair. O acesso aos edifícios sai junto. */
    scoped.delete('/organizations/:id/members/:userId', { schema: { params: memberParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const self = req.params.userId === user.id;
      await requireOrgMember(db, user.id, req.params.id, self ? 'org.view' : 'org.team');
      await db.transaction(async (tx) => {
        await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, req.params.id)).for('update');
        const target = await tx.query.organizationMembers.findFirst({
          where: and(eq(organizationMembers.organizationId, req.params.id), eq(organizationMembers.userId, req.params.userId)),
        });
        if (!target) throw errors.notFound('Essa pessoa não está na equipe.');
        if (target.role === 'admin') await requireAnotherAdmin(tx, req.params.id, target.userId);
        await tx
          .delete(organizationMembers)
          .where(and(eq(organizationMembers.organizationId, req.params.id), eq(organizationMembers.userId, target.userId)));
        await tx
          .delete(managementAssignments)
          .where(
            and(
              eq(managementAssignments.userId, target.userId),
              inArray(
                managementAssignments.managementId,
                tx.select({ id: buildingManagements.id }).from(buildingManagements).where(eq(buildingManagements.organizationId, req.params.id)),
              ),
            ),
          );
        await syncOrganization(tx, req.params.id);
      });
      await audit(db, req, 'organization_member_removed', { userId: user.id, subject: req.params.id, metadata: { member: req.params.userId } });
      return reply.status(204).send();
    });

    // ---------------------------------------------------------------------
    // Carteira e edifícios
    // ---------------------------------------------------------------------

    scoped.get('/organizations/:id/portfolio', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const { role } = await requireOrgMember(db, user.id, req.params.id);
      return { portfolio: await portfolio(db, req.params.id, user.id, role, todayIn(user.timezone)) };
    });

    /** Os vínculos da administradora: os ativos, com a equipe, e os encerrados (só para quem administra). */
    scoped.get('/organizations/:id/managements', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const { role } = await requireOrgMember(db, user.id, req.params.id);
      const rows = await db
        .select({ m: buildingManagements })
        .from(buildingManagements)
        .innerJoin(properties, and(eq(properties.id, buildingManagements.buildingId), isNull(properties.deletedAt)))
        .where(eq(buildingManagements.organizationId, req.params.id))
        .orderBy(asc(properties.name), desc(buildingManagements.startedAt));
      const all = await loadManagements(
        db,
        rows.map((r) => r.m),
      );
      const admin = orgCan(role, 'org.buildings');
      const mine = new Set(
        (
          await db
            .select({ id: managementAssignments.managementId })
            .from(managementAssignments)
            .where(eq(managementAssignments.userId, user.id))
        ).map((r) => r.id),
      );
      const assigned = await db
        .select({ managementId: managementAssignments.managementId, userId: managementAssignments.userId })
        .from(managementAssignments)
        .where(inArray(managementAssignments.managementId, all.length ? all.map((m) => m.id) : ['00000000-0000-4000-8000-000000000000']));
      return {
        managements: all
          .filter((m) => admin || (!m.endedAt && mine.has(m.id)))
          .filter((m) => admin || !m.endedAt)
          .map((m) => ({ ...m, assigned: assigned.filter((a) => a.managementId === m.id).map((a) => a.userId) })),
      };
    });

    /** Quem da equipe cuida do edifício (os administradores já veem todos). */
    scoped.put('/building-managements/:id/team', { schema: { params: idParams, body: assignTeamInput } }, async (req) => {
      const { user } = currentAuth(req);
      const m = await db.query.buildingManagements.findFirst({ where: eq(buildingManagements.id, req.params.id) });
      if (!m?.organizationId || m.endedAt) throw errors.notFound('Vínculo não encontrado.');
      await requireOrgMember(db, user.id, m.organizationId, 'org.buildings');
      const userIds = [...new Set(req.body.userIds)];
      await db.transaction(async (tx) => {
        await tx.select({ id: properties.id }).from(properties).where(eq(properties.id, m.buildingId)).for('update');
        const staff = userIds.length
          ? await tx
              .select({ userId: organizationMembers.userId })
              .from(organizationMembers)
              .where(and(eq(organizationMembers.organizationId, m.organizationId!), inArray(organizationMembers.userId, userIds)))
          : [];
        if (staff.length !== userIds.length) throw new AppError('VALIDATION_ERROR', 'Escolha pessoas da equipe.');
        await tx.delete(managementAssignments).where(eq(managementAssignments.managementId, m.id));
        if (userIds.length) await tx.insert(managementAssignments).values(userIds.map((userId) => ({ managementId: m.id, userId })));
        await syncManagementAccess(tx, m.id);
      });
      await audit(db, req, 'building_management_team_changed', { userId: user.id, subject: m.buildingId, metadata: { count: userIds.length } });
      return { ok: true };
    });

    /** O síndico muda o nível da administradora (gestão ou consulta). */
    scoped.patch('/building-managements/:id', { schema: { params: idParams, body: updateManagementInput } }, async (req) => {
      const { user } = currentAuth(req);
      const m = await db.query.buildingManagements.findFirst({ where: eq(buildingManagements.id, req.params.id) });
      if (!m || m.endedAt) throw errors.notFound('Vínculo não encontrado.');
      await requirePermission(db, user.id, m.buildingId, 'members.manage');
      await db.transaction(async (tx) => {
        await tx.update(buildingManagements).set({ access: req.body.access }).where(eq(buildingManagements.id, m.id));
        await syncManagementAccess(tx, m.id);
      });
      await audit(db, req, 'building_management_changed', { userId: user.id, subject: m.buildingId, metadata: { access: req.body.access } });
      return { administration: await buildingAdministration(db, m.buildingId) };
    });

    /**
     * Encerra o vínculo: pelo síndico (revoked) ou pela própria administradora (left). A equipe
     * perde o acesso; tudo o que ela fez fica no edifício.
     */
    scoped.delete('/building-managements/:id', { schema: { params: idParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const m = await db.query.buildingManagements.findFirst({ where: eq(buildingManagements.id, req.params.id) });
      if (!m || m.endedAt) throw errors.notFound('Vínculo não encontrado.');
      const asOrg = m.organizationId
        ? await db.query.organizationMembers.findFirst({
            where: and(eq(organizationMembers.organizationId, m.organizationId), eq(organizationMembers.userId, user.id)),
          })
        : undefined;
      let reason: 'revoked' | 'left';
      if (asOrg && orgCan(asOrg.role as OrgRole, 'org.buildings')) {
        reason = 'left';
      } else {
        // Quem não é síndico nem administrador da administradora não descobre o vínculo (404).
        const me = await requirePermission(db, user.id, m.buildingId, 'property.view').catch(() => null);
        if (!me) throw errors.notFound('Vínculo não encontrado.');
        await requirePermission(db, user.id, m.buildingId, 'members.manage');
        reason = 'revoked';
      }
      await db.transaction(async (tx) => {
        await tx.select({ id: properties.id }).from(properties).where(eq(properties.id, m.buildingId)).for('update');
        await endManagement(tx, m.id, user.id, reason);
      });
      await audit(db, req, 'building_management_ended', { userId: user.id, subject: m.buildingId, metadata: { reason } });
      if (m.organizationId && reason === 'revoked') {
        const building = await db.query.properties.findFirst({ where: eq(properties.id, m.buildingId) });
        for (const a of await adminEmails(m.organizationId)) {
          await mailer.send(managementChangedMessage(a.email, user.name, building?.name ?? '', m.organizationName, false, `${config.APP_URL}/app/carteira`));
        }
      }
      return reply.status(204).send();
    });

    // ---------------------------------------------------------------------
    // Relatório mensal (de qualquer edifício: síndico, gestão, conselho ou administradora)
    // ---------------------------------------------------------------------

    async function reportFor(userId: string, userName: string, timezone: string, buildingId: string, month: string) {
      const me = await requirePermission(db, userId, buildingId, 'property.view');
      await requireBuildingKind(db, buildingId);
      if (!['owner', 'editor', 'viewer'].includes(me.role)) throw errors.forbidden('O relatório mensal é da gestão do edifício.');
      const org = me.organizationId ? await db.query.organizations.findFirst({ where: eq(organizations.id, me.organizationId) }) : null;
      return monthlyReport(db, buildingId, me.role, month, { name: userName, organizationName: org?.name ?? null }, todayIn(timezone));
    }

    scoped.get('/properties/:id/reports/monthly', { schema: { params: idParams, querystring: monthInput } }, async (req) => {
      const { user } = currentAuth(req);
      return { report: await reportFor(user.id, user.name, user.timezone, req.params.id, req.query.month) };
    });

    scoped.get('/properties/:id/reports/monthly/pdf', { schema: { params: idParams, querystring: monthInput } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const report = await reportFor(user.id, user.name, user.timezone, req.params.id, req.query.month);
      const pdf = await renderMonthlyReportPdf(report);
      const slug = report.building.name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      return reply
        .type('application/pdf')
        .header('content-disposition', `attachment; filename="relatorio-${slug || 'edificio'}-${report.month}.pdf"`)
        .header('cache-control', 'private, no-store')
        .send(pdf);
    });

    // ---------------------------------------------------------------------
    // Lado do edifício
    // ---------------------------------------------------------------------

    scoped.get('/properties/:id/administration', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'members.view');
      await requireBuildingKind(db, req.params.id);
      return { administration: await buildingAdministration(db, req.params.id) };
    });

    /** O síndico confere de quem é o código antes de confirmar. */
    scoped.post(
      '/properties/:id/administration/lookup',
      { schema: { params: idParams, body: connectOrganizationInput }, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
      async (req) => {
        const { user } = currentAuth(req);
        await requirePermission(db, user.id, req.params.id, 'members.manage');
        await requireBuildingKind(db, req.params.id);
        const org = await db.query.organizations.findFirst({ where: eq(organizations.connectCode, req.body.code) });
        if (!org) throw errors.notFound('Nenhuma administradora com esse código. Confira com ela.');
        const [b] = await db
          .select({ n: count() })
          .from(buildingManagements)
          .where(and(eq(buildingManagements.organizationId, org.id), isNull(buildingManagements.endedAt)));
        return { organization: { name: org.name, taxId: org.taxId, buildings: b?.n ?? 0 } };
      },
    );

    scoped.post(
      '/properties/:id/administration',
      { schema: { params: idParams, body: connectOrganizationInput }, config: { rateLimit: { max: 30, timeWindow: '1 hour' } } },
      async (req, reply) => {
        const { user } = currentAuth(req);
        const buildingId = req.params.id;
        await requirePermission(db, user.id, buildingId, 'members.manage');
        await requireBuildingKind(db, buildingId);
        const org = await db.query.organizations.findFirst({ where: eq(organizations.connectCode, req.body.code) });
        if (!org) throw errors.notFound('Nenhuma administradora com esse código. Confira com ela.');
        const replaced = await db.transaction(async (tx) => {
          await tx.select({ id: properties.id }).from(properties).where(eq(properties.id, buildingId)).for('update');
          const current = await activeManagement(tx, buildingId);
          if (current?.organizationId === org.id) {
            throw new AppError('CONFLICT', 'Esta administradora já cuida do edifício. Para mudar o nível, use a aba Administradora.');
          }
          // Trocar de administradora encerra o vínculo anterior; o histórico fica com o edifício.
          if (current) await endManagement(tx, current.id, user.id, 'replaced');
          const [created] = await tx
            .insert(buildingManagements)
            .values({ buildingId, organizationId: org.id, organizationName: org.name, access: req.body.access, grantedById: user.id })
            .returning();
          await syncManagementAccess(tx, created!.id);
          return current ?? null;
        });
        await audit(db, req, 'building_management_granted', {
          userId: user.id,
          subject: buildingId,
          metadata: { organizationId: org.id, access: req.body.access, replaced: replaced?.organizationId ?? null },
        });
        const building = await db.query.properties.findFirst({ where: eq(properties.id, buildingId) });
        for (const a of await adminEmails(org.id)) {
          await mailer.send(managementChangedMessage(a.email, user.name, building?.name ?? '', org.name, true, `${config.APP_URL}/app/carteira`));
        }
        if (replaced?.organizationId) {
          for (const a of await adminEmails(replaced.organizationId)) {
            await mailer.send(
              managementChangedMessage(a.email, user.name, building?.name ?? '', replaced.organizationName, false, `${config.APP_URL}/app/carteira`),
            );
          }
        }
        return reply.status(201).send({ administration: await buildingAdministration(db, buildingId) });
      },
    );
  });
};

function pendingOrgInvite() {
  return and(isNull(organizationInvites.acceptedAt), isNull(organizationInvites.revokedAt), gt(organizationInvites.expiresAt, new Date()));
}

type Tx = Parameters<Parameters<import('../../db/client').Db['transaction']>[0]>[0];
async function requireAnotherAdmin(tx: Tx, organizationId: string, userId: string) {
  const admins = await tx
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.role, 'admin')));
  if (!admins.some((a) => a.userId !== userId)) {
    throw new AppError('CONFLICT', 'A administradora precisa de pelo menos um administrador. Promova outra pessoa antes.');
  }
}
