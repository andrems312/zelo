import { z } from 'zod';
import type { IsoDate } from './dates';
import type { HealthArea, HealthLevel } from './buildings';
import type { IssuePriority, IssueStatus } from './issues';
import { MAX_UNITS_PER_BUILDING } from './buildings';
import { BR_STATES, optionalText, postalCodeSchema } from './properties';

/**
 * Administradoras (docs/ADMINISTRADORAS.md). Uma administradora é uma empresa com equipe
 * própria. O síndico dá a ela acesso ao edifício com o código de conexão, com um teto
 * (gestão ou consulta), e pode encerrar quando quiser. A equipe entra no edifício como
 * gestão ou conselho, conforme o papel na administradora; as unidades nunca entram.
 */

export const ORG_ROLES = {
  admin: 'Administrador',
  manager: 'Gerente predial',
  assistant: 'Assistente',
} as const;
export type OrgRole = keyof typeof ORG_ROLES;

export const ORG_ROLE_HINTS: Record<OrgRole, string> = {
  admin: 'Cuida da equipe e da carteira, e trabalha em todos os edifícios.',
  manager: 'Trabalha nos edifícios atribuídos a ele: plano, solicitações, documentos, vistorias e relatórios.',
  assistant: 'Consulta os edifícios atribuídos e acompanha a carteira, sem editar.',
};

/** O que cada papel faz na própria administradora. */
export const ORG_PERMISSIONS = ['org.view', 'org.team', 'org.buildings', 'org.code'] as const;
export type OrgPermission = (typeof ORG_PERMISSIONS)[number];
const ORG_ROLE_PERMISSIONS: Record<OrgRole, ReadonlySet<OrgPermission>> = {
  admin: new Set(ORG_PERMISSIONS),
  manager: new Set(['org.view']),
  assistant: new Set(['org.view']),
};
export function orgCan(role: OrgRole, permission: OrgPermission): boolean {
  return ORG_ROLE_PERMISSIONS[role].has(permission);
}

/** O teto que o síndico dá à administradora no edifício. */
export const MANAGEMENT_ACCESS = {
  editor: 'Gestão: a equipe edita o plano, as solicitações, os documentos e as vistorias',
  viewer: 'Consulta: a equipe acompanha, sem editar',
} as const;
export type ManagementAccess = keyof typeof MANAGEMENT_ACCESS;

/** O papel de alguém da equipe dentro do edifício: o menor entre o teto e o papel na administradora. */
export function staffBuildingRole(orgRole: OrgRole, access: ManagementAccess): ManagementAccess {
  return orgRole === 'assistant' ? 'viewer' : access;
}

export const MAX_ORGANIZATIONS_PER_USER = 5;
export const MAX_ORG_MEMBERS = 100;
/** Pessoas da administradora com acesso a um mesmo edifício (além das convidadas pelo síndico). */
export const MAX_ORG_STAFF_PER_BUILDING = 20;
export const ORG_INVITE_DAYS = 7;

const name = z
  .string({ error: 'Informe o nome da administradora.' })
  .trim()
  .min(2, 'Nome curto demais.')
  .max(120, 'Nome longo demais.');
const taxId = z
  .string()
  .trim()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((v) => v === '' || v.length === 14, 'O CNPJ tem 14 números.')
  .transform((v) => v || null)
  .nullish();

export const createOrganizationInput = z.object({ name, taxId });
export const updateOrganizationInput = z.object({ name: name.optional(), taxId });
export const orgRoleSchema = z.enum(['admin', 'manager', 'assistant'], { error: 'Escolha o papel.' });
export const orgInviteInput = z.object({
  email: z.email({ error: 'Informe um e-mail válido.' }).trim().toLowerCase(),
  role: orgRoleSchema,
});
export const updateOrgMemberInput = z.object({ role: orgRoleSchema });
export const orgInviteTokenInput = z.object({ token: z.string().min(10).max(200) });
export const assignTeamInput = z.object({ userIds: z.array(z.uuid()).max(MAX_ORG_STAFF_PER_BUILDING) });
export const connectOrganizationInput = z.object({
  code: z
    .string({ error: 'Informe o código.' })
    .trim()
    .transform((v) => v.toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .pipe(z.string().min(6, 'Código incompleto.').max(16, 'Código longo demais.')),
  access: z.enum(['editor', 'viewer']).default('editor'),
});
export const updateManagementInput = z.object({ access: z.enum(['editor', 'viewer']) });
export const monthInput = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês no formato AAAA-MM.'),
});

