import { and, asc, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { auditEvents, dossierReceipts, dossiers, properties } from '../../db/schema';
import type { Storage } from '../../lib/storage';
import { deleteWithFiles, type StorageTarget } from '../../lib/storage-deletions';
import { storedSha256 } from '../dossiers/receipts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Antes de apagar os PDFs de um imóvel: registra o SHA-256 dos que ainda não têm (dossiês antigos),
 * para que uma cópia já baixada continue conferível depois. Fonte `backfill`, como no job diário.
 * Um arquivo que não pôde ser lido fica sem hash: a exclusão segue, e o registro mínimo continua.
 */
export async function hashMissingDossierPdfs(db: Db, storage: Storage, propertyIds: string[], now = new Date()) {
  if (!propertyIds.length) return { hashed: 0, unreadable: 0 };
  const pending = await db
    .select({ code: dossierReceipts.code, storageKey: dossiers.storageKey })
    .from(dossierReceipts)
    .innerJoin(dossiers, eq(dossiers.id, dossierReceipts.dossierId))
    .where(and(inArray(dossiers.propertyId, propertyIds), isNull(dossierReceipts.pdfSha256)));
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
      .set({ pdfSha256: sha, pdfSha256Source: 'backfill', pdfSha256RecordedAt: now })
      .where(and(eq(dossierReceipts.code, p.code), isNull(dossierReceipts.pdfSha256)))
      .returning({ code: dossierReceipts.code });
    hashed += updated.length;
  }
  return { hashed, unreadable };
}

/**
 * Dentro da transação que apaga imóveis: fecha o registro mínimo de cada dossiê deles, congelando
 * a revogação e o prazo que valiam. Depois do DELETE, o vínculo com o dossiê vira null (SET NULL)
 * e a página pública passa a mostrar só a autenticidade, como "removido". Devolve o que apagar do
 * armazenamento (todos os arquivos dos imóveis, PDFs dos dossiês incluídos).
 */
export async function closeReceiptsForPurge(tx: Tx, propertyIds: string[], now: Date): Promise<StorageTarget[]> {
  if (!propertyIds.length) return [];
  await tx.execute(sql`
    update ${dossierReceipts}
    set closed_at = ${now.toISOString()}, final_revoked_at = ${dossiers.revokedAt}, final_expires_at = ${dossiers.expiresAt}
    from ${dossiers}
    where ${dossierReceipts.dossierId} = ${dossiers.id} and ${inArray(dossiers.propertyId, propertyIds)}
      and ${dossierReceipts.closedAt} is null`);
  return propertyIds.map((id) => ({ prefix: `properties/${id}` }));
}

/**
 * Exclusão definitiva dos imóveis cuja lixeira venceu. Cada imóvel vai numa transação própria,
 * travado com SKIP LOCKED: se outra instância já está nele, ou a proprietária restaurou no último
 * instante, ele fica de fora. Os arquivos saem pela fila de exclusão (com novas tentativas).
 */
export async function purgeTrashedProperties(
  db: Db,
  storage: Storage,
  opts: { now?: Date; limit?: number; propertyIds?: string[] } = {},
) {
  const now = opts.now ?? new Date();
  const due = and(isNotNull(properties.deletedAt), lte(properties.purgeAfter, now));
  const candidates = await db
    .select({ id: properties.id })
    .from(properties)
    .where(and(due, opts.propertyIds ? inArray(properties.id, opts.propertyIds) : undefined))
    .orderBy(asc(properties.purgeAfter))
    .limit(opts.limit ?? 50);

  let purged = 0;
  let skipped = 0;
  for (const { id } of candidates) {
    await hashMissingDossierPdfs(db, storage, [id], now);
    const done = await deleteWithFiles(db, storage, 'property_purged', async (tx) => {
      const [locked] = await tx
        .select({ id: properties.id, deletedAt: properties.deletedAt, deletedById: properties.deletedById })
        .from(properties)
        .where(and(eq(properties.id, id), due))
        .for('update', { skipLocked: true });
      if (!locked) return { files: [], result: false };
      const dossierCount = await tx.$count(dossiers, eq(dossiers.propertyId, id));
      const files = await closeReceiptsForPurge(tx, [id], now);
      await tx.delete(properties).where(eq(properties.id, id));
      await tx.insert(auditEvents).values({
        action: 'property_purged',
        userId: locked.deletedById,
        metadata: { propertyId: id, trashedAt: locked.deletedAt!.toISOString(), dossiers: dossierCount },
      });
      return { files, result: true };
    });
    if (done) purged++;
    else skipped++;
  }
  return { purged, skipped };
}
