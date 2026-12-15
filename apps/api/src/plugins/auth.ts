import fp from 'fastify-plugin';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Session, User } from '../db/schema';
import { errors } from '../lib/errors';
import { resolveSession, sessionCookieName, setSessionCookie } from '../modules/auth/sessions';

declare module 'fastify' {
  interface FastifyRequest {
    auth: { user: User; session: Session } | null;
  }
}

/** Lê o cookie de sessão em toda requisição e expõe `request.auth`. */
export const authPlugin = fp(async (app) => {
  app.decorateRequest('auth', null);

  app.addHook('onRequest', async (req, reply) => {
    const token = req.cookies[sessionCookieName(app.config)];
    if (!token) return;
    const result = await resolveSession(app.db, token);
    if (!result) return;
    req.auth = { user: result.user, session: result.session };
    if (result.renewedExpiresAt) setSessionCookie(app.config, reply, token, result.renewedExpiresAt);
  });
});

/** preHandler para rotas que exigem login. */
export async function requireAuth(req: FastifyRequest, _reply: FastifyReply) {
  if (!req.auth) throw errors.unauthenticated();
}

/** Garante que a rota só roda autenticada e devolve o usuário tipado. */
export function currentAuth(req: FastifyRequest) {
  if (!req.auth) throw errors.unauthenticated();
  return req.auth;
}