export interface Organization {
  id: string;
  name: string;
  taxId: string | null;
  myRole: OrgRole;
  /** Só para quem administra: o código que vai para o síndico. */
  connectCode: string | null;
  buildings: number;
  members: number;
  createdAt: string;
}

export interface OrgMember {
  userId: string;
  name: string;
  email: string;
  role: OrgRole;
  joinedAt: string;
  isYou: boolean;
  /** Edifícios em que trabalha (o administrador, em todos). */
  buildings: number;
}

export interface OrgInvite {
  id: string;
  email: string;
  role: OrgRole;
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface OrgInvitePreview {
  organizationName: string;
  role: OrgRole;
  email: string;
  invitedByName: string | null;
  expiresAt: string;
}

export interface ManagementTeamMember {
  userId: string;
  name: string;
  role: OrgRole;
  /** O papel que a pessoa tem no edifício por causa do vínculo. */
  buildingRole: ManagementAccess;
}

export interface BuildingManagement {
  id: string;
  building: { id: string; name: string; city: string | null; state: string | null };
  organization: { id: string | null; name: string };
  access: ManagementAccess;
  startedAt: string;
  grantedByName: string | null;
  endedAt: string | null;
  endedByName: string | null;
  endReason: 'revoked' | 'replaced' | 'left' | null;
  /** A equipe com acesso agora (vazia no vínculo encerrado). */
  team: ManagementTeamMember[];
  /** O vínculo nasceu de um pré-cadastro da administradora, conferido pelo síndico no aceite. */
  fromDraft: { createdAt: string; acceptedAt: string | null; linkedExisting: boolean } | null;
}

export const END_REASONS = {
  revoked: 'Encerrado pelo síndico',
  replaced: 'Substituída por outra administradora',
  left: 'Encerrado pela administradora',
} as const;

export interface BuildingAdministration {
  current: BuildingManagement | null;
  history: BuildingManagement[];
}

// ---------------------------------------------------------------------------
// Carteira: o que a administradora acompanha em todos os edifícios
// ---------------------------------------------------------------------------

export type PortfolioTrend = 'better' | 'worse' | 'same' | 'new';

export interface PortfolioBuilding {
  managementId: string;
  buildingId: string;
  name: string;
  city: string | null;
  state: string | null;
  access: ManagementAccess;
  /** Se quem consulta cuida deste edifício (atribuído ou administrador). */
  mine: boolean;
  team: string[];
  units: { total: number; linked: number };
  /** Situação de hoje, área por área (só as que o papel vê). */
  levels: Partial<Record<HealthArea, HealthLevel>>;
  /** 0 = tudo em dia; soma 1 por área que pede atenção e 2 por prioridade. */
  score: number;
  trend: PortfolioTrend;
  /** Áreas que pioraram desde o retrato de comparação. */
  worsened: HealthArea[];
  comparedTo: IsoDate | null;
  issues: { open: number; urgent: number; oldestOpenOn: IsoDate | null } | null;
  planOverdue: number;
  nextDeadline: PortfolioDeadline | null;
}

export interface PortfolioDeadline {
  buildingId: string;
  buildingName: string;
  kind: 'document' | 'warranty';
  /** Documento: o tipo (AVCB, laudo...); garantia: o sistema. */
  label: string;
  title: string;
  date: IsoDate;
  expired: boolean;
}

/** Solicitação que pede atenção: sem nome de morador, só a unidade (como a gestão já vê). */
export interface PortfolioIssue {
  id: string;
  buildingId: string;
  buildingName: string;
  title: string;
  priority: IssuePriority;
  status: IssueStatus;
  requestedOn: IsoDate;
  unitName: string | null;
  /** Por que entrou: urgente, ou aberta há mais de 30 dias. */
  reason: 'urgent' | 'old';
}

export interface Portfolio {
  organization: { id: string; name: string; myRole: OrgRole };
  today: IsoDate;
  /** all: o administrador vê todos; assigned: só os edifícios atribuídos. */
  scope: 'all' | 'assigned';
  totals: {
    buildings: number;
    urgent: number;
    attention: number;
    worsened: number;
    openIssues: number;
    urgentIssues: number;
    expired: number;
    expiringSoon: number;
    planOverdue: number;
    unitsTotal: number;
    unitsLinked: number;
    /** Pré-cadastros esperando o síndico (sem dados do condomínio). */
    pendingDrafts: number;
  };
  buildings: PortfolioBuilding[];
  issues: PortfolioIssue[];
  deadlines: PortfolioDeadline[];
}

/** Janela dos vencimentos da carteira. */
export const PORTFOLIO_DEADLINE_DAYS = 90;
/** Comparação da evolução: o retrato de cerca de 4 semanas atrás. */
export const PORTFOLIO_TREND_WEEKS = 4;

const LEVEL_RANK: Record<HealthLevel, number> = { ok: 0, empty: 0, attention: 1, urgent: 2 };
export function healthScore(levels: Partial<Record<HealthArea, HealthLevel>>): number {
  return Object.values(levels).reduce((s, l) => s + LEVEL_RANK[l!], 0);
}
/** Áreas em que a situação de `now` é pior que a de `before`. */
export function worsenedAreas(
  before: Partial<Record<HealthArea, HealthLevel>>,
  now: Partial<Record<HealthArea, HealthLevel>>,
): HealthArea[] {
  return (Object.keys(now) as HealthArea[]).filter((a) => before[a] && LEVEL_RANK[now[a]!] > LEVEL_RANK[before[a]!]);
}

// ---------------------------------------------------------------------------
// Relatório mensal do edifício
// ---------------------------------------------------------------------------

export interface MonthlyReport {
  building: { id: string; name: string; city: string | null; state: string | null };
  month: string;
  from: IsoDate;
  to: IsoDate;
  generatedAt: string;
  generatedByName: string;
  /** A administradora de quem gerou, se o acesso vem dela. */
  organizationName: string | null;
  /** Retratos semanais do mês (nunca editados). */
  weeks: { periodStart: IsoDate; levels: Partial<Record<HealthArea, HealthLevel>> }[];
  start: { periodStart: IsoDate; levels: Partial<Record<HealthArea, HealthLevel>>; metrics: Record<string, number | null> } | null;
  end: { periodStart: IsoDate; levels: Partial<Record<HealthArea, HealthLevel>>; metrics: Record<string, number | null> } | null;
  worsened: HealthArea[];
  improved: HealthArea[];
  /** Serviços feitos no mês (null se o papel não vê o histórico). */
  services: { title: string; performedOn: IsoDate; sealed: boolean }[] | null;
  issues: {
    opened: number;
    closed: number;
    openAtEnd: number;
    list: { title: string; status: IssueStatus; priority: IssuePriority; requestedOn: IsoDate; unitName: string | null }[];
  } | null;
  /** Documentos vencidos no fim do mês ou que vencem nos 90 dias seguintes. */
  documents: { title: string; type: string; expiresOn: IsoDate; expired: boolean }[] | null;
  meetings: { title: string; heldOn: IsoDate; decisions: number }[] | null;
}

export function monthRange(month: string): { from: IsoDate; to: IsoDate } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

// ---------------------------------------------------------------------------
// Pré-cadastro de edifício pela administradora, com convite ao síndico
// (docs/ADMINISTRADORAS.md §8). Até o aceite, não existe edifício: só o que a
// administradora informou. O síndico confere, corrige, escolhe criar um edifício
// novo ou usar um que já tem no Zelo, e autoriza o nível de acesso.
// ---------------------------------------------------------------------------

export const BUILDING_DRAFT_DAYS = 14;
export const MAX_PENDING_DRAFTS = 200;
export const MAX_DRAFTS_PER_DAY = 30;
/** Depois de expirado sem reenvio, o contato do síndico é apagado. */
export const DRAFT_CONTACT_RETENTION_DAYS = 30;

const draftName = z
  .string({ error: 'Dê o nome do edifício.' })
  .trim()
  .min(2, 'Dê um nome com pelo menos 2 caracteres.')
  .max(60, 'O nome pode ter no máximo 60 caracteres.');
const floor = (label: string) => z.number({ error: `Informe ${label}.` }).int(`Informe ${label}.`).min(0, `Informe ${label}.`).max(200, `Informe ${label}.`);

export const draftUnitsSchema = z
  .object({
    fromFloor: floor('o primeiro andar'),
    toFloor: floor('o último andar'),
    perFloor: z.number({ error: 'Informe quantas por andar.' }).int().min(1, 'Ao menos 1 por andar.').max(40, 'No máximo 40 por andar.'),
  })
  .refine((u) => u.toFloor >= u.fromFloor, { message: 'O último andar vem depois do primeiro.', path: ['toFloor'] })
  .refine((u) => (u.toFloor - u.fromFloor + 1) * u.perFloor <= MAX_UNITS_PER_BUILDING, {
    message: `No máximo ${MAX_UNITS_PER_BUILDING} unidades.`,
    path: ['perFloor'],
  });

/** Só dados básicos, públicos por natureza (como numa fachada ou num cadastro de condomínio). */
export const buildingDraftDataSchema = z.object({
  name: draftName,
  street: optionalText(120, 'Endereço longo demais.'),
  streetNumber: optionalText(12, 'Número longo demais.'),
  neighborhood: optionalText(80, 'Bairro longo demais.'),
  postalCode: postalCodeSchema,
  city: optionalText(80, 'Cidade longa demais.'),
  state: z.enum(BR_STATES, { error: 'Escolha um estado válido.' }).nullable().optional(),
  builtYear: z.number().int().min(1800, 'Informe um ano válido.').max(new Date().getFullYear() + 5, 'Informe um ano válido.').nullable().optional(),
  units: draftUnitsSchema.nullable().optional(),
});
export type BuildingDraftData = z.output<typeof buildingDraftDataSchema>;

const managerEmail = z.email({ error: 'Informe o e-mail do síndico.' }).trim().toLowerCase();
const managerName = z.string({ error: 'Informe o nome do síndico.' }).trim().min(2, 'Informe o nome do síndico.').max(80, 'Nome longo demais.');
const draftMessage = z.string().trim().max(500, 'Use no máximo 500 caracteres.').nullish();

export const createBuildingDraftInput = z.object({
  data: buildingDraftDataSchema,
  managerName,
  managerEmail,
  proposedAccess: z.enum(['editor', 'viewer']).default('editor'),
  message: draftMessage,
});
export type CreateBuildingDraftInput = z.input<typeof createBuildingDraftInput>;
export const updateBuildingDraftInput = z.object({
  data: buildingDraftDataSchema.optional(),
  managerName: managerName.optional(),
  managerEmail: managerEmail.optional(),
  proposedAccess: z.enum(['editor', 'viewer']).optional(),
  message: draftMessage,
});

export const buildingInviteTokenInput = z.object({ token: z.string().min(10).max(200) });
export const acceptBuildingDraftInput = z.object({
  token: z.string().min(10).max(200),
  access: z.enum(['editor', 'viewer']),
  /** Criar o edifício com os dados conferidos, ou usar um edifício que a pessoa já tem no Zelo. */
  target: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('new'), data: buildingDraftDataSchema }),
    z.object({ mode: z.literal('existing'), buildingId: z.uuid() }),
  ]),
  /** A declaração de quem aceita. Fica registrada, mas não prova representação legal. */
  declaration: z.literal(true, { error: 'Confirme que você é o síndico ou está autorizado pelo condomínio.' }),
});
export type AcceptBuildingDraftInput = z.input<typeof acceptBuildingDraftInput>;

