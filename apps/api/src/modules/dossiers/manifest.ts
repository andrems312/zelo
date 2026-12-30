import { listWarranties } from '../warranties/service';
import { buildingHealth, manifestBuilding } from '../buildings/service';
import { createHash } from 'node:crypto';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne } from 'drizzle-orm';
import {
  canonicalJson,
  documentValidity,
  HEALTH_RULES_VERSION,
  healthSnapshotOf,
  healthVerdicts,
  type HealthArea,
  type ManifestBuildingHealth,
  type ManifestMeeting,
  type MeetingKind,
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
  type ManifestInspection,
  type ManifestPolicy,
  type ManifestRenovation,
  type PolicyKind,
  type PropertyIdentity,
  type RenovationStatus,
  type RiskLevel,
  type CondoApproval,
  PROBLEM_CONDITIONS,
  type PublicDossierContent,
  todayIn,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  buildingMeetings,
  equipment,
  inspectionItems,
  inspections,
  insurancePolicies,
  issues,
  maintenanceTasks,
  properties,
  propertyDocuments,
  renovationRooms,
  renovations,
  rooms,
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
    /** A unidade ligada a um edifício leva o resumo dele, se o dono deixar. */
    includeBuilding: boolean;
    /** O dossiê do próprio edifício: a saúde na emissão e as assembleias liberadas aos moradores. */
    includeBuildingHealth?: boolean;
    includeMeetings?: boolean;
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

  const v4 = await buildV4Parts(db, propertyId, input.issuedAt, input.records.count);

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
    building:
      input.includeBuilding && property!.kind !== 'building'
        ? await manifestBuilding(db, propertyId, input.issuedAt, Boolean(input.identity))
        : null,
    warranties: (await listWarranties(db, propertyId, todayIn('America/Sao_Paulo', input.issuedAt))).map((w) => ({
      id: w.id,
      system: w.system,
      title: w.title,
      startsOn: w.startsOn,
      months: w.months,
      endsOn: w.endsOn,
      source: w.source,
      documentId: w.documentId,
      maintenance: w.maintenance
        .filter((m) => m.active)
        .map((m) => ({ taskId: m.taskId, title: m.title, doneCount: m.doneCount, lastDoneOn: m.lastDoneOn, overdue: m.status === 'overdue' })),
    })),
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
    ...v4,
    dataConfirmedAt: property!.dataConfirmedAt?.toISOString() ?? null,
    ...(property!.kind === 'building'
      ? await buildingOwnParts(db, propertyId, input.issuedAt, {
          health: input.includeBuildingHealth ?? false,
          meetings: input.includeMeetings ?? false,
          docIds: new Set(docIds),
        })
      : {}),
  };
}

/**
 * Versão 7, só no dossiê de um edifício. A saúde vai como situações e contagens (sem a lista
 * de solicitações nem de que unidade vieram). Das assembleias, só as já liberadas aos moradores.
 */
async function buildingOwnParts(
  db: Db,
  propertyId: string,
  issuedAt: Date,
  opts: { health: boolean; meetings: boolean; docIds: Set<string> },
): Promise<Pick<DossierManifest, 'buildingHealth' | 'meetings'>> {
  const today = todayIn('America/Sao_Paulo', issuedAt);
  let health: ManifestBuildingHealth | null = null;
  if (opts.health) {
    const h = await buildingHealth(db, propertyId, 'owner', today);
    const verdicts = healthVerdicts(h);
    health = {
      asOf: today,
      rulesVersion: HEALTH_RULES_VERSION,
      areas: (Object.keys(verdicts) as HealthArea[]).map((area) => ({
        area,
        level: verdicts[area]!.level,
        reason: verdicts[area]!.reason,
      })),
      metrics: healthSnapshotOf(h).metrics,
    };
  }
  let meetings: ManifestMeeting[] | null = null;
  if (opts.meetings) {
    const rows = await db
      .select()
      .from(buildingMeetings)
      .where(and(eq(buildingMeetings.propertyId, propertyId), eq(buildingMeetings.residentsVisible, true)))
      .orderBy(asc(buildingMeetings.heldOn), asc(buildingMeetings.id));
    meetings = rows.map((m) => ({
      id: m.id,
      kind: m.kind as MeetingKind,
      heldOn: m.heldOn,
      title: m.title,
      decisions: m.decisions,
      documentId: m.documentId && opts.docIds.has(m.documentId) ? m.documentId : null,
    }));
  }
  return { buildingHealth: health, meetings };
}

/** Selo do serviço, se ele está dentro do dossiê (selado até aqui e não anulado). */
function sealInside(seq: number | null, voided: Date | null, count: number) {
  return seq !== null && seq <= count && voided === null ? seq : null;
}

/**
 * Versão 4: ambientes, reformas em obra ou concluídas, apólices vigentes na emissão e vistorias
 * finalizadas que não são da locação. Nada de valores: orçamento, prêmio e limites ficam no PDF,
 * e só quando o dono libera.
 */
