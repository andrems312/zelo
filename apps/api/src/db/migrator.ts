import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createDb } from './client';

/**
 * Aplica as migrações pendentes. Funciona tanto pelo código-fonte (tsx) quanto
 * pelo build (dist/), procurando a pasta "drizzle" a partir do pacote da API.
 */
export async function runMigrations(databaseUrl: string) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../../drizzle'), path.resolve(here, '../drizzle')];
  const migrationsFolder = candidates.find((dir) => existsSync(path.join(dir, 'meta', '_journal.json')));
  if (!migrationsFolder) throw new Error('Pasta de migrações não encontrada.');

  const { db, sql } = createDb(databaseUrl);
  try {
    await migrate(db, { migrationsFolder });
  } finally {
    await sql.end();
  }
}
