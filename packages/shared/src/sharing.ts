import { z } from 'zod';
import { emailSchema } from './auth';
import type { Category, PropertyKind } from './catalog';
import type { IntervalUnit, IsoDate } from './dates';
import type { InspectionKind, RiskLevel } from './inspections';
import type { HealthArea, HealthLevel, HealthMetrics, MeetingKind } from './buildings';
import type { PolicyKind } from './insurance';
import type { IssueStatus } from './issues';
import type { CondoApproval, RenovationStatus } from './renovations';
import type { DocumentType, DocumentValidity } from './documents';
import type { ProfessionalCard } from './professionals';
import type { MemberRole, PropertyIdentity } from './properties';

// ---------------------------------------------------------------------------
// Compartilhamento e transferência
// ---------------------------------------------------------------------------

/** Pessoas com acesso a um imóvel, contando o proprietário. */
export const MAX_MEMBERS_PER_PROPERTY = 10;
export const MAX_PENDING_INVITES = 20;
export const INVITE_TTL_DAYS = 7;

export const inviteRoleSchema = z.enum(['editor', 'viewer', 'professional'], { message: 'Escolha o tipo de acesso.' });
export type InviteRole = z.infer<typeof inviteRoleSchema>;

export const ROLE_LABEL: Record<MemberRole, string> = {
  owner: 'Proprietário',
  editor: 'Pode editar',
  viewer: 'Só visualiza',
  tenant: 'Inquilino',
  professional: 'Profissional',
};

export const ROLE_DESCRIPTION: Record<Exclude<MemberRole, 'owner'>, string> = {
  editor: 'Registra serviços, conclui tarefas e envia fotos. Não exclui o imóvel nem convida pessoas.',
  viewer: 'Vê o plano, o histórico e os gastos, sem alterar nada.',
  tenant: 'Vê o manual do imóvel, o contrato, as vistorias e o que fica com você, e abre solicitações. Não vê finanças nem documentos do proprietário.',
  professional:
    'Engenheiro, arquiteto ou técnico: cuida do plano, registra serviços com ART, faz vistorias e laudos. Não vê o financeiro, os seguros nem a locação.',
};

export const createInviteInput = z.object({ email: emailSchema, role: inviteRoleSchema });
export type CreateInviteInput = z.infer<typeof createInviteInput>;

export const updateMemberInput = z.object({ role: inviteRoleSchema });
export type UpdateMemberInput = z.infer<typeof updateMemberInput>;

export const createTransferInput = z.object({
  email: emailSchema,
  /** O vendedor continua vendo o histórico, só como leitura. */
  keepAccess: z.boolean().default(false),
  /** Dossiê do imóvel anexado à entrega (ativo, emitido por este imóvel). */
  dossierId: z.uuid().nullable().optional(),
});
export type CreateTransferInput = z.input<typeof createTransferInput>;

