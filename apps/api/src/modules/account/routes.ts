import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  changePasswordInput,
  deleteAccountInput,
  updatePreferencesInput,
  updateProfileInput,
  type SessionInfo,
} from '@zelo/shared';
import { properties, propertyMembers, sessions, users } from '../../db/schema';
import { anonymizeUserAudit, audit } from '../../lib/audit';
import { hashPassword, verifyPassword } from '../../lib/crypto';
import { passwordChangedMessage } from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { toPublicUser } from '../auth/routes';
import { clearSessionCookie, describeDevice, revokeAllSessions, revokeOtherSessions } from '../auth/sessions';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';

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
      .set({ emailReminders: req.body.emailReminders })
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
      await audit(db, req, 'account_deleted', { userId: user.id });
      await revokeAllSessions(db, user.id);
      // Os imóveis de que a pessoa é dona vão junto, com todos os arquivos (LGPD).
      // Nos imóveis em que ela só participa, sai apenas o vínculo.
      const owned = await db
        .select({ id: propertyMembers.propertyId })
        .from(propertyMembers)
        .where(and(eq(propertyMembers.userId, user.id), eq(propertyMembers.role, 'owner')));
      await deleteWithFiles(db, storage, 'account_deleted', async (tx) => {
        if (owned.length) await tx.delete(properties).where(inArray(properties.id, owned.map((o) => o.id)));
        // A trilha de auditoria fica, mas sem IP, navegador ou e-mail.
        await anonymizeUserAudit(tx, user.id, user.email);
        // As demais tabelas usam ON DELETE CASCADE; a auditoria fica sem vínculo (SET NULL).
        await tx.delete(users).where(eq(users.id, user.id));
        return { files: owned.map((o) => ({ prefix: `properties/${o.id}` })), result: null };
      });
      clearSessionCookie(config, reply);
      return reply.status(204).send();
    },
  );
};
