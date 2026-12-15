import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { authTokens } from '../../db/schema';
import { generateToken, hashToken } from '../../lib/crypto';

export type TokenPurpose = 'verify_email' | 'reset_password';

const TTL_MS: Record<TokenPurpose, number> = {
  verify_email: 48 * 60 * 60 * 1000, // 48 horas
  reset_password: 60 * 60 * 1000, // 1 hora
};

/** Cria um token de uso único. Tokens anteriores do mesmo tipo são invalidados. */
export async function issueToken(db: Db, userId: string, purpose: TokenPurpose) {
  const token = generateToken();
  await db.transaction(async (tx) => {
    await tx
      .update(authTokens)
      .set({ usedAt: new Date() })
      .where(and(eq(authTokens.userId, userId), eq(authTokens.purpose, purpose), isNull(authTokens.usedAt)));
    await tx.insert(authTokens).values({
      userId,
      purpose,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + TTL_MS[purpose]),
    });
  });
  return token;
}

/**
 * Consome o token de forma atômica: o UPDATE só afeta um token ainda válido,
 * então dois cliques simultâneos no mesmo link não conseguem usá-lo duas vezes.
 */
export async function consumeToken(db: Db, token: string, purpose: TokenPurpose): Promise<string | null> {
  const now = new Date();
  const [row] = await db
    .update(authTokens)
    .set({ usedAt: now })
    .where(
      and(
        eq(authTokens.tokenHash, hashToken(token)),
        eq(authTokens.purpose, purpose),
        isNull(authTokens.usedAt),
        gt(authTokens.expiresAt, now),
      ),
    )
    .returning({ userId: authTokens.userId });
  return row?.userId ?? null;
}
