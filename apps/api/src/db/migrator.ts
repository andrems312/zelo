import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createDb } from './client';

/** Número fixo e arbitrário que identifica o lock das migrações do Zelo. */
const MIGRATION_LOCK_ID = 7_340_501;

/**
 * Aplica as migrações pendentes. Funciona tanto pelo código-fonte (tsx) quanto
 * pelo build (dist/), procurando a pasta "drizzle" a partir do pacote da API.
 *
 * Com várias réplicas subindo juntas, um lock consultivo do Postgres faz uma esperar a
 * outra: só a primeira aplica; as demais encontram tudo aplicado e seguem.
 */
export async function runMigrations(databaseUrl: string) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../../drizzle'), path.resolve(here, '../drizzle')];
  const migrationsFolder = candidates.find((dir) => existsSync(path.join(dir, 'meta', '_journal.json')));
  if (!migrationsFolder) throw new Error('Pasta de migrações não encontrada.');

  const { db, sql } = createDb(databaseUrl);
  const lockConn = await sql.reserve();
  try {
    await lockConn`SELECT pg_advisory_lock(${MIGRATION_LOCK_ID})`;
    await migrate(db, { migrationsFolder });
  } finally {
    await lockConn`SELECT pg_advisory_unlock(${MIGRATION_LOCK_ID})`.catch(() => {});
    lockConn.release();
    await sql.end();
  }
}