async function buildV4Parts(db: Db, propertyId: string, issuedAt: Date, recordsCount: number) {
  const today = todayIn('America/Sao_Paulo', issuedAt);
  const [roomRows, renovationRows, renovationRoomRows, policyRows, inspectionRows] = await Promise.all([
    db
      .select()
      .from(rooms)
      .where(eq(rooms.propertyId, propertyId))
      .orderBy(asc(rooms.position), asc(rooms.name), asc(rooms.id)),
    db
      .select({ r: renovations, seq: serviceRecords.sealSeq, voided: serviceRecords.voidedAt })
      .from(renovations)
      .leftJoin(serviceRecords, eq(serviceRecords.id, renovations.recordId))
      .where(and(eq(renovations.propertyId, propertyId), inArray(renovations.status, ['in_progress', 'done'])))
      .orderBy(asc(renovations.startedOn), asc(renovations.title), asc(renovations.id)),
    db
      .select({ renovationId: renovationRooms.renovationId, name: rooms.name })
      .from(renovationRooms)
      .innerJoin(rooms, eq(rooms.id, renovationRooms.roomId))
      .innerJoin(renovations, eq(renovations.id, renovationRooms.renovationId))
      .where(eq(renovations.propertyId, propertyId))
      .orderBy(asc(rooms.position), asc(rooms.name), asc(rooms.id)),
    db
      .select()
      .from(insurancePolicies)
      .where(
        and(
          eq(insurancePolicies.propertyId, propertyId),
          lte(insurancePolicies.startsOn, today),
          gte(insurancePolicies.endsOn, today),
        ),
      )
      .orderBy(asc(insurancePolicies.endsOn), asc(insurancePolicies.insurer), asc(insurancePolicies.id)),
    db
      .select()
      .from(inspections)
      .where(
        and(
          eq(inspections.propertyId, propertyId),
          isNotNull(inspections.finalizedAt),
          inArray(inspections.kind, ['routine', 'technical']),
        ),
      )
      .orderBy(asc(inspections.performedOn), asc(inspections.id)),
  ]);
  const inspectionIds = inspectionRows.map((i) => i.id);
  const items = inspectionIds.length
    ? await db
        .select({ inspectionId: inspectionItems.inspectionId, condition: inspectionItems.condition, risk: inspectionItems.risk })
        .from(inspectionItems)
        .where(inArray(inspectionItems.inspectionId, inspectionIds))
    : [];
  const roomsOf = new Map<string, string[]>();
  for (const r of renovationRoomRows) roomsOf.set(r.renovationId, [...(roomsOf.get(r.renovationId) ?? []), r.name]);

  const renovationList: ManifestRenovation[] = renovationRows.map(({ r, seq, voided }) => {
    const technical =
      r.technicalName || r.technicalRegistry || r.artNumber
        ? { name: r.technicalName, registry: r.technicalRegistry, artNumber: r.artNumber }
        : null;
    return {
      id: r.id,
      title: r.title,
      category: r.category as Category,
      status: r.status as ManifestRenovation['status'],
      startedOn: r.startedOn,
      finishedOn: r.finishedOn,
      rooms: roomsOf.get(r.id) ?? [],
      technical,
      artFile: r.artDocumentId !== null,
      condoApproval: r.condoApproval as CondoApproval,
      recordSeq: sealInside(seq, voided, recordsCount),
    };
  });
  const policyList: ManifestPolicy[] = policyRows.map((p) => ({
    id: p.id,
    kind: p.kind as PolicyKind,
    insurer: p.insurer,
    startsOn: p.startsOn,
    endsOn: p.endsOn,
    coverages: p.coverages.map((c) => c.name),
  }));
  const inspectionList: ManifestInspection[] = inspectionRows.map((i) => {
    const mine = items.filter((x) => x.inspectionId === i.id);
    const technical = i.kind === 'technical';
    const risks: Record<RiskLevel, number> = { critical: 0, medium: 0, minimal: 0 };
    if (technical) for (const x of mine) if (x.risk && x.risk in risks) risks[x.risk as RiskLevel]++;
    return {
      id: i.id,
      kind: i.kind as ManifestInspection['kind'],
      performedOn: i.performedOn,
      fingerprint: i.fingerprint,
      inspectorName: technical ? i.inspectorName : null,
      technicalRegistry: technical ? i.technicalRegistry : null,
      artNumber: technical ? i.artNumber : null,
      items: mine.length,
      problems: mine.filter((x) => x.condition !== null && (PROBLEM_CONDITIONS as string[]).includes(x.condition)).length,
      risks,
    };
  });
  return {
    rooms: roomRows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, floor: r.floor })),
    renovations: renovationList,
    insurance: policyList,
    inspections: inspectionList,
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
  const later = await compareV4(db, propertyId, manifest, visible);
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
    ...later,
    dataConfirmedAt: manifest.dataConfirmedAt ?? null,
    building: manifest.building ?? null,
    buildingHealth: manifest.buildingHealth ?? null,
    meetings: await compareMeetings(db, propertyId, manifest, visible),
    comparedUntil: input.frozenAt?.toISOString() ?? null,
  };
}

