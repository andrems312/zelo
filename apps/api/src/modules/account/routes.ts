import { and, desc, eq, gt, inArray, isNotNull, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  changePasswordInput,
  deleteAccountInput,
  updatePreferencesInput,
  updateProfileInput,
  type SessionInfo,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { auditEvents, dossiers, issueEvents, notifications, properties, propertyInvites, propertyMembers, sessions, users } from '../../db/schema';
import { closeDossierReceipts, closeReceiptsForPurge, hashMissingDossierPdfs } from '../properties/purge';
import { anonymizeUserAudit, audit } from '../../lib/audit';
import { hashPassword, verifyPassword } from '../../lib/crypto';
import { passwordChangedMessage } from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { leaveOrganizationsForDeletion } from '../organizations/service';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { toPublicUser } from '../auth/routes';
import { clearSessionCookie, describeDevice, revokeOtherSessions } from '../auth/sessions';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Rotas da conta do usuário logado: perfil, segurança e privacidade (LGPD). */
export const accountRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config, mailer, storage } = app;
  app.addHook('onRequest', requireAuth);

  app.patch('/profile', { schema: { body: updateProfileInput } }, async (req) => {
    const { user } = currentAuth(req);
    const [updated] = await db.update(users).set({ name: req.body.name }).where(eq(users.id, user.id)).returning();
    await audit(db, req, 'profile_updated', { userId: user.id });
    return { user: toPublicUser(updated!) };
  });

  app.patch('/preferences', { schema: { body: updatePreferencesInput } }, async (req) => {
    const { user } = currentAuth(req);
    const [updated] = await db
      .update(users)
      .set({
        ...(req.body.emailReminders !== undefined && { emailReminders: req.body.emailReminders }),
        ...(req.body.buildingNotices !== undefined && { buildingNotices: req.body.buildingNotices }),
      })
      .where(eq(users.id, user.id))
      .returning();
    return { user: toPublicUser(updated!) };
  });

  app.post(
    '/password',
    { schema: { body: changePasswordInput }, config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const { user, session } = currentAuth(req);
      const valid = await verifyPassword(user.passwordHash, req.body.currentPassword);
      if (!valid) {
        throw new AppError('VALIDATION_ERROR', 'A senha atual está incorreta.', {
          currentPassword: 'A senha atual está incorreta.',
        });
      }
      if (req.body.currentPassword === req.body.newPassword) {
        throw new AppError('VALIDATION_ERROR', 'A nova senha precisa ser diferente da atual.', {
          newPassword: 'A nova senha precisa ser diferente da atual.',
        });
      }
      await db
        .update(users)
        .set({ passwordHash: await hashPassword(req.body.newPassword) })
        .where(eq(users.id, user.id));
      // Se alguém mais tinha acesso à conta, perde agora.
      await revokeOtherSessions(db, user.id, session.id);
      await audit(db, req, 'password_changed', { userId: user.id });
      await mailer.send(passwordChangedMessage(user.email, user.name, `${config.APP_URL}/esqueci-senha`));
      return reply.status(204).send();
    },
  );

  app.get('/sessions', async (req): Promise<{ sessions: SessionInfo[] }> => {
    const { user, session: current } = currentAuth(req);
    const rows = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, user.id), gt(sessions.expiresAt, new Date())))
      .orderBy(desc(sessions.lastSeenAt));
    return {
      sessions: rows.map((s) => ({
        id: s.id,
        current: s.id === current.id,
        device: describeDevice(s.userAgent),
        ip: s.ip,
        createdAt: s.createdAt.toISOString(),
        lastSeenAt: s.lastSeenAt.toISOString(),
      })),
    };
  });

  app.delete('/sessions/:id', { schema: { params: z.object({ id: z.uuid() }) } }, async (req, reply) => {
    const { user, session: current } = currentAuth(req);
    if (req.params.id === current.id) {
      throw new AppError('VALIDATION_ERROR', 'Para encerrar a sessão atual, use "Sair".');
    }
    // O filtro por userId impede encerrar sessões de outra pessoa.
    const deleted = await db
      .delete(sessions)
      .where(and(eq(sessions.id, req.params.id), eq(sessions.userId, user.id)))
      .returning({ id: sessions.id });
    if (deleted.length === 0) throw errors.notFound('Sessão não encontrada.');
    await audit(db, req, 'session_revoked', { userId: user.id, metadata: { sessionId: req.params.id } });
    return reply.status(204).send();
  });

  app.post('/sessions/revoke-others', async (req, reply) => {
    const { user, session } = currentAuth(req);
    await revokeOtherSessions(db, user.id, session.id);
    await audit(db, req, 'session_revoked', { userId: user.id, metadata: { others: true } });
    return reply.status(204).send();
  });

  app.post(
    '/delete',
    { schema: { body: deleteAccountInput }, config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      if (!(await verifyPassword(user.passwordHash, req.body.password))) {
        throw new AppError('VALIDATION_ERROR', 'Senha incorreta.', { password: 'Senha incorreta.' });
      }
      const now = new Date();
      // Fora da transação (lê do armazenamento): o SHA-256 dos PDFs que vão sair, para que as
      // cópias já baixadas continuem conferíveis. Na transação, a lista é refeita sob trava.
      const before = await accountDeletionTargets(db, user.id);
      await hashMissingDossierPdfs(db, storage, { propertyIds: before.trashed }, now);
      await hashMissingDossierPdfs(db, storage, { dossierIds: before.issued }, now);

      await deleteWithFiles(db, storage, 'account_deleted', async (tx) => {
        // Trava a conta: um aceite de transferência para ela espera esta transação terminar.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('update');
        // E os imóveis dela: uma restauração simultânea espera, e a releitura vê o estado final.
        const owned = await tx
          .select({ id: properties.id, name: properties.name, deletedAt: properties.deletedAt })
          .from(properties)
          .innerJoin(propertyMembers, eq(propertyMembers.propertyId, properties.id))
          .where(and(eq(propertyMembers.userId, user.id), eq(propertyMembers.role, 'owner')))
          .for('update', { of: properties });
        const active = owned.filter((p) => !p.deletedAt);
        if (active.length) {
          const names = active.map((p) => `“${p.name}”`).join(', ');
          throw new AppError(
            'CONFLICT',
            `Antes de excluir a conta, transfira ou exclua ${active.length === 1 ? 'o imóvel' : 'os imóveis'} de que você é proprietário: ${names}.`,
          );
        }
        await leaveOrganizationsForDeletion(tx, user.id, user.email);
        const { trashed, issued } = await accountDeletionTargets(tx, user.id);

        // Imóveis na lixeira: exclusão definitiva agora, como a do fim do prazo.
        const files = await closeReceiptsForPurge(tx, trashed, now);
        if (trashed.length) await tx.delete(properties).where(inArray(properties.id, trashed));

        // Dossiês que a pessoa emitiu em imóveis que já vendeu, fora o que foi junto na entrega:
        // sai o PDF (e o conteúdo); fica o registro mínimo, conferível pelo código.
        if (issued.length) {
          const pdfs = await tx.select({ key: dossiers.storageKey }).from(dossiers).where(inArray(dossiers.id, issued));
          await closeDossierReceipts(tx, { dossierIds: issued }, now);
          await tx.delete(dossiers).where(inArray(dossiers.id, issued));
          files.push(...fileTargets(pdfs.map((p) => p.key)));
        }

        // Convites: sem o e-mail da pessoa; os que ainda estavam abertos para ela deixam de valer.
        await tx
          .update(propertyInvites)
          .set({
            email: null,
            revokedAt: sql`coalesce(${propertyInvites.revokedAt}, case when ${propertyInvites.acceptedAt} is null and ${propertyInvites.declinedAt} is null then ${now.toISOString()}::timestamptz end)`,
          })
          .where(or(eq(propertyInvites.email, user.email), eq(propertyInvites.acceptedById, user.id)));
        // Entregas: o registro fica, sem o nome dela (como vendedora ou como compradora).
        await tx
          .update(propertyInvites)
          .set({ handover: sql`jsonb_set(${propertyInvites.handover}, '{fromName}', 'null'::jsonb)` })
          .where(and(eq(propertyInvites.invitedById, user.id), isNotNull(propertyInvites.handover)));
        await tx
          .update(propertyInvites)
          .set({ handover: sql`jsonb_set(${propertyInvites.handover}, '{toName}', 'null'::jsonb)` })
          .where(and(eq(propertyInvites.acceptedById, user.id), isNotNull(propertyInvites.handover)));

        // Avisos de solicitação que outras pessoas receberam de ações dela: ficam, sem o nome.
        await tx
          .update(notifications)
          .set({ data: sql`jsonb_set(${notifications.data}, '{actorName}', 'null'::jsonb)` })
          .where(
            and(
              eq(notifications.kind, 'issue_update'),
              sql`${notifications.subjectId} in (select ie.id from ${issueEvents} ie where ie.user_id = ${user.id})`,
            ),
          );

        // A trilha de auditoria fica, mas sem IP, navegador ou e-mail.
        await anonymizeUserAudit(tx, user.id, user.email);
        await tx.insert(auditEvents).values({
          action: 'account_deleted',
          userId: user.id,
          metadata: { purgedProperties: trashed.length, removedDossiers: issued.length },
        });
        // Sessões, vínculos e o resto usam ON DELETE CASCADE; a auditoria fica sem vínculo (SET NULL).
        await tx.delete(users).where(eq(users.id, user.id));
        return { files, result: null };
      });
      clearSessionCookie(config, reply);
      return reply.status(204).send();
    },
  );
};

/**
 * O que a exclusão da conta apaga: os imóveis dela que estão na lixeira e os dossiês que ela
 * emitiu em outros imóveis (os que já vendeu), menos os anexados a uma entrega aceita.
 */
async function accountDeletionTargets(db: Db | Tx, userId: string) {
  const trashedRows = await db
    .select({ id: properties.id })
    .from(properties)
    .innerJoin(propertyMembers, eq(propertyMembers.propertyId, properties.id))
    .where(and(eq(propertyMembers.userId, userId), eq(propertyMembers.role, 'owner'), isNotNull(properties.deletedAt)));
  const trashed = trashedRows.map((r) => r.id);
  const issuedRows = await db
    .select({ id: dossiers.id })
    .from(dossiers)
    .where(
      and(
        eq(dossiers.createdById, userId),
        trashed.length ? notInArray(dossiers.propertyId, trashed) : undefined,
        sql`not exists (select 1 from ${propertyInvites} hi
          where hi.dossier_id = ${dossiers.id} and hi.kind = 'transfer' and hi.accepted_at is not null)`,
      ),
    );
  return { trashed, issued: issuedRows.map((r) => r.id) };
}
