import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import type { IntegrityReport } from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, properties, serviceRecords, type AttachmentRow, type ServiceRecordRow } from '../../db/schema';
import type { Storage } from '../../lib/storage';

/**
 * Selo de integridade dos registros de serviço.
 *
 * Analogia: é como o livro de registro de um cartório, com páginas numeradas em que cada
 * página carrega a "impressão digital" da anterior. Arrancar ou reescrever uma página
 * antiga deixa as impressões das seguintes sem bater.
 *
 * O selo é o SHA-256 de uma versão canônica do registro (chaves em ordem alfabética),
 * incluindo o SHA-256 de cada anexo e o selo do registro anterior do mesmo imóvel.
 * Mudar a forma de calcular exige subir SEAL_VERSION e manter a versão antiga na verificação.
 *
 * O responsável técnico (nome, registro e ART) entra no selo só quando preenchido: sem ele, o
 * texto canônico é o mesmo de antes, e os selos já gravados continuam batendo.
 */
export const SEAL_VERSION = 1;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function computeSealHash(
  record: Pick<
    ServiceRecordRow,
    'id' | 'propertyId' | 'title' | 'description' | 'category' | 'performedOn' | 'providerName' | 'costCents' | 'warrantyUntil' | 'createdAt'
    | 'technicalName' | 'technicalRegistry' | 'artNumber'
  >,
  files: Pick<AttachmentRow, 'sha256' | 'sizeBytes' | 'filename' | 'mimeType'>[],
  seal: { seq: number; prevHash: string | null; sealedAt: Date },
) {
  const payload = {
    v: SEAL_VERSION,
    id: record.id,
    propertyId: record.propertyId,
    seq: seal.seq,
    prevHash: seal.prevHash,
    sealedAt: seal.sealedAt.toISOString(),
    createdAt: record.createdAt.toISOString(),
    title: record.title,
    description: record.description,
    category: record.category,
    performedOn: record.performedOn,
    providerName: record.providerName,
    costCents: record.costCents,
    warrantyUntil: record.warrantyUntil,
    technicalName: record.technicalName ?? undefined,
    technicalRegistry: record.technicalRegistry ?? undefined,
    artNumber: record.artNumber ?? undefined,
    attachments: files
      .map((f) => ({ sha256: f.sha256, sizeBytes: f.sizeBytes, filename: f.filename, mimeType: f.mimeType }))
      .sort((a, b) => (a.sha256 + a.filename < b.sha256 + b.filename ? -1 : 1)),
  };
  return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

/**
 * Sela um registro, encadeando com o último selo do imóvel.
 * A trava na linha do imóvel garante a numeração sem buracos mesmo com selagens simultâneas.
 */
export async function sealRecord(tx: Tx, recordId: string, now = new Date()) {
  const [record] = await tx.select().from(serviceRecords).where(eq(serviceRecords.id, recordId)).for('update');
  if (!record || record.sealedAt) return record ?? null;

  await tx.select({ id: properties.id }).from(properties).where(eq(properties.id, record.propertyId)).for('update');
  const [last] = await tx
    .select({ seq: serviceRecords.sealSeq, hash: serviceRecords.sealHash })
    .from(serviceRecords)
    .where(and(eq(serviceRecords.propertyId, record.propertyId), isNotNull(serviceRecords.sealSeq)))
    .orderBy(desc(serviceRecords.sealSeq))
    .limit(1);

  const files = await tx.select().from(attachments).where(eq(attachments.recordId, record.id));
  const seq = (last?.seq ?? 0) + 1;
  const prevHash = last?.hash ?? null;
  // Precisão de milissegundos, a mesma que o banco guarda.
  const sealedAt = new Date(Math.floor(now.getTime()));
  const hash = computeSealHash(record, files, { seq, prevHash, sealedAt });

  const [sealed] = await tx
    .update(serviceRecords)
    .set({ sealSeq: seq, sealPrevHash: prevHash, sealHash: hash, sealedAt })
    .where(eq(serviceRecords.id, record.id))
    .returning();
  return sealed!;
}

/** Job: sela os registros criados há mais de `afterHours` horas. */
export async function sealPendingRecords(db: Db, afterHours: number, now = new Date()) {
  const cutoff = new Date(now.getTime() - afterHours * 3600_000);
  const pending = await db
    .select({ id: serviceRecords.id })
    .from(serviceRecords)
    .where(
      and(
        isNull(serviceRecords.sealedAt),
        // Prazo zero (selar já): compara com o relógio do banco, o mesmo que gravou created_at.
        // O do Node pode estar uma fração de milissegundo atrás e deixar o registro recém-criado de fora.
        afterHours === 0 ? sql`${serviceRecords.createdAt} <= clock_timestamp()` : lt(serviceRecords.createdAt, cutoff),
      ),
    )
    .orderBy(asc(serviceRecords.createdAt))
    .limit(5000);
  for (const { id } of pending) {
    await db.transaction((tx) => sealRecord(tx, id, now));
  }
  return { sealed: pending.length };
}

/**
 * Refaz as contas de todos os registros selados de um imóvel e confere os arquivos guardados.
 * Detecta conteúdo alterado no banco, registros removidos ou reordenados e arquivos trocados.
 */
/**
 * Refaz os selos e confere a corrente. Com `checkFiles`, também relê cada arquivo guardado
 * (mais lento); sem ele, confere só os hashes dos anexos registrados no banco.
 */
export async function verifyProperty(
  db: Db,
  storage: Storage,
  propertyId: string,
  { checkFiles = true }: { checkFiles?: boolean } = {},
): Promise<IntegrityReport> {
  const records = await db
    .select()
    .from(serviceRecords)
    .where(and(eq(serviceRecords.propertyId, propertyId), isNotNull(serviceRecords.sealSeq)))
    .orderBy(asc(serviceRecords.sealSeq));
  const ids = records.map((r) => r.id);
  const files = ids.length ? await db.select().from(attachments).where(inArray(attachments.recordId, ids)) : [];
  const filesByRecord = new Map<string, typeof files>();
  for (const f of files) filesByRecord.set(f.recordId!, [...(filesByRecord.get(f.recordId!) ?? []), f]);

  const problems: IntegrityReport['problems'] = [];
  let prevHash: string | null = null;
  let expectedSeq = 1;

  for (const r of records) {
    const seq = r.sealSeq!;
    if (seq !== expectedSeq || r.sealPrevHash !== prevHash) {
      problems.push({ recordId: r.id, seq, issue: 'chain_broken' });
    }
    const recFiles = filesByRecord.get(r.id) ?? [];
    // Comprovantes complementares ficam fora da conta do selo, mas o arquivo é conferido igual.
    const sealedFiles = recFiles.filter((f) => !f.addedAfterSeal);
    const hash = computeSealHash(r, sealedFiles, { seq, prevHash: r.sealPrevHash, sealedAt: r.sealedAt! });
    if (hash !== r.sealHash) problems.push({ recordId: r.id, seq, issue: 'content_changed' });

    for (const f of checkFiles ? recFiles : []) {
      const actual = await storage.hash(f.storageKey);
      if (actual === null) problems.push({ recordId: r.id, seq, issue: 'file_missing', detail: f.filename });
      else if (actual !== f.sha256) problems.push({ recordId: r.id, seq, issue: 'file_changed', detail: f.filename });
    }
    prevHash = r.sealHash;
    expectedSeq = seq + 1;
  }

  return {
    checkedAt: new Date().toISOString(),
    records: records.length,
    files: files.length,
    headHash: records.at(-1)?.sealHash ?? null,
    ok: problems.length === 0,
    problems,
  };
}
