import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  acceptInviteInput,
  can,
  createInviteInput,
  inviteTokenInput,
  todayIn,
  type TransferOverview,
  createTransferInput,
  INVITE_TTL_DAYS,
  MAX_MEMBERS_PER_PROPERTY,
  MAX_PENDING_INVITES,
  updateMemberInput,
  tenantInviteInput,
  type InvitePreview,
  type MemberRole,
  type PendingInvite,
  type PropertyMember,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  importBatches,
  notifications,
  professionalProfiles,
  organizations,
  properties,
  leases,
  propertyInvites,
  propertyMembers,
  serviceRecords,
  users,
  type PropertyInviteRow,
} from '../../db/schema';
import { historyOnlySql, requirePermission } from '../../lib/access';
import { audit } from '../../lib/audit';
import { generateToken, hashToken } from '../../lib/crypto';
import {
  inviteDeclinedMessage,
  propertyInviteMessage,
  propertyTransferMessage,
  tenantInviteMessage,
  transferCompletedMessage,
  accessEndedMessage,
} from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { isBuildingProperty } from '../buildings/service';
import { ownershipHistory } from './ownership';
import { toProfessionalCard } from '../professionals/service';
import { handoverCounts, transferAttempts, transferPreparation, usableDossier } from './transfer';
import { closeFinanceForTransfer } from '../finance/service';
import { dismissNotices } from '../notifications/dismiss';
import { sealRecord } from '../records/seal';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const idParams = z.object({ id: z.uuid() });
const MAX_INVITES_PER_DAY = 30;
const memberParams = z.object({ id: z.uuid(), userId: z.uuid() });

/** Convites ainda utilizáveis. */
/** Convite ainda válido. Sem e-mail (conta excluída), ele nunca está pendente. */
const pendingInvite = () =>
  and(
    isNotNull(propertyInvites.email),
    isNull(propertyInvites.acceptedAt),
    isNull(propertyInvites.revokedAt),
    isNull(propertyInvites.declinedAt),
    gt(propertyInvites.expiresAt, sql`now()`),
  );

/**
 * Remove pessoas de um imóvel junto com os avisos que elas receberam sobre ele,
 * para que nada do imóvel continue aparecendo para quem saiu.
 */
export async function removeMembers(tx: Tx | Db, propertyId: string, userIds: string[]) {
  if (!userIds.length) return;
  await tx
    .delete(propertyMembers)
    .where(and(eq(propertyMembers.propertyId, propertyId), inArray(propertyMembers.userId, userIds)));
  // Todos os avisos do imóvel (tarefas, garantias, documentos, solicitações) saem junto.
  await tx
    .delete(notifications)
    .where(and(inArray(notifications.userId, userIds), eq(notifications.propertyId, propertyId)));
}