export const DECLINE_REASONS = {
  not_manager: 'Não sou o síndico deste condomínio',
  no_relationship: 'O condomínio não trabalha com esta administradora',
  wrong_building: 'Não reconheço este edifício',
  other: 'Outro motivo',
} as const;
export type DeclineReason = keyof typeof DECLINE_REASONS;
export const declineBuildingDraftInput = z.object({
  token: z.string().min(10).max(200),
  reason: z.enum(Object.keys(DECLINE_REASONS) as [DeclineReason, ...DeclineReason[]], { error: 'Escolha o motivo.' }),
});

export type BuildingDraftStatus = 'pending' | 'expired' | 'accepted' | 'declined' | 'canceled';
export const DRAFT_STATUS: Record<BuildingDraftStatus, string> = {
  pending: 'Aguardando o síndico',
  expired: 'Convite expirado',
  accepted: 'Aceito pelo síndico',
  declined: 'Recusado pelo síndico',
  canceled: 'Cancelado',
};

export interface BuildingDraft {
  id: string;
  data: BuildingDraftData;
  unitsCount: number;
  status: BuildingDraftStatus;
  /** Só para quem administra a administradora; some quando o convite termina sem aceite. */
  managerName: string | null;
  managerEmail: string | null;
  proposedAccess: ManagementAccess;
  message: string | null;
  expiresAt: string;
  sentCount: number;
  createdAt: string;
  createdByName: string | null;
  endedAt: string | null;
  declineReason: DeclineReason | null;
  /** Depois do aceite: o edifício (o acesso vem do vínculo, como em qualquer outro). */
  buildingId: string | null;
  linkedExisting: boolean;
}

