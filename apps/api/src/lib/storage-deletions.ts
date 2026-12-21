import { asc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client';
import { storageDeletions } from '../db/schema';
import type { Storage } from './storage';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** O que apagar do armazenamento: um arquivo ou tudo de um imóvel. */
export type StorageTarget = { key: string } | { prefix: string };

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Só as chaves que o servidor gera: arquivo de um imóvel ou PDF de dossiê. */
const FILE_KEY = new RegExp(`^properties/${UUID}/(${UUID}|dossiers/${UUID})$`);
/** E só o prefixo de um imóvel inteiro: nunca vazio, nunca acima de `properties/<id>`. */
const PROPERTY_PREFIX = new RegExp(`^properties/${UUID}$`);

/** Espera antes de tentar de novo, pela quantidade de falhas: 1h, 6h e depois 24h. */
const RETRY_DELAYS_MS = [60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000];
/** A partir daqui, a falha vira alerta no log (a fila continua tentando). */
export const STUCK_AFTER_ATTEMPTS = 5;

function toRow(target: StorageTarget, reason: string) {
  if ('prefix' in target) {
    if (!PROPERTY_PREFIX.test(target.prefix)) throw new Error(`Prefixo inválido para exclusão: ${target.prefix}`);
    return { key: target.prefix, isPrefix: true, reason };
  }
  if (!FILE_KEY.test(target.key)) throw new Error(`Chave inválida para exclusão: ${target.key}`);
  return { key: target.key, isPrefix: false, reason };
}

/**
 * Grava a ordem de apagar, dentro da transação que remove os dados. Se a transação voltar
 * atrás, a ordem some junto e nenhum arquivo é tocado.
 */
export async function enqueueStorageDeletion(tx: Tx | Db, targets: StorageTarget[], reason: string) {
  if (!targets.length) return [];
  const rows = targets.map((t) => toRow(t, reason));
  const inserted = await tx
    .insert(storageDeletions)
    .values(rows)
    .onConflictDoNothing({ target: storageDeletions.key })
    .returning({ id: storageDeletions.id });
  return inserted.map((r) => r.id);
}

/**
 * Cumpre as ordens vencidas (ou as indicadas em `ids`). Cada ordem que dá certo sai da fila;
 * a que falha fica com o erro e a próxima tentativa marcada. Nunca lança: uma falha do
 * armazenamento não pode desfazer o que já foi confirmado no banco.
 */
export async function processStorageDeletions(
  db: Db,
  storage: Storage,
  opts: { ids?: string[]; now?: Date; limit?: number } = {},
) {
  const now = opts.now ?? new Date();
  if (opts.ids && opts.ids.length === 0) return { deleted: 0, failed: 0, stuck: 0 };
  const due = await db
    .select()
    .from(storageDeletions)
    .where(opts.ids ? inArray(storageDeletions.id, opts.ids) : lte(storageDeletions.nextAttemptAt, now))
    .orderBy(asc(storageDeletions.nextAttemptAt))
    .limit(opts.limit ?? 500);

  let deleted = 0;
  let failed = 0;
  for (const row of due) {
    try {
      if (row.isPrefix) await storage.deletePrefix(row.key);
      else await storage.delete(row.key);
      await db.delete(storageDeletions).where(eq(storageDeletions.id, row.id));
      deleted++;
    } catch (err) {
      failed++;
      const delay = RETRY_DELAYS_MS[Math.min(row.attempts, RETRY_DELAYS_MS.length - 1)]!;
      await db
        .update(storageDeletions)
        .set({
          attempts: sql`${storageDeletions.attempts} + 1`,
          nextAttemptAt: new Date(now.getTime() + delay),
          lastError: String((err as Error)?.message ?? err).slice(0, 500),
        })
        .where(eq(storageDeletions.id, row.id));
    }
  }
  const stuck = await db.$count(storageDeletions, sql`${storageDeletions.attempts} >= ${STUCK_AFTER_ATTEMPTS}`);
  return { deleted, failed, stuck };
}

/**
 * Remove dados do banco e os arquivos ligados a eles com segurança: `work` roda numa transação
 * e devolve o que apagar do armazenamento; as ordens entram na mesma transação; depois do commit,
 * há uma tentativa imediata, e o que falhar fica para o job de limpeza.
 */
export async function deleteWithFiles<T>(
  db: Db,
  storage: Storage,
  reason: string,
  work: (tx: Tx) => Promise<{ files: StorageTarget[]; result: T }>,
): Promise<T> {
  const { ids, result } = await db.transaction(async (tx) => {
    const out = await work(tx);
    return { ids: await enqueueStorageDeletion(tx, out.files, reason), result: out.result };
  });
  await processStorageDeletions(db, storage, { ids });
  return result;
}

export const fileTargets = (keys: string[]): StorageTarget[] => keys.map((key) => ({ key }));
