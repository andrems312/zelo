import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import {
  canonicalJson,
  DOSSIER_MANIFEST_VERSION,
  type Category,
  type DocumentType,
  type DossierManifest,
  type ManifestFile,
  type PropertyIdentity,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, equipment, propertyDocuments, type AttachmentRow } from '../../db/schema';
import { ownershipHistory } from '../sharing/ownership';

/** A impressão digital do manifesto: SHA-256 do JSON canônico, em hexadecimal. */
export function manifestHash(manifest: DossierManifest): string {
  return createHash('sha256').update(canonicalJson(manifest), 'utf8').digest('hex');
}

function toFile(a: Pick<AttachmentRow, 'id' | 'filename' | 'mimeType' | 'sizeBytes' | 'sha256'>): ManifestFile {
  return { id: a.id, name: a.filename, mimeType: a.mimeType, sizeBytes: a.sizeBytes, sha256: a.sha256 };
}

function groupBy<K>(rows: AttachmentRow[], key: (a: AttachmentRow) => K | null) {
  const map = new Map<K, ManifestFile[]>();
  for (const a of rows) {
    const k = key(a);
    if (k === null) continue;
    map.set(k, [...(map.get(k) ?? []), toFile(a)]);
  }
  return map;
}

/**
 * Fotografa o que entra no dossiê além dos serviços, que já têm a corrente de selos:
 * documentos em vigor (não arquivados), todos os equipamentos (inclusive fora de uso,
 * que também são história do imóvel) com os arquivos de cada um, as fotos impressas e as
 * passagens de dono. Listas em ordem estável, para que o mesmo conteúdo dê a mesma impressão digital.
 */
export async function buildManifest(
  db: Db,
  propertyId: string,
  input: {
    issuedAt: Date;
    records: { count: number; headHash: string | null };
    photos: (AttachmentRow & { recordId: string })[];
    identity?: PropertyIdentity;
  },
): Promise<DossierManifest> {
  const [documents, equipmentRows, ownership] = await Promise.all([
    db
      .select()
      .from(propertyDocuments)
      .where(and(eq(propertyDocuments.propertyId, propertyId), isNull(propertyDocuments.archivedAt)))
      .orderBy(asc(propertyDocuments.type), asc(propertyDocuments.title), asc(propertyDocuments.id)),
    db
      .select()
      .from(equipment)
      .where(eq(equipment.propertyId, propertyId))
      .orderBy(asc(equipment.name), asc(equipment.id)),
    ownershipHistory(db, propertyId),
  ]);

  const docIds = documents.map((d) => d.id);
  const equipmentIds = equipmentRows.map((e) => e.id);
  const order = [asc(attachments.createdAt), asc(attachments.id)];
  const [docFiles, equipmentFiles] = await Promise.all([
    docIds.length
      ? db.select().from(attachments).where(inArray(attachments.documentId, docIds)).orderBy(...order)
      : Promise.resolve([]),
    equipmentIds.length
      ? db.select().from(attachments).where(inArray(attachments.equipmentId, equipmentIds)).orderBy(...order)
      : Promise.resolve([]),
  ]);
  const filesByDoc = groupBy(docFiles, (a) => a.documentId);
  const filesByEquipment = groupBy(equipmentFiles, (a) => a.equipmentId);

  return {
    version: DOSSIER_MANIFEST_VERSION,
    issuedAt: input.issuedAt.toISOString(),
    records: input.records,
    documents: documents.map((d) => ({
      id: d.id,
      type: d.type as DocumentType,
      title: d.title,
      issuedOn: d.issuedOn,
      expiresOn: d.expiresOn,
      files: filesByDoc.get(d.id) ?? [],
    })),
    equipment: equipmentRows.map((e) => ({
      id: e.id,
      name: e.name,
      category: e.category as Category,
      brand: e.brand,
      model: e.model,
      location: e.location,
      installedOn: e.installedOn,
      warrantyUntil: e.warrantyUntil,
      retiredOn: e.retiredOn,
      files: filesByEquipment.get(e.id) ?? [],
    })),
    photos: input.photos.map((p) => ({ ...toFile(p), recordId: p.recordId })),
    ownership,
    ...(input.identity ? { identity: input.identity } : {}),
  };
}
