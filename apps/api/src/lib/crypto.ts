import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';

/** Parâmetros Argon2id recomendados pela OWASP (19 MiB, 2 iterações). */
const ARGON2_OPTIONS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 } as const;

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(passwordHash: string, password: string): Promise<boolean> {
  try {
    return await verify(passwordHash, password);
  } catch {
    return false;
  }
}

/**
 * Hash usado quando o e-mail não existe, para que o login leve o mesmo tempo
 * com ou sem conta cadastrada (evita descobrir e-mails pela latência).
 */
let dummyHash: Promise<string> | undefined;
export function getDummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  return dummyHash;
}

/** Token opaco e imprevisível (256 bits), seguro para URL e cookie. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Guardamos só o SHA-256 dos tokens: um vazamento do banco não dá acesso às contas. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
