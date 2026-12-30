import { and, count, eq, gt, sql } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  forgotPasswordInput,
  loginInput,
  registerInput,
  resetPasswordInput,
  verifyEmailInput,
  type PublicUser,
} from '@zelo/shared';
import { auditEvents, users, type User } from '../../db/schema';
import { audit } from '../../lib/audit';
import { getDummyPasswordHash, hashPassword, verifyPassword } from '../../lib/crypto';
import { resetPasswordMessage, verifyEmailMessage } from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { requireAuth } from '../../plugins/auth';
import { clearSessionCookie, createSession, revokeAllSessions, revokeSession, setSessionCookie } from './sessions';
import { consumeToken, issueToken } from './tokens';

/** Limite por conta: após 8 falhas em 15 minutos, o login daquele e-mail fica bloqueado temporariamente. */
const MAX_FAILED_LOGINS = 8;
const FAILED_LOGIN_WINDOW_MS = 15 * 60 * 1000;

export function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    emailVerified: user.emailVerifiedAt !== null,
    emailReminders: user.emailReminders,
    buildingNotices: user.buildingNotices,
    createdAt: user.createdAt.toISOString(),
  };
}

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config, mailer } = app;
  const strictLimit = { rateLimit: { max: 10, timeWindow: '1 minute' } };
  const emailLimit = { rateLimit: { max: 5, timeWindow: '15 minutes' } };

  async function sendVerification(user: User) {
    const token = await issueToken(db, user.id, 'verify_email');
    const url = `${config.APP_URL}/verificar-email?token=${encodeURIComponent(token)}`;
    await mailer.send(verifyEmailMessage(user.email, user.name, url));
  }

  app.post('/register', { schema: { body: registerInput }, config: strictLimit }, async (req, reply) => {
    const { name, email, password } = req.body;

    const existing = await db.query.users.findFirst({ where: eq(users.email, email), columns: { id: true } });
    if (existing) {
      throw new AppError('CONFLICT', 'Já existe uma conta com este e-mail.', {
        email: 'Já existe uma conta com este e-mail. Tente entrar ou recuperar a senha.',
      });
    }

    const passwordHash = await hashPassword(password);
    let user: User;
    try {
      [user] = (await db
        .insert(users)
        .values({ name, email, passwordHash, termsAcceptedAt: new Date() })
        .returning()) as [User];
    } catch (err) {
      // Corrida entre dois cadastros simultâneos com o mesmo e-mail.
      if ((err as { code?: string }).code === '23505') {
        throw new AppError('CONFLICT', 'Já existe uma conta com este e-mail.');
      }
      throw err;
    }

    const { token, expiresAt } = await createSession(db, req, user.id);
    setSessionCookie(config, reply, token, expiresAt);
    await audit(db, req, 'register', { userId: user.id });
    await sendVerification(user);

    return reply.status(201).send({ user: toPublicUser(user) });
  });

  app.post('/login', { schema: { body: loginInput }, config: strictLimit }, async (req, reply) => {
    const { email, password } = req.body;

    const [failed] = await db
      .select({ value: count() })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.action, 'login_failed'),
          eq(auditEvents.subject, email),
          gt(auditEvents.createdAt, new Date(Date.now() - FAILED_LOGIN_WINDOW_MS)),
        ),
      );
    if ((failed?.value ?? 0) >= MAX_FAILED_LOGINS) {
      throw errors.rateLimited(
        'Muitas tentativas de login para esta conta. Aguarde 15 minutos ou redefina sua senha.',
      );
    }

    const user = await db.query.users.findFirst({ where: eq(users.email, email) });
    // Sempre verificamos um hash, exista ou não a conta, para o tempo de resposta ser o mesmo.
    const valid = await verifyPassword(user?.passwordHash ?? (await getDummyPasswordHash()), password);

    if (!user || !valid) {
      await audit(db, req, 'login_failed', { userId: user?.id, subject: email });
      throw new AppError('INVALID_CREDENTIALS', 'E-mail ou senha incorretos.');
    }

    const { token, expiresAt } = await createSession(db, req, user.id);
    setSessionCookie(config, reply, token, expiresAt);
    await audit(db, req, 'login', { userId: user.id });
    return { user: toPublicUser(user) };
  });

  app.post('/logout', async (req, reply) => {
    if (req.auth) {
      await revokeSession(db, req.auth.session.id);
      await audit(db, req, 'logout', { userId: req.auth.user.id });
    }
    clearSessionCookie(config, reply);
    return reply.status(204).send();
  });

  app.get('/me', { onRequest: requireAuth }, async (req) => {
    return { user: toPublicUser(req.auth!.user) };
  });

  /** Como /me, mas responde 200 com user: null para visitantes (sem erro no console do navegador). */
  app.get('/session', async (req) => {
    return { user: req.auth ? toPublicUser(req.auth.user) : null };
  });

  app.post('/verify-email', { schema: { body: verifyEmailInput }, config: strictLimit }, async (req) => {
    const userId = await consumeToken(db, req.body.token, 'verify_email');
    if (!userId) {
      throw new AppError('INVALID_TOKEN', 'Este link de confirmação é inválido ou expirou. Peça um novo.');
    }
    const [user] = await db
      .update(users)
      .set({ emailVerifiedAt: new Date() })
      .where(eq(users.id, userId))
      .returning();
    await audit(db, req, 'email_verified', { userId });
    return { user: toPublicUser(user!) };
  });

  app.post('/resend-verification', { onRequest: requireAuth, config: emailLimit }, async (req, reply) => {
    const { user } = req.auth!;
    if (!user.emailVerifiedAt) await sendVerification(user);
    return reply.status(204).send();
  });

  app.post('/forgot-password', { schema: { body: forgotPasswordInput }, config: emailLimit }, async (req, reply) => {
    const user = await db.query.users.findFirst({ where: eq(users.email, req.body.email) });
    if (user) {
      const token = await issueToken(db, user.id, 'reset_password');
      const url = `${config.APP_URL}/redefinir-senha?token=${encodeURIComponent(token)}`;
      await mailer.send(resetPasswordMessage(user.email, user.name, url));
      await audit(db, req, 'password_reset_requested', { userId: user.id });
    }
    // Mesma resposta com ou sem conta: não revelamos quais e-mails estão cadastrados.
    return reply.status(204).send();
  });

  app.post('/reset-password', { schema: { body: resetPasswordInput }, config: strictLimit }, async (req, reply) => {
    const userId = await consumeToken(db, req.body.token, 'reset_password');
    if (!userId) {
      throw new AppError('INVALID_TOKEN', 'Este link de redefinição é inválido ou expirou. Peça um novo.');
    }
    const passwordHash = await hashPassword(req.body.password);
    // Quem recebeu o link no e-mail provou ser dono dele: aproveitamos para confirmá-lo.
    await db
      .update(users)
      .set({ passwordHash, emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
      .where(eq(users.id, userId));
    await revokeAllSessions(db, userId);
    clearSessionCookie(config, reply);
    await audit(db, req, 'password_reset', { userId });
    return reply.status(204).send();
  });
};