export interface OwnBuildingOption {
  id: string;
  name: string;
  city: string | null;
  state: string | null;
  /** Nome ou endereço batem com o pré-cadastro. */
  match: boolean;
  /** A administradora atual, se houver (o aceite a substitui). */
  currentOrganization: string | null;
}

export interface BuildingInvitePreview {
  organizationName: string;
  organizationTaxId: string | null;
  invitedByName: string | null;
  email: string;
  data: BuildingDraftData;
  unitsCount: number;
  proposedAccess: ManagementAccess;
  message: string | null;
  expiresAt: string;
  /** Só para quem entrou com o e-mail convidado: os edifícios de que já é síndico no Zelo. */
  ownBuildings: OwnBuildingOption[] | null;
}

export function draftUnitsCount(units: BuildingDraftData['units']): number {
  return units ? (units.toFloor - units.fromFloor + 1) * units.perFloor : 0;
}

const NOISE = /\b(edificio|condominio|residencial|predio|ed|cond|res)\b/g;
function norm(v: string | null | undefined) {
  return (v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(NOISE, ' ')
    .replace(/[^a-z0-9]+/g, '');
}
/** Chave para achar o mesmo prédio: nome sem "Edifício/Condomínio", cidade. */
export function buildingNameKey(name: string, city: string | null | undefined) {
  return `${norm(name)}|${norm(city)}`;
}
/** Chave de endereço (rua e número na cidade), ou null sem rua e número. */
export function buildingAddressKey(street: string | null | undefined, number: string | null | undefined, city: string | null | undefined) {
  const s = norm(street);
  const n = norm(number);
  return s && n ? `${s}|${n}|${norm(city)}` : null;
}
export function buildingsMatch(
  a: { name: string; city?: string | null; street?: string | null; streetNumber?: string | null },
  b: { name: string; city?: string | null; street?: string | null; streetNumber?: string | null },
) {
  if (buildingNameKey(a.name, a.city) === buildingNameKey(b.name, b.city)) return true;
  const ka = buildingAddressKey(a.street, a.streetNumber, a.city);
  return ka !== null && ka === buildingAddressKey(b.street, b.streetNumber, b.city);
}
