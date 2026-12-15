import { and, eq, gt, lt, ne } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from '../../config';
import type { Db } from '../../db/client';
import { sessions, users, type Session, type User } from '../../db/schema';
import { generateToken, hashToken } from '../../lib/crypto';

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias
/** Intervalo mínimo entre renovações da sessão, para não escrever no banco a cada requisição. */
const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000; // 1 hora

export function sessionCookieName(config: Config) {
  // O prefixo __Host- obriga o navegador a só aceitar o cookie via HTTPS, no domínio exato e path "/".
  return config.isProduction ? '__Host-zelo_session' : 'zelo_session';
}

export async function createSession(db: Db, req: FastifyRequest, userId: string) {
  const token = generateToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const [session] = await db
    .insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      ip: req.ip,
      userAgent: req.headers['user-agent']?.slice(0, 500),
      expiresAt,
    })
    .returning();
  return { token, session: session!, expiresAt };
}

export function setSessionCookie(config: Config, reply: FastifyReply, token: string, expiresAt: Date) {
  reply.setCookie(sessionCookieName(config), token, {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export function clearSessionCookie(config: Config, reply: FastifyReply) {
  reply.clearCookie(sessionCookieName(config), {
    httpOnly: true,
    secure: config.isProduction,
    sameSite: 'lax',
    path: '/',
  });
}

/**
 * Valida o token do cookie. Sessões em uso são renovadas (expiração deslizante),
 * então quem usa o app com frequência não precisa entrar de novo.
 */
export async function resolveSession(
  db: Db,
  token: string,
): Promise<{ session: Session; user: User; renewedExpiresAt?: Date } | null> {
  const now = new Date();
  const rows = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;

  if (now.getTime() - row.session.lastSeenAt.getTime() > SESSION_TOUCH_INTERVAL_MS) {
    const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
    await db.update(sessions).set({ lastSeenAt: now, expiresAt }).where(eq(sessions.id, row.session.id));
    return { ...row, session: { ...row.session, lastSeenAt: now, expiresAt }, renewedExpiresAt: expiresAt };
  }
  return row;
}

export async function revokeSession(db: Db, sessionId: string) {
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export async function revokeOtherSessions(db: Db, userId: string, keepSessionId: string) {
  await db.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId)));
}

export async function revokeAllSessions(db: Db, userId: string) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function deleteExpiredSessions(db: Db) {
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()));
}

/** Descrição legível do dispositivo a partir do User-Agent, sem biblioteca externa. */
export function describeDevice(userAgent: string | null): string {
  if (!userAgent) return 'Dispositivo desconhecido';
  const ua = userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /SamsungBrowser\//.test(ua)
        ? 'Samsung Internet'
        : /Firefox\//.test(ua)
          ? 'Firefox'
          : /Chrome\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : null;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? 'iOS'
    : /Android/.test(ua)
      ? 'Android'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X|Macintosh/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  if (browser && os) return `${browser} no ${os}`;
  return browser ?? os ?? 'Dispositivo desconhecido';
}
