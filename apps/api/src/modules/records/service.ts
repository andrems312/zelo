import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Attachment, AttachmentMimeType, Category, RecordKind, ServiceRecord } from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, equipment, providers, serviceRecords, users, type AttachmentRow } from '../../db/schema';
import { AppError } from '../../lib/errors';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

export function toAttachment(a: AttachmentRow): Attachment {
  return {
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType as AttachmentMimeType,
    sizeBytes: a.sizeBytes,
    sha256: a.sha256,
    createdAt: a.createdAt.toISOString(),
    addedAfterSeal: a.addedAfterSeal,
  };
}

const creator = alias(users, 'creator');
const voider = alias(users, 'voider');

/** Registros com nomes de quem criou/anulou e anexos, prontos para a API. */
export async function loadRecords(db: Executor, where: SQL | undefined, limit = 1000): Promise<ServiceRecord[]> {
  const rows = await db
    .select({ r: serviceRecords, creatorName: creator.name, voiderName: voider.name, equipmentName: equipment.name })
    .from(serviceRecords)
    .leftJoin(equipment, eq(equipment.id, serviceRecords.equipmentId))
    .leftJoin(creator, eq(creator.id, serviceRecords.createdById))
    .leftJoin(voider, eq(voider.id, serviceRecords.voidedById))
    .where(where)
    .orderBy(desc(serviceRecords.performedOn), desc(serviceRecords.createdAt))
    .limit(limit);

  const ids = rows.map((x) => x.r.id);
  const files = ids.length
    ? await db.select().from(attachments).where(inArray(attachments.recordId, ids)).orderBy(asc(attachments.createdAt))
    : [];
  const byRecord = new Map<string, Attachment[]>();
  for (const f of files) byRecord.set(f.recordId!, [...(byRecord.get(f.recordId!) ?? []), toAttachment(f)]);

  return rows.map(({ r, creatorName, voiderName, equipmentName }) => ({
    id: r.id,
    propertyId: r.propertyId,
    taskId: r.taskId,
    completionId: r.completionId,
    title: r.title,
    description: r.description,
    category: r.category as Category,
    performedOn: r.performedOn,
    providerId: r.providerId,
    providerName: r.providerName,
    costCents: r.costCents,
    warrantyUntil: r.warrantyUntil,
    kind: r.kind as RecordKind | null,
    equipmentId: r.equipmentId,
    equipmentName,
    createdAt: r.createdAt.toISOString(),
    createdByName: creatorName,
    seal:
      r.sealSeq !== null && r.sealHash && r.sealedAt
        ? { seq: r.sealSeq, hash: r.sealHash, prevHash: r.sealPrevHash, sealedAt: r.sealedAt.toISOString() }
        : null,
    voided: r.voidedAt ? { at: r.voidedAt.toISOString(), reason: r.voidReason ?? '', byName: voiderName } : null,
    attachments: byRecord.get(r.id) ?? [],
  }));
}

export async function loadRecord(db: Executor, id: string) {
  const [record] = await loadRecords(db, eq(serviceRecords.id, id), 1);
  return record!;
}

/** Confere que o prestador é do mesmo imóvel e devolve o nome (copiado no registro). */
export async function resolveProvider(db: Executor, propertyId: string, providerId: string | null | undefined) {
  if (!providerId) return { providerId: null, providerName: null };
  const provider = await db.query.providers.findFirst({
    where: and(eq(providers.id, providerId), eq(providers.propertyId, propertyId)),
  });
  if (!provider) {
    throw new AppError('VALIDATION_ERROR', 'Prestador não encontrado.', { providerId: 'Escolha um prestador da lista.' });
  }
  return { providerId: provider.id, providerName: provider.name };
}

/** Confere que o equipamento é do mesmo imóvel. `undefined` = não mexer. */
export async function resolveEquipment(db: Executor, propertyId: string, equipmentId: string | null | undefined) {
  if (!equipmentId) return equipmentId;
  const item = await db.query.equipment.findFirst({
    where: and(eq(equipment.id, equipmentId), eq(equipment.propertyId, propertyId)),
    columns: { id: true },
  });
  if (!item) {
    throw new AppError('VALIDATION_ERROR', 'Equipamento não encontrado.', { equipmentId: 'Escolha um equipamento da lista.' });
  }
  return item.id;
}

/** A garantia de um serviço começa nele: não pode terminar antes do dia em que foi feito. */
export function assertWarrantyAfter(performedOn: string, warrantyUntil: string | null | undefined) {
  if (warrantyUntil && warrantyUntil < performedOn) {
    throw new AppError('VALIDATION_ERROR', 'A garantia não pode terminar antes do serviço.', {
      warrantyUntil: 'A garantia não pode terminar antes do serviço.',
    });
  }
}

/** Só a classificação (tipo e equipamento) muda depois do selo. */
export function assertNotSealed(record: { sealedAt: Date | null }) {
  if (record.sealedAt) {
    throw new AppError('CONFLICT', 'Este registro já foi selado e não pode mais ser alterado. Se houver um erro, anule-o e crie outro.');
  }
}
