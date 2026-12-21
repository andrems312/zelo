import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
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
  type IssueStatus,
  type ManifestChange,
  type ManifestRequest,
  type IntervalUnit,
  type PropertyIdentity,
  type PublicDossierContent,
  todayIn,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  equipment,
  issues,
  maintenanceTasks,
  properties,
  propertyDocuments,
  serviceRecords,
  type AttachmentRow,
} from '../../db/schema';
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
    /** Solicitações em andamento entram só se o dono deixar; as concluídas, sempre. */
    includeOpenRequests: boolean;
  },
): Promise<DossierManifest> {
  const [documents, equipmentRows, ownership, property, requestRows, planRows] = await Promise.all([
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
    db.query.properties.findFirst({ where: eq(properties.id, propertyId) }),
    // Cancelada nunca entra: não é serviço feito nem pendência do imóvel.
    db
      .select({ issue: issues, recordSeq: serviceRecords.sealSeq, recordVoided: serviceRecords.voidedAt })
      .from(issues)
      .leftJoin(serviceRecords, eq(serviceRecords.id, issues.recordId))
      .where(and(eq(issues.propertyId, propertyId), ne(issues.status, 'canceled')))
      .orderBy(asc(issues.requestedOn), asc(issues.createdAt), asc(issues.id)),
    db
      .select()
      .from(maintenanceTasks)
      .where(and(eq(maintenanceTasks.propertyId, propertyId), eq(maintenanceTasks.active, true)))
      .orderBy(asc(maintenanceTasks.nextDueDate), asc(maintenanceTasks.title), asc(maintenanceTasks.id)),
  ]);

  const requests: ManifestRequest[] = requestRows
    .filter(({ issue }) => issue.status === 'done' || input.includeOpenRequests)
    .map(({ issue, recordSeq, recordVoided }) => ({
      id: issue.id,
      title: issue.title,
      category: issue.category as Category,
      status: issue.status as ManifestRequest['status'],
      requestedOn: issue.requestedOn,
      closedOn: issue.status === 'done' && issue.resolvedAt ? todayIn('America/Sao_Paulo', issue.resolvedAt) : null,
      scheduledOn: issue.status === 'done' ? null : issue.scheduledOn,
      // Só aponta para o selo se o serviço está dentro deste dossiê (selado até aqui e não anulado).
      recordSeq:
        recordSeq !== null && recordSeq <= input.records.count && recordVoided === null ? recordSeq : null,
    }));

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
    profile: {
      kind: property!.kind,
      builtYear: property!.builtYear,
      handoverDate: property!.handoverDate,
      features: [...property!.features].sort(),
      registeredAt: ownership[0]?.at ?? property!.createdAt.toISOString(),
      name: property!.name,
      city: property!.city,
      state: property!.state,
    },
    requests,
    openRequestsIncluded: input.includeOpenRequests,
    plan: planRows.map((t) => ({
      id: t.id,
      title: t.title,
      category: t.category as Category,
      intervalValue: t.intervalValue,
      intervalUnit: t.intervalUnit as IntervalUnit,
      lastDoneOn: t.lastDoneOn,
      nextDueDate: t.nextDueDate,
    })),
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
  input: {
    manifest: DossierManifest;
    hash: string;
    today: IsoDate;
    identity: PropertyIdentity | null;
    /**
     * O imóvel mudou de proprietário depois da emissão: só entram as mudanças feitas até essa
     * data. Um item mexido depois aparece como estava na fotografia, e o que entrou depois não
     * é contado. Quem tem o link do dono anterior não acompanha a posse nova.
     */
    frozenAt?: Date | null;
  },
): Promise<PublicDossierContent> {
  const { manifest } = input;
  const frozenAt = input.frozenAt ?? null;
  /** A última mudança do item ainda é do período de antes da transferência? */
  const visible = (changedAt: Date) => !frozenAt || changedAt.getTime() <= frozenAt.getTime();
  const fileIds = [
    ...manifest.documents.flatMap((d) => d.files.map((f) => f.id)),
    ...manifest.equipment.flatMap((e) => e.files.map((f) => f.id)),
  ];
  const requestIds = manifest.requests?.map((r) => r.id) ?? [];
  const [docs, equipmentRows, files, ownership, requestsNow] = await Promise.all([
    db.select().from(propertyDocuments).where(eq(propertyDocuments.propertyId, propertyId)),
    db.select().from(equipment).where(eq(equipment.propertyId, propertyId)),
    fileIds.length
      ? db
          .select({ id: attachments.id, sha256: attachments.sha256 })
          .from(attachments)
          .where(and(eq(attachments.propertyId, propertyId), inArray(attachments.id, fileIds)))
      : Promise.resolve([]),
    ownershipHistory(db, propertyId),
    requestIds.length
      ? db
          .select({ id: issues.id, status: issues.status, updatedAt: issues.updatedAt })
          .from(issues)
          .where(and(eq(issues.propertyId, propertyId), inArray(issues.id, requestIds)))
      : Promise.resolve([]),
  ]);
  const requestStatus = new Map(requestsNow.map((r) => [r.id, r]));
  const docById = new Map(docs.map((d) => [d.id, d]));
  const equipmentById = new Map(equipmentRows.map((e) => [e.id, e]));
  const shaById = new Map(files.map((f) => [f.id, f.sha256]));
  const lost = (list: ManifestFile[]) => list.filter((f) => shaById.get(f.id) !== f.sha256).length;

  const documents = manifest.documents.map((d) => {
    const current = docById.get(d.id);
    const hidden = current !== undefined && !visible(current.updatedAt);
    const now = hidden ? undefined : current;
    const changedFields = now
      ? changedLabels(d, now, DOCUMENT_FIELD_LABELS, ['type', 'title', 'issuedOn', 'expiresOn'])
      : [];
    const change: ManifestChange = hidden
      ? 'unchanged'
      : !now
        ? 'removed'
        : now.archivedAt
          ? 'archived'
          : changedFields.length
            ? 'changed'
            : 'unchanged';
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
    const current = equipmentById.get(e.id);
    const hidden = current !== undefined && !visible(current.updatedAt);
    const now = hidden ? undefined : current;
    const changedFields = now ? changedLabels(e, now, EQUIPMENT_FIELD_LABELS, EQUIPMENT_COMPARED) : [];
    if (now && e.retiredOn && (now.retiredOn ?? null) !== e.retiredOn) changedFields.push('Fora de uso');
    const change: ManifestChange = hidden
      ? 'unchanged'
      : !now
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
      documents: docs.filter((d) => !d.archivedAt && !inManifest.has(d.id) && visible(d.createdAt)).length,
      equipment: equipmentRows.filter((e) => !e.retiredOn && !inManifest.has(e.id) && visible(e.createdAt)).length,
      // As datas de passagem de dono já são públicas no histórico de proprietários.
      transfers: Math.max(0, ownership.length - manifest.ownership.length),
    },
    profile: manifest.profile ?? null,
    requests:
      manifest.requests?.map(({ id, ...r }) => {
        const current = requestStatus.get(id);
        if (current && !visible(current.updatedAt)) return { ...r, now: r.status };
        return { ...r, now: (current?.status as IssueStatus | undefined) ?? null };
      }) ?? null,
    openRequestsIncluded: manifest.openRequestsIncluded ?? false,
    plan: manifest.plan?.map(({ id: _id, ...t }) => t) ?? null,
    comparedUntil: input.frozenAt?.toISOString() ?? null,
  };
}