function toPendingInvite(row: PropertyInviteRow & { invitedByName: string | null }): PendingInvite {
  return {
    id: row.id,
    kind: row.kind,
    email: row.email ?? '',
    role: row.role,
    keepAccess: row.keepAccess,
    invitedByName: row.invitedByName,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

export const sharingRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, mailer, config } = app;

  async function memberEmails(propertyId: string) {
    return db
      .select({ userId: users.id, email: users.email, organizationId: propertyMembers.organizationId })
      .from(propertyMembers)
      .innerJoin(users, eq(users.id, propertyMembers.userId))
      .where(eq(propertyMembers.propertyId, propertyId));
  }
  /** A equipe da administradora tem limite próprio e pode ser convidada diretamente. */
  const direct = <T extends { organizationId: string | null }>(rows: T[]) => rows.filter((m) => !m.organizationId);

  /**
   * Cria o convite (ou transferência), substituindo um convite pendente igual para o mesmo e-mail,
   * e envia o e-mail com o link. O token só existe no e-mail.
   */
  async function createInvite(
    propertyId: string,
    inviter: { id: string; name: string },
    data: {
      kind: 'member' | 'transfer';
      email: string;
      role: MemberRole;
      keepAccess: boolean;
      dossierId?: string | null;
      /** Convite de inquilino: o contrato. */
      leaseId?: string | null;
    },
  ) {
    const token = generateToken();
    const row = await db.transaction(async (tx) => {
      // Serializa convites do mesmo imóvel: evita passar dos limites com cliques simultâneos.
      const [property] = await tx.select().from(properties).where(eq(properties.id, propertyId)).for('update');
      const revokeSame =
        data.kind === 'transfer'
          ? and(eq(propertyInvites.propertyId, propertyId), eq(propertyInvites.kind, 'transfer'))
          : and(
              eq(propertyInvites.propertyId, propertyId),
              eq(propertyInvites.kind, 'member'),
              // Um convite de inquilino por contrato: o novo substitui o anterior, para qualquer e-mail.
              data.leaseId ? or(eq(propertyInvites.email, data.email), eq(propertyInvites.leaseId, data.leaseId)) : eq(propertyInvites.email, data.email),
            );
      await tx
        .update(propertyInvites)
        .set({ revokedAt: new Date() })
        .where(
          and(revokeSame, isNull(propertyInvites.acceptedAt), isNull(propertyInvites.revokedAt), isNull(propertyInvites.declinedAt)),
        );

      // Evita que alguém use os convites para disparar e-mails em massa.
      const sentToday = await tx.$count(
        propertyInvites,
        and(eq(propertyInvites.invitedById, inviter.id), gt(propertyInvites.createdAt, sql`now() - interval '1 day'`)),
      );
      if (sentToday >= MAX_INVITES_PER_DAY) {
        throw errors.rateLimited('Você atingiu o limite de convites por hoje. Tente de novo amanhã.');
      }
      const pending = await tx.$count(propertyInvites, and(eq(propertyInvites.propertyId, propertyId), pendingInvite()));
      if (pending >= MAX_PENDING_INVITES) {
        throw errors.forbidden(`Limite de ${MAX_PENDING_INVITES} convites pendentes. Cancele alguns antes de convidar.`);
      }
      const [created] = await tx
        .insert(propertyInvites)
        .values({
          propertyId,
          kind: data.kind,
          email: data.email,
          role: data.role,
          keepAccess: data.keepAccess,
          dossierId: data.dossierId ?? null,
          leaseId: data.leaseId ?? null,
          tokenHash: hashToken(token),
          invitedById: inviter.id,
          expiresAt: new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000),
        })
        .returning();
      return { invite: created!, property: property! };
    });

    const url = `${config.APP_URL}/convite?token=${encodeURIComponent(token)}`;
    await mailer.send(
      data.kind === 'transfer'
        ? propertyTransferMessage(data.email, inviter.name, row.property.name, url)
        : data.role === 'tenant'
          ? tenantInviteMessage(data.email, inviter.name, row.property.name, url)
          : propertyInviteMessage(data.email, inviter.name, row.property.name, data.role as 'editor' | 'viewer' | 'professional', url),
    );
    return toPendingInvite({ ...row.invite, invitedByName: inviter.name });
  }

  // -------------------------------------------------------------------------
  // Rotas do imóvel (precisam de login e de vínculo com o imóvel)
  // -------------------------------------------------------------------------

  await app.register(async (instance) => {
    const scoped = instance.withTypeProvider<ZodTypeProvider>();
    scoped.addHook('onRequest', requireAuth);

    scoped.get('/properties/:id/members', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const me = await requirePermission(db, user.id, req.params.id, 'members.view');
      const rows = await db
        .select({
          userId: users.id,
          name: users.name,
          email: users.email,
          role: propertyMembers.role,
          joinedAt: propertyMembers.createdAt,
          profile: professionalProfiles,
          organizationId: organizations.id,
          organizationName: organizations.name,
        })
        .from(propertyMembers)
        .innerJoin(users, eq(users.id, propertyMembers.userId))
        .leftJoin(professionalProfiles, eq(professionalProfiles.userId, propertyMembers.userId))
        .leftJoin(organizations, eq(organizations.id, propertyMembers.organizationId))
        .where(eq(propertyMembers.propertyId, req.params.id))
        .orderBy(
          sql`case ${propertyMembers.role} when 'owner' then 0 when 'professional' then 1 when 'editor' then 2 else 3 end`,
          asc(users.name),
        );
      const members: PropertyMember[] = rows.map(({ profile, organizationId, organizationName, ...r }) => ({
        ...r,
        organization: organizationId ? { id: organizationId, name: organizationName ?? '' } : null,
        // O perfil só aparece para quem entrou como profissional (não expõe o de um editor qualquer).
        professional: r.role === 'professional' && profile ? toProfessionalCard(r.name, profile) : null,
        // Só o proprietário vê os e-mails de quem tem acesso.
        email: can(me.role, 'members.manage') || r.userId === user.id ? r.email : null,
        joinedAt: r.joinedAt.toISOString(),
        isYou: r.userId === user.id,
      }));
      return { members };
    });

    /** Cadastro e transferências do imóvel, só com as datas: qualquer pessoa com acesso pode ver. */
    scoped.get('/properties/:id/ownership', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'ownership.view', { history: true });
      return { history: await ownershipHistory(db, req.params.id) };
    });

    /** Preparação e acompanhamento da transferência: só o proprietário. */
    scoped.get('/properties/:id/transfer', { schema: { params: idParams } }, async (req): Promise<TransferOverview> => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'transfer.manage');
      // A última transferência aceita marca o início da posse atual: tentativas anteriores
      // (com e-mails de outros interessados) pertencem ao dono anterior e não aparecem.
      const lastAccepted = await db.query.propertyInvites.findFirst({
        where: and(
          eq(propertyInvites.propertyId, req.params.id),
          eq(propertyInvites.kind, 'transfer'),
          isNotNull(propertyInvites.acceptedAt),
        ),
        orderBy: desc(propertyInvites.acceptedAt),
      });
      const [preparation, attempts] = await Promise.all([
        transferPreparation(db, req.params.id, todayIn(user.timezone)),
        transferAttempts(db, req.params.id, lastAccepted?.acceptedAt ?? null),
      ]);
      const received = lastAccepted?.acceptedById === user.id ? lastAccepted : null;
      return {
        preparation,
        attempts,
        received: received ? { at: received.acceptedAt!.toISOString(), handover: received.handover ?? null } : null,
      };
    });

    scoped.get('/properties/:id/invites', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'members.manage');
      const rows = await db
        .select({ invite: propertyInvites, invitedByName: users.name })
        .from(propertyInvites)
        .leftJoin(users, eq(users.id, propertyInvites.invitedById))
        .where(and(eq(propertyInvites.propertyId, req.params.id), pendingInvite()))
        .orderBy(desc(propertyInvites.createdAt));
      return { invites: rows.map((r) => toPendingInvite({ ...r.invite, invitedByName: r.invitedByName })) };
    });

    scoped.post(
      '/properties/:id/invites',
      {
        schema: { params: idParams, body: createInviteInput },
        config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
      },
      async (req, reply) => {
        const { user } = currentAuth(req);
        const propertyId = req.params.id;
        await requirePermission(db, user.id, propertyId, 'members.manage');
        const { email, role } = req.body;

        const current = await memberEmails(propertyId);
        if (direct(current).some((m) => m.email === email)) {
          throw new AppError('CONFLICT', 'Essa pessoa já tem acesso a este imóvel.', { email: 'Já tem acesso.' });
        }
        if (direct(current).length >= MAX_MEMBERS_PER_PROPERTY) {
          throw errors.forbidden(`Um imóvel pode ter até ${MAX_MEMBERS_PER_PROPERTY} pessoas com acesso.`);
        }
        const invite = await createInvite(propertyId, user, { kind: 'member', email, role, keepAccess: false });
        await audit(db, req, 'property_invite_sent', { userId: user.id, subject: propertyId, metadata: { role } });
        return reply.status(201).send({ invite });
      },
    );

    /** Convida o inquilino de um contrato em vigor. Ele entra com o papel de inquilino, ligado ao contrato. */
    scoped.post(
      '/leases/:id/invite',
      {
        schema: { params: idParams, body: tenantInviteInput },
        config: { rateLimit: { max: 20, timeWindow: '1 hour' } },
      },
      async (req, reply) => {
        const { user } = currentAuth(req);
        const lease = await db.query.leases.findFirst({ where: eq(leases.id, req.params.id) });
        if (!lease) throw errors.notFound('Contrato não encontrado.');
        try {
          await requirePermission(db, user.id, lease.propertyId, 'members.manage');
        } catch (err) {
          if ((err as { code?: string }).code === 'NOT_FOUND') throw errors.notFound('Contrato não encontrado.');
          throw err;
        }
        if (lease.status !== 'active') throw new AppError('CONFLICT', 'O contrato foi encerrado.');
        const { email } = req.body;
        const current = await memberEmails(lease.propertyId);
        if (direct(current).some((m) => m.email === email)) {
          throw new AppError('CONFLICT', 'Essa pessoa já tem acesso a este imóvel.', { email: 'Já tem acesso.' });
        }
        if (lease.tenantUserId && current.some((m) => m.userId === lease.tenantUserId)) {
          throw new AppError('CONFLICT', 'O inquilino deste contrato já tem acesso. Remova-o antes de convidar outra pessoa.');
        }
        if (direct(current).length >= MAX_MEMBERS_PER_PROPERTY) {
          throw errors.forbidden(`Um imóvel pode ter até ${MAX_MEMBERS_PER_PROPERTY} pessoas com acesso.`);
        }
        const invite = await createInvite(lease.propertyId, user, { kind: 'member', email, role: 'tenant', keepAccess: false, leaseId: lease.id });
        await audit(db, req, 'property_invite_sent', { userId: user.id, subject: lease.propertyId, metadata: { role: 'tenant' } });
        return reply.status(201).send({ invite });
      },
    );

    scoped.post(
      '/properties/:id/transfer',
      {
        schema: { params: idParams, body: createTransferInput },
        config: { rateLimit: { max: 10, timeWindow: '1 hour' } },
      },
      async (req, reply) => {
        const { user } = currentAuth(req);
        const propertyId = req.params.id;
        await requirePermission(db, user.id, propertyId, 'transfer.manage');
        if (await isBuildingProperty(db, propertyId)) {
          throw new AppError('VALIDATION_ERROR', 'O edifício não é vendido no Zelo. Para trocar o síndico, use "Passar a gestão".');
        }
        if (req.body.email === user.email) {
          throw new AppError('VALIDATION_ERROR', 'Você já é o proprietário.', {
            email: 'Informe o e-mail da conta de quem vai receber o imóvel.',
          });
        }
        const dossierId = req.body.dossierId ?? null;
        if (dossierId && !(await usableDossier(db, propertyId, dossierId))) {
          throw new AppError('VALIDATION_ERROR', 'Este dossiê não pode ser anexado.', {
            dossierId: 'Escolha um dossiê deste imóvel que não esteja revogado nem vencido.',
          });
        }
        const invite = await createInvite(propertyId, user, {
          kind: 'transfer',
          email: req.body.email,
          role: 'owner',
          keepAccess: req.body.keepAccess,
          dossierId,
        });
        await audit(db, req, 'property_transfer_started', {
          userId: user.id,
          subject: propertyId,
          metadata: { keepAccess: req.body.keepAccess, withDossier: Boolean(dossierId) },
        });
        return reply.status(201).send({ invite });
      },
    );

    scoped.delete('/invites/:id', { schema: { params: idParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const invite = await db.query.propertyInvites.findFirst({ where: eq(propertyInvites.id, req.params.id) });
      if (!invite) throw errors.notFound('Convite não encontrado.');
      try {
        await requirePermission(db, user.id, invite.propertyId, invite.kind === 'transfer' ? 'transfer.manage' : 'members.manage');
      } catch (err) {
        if ((err as AppError).code === 'NOT_FOUND') throw errors.notFound('Convite não encontrado.');
        throw err;
      }
      const [canceled] = await db
        .update(propertyInvites)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(propertyInvites.id, invite.id),
            isNull(propertyInvites.acceptedAt),
            isNull(propertyInvites.revokedAt),
            isNull(propertyInvites.declinedAt),
          ),
        )
        .returning({ id: propertyInvites.id });
      if (canceled && invite.kind === 'transfer') {
        await audit(db, req, 'property_transfer_canceled', { userId: user.id, subject: invite.propertyId });
      }
      return reply.status(204).send();
    });

    scoped.patch('/properties/:id/members/:userId', { schema: { params: memberParams, body: updateMemberInput } }, async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'members.manage');
      if (req.params.userId === user.id) {
        throw errors.forbidden('Para deixar de ser o proprietário, transfira o imóvel para outra conta.');
      }
      const target = await db.query.propertyMembers.findFirst({
        where: and(eq(propertyMembers.propertyId, req.params.id), eq(propertyMembers.userId, req.params.userId)),
      });
      if (target?.organizationId) {
        throw new AppError('CONFLICT', 'Este acesso vem da administradora. Mude o nível na aba Administradora do edifício.');
      }
      // O acesso do inquilino vem do contrato: não vira editor nem leitor por aqui.
      if (target?.role === 'tenant') {
        throw new AppError('CONFLICT', 'O acesso do inquilino segue o contrato. Para mudar, remova o acesso e convide de novo.');
      }
      const [updated] = await db
        .update(propertyMembers)
        .set({ role: req.body.role })
        .where(
          and(
            eq(propertyMembers.propertyId, req.params.id),
            eq(propertyMembers.userId, req.params.userId),
            ne(propertyMembers.role, 'owner'),
          ),
        )
        .returning();
      if (!updated) throw errors.notFound('Essa pessoa não tem acesso a este imóvel.');
      return { role: updated.role };
    });

    /** O proprietário remove alguém; qualquer outra pessoa pode remover a si mesma (sair do imóvel). */
    scoped.delete('/properties/:id/members/:userId', { schema: { params: memberParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      const self = req.params.userId === user.id;
      // Sair do imóvel vale também para o ex-proprietário que ficou só com o histórico.
      const me = await requirePermission(db, user.id, propertyId, 'property.view', { history: self });
      if (self && me.role === 'owner') {
        throw errors.forbidden('O proprietário não pode sair do imóvel. Transfira-o ou exclua-o.');
      }
      if (!self && !can(me.role, 'members.manage')) throw errors.forbidden('Só o proprietário pode remover pessoas.');

      const target = await db.query.propertyMembers.findFirst({
        where: and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, req.params.userId)),
      });
      if (!target) throw errors.notFound('Essa pessoa não tem acesso a este imóvel.');
      // A equipe da administradora sai pela atribuição (ou o vínculo inteiro), senão voltaria na próxima sincronização.
      if (target.organizationId) {
        throw new AppError(
          'CONFLICT',
          self
            ? 'Seu acesso vem da administradora. Peça ao administrador dela para tirar você deste edifício.'
            : 'Este acesso vem da administradora. Encerre o vínculo na aba Administradora ou peça a ela para mudar a equipe.',
        );
      }
      await db.transaction(async (tx) => {
        await removeMembers(tx, propertyId, [target.userId]);
        // Inquilino que sai: o contrato continua, sem a conta ligada.
        if (target.role === 'tenant') {
          await tx
            .update(leases)
            .set({ tenantUserId: null })
            .where(and(eq(leases.propertyId, propertyId), eq(leases.tenantUserId, target.userId)));
        }
      });
      await audit(db, req, self ? 'property_left' : 'property_member_removed', {
        userId: user.id,
        subject: propertyId,
      });
      return reply.status(204).send();
    });
  });

  // -------------------------------------------------------------------------
  // Aceite do convite pelo link do e-mail
  // -------------------------------------------------------------------------

  /** Mostra para quem abriu o link do que se trata, antes de entrar ou criar a conta. */
  app.get(
    '/invites/preview',
    {
      schema: { querystring: inviteTokenInput },
      config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
    },
    async (req): Promise<{ invite: InvitePreview }> => {
      const [row] = await db
        .select({ invite: propertyInvites, property: properties, invitedByName: users.name })
        .from(propertyInvites)
        .innerJoin(properties, eq(properties.id, propertyInvites.propertyId))
        .leftJoin(users, eq(users.id, propertyInvites.invitedById))
        .where(and(eq(propertyInvites.tokenHash, hashToken(req.query.token)), pendingInvite(), isNull(properties.deletedAt)));
      if (!row) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
      const recordsCount = await db.$count(
        serviceRecords,
        and(eq(serviceRecords.propertyId, row.property.id), isNotNull(serviceRecords.sealSeq)),
      );
      let handover: InvitePreview['handover'] = null;
      if (row.invite.kind === 'transfer') {
        const dossier = row.invite.dossierId ? await usableDossier(db, row.property.id, row.invite.dossierId) : null;
        handover = { ...(await handoverCounts(db, row.property.id)), dossier: dossier ? { code: dossier.code } : null };
      }
      return {
        invite: {
          kind: row.invite.kind,
          propertyName: row.property.name,
          propertyCity: row.property.city,
          propertyState: row.property.state,
          invitedByName: row.invitedByName,
          email: row.invite.email ?? '',
          role: row.invite.role,
          keepAccess: row.invite.keepAccess,
          expiresAt: row.invite.expiresAt.toISOString(),
          recordsCount,
          handover,
        },
      };
    },
  );

  app.post(
    '/invites/accept',
    {
      onRequest: requireAuth,
      schema: { body: acceptInviteInput },
      config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
    },
    async (req) => {
      const { user } = currentAuth(req);
      const tokenHash = hashToken(req.body.token);

      const result = await db.transaction(async (tx) => {
        // Trava a conta de quem aceita: se ela estiver sendo excluída agora, um espera o outro.
        // Assim a exclusão nunca deixa sem dono um imóvel recebido no mesmo instante.
        const [me] = await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('share');
        if (!me) throw errors.unauthenticated();
        const invite = await tx.query.propertyInvites.findFirst({
          where: and(eq(propertyInvites.tokenHash, tokenHash), pendingInvite()),
        });
        if (!invite) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
        if (invite.email !== user.email) {
          throw errors.forbidden(
            `Este convite foi enviado para ${invite.email}. Entre com a conta desse e-mail para aceitá-lo.`,
          );
        }
        if (invite.kind === 'transfer' && req.body.confirmTransfer !== true) {
          throw new AppError('VALIDATION_ERROR', 'Confirme que revisou o que vai receber antes de aceitar.', {
            confirmTransfer: 'Marque a confirmação para aceitar a transferência.',
          });
        }
        // Trava o imóvel: aceites e convites simultâneos do mesmo imóvel passam um de cada vez.
        const [property] = await tx.select().from(properties).where(eq(properties.id, invite.propertyId)).for('update');
        // Imóvel na lixeira: os convites pendentes já foram cancelados; isto cobre a corrida.
        if (!property || property.deletedAt) {
          throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
        }
        // Consome o convite de forma atômica: o mesmo link não serve duas vezes.
        const [consumed] = await tx
          .update(propertyInvites)
          .set({ acceptedAt: new Date(), acceptedById: user.id })
          .where(
            and(
              eq(propertyInvites.id, invite.id),
              isNull(propertyInvites.acceptedAt),
              isNull(propertyInvites.revokedAt),
              isNull(propertyInvites.declinedAt),
            ),
          )
          .returning();
        if (!consumed) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');

        // O link chegou ao e-mail da pessoa: isso também confirma o endereço.
        if (!user.emailVerifiedAt) {
          await tx.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
        }

        const members = await tx.select().from(propertyMembers).where(eq(propertyMembers.propertyId, invite.propertyId));
        const existing = members.find((m) => m.userId === user.id);

        if (invite.kind === 'member') {
          // Quem tinha acesso pela administradora passa a ter acesso direto, com o papel do convite.
          if (existing?.organizationId && invite.role !== 'tenant') {
            await tx
              .update(propertyMembers)
              .set({ role: invite.role, organizationId: null })
              .where(and(eq(propertyMembers.propertyId, invite.propertyId), eq(propertyMembers.userId, user.id), ne(propertyMembers.role, 'owner')));
            return { kind: 'member' as const, property: property!, alreadyMember: false };
          }
          if (existing) return { kind: 'member' as const, property: property!, alreadyMember: true };
          if (direct(members).length >= MAX_MEMBERS_PER_PROPERTY) {
            throw errors.forbidden(`Este imóvel já tem ${MAX_MEMBERS_PER_PROPERTY} pessoas com acesso.`);
          }
          if (invite.role === 'tenant') {
            // O contrato precisa continuar em vigor; o inquilino fica ligado a ele.
            const lease = invite.leaseId
              ? await tx.query.leases.findFirst({ where: and(eq(leases.id, invite.leaseId), eq(leases.status, 'active')) })
              : undefined;
            if (!lease) throw new AppError('INVALID_TOKEN', 'Este convite não vale mais: o contrato foi encerrado.');
            await tx.update(leases).set({ tenantUserId: user.id }).where(eq(leases.id, lease.id));
          }
          await tx.insert(propertyMembers).values({ propertyId: invite.propertyId, userId: user.id, role: invite.role });
          return { kind: 'member' as const, property: property!, alreadyMember: false };
        }

        // Transferência: o comprador vira proprietário; o histórico e a cadeia de selos seguem intactos.
        const seller = members.find((m) => m.role === 'owner');
        if (!seller || seller.userId !== invite.invitedById) {
          throw new AppError('INVALID_TOKEN', 'Esta transferência não é mais válida: o imóvel mudou de proprietário.');
        }
        // O inquilino continua: a locação segue com o imóvel (o contrato, as vistorias e o acesso dele).
        const tenants = members.filter((m) => m.role === 'tenant' && m.userId !== user.id).map((m) => m.userId);
        const keep = [user.id, ...(invite.keepAccess ? [seller.userId] : []), ...tenants];
        // Sela agora o que o vendedor registrou e ainda esperava o prazo automático: o período dele
        // fecha no aceite, e o novo dono não consegue mais alterar nem excluir esses registros.
        const unsealed = await tx
          .select({ id: serviceRecords.id })
          .from(serviceRecords)
          .where(and(eq(serviceRecords.propertyId, invite.propertyId), isNull(serviceRecords.sealedAt)))
          .orderBy(asc(serviceRecords.createdAt), asc(serviceRecords.id));
        for (const r of unsealed) await sealRecord(tx, r.id);
        // As contas do vendedor (recorrências, contas não pagas, orçamentos) não passam para o comprador.
        await closeFinanceForTransfer(tx, invite.propertyId);
        // Quem compra é o inquilino do contrato em vigor: a locação acaba na compra (ninguém aluga
        // o próprio imóvel). O contrato fica no histórico, encerrado, com o motivo.
        const ownLease = await tx.query.leases.findFirst({
          where: and(
            eq(leases.propertyId, invite.propertyId),
            eq(leases.status, 'active'),
            or(eq(leases.tenantUserId, user.id), sql`lower(${leases.tenantEmail}) = ${user.email.toLowerCase()}`),
          ),
        });
        if (ownLease) {
          const today = todayIn(user.timezone);
          await tx
            .update(leases)
            .set({ status: 'ended', endedOn: today < ownLease.startsOn ? ownLease.startsOn : today, endReason: 'O inquilino comprou o imóvel.' })
            .where(eq(leases.id, ownLease.id));
          await dismissNotices(tx, { leaseId: ownLease.id });
        }
        // Rascunhos e lotes de importação do vendedor não passam: os itens criados ficam, sem o lote.
        await tx.delete(importBatches).where(eq(importBatches.propertyId, invite.propertyId));
        // A conferência dos dados era do dono anterior: o novo dono confere de novo.
        // Sem mexer em updatedAt: a página do dossiê antigo usa essa data para saber se a
        // identificação mudou depois da venda.
        await tx
          .update(properties)
          .set({ dataConfirmedAt: null, dataConfirmedById: null, updatedAt: sql`${properties.updatedAt}` })
          .where(and(eq(properties.id, invite.propertyId), isNotNull(properties.dataConfirmedAt)));
        // O que foi entregue, gravado antes de mexer nos acessos e nunca mais alterado.
        const [counts, sealed, sellerName, dossier] = await Promise.all([
          handoverCounts(tx as unknown as Db, invite.propertyId),
          tx
            .select({ seq: serviceRecords.sealSeq, hash: serviceRecords.sealHash })
            .from(serviceRecords)
            .where(and(eq(serviceRecords.propertyId, invite.propertyId), isNotNull(serviceRecords.sealSeq)))
            .orderBy(desc(serviceRecords.sealSeq))
            .limit(1),
          tx.query.users.findFirst({ where: eq(users.id, seller.userId), columns: { name: true } }),
          invite.dossierId ? usableDossier(tx as unknown as Db, invite.propertyId, invite.dossierId, invite.id) : null,
        ]);
        await tx
          .update(propertyInvites)
          .set({
            handover: {
              fromName: sellerName?.name ?? null,
              toName: user.name,
              keptAccess: invite.keepAccess,
              removedMembers: members.filter((m) => !keep.includes(m.userId) && m.userId !== seller.userId).length,
              sealedRecords: sealed[0]?.seq ?? 0,
              headHash: sealed[0]?.hash ?? null,
              documents: counts.documents,
              equipment: counts.equipment,
              openRequests: counts.openRequests,
              dossierCode: dossier?.code ?? null,
            },
          })
          .where(eq(propertyInvites.id, invite.id));
        // Quem sai (editores, leitores e um ex-dono que via só o histórico) é avisado depois do commit.
        const leavingIds = members.map((m) => m.userId).filter((id) => !keep.includes(id) && id !== seller.userId);
        const leaving = leavingIds.length
          ? await tx
              .select({ email: users.email, name: users.name, formerOwner: sql<boolean>`${historyOnlySql(propertyMembers)}` })
              .from(propertyMembers)
              .innerJoin(users, eq(users.id, propertyMembers.userId))
              .where(and(eq(propertyMembers.propertyId, invite.propertyId), inArray(propertyMembers.userId, leavingIds)))
          : [];
        await removeMembers(
          tx,
          invite.propertyId,
          members.map((m) => m.userId).filter((id) => !keep.includes(id)),
        );
        if (invite.keepAccess) {
          await tx
            .update(propertyMembers)
            .set({ role: 'viewer' })
            .where(and(eq(propertyMembers.propertyId, invite.propertyId), eq(propertyMembers.userId, seller.userId)));
          // Quem vendeu fica só com o histórico: avisos do imóvel (tarefas, documentos, solicitações)
          // passam a ser do novo dono.
          await tx
            .delete(notifications)
            .where(and(eq(notifications.userId, seller.userId), eq(notifications.propertyId, invite.propertyId)));
        }
        if (existing) {
          await tx
            .update(propertyMembers)
            .set({ role: 'owner' })
            .where(and(eq(propertyMembers.propertyId, invite.propertyId), eq(propertyMembers.userId, user.id)));
        } else {
          await tx.insert(propertyMembers).values({ propertyId: invite.propertyId, userId: user.id, role: 'owner' });
        }
        // Convites do dono anterior perdem a validade.
        await tx
          .update(propertyInvites)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(propertyInvites.propertyId, invite.propertyId),
              isNull(propertyInvites.acceptedAt),
              isNull(propertyInvites.revokedAt),
              isNull(propertyInvites.declinedAt),
            ),
          );
        const sellerUser = await tx.query.users.findFirst({ where: eq(users.id, seller.userId) });
        return {
          kind: 'transfer' as const,
          property: property!,
          alreadyMember: false,
          seller: sellerUser,
          keptAccess: invite.keepAccess,
          leaving,
        };
      });

      if (result.kind === 'transfer') {
        await audit(db, req, 'property_transferred', {
          userId: user.id,
          subject: result.property.id,
          metadata: { from: result.seller?.id ?? null },
        });
        if (result.seller) {
          await mailer.send(
            transferCompletedMessage(
              result.seller.email,
              result.seller.name,
              user.name,
              result.property.name,
              result.keptAccess,
              `${config.APP_URL}/app`,
            ),
          );
        }
        // Uma falha de e-mail não desfaz a transferência, que já foi gravada.
        for (const person of result.leaving) {
          await mailer
            .send(accessEndedMessage(person.email, person.name, result.property.name, Boolean(person.formerOwner), `${config.APP_URL}/app`))
            .catch((err: unknown) => req.log.error({ err }, 'Falha ao avisar quem perdeu o acesso na transferência'));
        }
      } else if (!result.alreadyMember) {
        await audit(db, req, 'property_invite_accepted', { userId: user.id, subject: result.property.id });
      }
      return { propertyId: result.property.id, kind: result.kind };
    },
  );

  /**
   * Recusar pelo link do e-mail, com ou sem conta: ter o link basta, como para ignorar o e-mail.
   * Nada muda no imóvel; quem convidou é avisado e pode enviar outro.
   */
  app.post(
    '/invites/decline',
    {
      schema: { body: inviteTokenInput },
      config: { rateLimit: { max: 20, timeWindow: '15 minutes' } },
    },
    async (req, reply) => {
      const [declined] = await db
        .update(propertyInvites)
        .set({ declinedAt: new Date() })
        .where(and(eq(propertyInvites.tokenHash, hashToken(req.body.token)), pendingInvite()))
        .returning();
      if (!declined) throw new AppError('INVALID_TOKEN', 'Este convite expirou, foi cancelado ou já foi usado.');
      await audit(db, req, declined.kind === 'transfer' ? 'property_transfer_declined' : 'property_invite_declined', {
        userId: req.auth?.user.id ?? null,
        subject: declined.propertyId,
      });
      const [inviter, property] = await Promise.all([
        declined.invitedById ? db.query.users.findFirst({ where: eq(users.id, declined.invitedById) }) : undefined,
        db.query.properties.findFirst({ where: eq(properties.id, declined.propertyId), columns: { id: true, name: true } }),
      ]);
      if (inviter && property) {
        const url =
          declined.kind === 'transfer'
            ? `${config.APP_URL}/app/imoveis/${property.id}/transferencia`
            : `${config.APP_URL}/app/imoveis/${property.id}`;
        await mailer.send(inviteDeclinedMessage(inviter.email, inviter.name, declined.email ?? '', property.name, declined.kind, url));
      }
      return reply.status(204).send();
    },
  );
};