export const inviteTokenInput = z.object({ token: z.string().min(20).max(200) });
export const acceptInviteInput = inviteTokenInput.extend({
  /**
   * Transferência: quem recebe confirma que revisou o que vai receber. Sem isso, o aceite
   * é recusado (um clique perdido não muda o dono do imóvel).
   */
  confirmTransfer: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// Transferência guiada
// ---------------------------------------------------------------------------

/**
 * O que foi entregue, gravado no momento do aceite. Os nomes só aparecem para as duas partes
 * desta transferência; os donos seguintes veem apenas as datas (OwnershipEvent).
 */
export interface TransferHandover {
  /** Null se o vendedor excluiu a conta (ou, em entregas antigas, se não havia nome). */
  fromName: string | null;
  /** Null se o comprador excluiu a conta. */
  toName: string | null;
  keptAccess: boolean;
  /** Pessoas que tinham acesso e saíram na transferência (além do vendedor). */
  removedMembers: number;
  sealedRecords: number;
  headHash: string | null;
  documents: number;
  equipment: number;
  openRequests: number;
  dossierCode: string | null;
}

export type TransferStatus = 'pending' | 'accepted' | 'declined' | 'canceled' | 'expired';

export const TRANSFER_STATUS_LABEL: Record<TransferStatus, string> = {
  pending: 'Aguardando aceite',
  accepted: 'Aceita',
  declined: 'Recusada',
  canceled: 'Cancelada',
  expired: 'Expirada',
};

export interface TransferAttempt {
  id: string;
  /** Null se a conta de quem recebeu foi excluída. */
  email: string | null;
  status: TransferStatus;
  keepAccess: boolean;
  createdAt: string;
  expiresAt: string;
  /** Quando aceitou, recusou ou foi cancelada. */
  closedAt: string | null;
  invitedByName: string | null;
  dossier: { id: string; code: string } | null;
  handover: TransferHandover | null;
}

/** Retrato do imóvel para a preparação: o que vai junto e o que merece atenção antes de entregar. */
export interface TransferPreparation {
  records: { sealed: number; unsealed: number; first: IsoDate | null; last: IsoDate | null };
  documents: {
    total: number;
    withoutFile: number;
    /** Documentos essenciais para o tipo de imóvel que ainda não estão guardados. */
    missingEssentials: string[];
    expired: { title: string; expiresOn: IsoDate }[];
    expiring: { title: string; expiresOn: IsoDate }[];
  };
  equipment: { active: number; withFiles: number };
  /** `pendingSeal`: das vigentes, as de serviços ainda sem selo (o aceite sela; o dossiê só conta selados). */
  warranties: { active: number; expiringSoon: number; pendingSeal: number };
  openRequests: { id: string; title: string; status: IssueStatus; scheduledOn: IsoDate | null }[];
  plan: { active: number; overdue: number; upcoming: { title: string; nextDueDate: IsoDate }[] };
  /** Dossiê ativo mais recente; `upToDate` = inclui todos os serviços selados de hoje. */
  latestDossier: { id: string; code: string; createdAt: string; upToDate: boolean } | null;
  /** Quem tem acesso além do proprietário: sai na transferência. */
  members: { name: string; role: MemberRole }[];
  /** Imóvel alugado: o contrato, as vistorias e o acesso do inquilino passam ao comprador. */
  lease: { tenantName: string; tenantHasAccess: boolean; endsOn: IsoDate | null } | null;
}

export interface TransferOverview {
  preparation: TransferPreparation;
  /** Mais recentes primeiro; a pendente, se houver, é a primeira. */
  attempts: TransferAttempt[];
  /** Para o proprietário atual: a transferência em que recebeu o imóvel, se veio por uma. */
  received: { at: string; handover: TransferHandover | null } | null;
}

export type InviteKind = 'member' | 'transfer';

export interface PropertyMember {
  userId: string;
  name: string;
  /** Só aparece para o proprietário. */
  email: string | null;
  role: MemberRole;
  joinedAt: string;
  isYou: boolean;
  /** O perfil profissional de quem entrou como profissional (se a pessoa já criou o perfil). */
  professional: ProfessionalCard | null;
  /** O acesso vem da administradora do edifício: muda pela aba Administradora, não por aqui. */
  organization: { id: string; name: string } | null;
}

export interface PendingInvite {
  id: string;
  kind: InviteKind;
  email: string;
  role: MemberRole;
  keepAccess: boolean;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface InvitePreview {
  kind: InviteKind;
  propertyName: string;
  propertyCity: string | null;
  propertyState: string | null;
  invitedByName: string | null;
  email: string;
  role: MemberRole;
  keepAccess: boolean;
  expiresAt: string;
  recordsCount: number;
  /** Só nas transferências: o que vai junto. */
  handover: {
    documents: number;
    equipment: number;
    openRequests: number;
    /** Pessoas com acesso, além do proprietário, que saem quando a transferência for aceita. */
    otherMembers: number;
    dossier: { code: string } | null;
  } | null;
}

// ---------------------------------------------------------------------------
// Gastos
// ---------------------------------------------------------------------------

export interface FinanceYear {
  year: number;
  totalCents: number;
  /** Serviços ligados a uma tarefa do plano. */
  preventiveCents: number;
  /** Reparos e serviços avulsos. */
  correctiveCents: number;
  count: number;
}

export interface FinanceSummary {
  /** Ano filtrado, ou null para todo o período. */
  year: number | null;
  years: number[];
  totalCents: number;
  preventiveCents: number;
  correctiveCents: number;
  count: number;
  /** Serviços do período sem valor informado. */
  withoutCost: number;
  byYear: FinanceYear[];
  /** Mês 1..12; só preenchido quando há ano filtrado. */
  byMonth: { month: number; preventiveCents: number; correctiveCents: number }[];
  byCategory: { category: Category; totalCents: number; count: number }[];
  /** Até 9 grupos; `providerName` null reúne os serviços sem prestador informado. */
  byProvider: { providerName: string | null; totalCents: number; count: number }[];
}

// ---------------------------------------------------------------------------
// Dossiê
// ---------------------------------------------------------------------------

export const DOSSIERS_PER_HOUR = 10;

/** Validade máxima de um dossiê: o link e o código funcionam até 5 anos depois da emissão. */
export const DOSSIER_MAX_VALIDITY_YEARS = 5;

/**
 * Limite de validade a partir da emissão. Num 29 de fevereiro, o limite cai no último dia de
 * fevereiro (como o `interval '5 years'` do Postgres usado na migração dos dossiês antigos).
 */
export function dossierValidityLimit(issuedAt: Date): Date {
  const y = issuedAt.getUTCFullYear() + DOSSIER_MAX_VALIDITY_YEARS;
  const m = issuedAt.getUTCMonth();
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const out = new Date(issuedAt.getTime());
  out.setUTCFullYear(y, m, Math.min(issuedAt.getUTCDate(), lastDay));
  return out;
}

/** Prazos do link de verificação, em dias; null = o máximo (5 anos desde a emissão). */
export const DOSSIER_VALIDITY_DAYS = [30, 90, 365] as const;
export type DossierValidityDays = (typeof DOSSIER_VALIDITY_DAYS)[number];
export const DOSSIER_VALIDITY_LABEL: Record<DossierValidityDays, string> = { 30: '30 dias', 90: '90 dias', 365: '1 ano' };
export const DEFAULT_DOSSIER_VALIDITY: DossierValidityDays = 90;

const validDaysSchema = z
  .union([z.literal(30), z.literal(90), z.literal(365)], { error: 'Escolha um prazo de 30, 90 ou 365 dias.' })
  .nullable();

export const createDossierInput = z.object({
  includeCosts: z.boolean().default(false),
  includePhotos: z.boolean().default(true),
  /** Endereço, matrícula, inscrição e áreas: dados sensíveis, só entram se o dono pedir. */
  includeIdentity: z.boolean().default(false),
  /**
   * Solicitações ainda em andamento (sem valores). As concluídas entram sempre, ligadas ao
   * serviço; as canceladas nunca.
   */
  includeOpenRequests: z.boolean().default(true),
  /** Só vale para a unidade ligada a um edifício: o resumo do edifício no dossiê. */
  includeBuilding: z.boolean().default(true),
  /** Só vale para o dossiê de um edifício: a saúde e as assembleias liberadas aos moradores. */
  includeBuildingHealth: z.boolean().default(true),
  // As deliberações são texto livre da gestão: entram só se ela marcar, depois de revisar.
  includeMeetings: z.boolean().default(false),
  /** Por quantos dias o código e o link funcionam, contando da emissão; null = o máximo de 5 anos. */
  validDays: validDaysSchema.default(DEFAULT_DOSSIER_VALIDITY),
  /** Quem tem o link pode abrir os documentos, notas e manuais fotografados na emissão. */
  allowFiles: z.boolean().default(false),
});
export type CreateDossierInput = z.input<typeof createDossierInput>;

/** Prorrogar (o prazo conta a partir de agora) e liberar ou fechar os arquivos. */
export const updateDossierInput = z
  .object({ validDays: validDaysSchema.optional(), allowFiles: z.boolean().optional() })
  .refine((v) => v.validDays !== undefined || v.allowFiles !== undefined, { error: 'Nada para alterar.' });
export type UpdateDossierInput = z.input<typeof updateDossierInput>;

/** Alfabeto sem caracteres ambíguos (0/O, 1/I/L). */
export const DOSSIER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const DOSSIER_CODE_LENGTH = 12;

/** "ABCD2345EFGH" → "ABCD-2345-EFGH". */
export function formatDossierCode(code: string) {
  return code.match(/.{1,4}/g)?.join('-') ?? code;
}

/** Aceita o código digitado com hífens, espaços ou minúsculas. Devolve null se não tiver o formato. */
export function normalizeDossierCode(input: string): string | null {
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== DOSSIER_CODE_LENGTH) return null;
  for (const c of code) if (!DOSSIER_CODE_ALPHABET.includes(c)) return null;
  return code;
}

// ---------------------------------------------------------------------------
// Histórico de proprietários
// ---------------------------------------------------------------------------

/**
 * Uma passagem de mão do imóvel no Zelo: o cadastro e cada transferência aceita.
 * Só datas, de propósito: nomes e e-mails de donos anteriores não aparecem para os seguintes.
 */
export interface OwnershipEvent {
  kind: 'registered' | 'transferred';
  /** Momento do cadastro ou do aceite da transferência (ISO 8601). */
  at: string;
}

// ---------------------------------------------------------------------------
// Fotografia do dossiê (manifesto)
// ---------------------------------------------------------------------------

/**
 * 2: acrescenta perfil do imóvel, solicitações e plano de manutenção. São campos opcionais:
 * um manifesto da versão 1 continua com a mesma impressão digital.
 * 3: o perfil guarda também o nome, a cidade e o estado da emissão (a página pública mostra
 * esses, não os de hoje, que podem ser de outro proprietário).
 * 4: ambientes, reformas em obra ou concluídas, seguros vigentes, vistorias finalizadas (fora as
 * de entrada e saída do inquilino) e a data em que o dono conferiu os dados. Sem valores.
 */
export const DOSSIER_MANIFEST_VERSION = 7;

/** Um arquivo como estava na emissão: a impressão digital (SHA-256) prova se mudou depois. */
export interface ManifestFile {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
}

export interface ManifestDocument {
  id: string;
  type: DocumentType;
  title: string;
  issuedOn: IsoDate | null;
  expiresOn: IsoDate | null;
  files: ManifestFile[];
}

export interface ManifestEquipment {
  id: string;
  name: string;
  category: Category;
  brand: string | null;
  model: string | null;
  location: string | null;
  installedOn: IsoDate | null;
  warrantyUntil: IsoDate | null;
  retiredOn: IsoDate | null;
  files: ManifestFile[];
}

/** Dados gerais do imóvel, sem endereço nem registro (esses ficam em `identity`, opcional). */
export interface ManifestProfile {
  kind: PropertyKind;
  builtYear: number | null;
  handoverDate: IsoDate | null;
  /** Chaves de FEATURES, em ordem alfabética. */
  features: string[];
  /** Entrada do imóvel no Zelo (ISO 8601). */
  registeredAt: string;
  /** Versão 3 em diante: como o imóvel se chamava e onde ficava na emissão. */
  name?: string;
  city?: string | null;
  state?: string | null;
}

/**
 * Uma solicitação como estava na emissão. Sem descrição, valores nem pessoas: o orçamento
 * aprovado só aparece no PDF, e só com os valores liberados.
 */
export interface ManifestRequest {
  id: string;
  title: string;
  category: Category;
  status: Exclude<IssueStatus, 'canceled'>;
  requestedOn: IsoDate;
  /** Dia da conclusão, no fuso de São Paulo. */
  closedOn: IsoDate | null;
  scheduledOn: IsoDate | null;
  /** Número do selo do serviço registrado na conclusão, quando já selado. */
  recordSeq: number | null;
}

/** Versão 4: um ambiente do imóvel. */
export interface ManifestRoom {
  id: string;
  name: string;
  kind: string;
  floor: string | null;
}

/** Versão 4: uma reforma em obra ou concluída, sem orçamento nem pagamentos. */
export interface ManifestRenovation {
  id: string;
  title: string;
  category: Category;
  status: Extract<RenovationStatus, 'in_progress' | 'done'>;
  startedOn: IsoDate | null;
  finishedOn: IsoDate | null;
  /** Nomes dos ambientes atingidos, como estavam na emissão. */
  rooms: string[];
  /** Responsável técnico e ART ou RRT; null quando nada foi informado. */
  technical: { name: string | null; registry: string | null; artNumber: string | null } | null;
  /** O arquivo da ART ou RRT está guardado nos documentos do imóvel. */
  artFile: boolean;
  condoApproval: CondoApproval;
  /** Selo do serviço gerado na conclusão, quando já está dentro deste dossiê. */
  recordSeq: number | null;
}

/** Versão 4: uma apólice que valia na emissão. Sem prêmio, franquia, limites nem número. */
export interface ManifestPolicy {
  id: string;
  kind: PolicyKind;
  insurer: string;
  startsOn: IsoDate;
  endsOn: IsoDate;
  /** Nomes das coberturas, sem os valores. */
  coverages: string[];
}

/**
 * Versão 4: uma vistoria ou inspeção técnica finalizada (travada, com impressão digital). As
 * vistorias de entrada e saída do inquilino ficam de fora: são da locação, não do imóvel.
 */
export interface ManifestInspection {
  id: string;
  kind: Extract<InspectionKind, 'routine' | 'technical'>;
  performedOn: IsoDate;
  /** SHA-256 gravado ao finalizar: confere o PDF da vistoria. */
  fingerprint: string | null;
  /** Só na inspeção técnica: quem assina o laudo, o registro e a ART. */
  inspectorName: string | null;
  technicalRegistry: string | null;
  artNumber: string | null;
  items: number;
  /** Itens em estado regular, danificado ou ausente. */
  problems: number;
  /** Inspeção técnica: problemas por risco. */
  risks: Record<RiskLevel, number>;
}

/** Uma manutenção do plano: a última execução registrada e a próxima data prevista. */
export interface ManifestPlanTask {
  id: string;
  title: string;
  category: Category;
  intervalValue: number;
  intervalUnit: IntervalUnit;
  lastDoneOn: IsoDate | null;
  nextDueDate: IsoDate;
}

/**
 * O que o dossiê continha no momento da emissão, além dos serviços (que já têm a corrente de selos):
 * documentos em vigor, equipamentos com seus arquivos, as fotos impressas e as passagens de dono.
 * A impressão digital do manifesto é o SHA-256 de `canonicalJson(manifesto)`.
 */
export interface DossierManifest {
  version: number;
  issuedAt: string;
  records: { count: number; headHash: string | null };
  documents: ManifestDocument[];
  equipment: ManifestEquipment[];
  photos: (ManifestFile & { recordId: string })[];
  ownership: OwnershipEvent[];
  /** Só quando o dono escolheu incluir a identificação no dossiê. */
  identity?: PropertyIdentity;
  /** Versão 2 em diante. */
  profile?: ManifestProfile;
  requests?: ManifestRequest[];
  /** Se as solicitações em andamento entraram (as concluídas entram sempre). */
  openRequestsIncluded?: boolean;
  plan?: ManifestPlanTask[];
  /** Versão 4 em diante. */
  rooms?: ManifestRoom[];
  renovations?: ManifestRenovation[];
  insurance?: ManifestPolicy[];
  inspections?: ManifestInspection[];
  /** Quando o proprietário conferiu os dados (ISO 8601); null se não conferiu. */
  dataConfirmedAt?: string | null;
  /** Versão 5 em diante: garantias da construção e a prova da manutenção exigida, na emissão. */
  warranties?: ManifestWarranty[];
  /** Versão 6 em diante: o edifício a que a unidade está ligada (null se não está ou se o dono tirou). */
  building?: ManifestBuilding | null;
  /** Versão 7 em diante, só no dossiê de um edifício: a saúde na emissão (situações e contagens). */
  buildingHealth?: ManifestBuildingHealth | null;
  /** Versão 7 em diante, só no dossiê de um edifício: as assembleias liberadas aos moradores. */
  meetings?: ManifestMeeting[] | null;
}

export interface ManifestBuildingHealth {
  asOf: IsoDate;
  rulesVersion: number;
  areas: { area: HealthArea; level: HealthLevel; reason: string }[];
  metrics: HealthMetrics;
}

/** Só as liberadas aos moradores: o que a gestão já tornou público para o condomínio. */
export interface ManifestMeeting {
  id: string;
  kind: MeetingKind;
  heldOn: IsoDate;
  title: string;
  decisions: string[];
  /** A ata, se ela está entre os documentos deste dossiê. */
  documentId: string | null;
}

/**
 * A situação do edifício vista da unidade, na emissão. Só o que o morador já vê no painel e
 * nada de pessoas: sem síndico, sem outras unidades, sem solicitações, sem valores. O nome do
 * edifício e da unidade só entram se o dono incluiu a identificação (eles localizam o imóvel).
 */
export interface ManifestBuilding {
  name: string | null;
  unitName: string | null;
  linkedOn: IsoDate;
  plan: { total: number; overdue: number };
  lastInspection: { kind: InspectionKind; performedOn: IsoDate } | null;
  warranties: { system: string; title: string; endsOn: IsoDate }[];
  documents: { type: DocumentType; title: string; issuedOn: IsoDate | null; expiresOn: IsoDate | null }[];
}

export interface ManifestWarranty {
  id: string;
  system: string;
  title: string;
  startsOn: IsoDate;
  months: number;
  endsOn: IsoDate;
  source: string | null;
  documentId: string | null;
  maintenance: { taskId: string; title: string; doneCount: number; lastDoneOn: IsoDate | null; overdue: boolean }[];
}

/** Resumo da fotografia para a lista de dossiês; null nos dossiês emitidos antes dela existir. */
export interface DossierManifestSummary {
  hash: string;
  documents: number;
  equipment: number;
  files: number;
  transfers: number;
}

export function summarizeManifest(manifest: DossierManifest, hash: string): DossierManifestSummary {
  const files =
    manifest.photos.length +
    manifest.documents.reduce((n, d) => n + d.files.length, 0) +
    manifest.equipment.reduce((n, e) => n + e.files.length, 0);
  return {
    hash,
    documents: manifest.documents.length,
    equipment: manifest.equipment.length,
    files,
    transfers: manifest.ownership.filter((o) => o.kind === 'transferred').length,
  };
}

/**
 * JSON com as chaves em ordem alfabética e sem espaços: o mesmo conteúdo dá sempre o mesmo texto,
 * e portanto a mesma impressão digital, mesmo depois de passar pelo banco (que reordena as chaves).
 * A ordem das listas é preservada: ela faz parte do conteúdo.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Número inválido no manifesto.');
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  const entries = Object.keys(value)
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(',')}}`;
}

export interface Dossier {
  id: string;
  code: string;
  /** Emitido por um proprietário anterior e anexado à entrega: só para consulta e download. */
  fromPreviousOwner: boolean;
  recordsCount: number;
  headHash: string | null;
  includeCosts: boolean;
  includePhotos: boolean;
  includeIdentity: boolean;
  sizeBytes: number;
  createdAt: string;
  createdByName: string | null;
  revokedAt: string | null;
  manifest: DossierManifestSummary | null;
  /** Até quando o link funciona: no máximo 5 anos depois da emissão. */
  expiresAt: string;
  allowFiles: boolean;
  /** Aberturas da página de verificação por quem não tem acesso ao imóvel. */
  views: { count: number; lastAt: string | null };
  fileDownloads: number;
}

export function dossierExpired(d: Pick<Dossier, 'expiresAt'>, now = new Date()) {
  return new Date(d.expiresAt).getTime() <= now.getTime();
}

export interface PublicDossierRecord {
  seq: number;
  performedOn: IsoDate;
  title: string;
  category: Category;
  providerName: string | null;
  hash: string;
  voided: boolean;
}

/** Um arquivo liberado pelo dono. `available` é falso se ele sumiu ou mudou desde a emissão. */
export interface PublicDossierFile {
  id: string;
  group: 'document' | 'equipment' | 'photo';
  /** O documento, o equipamento ou o serviço a que o arquivo pertence. */
  context: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  available: boolean;
}

/**
 * Como um item da fotografia está hoje: igual, alterado, arquivado (documento), fora de uso
 * (equipamento) ou removido do Zelo. Mudar é normal (um seguro renovado, um aparelho trocado);
 * o que a página garante é mostrar a mudança.
 */
export type ManifestChange = 'unchanged' | 'changed' | 'archived' | 'retired' | 'removed';

export interface PublicManifestDocument {
  type: DocumentType;
  title: string;
  issuedOn: IsoDate | null;
  expiresOn: IsoDate | null;
  /** Validade calculada hoje, com as datas da emissão. */
  validity: DocumentValidity;
  files: number;
  change: ManifestChange;
  /** Nomes dos campos alterados, quando `change` é 'changed'. */
  changedFields: string[];
  /** Arquivos da emissão que sumiram ou mudaram. */
  filesChanged: number;
}

export interface PublicManifestEquipment {
  name: string;
  category: Category;
  brand: string | null;
  model: string | null;
  installedOn: IsoDate | null;
  warrantyUntil: IsoDate | null;
  retiredOn: IsoDate | null;
  files: number;
  change: ManifestChange;
  changedFields: string[];
  filesChanged: number;
}

/** O conteúdo da fotografia e o que mudou desde a emissão. */
export interface PublicDossierContent {
  /** A fotografia guardada ainda confere com a impressão digital da emissão. */
  intact: boolean;
  hash: string;
  documents: PublicManifestDocument[];
  equipment: PublicManifestEquipment[];
  ownership: OwnershipEvent[];
  /** Só quando o dono incluiu a identificação no dossiê. */
  identity: PropertyIdentity | null;
  /** Campos da identificação que mudaram (só os nomes, nunca o valor novo). */
  identityChanged: string[];
  /** O que entrou depois da emissão. */
  added: { documents: number; equipment: number; transfers: number };
  /** Null nos dossiês da versão 1. */
  profile: ManifestProfile | null;
  /** Como estavam na emissão; `now` diz como estão hoje (null = removida do Zelo). */
  requests: (Omit<ManifestRequest, 'id'> & { now: IssueStatus | null })[] | null;
  openRequestsIncluded: boolean;
  plan: Omit<ManifestPlanTask, 'id'>[] | null;
  /** Versão 4 em diante (null nas anteriores). */
  rooms: Omit<ManifestRoom, 'id'>[] | null;
  /** `now`: a situação de hoje (null = removida do Zelo). */
  renovations: (Omit<ManifestRenovation, 'id'> & { now: RenovationStatus | null })[] | null;
  insurance: (Omit<ManifestPolicy, 'id'> & { change: ManifestChange; changedFields: string[] })[] | null;
  /** `change`: 'removed' se a vistoria saiu do Zelo; finalizada, ela não muda. */
  inspections: (Omit<ManifestInspection, 'id'> & { change: ManifestChange })[] | null;
  dataConfirmedAt: string | null;
  /** Versão 6 em diante: o edifício como estava na emissão (null se não entrou). */
  building: ManifestBuilding | null;
  /** Versão 7 em diante, nos dossiês de edifício (null nos outros e nos antigos). */
  buildingHealth: ManifestBuildingHealth | null;
  meetings: (Omit<ManifestMeeting, 'id'> & { change: ManifestChange })[] | null;
  /**
   * O imóvel mudou de proprietário depois da emissão: a comparação com o estado atual para
   * nessa data. O que o novo proprietário fez depois não aparece para quem tem o link antigo.
   */
  comparedUntil: string | null;
}

/**
 * Estado de um código de dossiê:
 * - `active`: válido e com o conteúdo disponível;
 * - `revoked`: o proprietário revogou;
 * - `expired`: o prazo do link terminou;
 * - `unavailable`: o imóvel está na lixeira; o conteúdo volta se ele for restaurado;
 * - `removed`: o conteúdo saiu do Zelo (imóvel excluído, ou o emissor excluiu a conta e o dossiê
 *   não foi anexado a uma entrega); sobra só o registro de autenticidade.
 */
export type DossierState = 'active' | 'revoked' | 'expired' | 'unavailable' | 'removed';

/**
 * Camada de autenticidade: o que o Zelo pode afirmar sobre o código mesmo sem o conteúdo.
 * Não traz imóvel, nomes nem endereço.
 */
export interface DossierAuthenticity {
  code: string;
  issuedAt: string;
  state: DossierState;
  revokedAt: string | null;
  expiresAt: string | null;
  removedAt: string | null;
  recordsCount: number;
  /** Selo do último serviço incluído; null se ainda não havia serviços selados. */
  headHash: string | null;
  /** Impressão digital da fotografia do conteúdo; null nos dossiês anteriores a ela. */
  manifestHash: string | null;
  /**
   * SHA-256 do PDF, para conferir no navegador uma cópia recebida. `emission`: registrado na
   * emissão; `backfill`: registrado depois, a partir do arquivo guardado no Zelo naquela data.
   */
  pdf: { sha256: string; source: 'emission' | 'backfill'; recordedAt: string } | null;
}

/** Resposta da página pública: a autenticidade sempre; os detalhes só com o dossiê ativo. */
export interface PublicDossier {
  authenticity: DossierAuthenticity;
  details: PublicDossierDetails | null;
}

/** Camada de conteúdo, só enquanto o dossiê está ativo e o imóvel existe. */
export type PublicDossierDetails = {
      code: string;
      createdAt: string;
      /** Como estava na emissão. Null nos dossiês antigos emitidos antes de uma transferência. */
      property: { name: string | null; city: string | null; state: string | null };
      recordsCount: number;
      headHash: string | null;
      /**
       * A cadeia de selos continua íntegra e o último registro do dossiê ainda tem o mesmo selo:
       * nada do que está no PDF foi alterado depois.
       */
      intact: boolean;
      /**
       * Registros selados depois da emissão do dossiê (o histórico continuou crescendo).
       * Se o imóvel mudou de proprietário depois, só os registrados até a transferência.
       */
      newerRecords: number;
      /** Primeira transferência aceita depois da emissão, se houve. */
      ownerChangedAt: string | null;
      records: PublicDossierRecord[];
      expiresAt: string | null;
      /** Vazio quando o dono não liberou os arquivos. */
      files: PublicDossierFile[];
      /** Null nos dossiês emitidos antes da fotografia existir. */
      content: PublicDossierContent | null;
    };
