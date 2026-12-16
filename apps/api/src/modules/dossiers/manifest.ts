import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import {
  canonicalJson,
  documentValidity,
  DOSSIER_MANIFEST_VERSION,
  EQUIPMENT_FIELD_LABELS,
  PROPERTY_IDENTITY_KEYS,
  PROPERTY_IDENTITY_LABELS,
  type Category,
  type DocumentType,
  type DossierManifest,
  type ManifestFile,
  type IsoDate,
  type ManifestChange,
  type PropertyIdentity,
  type PublicDossierContent,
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

const DOCUMENT_FIELD_LABELS = { type: 'Tipo', title: 'Título', issuedOn: 'Data de emissão', expiresOn: 'Validade' } as const;
const EQUIPMENT_COMPARED = ['name', 'category', 'brand', 'model', 'location', 'installedOn', 'warrantyUntil'] as const;

function changedLabels<K extends string>(
  before: { [k in K]?: unknown },
  now: { [k in K]?: unknown },
  labels: Partial<Record<K, string>>,
  keys: readonly K[],
) {
  return keys.filter((k) => (before[k] ?? null) !== (now[k] ?? null)).map((k) => labels[k] ?? k);
}

/**
 * Compara a fotografia com o imóvel de hoje: cada documento e equipamento da emissão como está agora,
 * os arquivos que sumiram ou mudaram e o que entrou depois. Como a página "confere a carimbada
 * do envelope": não esconde as mudanças normais da vida do imóvel, só as torna visíveis.
 */
export async function compareManifest(
  db: Db,
  propertyId: string,
  input: { manifest: DossierManifest; hash: string; today: IsoDate; identity: PropertyIdentity | null },
): Promise<PublicDossierContent> {
  const { manifest } = input;
  const fileIds = [
    ...manifest.documents.flatMap((d) => d.files.map((f) => f.id)),
    ...manifest.equipment.flatMap((e) => e.files.map((f) => f.id)),
  ];
  const [docs, equipmentRows, files, ownership] = await Promise.all([
    db.select().from(propertyDocuments).where(eq(propertyDocuments.propertyId, propertyId)),
    db.select().from(equipment).where(eq(equipment.propertyId, propertyId)),
    fileIds.length
      ? db
          .select({ id: attachments.id, sha256: attachments.sha256 })
          .from(attachments)
          .where(and(eq(attachments.propertyId, propertyId), inArray(attachments.id, fileIds)))
      : Promise.resolve([]),
    ownershipHistory(db, propertyId),
  ]);
  const docById = new Map(docs.map((d) => [d.id, d]));
  const equipmentById = new Map(equipmentRows.map((e) => [e.id, e]));
  const shaById = new Map(files.map((f) => [f.id, f.sha256]));
  const lost = (list: ManifestFile[]) => list.filter((f) => shaById.get(f.id) !== f.sha256).length;

  const documents = manifest.documents.map((d) => {
    const now = docById.get(d.id);
    const changedFields = now
      ? changedLabels(d, now, DOCUMENT_FIELD_LABELS, ['type', 'title', 'issuedOn', 'expiresOn'])
      : [];
    const change: ManifestChange = !now ? 'removed' : now.archivedAt ? 'archived' : changedFields.length ? 'changed' : 'unchanged';
    return {
      type: d.type,
      title: d.title,
      issuedOn: d.issuedOn,
      expiresOn: d.expiresOn,
      validity: documentValidity(d.expiresOn, input.today),
      files: d.files.length,
      change,
      changedFields,
      filesChanged: lost(d.files),
    };
  });

  const equipmentList = manifest.equipment.map((e) => {
    const now = equipmentById.get(e.id);
    const changedFields = now ? changedLabels(e, now, EQUIPMENT_FIELD_LABELS, EQUIPMENT_COMPARED) : [];
    if (now && e.retiredOn && (now.retiredOn ?? null) !== e.retiredOn) changedFields.push('Fora de uso');
    const change: ManifestChange = !now
      ? 'removed'
      : !e.retiredOn && now.retiredOn
        ? 'retired'
        : changedFields.length
          ? 'changed'
          : 'unchanged';
    return {
      name: e.name,
      category: e.category,
      brand: e.brand,
      model: e.model,
      installedOn: e.installedOn,
      warrantyUntil: e.warrantyUntil,
      retiredOn: e.retiredOn,
      files: e.files.length,
      change,
      changedFields,
      filesChanged: lost(e.files),
    };
  });

  const inManifest = new Set([...manifest.documents.map((d) => d.id), ...manifest.equipment.map((e) => e.id)]);
  const identityChanged =
    manifest.identity && input.identity
      ? PROPERTY_IDENTITY_KEYS.filter((k) => (manifest.identity![k] ?? null) !== (input.identity![k] ?? null)).map(
          (k) => PROPERTY_IDENTITY_LABELS[k],
        )
      : [];

  return {
    intact: manifestHash(manifest) === input.hash,
    hash: input.hash,
    documents,
    equipment: equipmentList,
    ownership: manifest.ownership,
    identity: manifest.identity ?? null,
    identityChanged,
    added: {
      documents: docs.filter((d) => !d.archivedAt && !inManifest.has(d.id)).length,
      equipment: equipmentRows.filter((e) => !e.retiredOn && !inManifest.has(e.id)).length,
      transfers: Math.max(0, ownership.length - manifest.ownership.length),
    },
  };
}
