import { createHash } from 'node:crypto';
import { and, asc, eq, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { dossierReceipts, dossiers } from '../../db/schema';
import type { Storage } from '../../lib/storage';

/** SHA-256 de um arquivo guardado, lido em partes; null se ele não existir ou não puder ser lido. */
export async function storedSha256(storage: Storage, key: string): Promise<string | null> {
  const hash = createHash('sha256');
  try {
    for await (const chunk of storage.get(key)) hash.update(chunk as Buffer);
  } catch {
    return null;
  }
  return hash.digest('hex');
}

/**
 * Registra o SHA-256 do PDF dos dossiês emitidos antes da conferência existir, a partir do arquivo
 * guardado. A fonte fica marcada como `backfill`, com a data do cálculo: o hash prova que a cópia é
 * igual ao arquivo guardado no Zelo naquela data, não na emissão. Pode rodar quantas vezes for
 * preciso: só preenche o que está vazio, e um arquivo que não pôde ser lido fica para a próxima.
 */
export async function backfillDossierPdfHashes(db: Db, storage: Storage, opts: { limit?: number; now?: Date } = {}) {
  const pending = await db
    .select({ code: dossierReceipts.code, storageKey: dossiers.storageKey })
    .from(dossierReceipts)
    .innerJoin(dossiers, eq(dossiers.id, dossierReceipts.dossierId))
    .where(isNull(dossierReceipts.pdfSha256))
    .orderBy(asc(dossierReceipts.issuedAt))
    .limit(opts.limit ?? 200);

  let hashed = 0;
  let unreadable = 0;
  for (const p of pending) {
    const sha = await storedSha256(storage, p.storageKey);
    if (!sha) {
      unreadable++;
      continue;
    }
    const updated = await db
      .update(dossierReceipts)
      .set({ pdfSha256: sha, pdfSha256Source: 'backfill', pdfSha256RecordedAt: opts.now ?? new Date() })
      .where(and(eq(dossierReceipts.code, p.code), isNull(dossierReceipts.pdfSha256)))
      .returning({ code: dossierReceipts.code });
    hashed += updated.length;
  }
  return { hashed, unreadable, remaining: Math.max(0, pending.length - hashed) };
}

/**
 * Fim da guarda do registro mínimo: 5 anos depois da emissão (`retain_until`). Só sai o registro
 * que já não tem dossiê (imóvel excluído, conta excluída): enquanto o dossiê existe, o próprio
 * dossiê responde pelo código (como vencido, depois do prazo). Depois disso, o código passa a ser
 * desconhecido. Em lotes, para não segurar o banco; pode rodar quantas vezes for preciso.
 */
export async function pruneExpiredReceipts(db: Db, opts: { now?: Date; limit?: number } = {}) {
  const now = opts.now ?? new Date();
  const expired = db
    .select({ code: dossierReceipts.code })
    .from(dossierReceipts)
    .where(and(isNull(dossierReceipts.dossierId), lt(dossierReceipts.retainUntil, now)))
    .limit(opts.limit ?? 1000);
  const deleted = await db
    .delete(dossierReceipts)
    .where(sql`${dossierReceipts.code} in (${expired})`)
    .returning({ code: dossierReceipts.code });
  return { deleted: deleted.length };
}