/** Como estão hoje as assembleias do dossiê: apagada ou recolhida conta como retirada. */
async function compareMeetings(
  db: Db,
  propertyId: string,
  manifest: DossierManifest,
  visible: (changedAt: Date) => boolean,
): Promise<PublicDossierContent['meetings']> {
  if (!manifest.meetings) return null;
  const ids = manifest.meetings.map((m) => m.id);
  const now = ids.length
    ? await db
        .select()
        .from(buildingMeetings)
        .where(and(eq(buildingMeetings.propertyId, propertyId), inArray(buildingMeetings.id, ids)))
    : [];
  const byId = new Map(now.map((m) => [m.id, m]));
  return manifest.meetings.map(({ id, ...m }) => {
    const current = byId.get(id);
    if (current && !visible(current.updatedAt)) return { ...m, change: 'unchanged' as const };
    const change: ManifestChange =
      !current || !current.residentsVisible
        ? 'removed'
        : current.title !== m.title || current.heldOn !== m.heldOn || canonicalJson(current.decisions) !== canonicalJson(m.decisions)
          ? 'changed'
          : 'unchanged';
    return { ...m, change };
  });
}

const POLICY_FIELD_LABELS = { kind: 'Tipo', insurer: 'Seguradora', startsOn: 'Início', endsOn: 'Fim da vigência' } as const;

/**
 * Como estão hoje as reformas, apólices e vistorias da versão 4. Como no resto, um item mexido
 * depois de uma transferência aparece como estava na fotografia.
 */
async function compareV4(
  db: Db,
  propertyId: string,
  manifest: DossierManifest,
  visible: (changedAt: Date) => boolean,
): Promise<Pick<PublicDossierContent, 'rooms' | 'renovations' | 'insurance' | 'inspections'>> {
  if (!manifest.rooms) return { rooms: null, renovations: null, insurance: null, inspections: null };
  const renovationIds = manifest.renovations?.map((r) => r.id) ?? [];
  const policyIds = manifest.insurance?.map((p) => p.id) ?? [];
  const inspectionIds = manifest.inspections?.map((i) => i.id) ?? [];
  const [renovationsNow, policiesNow, inspectionsNow] = await Promise.all([
    renovationIds.length
      ? db
          .select({ id: renovations.id, status: renovations.status, updatedAt: renovations.updatedAt })
          .from(renovations)
          .where(and(eq(renovations.propertyId, propertyId), inArray(renovations.id, renovationIds)))
      : Promise.resolve([]),
    policyIds.length
      ? db
          .select()
          .from(insurancePolicies)
          .where(and(eq(insurancePolicies.propertyId, propertyId), inArray(insurancePolicies.id, policyIds)))
      : Promise.resolve([]),
    inspectionIds.length
      ? db
          .select({ id: inspections.id, fingerprint: inspections.fingerprint })
          .from(inspections)
          .where(and(eq(inspections.propertyId, propertyId), inArray(inspections.id, inspectionIds)))
      : Promise.resolve([]),
  ]);
  const renovationById = new Map(renovationsNow.map((r) => [r.id, r]));
  const policyById = new Map(policiesNow.map((p) => [p.id, p]));
  const inspectionById = new Map(inspectionsNow.map((i) => [i.id, i]));

  return {
    rooms: manifest.rooms.map(({ id: _id, ...r }) => r),
    renovations:
      manifest.renovations?.map(({ id, ...r }) => {
        const now = renovationById.get(id);
        if (now && !visible(now.updatedAt)) return { ...r, now: r.status };
        return { ...r, now: (now?.status as RenovationStatus | undefined) ?? null };
      }) ?? [],
    insurance:
      manifest.insurance?.map(({ id, ...p }) => {
        const current = policyById.get(id);
        const hidden = current !== undefined && !visible(current.updatedAt);
        const now = hidden ? undefined : current;
        const changedFields = now ? changedLabels(p, now, POLICY_FIELD_LABELS, ['kind', 'insurer', 'startsOn', 'endsOn']) : [];
        if (now && now.coverages.map((c) => c.name).join('|') !== p.coverages.join('|')) changedFields.push('Coberturas');
        const change: ManifestChange = hidden ? 'unchanged' : !now ? 'removed' : changedFields.length ? 'changed' : 'unchanged';
        return { ...p, change, changedFields };
      }) ?? [],
    // Finalizada, a vistoria fica travada: ou continua igual, ou saiu do Zelo.
    inspections:
      manifest.inspections?.map(({ id, ...i }) => {
        const now = inspectionById.get(id);
        const change: ManifestChange = !now ? 'removed' : now.fingerprint !== i.fingerprint ? 'changed' : 'unchanged';
        return { ...i, change };
      }) ?? [],
  };
}
