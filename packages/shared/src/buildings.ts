import { z } from 'zod';
import type { Category, PropertyKind } from './catalog';
import type { ConstructionSystem, ConstructionWarrantyStatus } from './warranties';
import type { DocumentType } from './documents';
import type { IsoDate } from './dates';
import type { IssuePriority, IssueStatus } from './issues';
import type { InspectionKind, RiskLevel } from './inspections';
import { addDays } from './dates';
import type { TaskStatus } from './plan';
import type { MemberRole } from './properties';
import { optionalText, patchSchema } from './properties';
import { ROLE_DESCRIPTION, ROLE_LABEL } from './sharing';

/**
 * Edifícios e condomínios (docs/EDIFICIOS.md). O edifício é um imóvel do tipo `building`; as
 * unidades são linhas dele, ligadas, quando o dono quer, ao imóvel que ele já tem no Zelo.
 * O morador nunca vira membro do edifício: vê só o painel servido pela própria unidade.
 */

export const MAX_UNITS_PER_BUILDING = 500;
/** O código de ligação vale por este tempo; depois a gestão gera outro. */
export const UNIT_CODE_DAYS = 90;
export const UNIT_CODE_LENGTH = 10;
/** Sem 0/O, 1/I/L: o código é lido em papel e digitado no celular. */
export const UNIT_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** Os papéis com o nome que têm no edifício. */
export const BUILDING_ROLE_LABELS: Partial<Record<MemberRole, string>> = {
  owner: 'Síndico',
  editor: 'Gestão',
  viewer: 'Conselho',
  professional: 'Profissional',
};

export const BUILDING_ROLE_HINTS: Partial<Record<MemberRole, string>> = {
  owner: 'Responde pelo edifício no Zelo: pessoas, dossiê e a troca de síndico',
  editor: 'Administradora, subsíndico ou zelador: plano, histórico, documentos, unidades e gastos',
  viewer: 'Conselho: vê tudo, inclusive os gastos, sem alterar',
  professional: 'Técnico: plano, histórico, equipamentos e vistorias, sem dinheiro',
};

/** O nome do papel conforme o tipo de imóvel (no edifício: síndico, gestão, conselho). */
export function roleLabel(role: MemberRole, kind: PropertyKind): string {
  return (kind === 'building' && BUILDING_ROLE_LABELS[role]) || ROLE_LABEL[role];
}

export function roleDescription(role: MemberRole, kind: PropertyKind): string {
  return (kind === 'building' && BUILDING_ROLE_HINTS[role]) || (ROLE_DESCRIPTION as Partial<Record<MemberRole, string>>)[role] || '';
}

/** "Bloco B · Apto 84" */
export function unitName(u: { label: string; block: string | null }): string {
  return u.block ? `${u.block} · ${u.label}` : u.label;
}

/** Normaliza o que a pessoa digitou ("abcde-fghjk", com espaços) para comparar com o código. */
export function normalizeUnitCode(raw: string): string {
  return raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

/** "ABCDE-FGHJK", para ler e digitar. */
export function formatUnitCode(code: string): string {
  return code.length > 5 ? `${code.slice(0, 5)}-${code.slice(5)}` : code;
}

/**
 * Unidades por andar: "Apto 11" a "Apto 84" (andar e posição). Com 10 ou mais por andar, a
 * posição ganha dois dígitos ("Apto 101" a "Apto 1012").
 */
export function unitsByFloor(fromFloor: number, toFloor: number, perFloor: number, prefix = 'Apto'): { label: string; floor: string }[] {
  const out: { label: string; floor: string }[] = [];
  const width = perFloor >= 10 ? 2 : 1;
  for (let floor = fromFloor; floor <= toFloor; floor++) {
    for (let n = 1; n <= perFloor; n++) {
      out.push({ label: `${prefix} ${floor}${String(n).padStart(width, '0')}`.trim(), floor: `${floor}º` });
    }
  }
  return out;
}

const unitShape = {
  label: z
    .string({ error: 'Dê um nome à unidade.' })
    .trim()
    .min(1, 'Dê um nome à unidade.')
    .max(30, 'Use no máximo 30 caracteres.'),
  block: optionalText(30, 'Bloco longo demais.'),
  floor: optionalText(10, 'Andar longo demais.'),
};
export const unitInput = z.object(unitShape);
export type UnitInput = z.input<typeof unitInput>;
export const updateUnitInput = z.object(unitShape).partial();
export const bulkUnitsInput = z.object({
  units: z.array(unitInput).min(1, 'Informe ao menos uma unidade.').max(200, 'Cadastre no máximo 200 unidades por vez.'),
});

export const linkUnitInput = z.object({
  code: z
    .string({ error: 'Digite o código que a gestão do edifício entregou.' })
    .transform(normalizeUnitCode)
    .refine((v) => v.length === UNIT_CODE_LENGTH, 'O código tem 10 letras e números.'),
});

export const managerHandoverInput = z.object({ userId: z.uuid() });

/** Solicitação de área comum aberta pelo morador, pela unidade. */
export const residentIssueInput = z.object({
  title: z
    .string({ error: 'Descreva o problema em poucas palavras.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  description: optionalText(2000, 'Descrição longa demais.'),
});

/** A unidade como a gestão do edifício vê: nada do imóvel nem de quem mora. */
export interface BuildingUnit {
  id: string;
  label: string;
  block: string | null;
  floor: string | null;
  linked: boolean;
  linkedAt: string | null;
  /** Há um código gerado e ainda válido (o código em si só aparece uma vez, ao gerar). */
  codeActive: boolean;
  codeExpiresAt: string | null;
}

/** A unidade ligada, como o dono dela vê no próprio imóvel. */
export interface UnitLink {
  unitId: string;
  unitName: string;
  linkedAt: string;
  buildingName: string;
}

export interface BuildingPanelTask {
  id: string;
  title: string;
  category: Category;
  nextDueDate: IsoDate;
  lastDoneOn: IsoDate | null;
  status: TaskStatus;
}

export interface BuildingPanelWarranty {
  id: string;
  system: ConstructionSystem;
  title: string;
  endsOn: IsoDate;
  status: ConstructionWarrantyStatus;
  maintenanceOverdue: boolean;
}

export interface BuildingPanelDocument {
  id: string;
  type: DocumentType;
  title: string;
  issuedOn: IsoDate | null;
  expiresOn: IsoDate | null;
  files: { id: string; filename: string; mimeType: string; sizeBytes: number }[];
}

export interface BuildingPanelService {
  id: string;
  title: string;
  category: Category;
  performedOn: IsoDate;
}

export interface BuildingPanelIssue {
  id: string;
  title: string;
  status: IssueStatus;
  requestedOn: IsoDate;
  resolvedAt: string | null;
}

/**
 * O que a pessoa da unidade vê do edifício: uma projeção escolhida, sem dinheiro, sem
 * prestadores, sem pessoas e sem as outras unidades.
 */
export interface BuildingPanel {
  link: UnitLink;
  building: {
    name: string;
    kind: PropertyKind;
    city: string | null;
    state: string | null;
    /** O síndico (só o nome), para saber com quem falar. */
    managerName: string | null;
  };
  plan: { total: number; overdue: number; tasks: BuildingPanelTask[] };
  warranties: BuildingPanelWarranty[];
  documents: BuildingPanelDocument[];
  services: BuildingPanelService[];
  /** Só as que a própria pessoa abriu por esta unidade. */
  myIssues: BuildingPanelIssue[];
  /** As assembleias que a gestão liberou aos moradores. */
  meetings: BuildingPanelMeeting[];
}

// ---------------------------------------------------------------------------
// Assembleias: o registro do que foi decidido, não o sistema da assembleia. Sem convocação,
// quórum, votação, procuração nem rateio: isso é da convenção, da administradora e do jurídico.
// O documento que vale é a ata (um documento do tipo "Ata de assembleia").
// ---------------------------------------------------------------------------

export const MEETING_KINDS = { ordinary: 'Ordinária', extraordinary: 'Extraordinária' } as const;
export type MeetingKind = keyof typeof MEETING_KINDS;
export const MAX_MEETINGS_PER_BUILDING = 300;
export const MAX_DECISIONS_PER_MEETING = 30;

export const meetingInput = z.object({
  kind: z.enum(Object.keys(MEETING_KINDS) as [MeetingKind, ...MeetingKind[]]).default('ordinary'),
  heldOn: z.iso.date({ error: 'Informe a data da assembleia.' }),
  title: z.string().trim().min(3, 'Dê um título com pelo menos 3 letras.').max(120, 'Use no máximo 120 caracteres.'),
  agenda: optionalText(2000, 'Use no máximo 2000 caracteres na pauta.'),
  /** As deliberações, uma por item, como a ata registra. */
  decisions: z
    .array(z.string().trim().min(1).max(300, 'Cada deliberação com no máximo 300 caracteres.'))
    .max(MAX_DECISIONS_PER_MEETING, `No máximo ${MAX_DECISIONS_PER_MEETING} deliberações.`)
    .default([]),
  documentId: z.uuid().nullable().default(null),
  residentsVisible: z.boolean().default(false),
});
export type MeetingInput = z.input<typeof meetingInput>;
export const updateMeetingInput = patchSchema(meetingInput);

export interface BuildingMeeting {
  id: string;
  kind: MeetingKind;
  heldOn: IsoDate;
  title: string;
  agenda: string | null;
  decisions: string[];
  document: { id: string; title: string; residentsVisible: boolean } | null;
  residentsVisible: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BuildingPanelMeeting {
  id: string;
  kind: MeetingKind;
  heldOn: IsoDate;
  title: string;
  decisions: string[];
  /** A ata, só se ela também foi liberada (os arquivos estão em `documents`). */
  documentId: string | null;
}

// ---------------------------------------------------------------------------
// Saúde do edifício: o que os dados do Zelo mostram, área por área. Não é laudo, nem diz se o
// condomínio cumpre a lei: as regras de "atenção" são do produto e estão escritas abaixo.
// ---------------------------------------------------------------------------

export const HEALTH_LEVELS = { ok: 'Em dia', attention: 'Pede atenção', urgent: 'Prioridade', empty: 'Sem dados' } as const;
export type HealthLevel = keyof typeof HEALTH_LEVELS;
/** Garantia que acaba em até este prazo entra na lista "termina em breve". */
export const HEALTH_WARRANTY_SOON_DAYS = 180;
/** Sem vistoria ou inspeção finalizada nesse período, pede atenção (o mesmo do passaporte). */
export const HEALTH_INSPECTION_MONTHS = 24;

export interface BuildingHealth {
  today: IsoDate;
  units: { total: number; linked: number };
  plan: {
    total: number;
    overdue: number;
    dueSoon: number;
    doneLast12Months: number;
    /** Tarefas cuja periodicidade depende de norma local ("confirme a periodicidade"). */
    toConfirm: number;
    overdueTasks: { id: string; title: string; nextDueDate: IsoDate }[];
  };
  /** Null quando o papel não vê documentos (as garantias são documentos do imóvel). */
  warranties: {
    active: number;
    maintenanceOverdue: number;
    ending: { id: string; title: string; system: ConstructionSystem; endsOn: IsoDate; daysLeft: number }[];
  } | null;
  inspections: {
    last: { id: string; kind: InspectionKind; performedOn: IsoDate } | null;
    lastTechnical: {
      id: string;
      performedOn: IsoDate;
      risks: Record<RiskLevel, number>;
      /** Problemas críticos ou médios cuja solicitação não foi encerrada (ou que não viraram solicitação). */
      openFindings: number;
    } | null;
    drafts: number;
  } | null;
  issues: {
    open: number;
    highPriority: number;
    fromResidents: number;
    oldestOpenOn: IsoDate | null;
    doneLast90Days: number;
    openList: { id: string; title: string; status: IssueStatus; priority: IssuePriority; requestedOn: IsoDate; unitName: string | null }[];
  } | null;
  documents: {
    expired: { id: string; title: string; type: DocumentType; expiresOn: IsoDate }[];
    expiring: { id: string; title: string; type: DocumentType; expiresOn: IsoDate }[];
    /** Os nomes dos documentos essenciais que faltam (os mesmos do passaporte). */
    missingEssential: string[];
    lastMeeting: { id: string; title: string; heldOn: IsoDate; kind: MeetingKind } | null;
  } | null;
}

export type HealthArea = 'plan' | 'warranties' | 'inspections' | 'issues' | 'documents';
export const HEALTH_AREA_LABELS: Record<HealthArea, string> = {
  plan: 'Manutenção',
  issues: 'Solicitações',
  inspections: 'Vistorias e inspeções',
  warranties: 'Garantias da construção',
  documents: 'Documentos e assembleias',
};
export interface HealthVerdict {
  level: HealthLevel;
  /** Uma frase com o motivo, para o síndico saber o que olhar. */
  reason: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * As regras de cada área, todas do produto (não de norma):
 * - plano: atrasada pede atenção; sem plano, sem dados;
 * - garantias: manutenção exigida atrasada pede atenção;
 * - vistorias: problema crítico em aberto é prioridade; médio em aberto ou nenhuma vistoria
 *   finalizada em 24 meses pede atenção;
 * - solicitações: urgente em aberto é prioridade; aberta há mais de 30 dias pede atenção;
 * - documentos: vencido é prioridade; vencendo ou essencial faltando pede atenção.
 */
export function healthVerdicts(h: BuildingHealth): Partial<Record<HealthArea, HealthVerdict>> {
  const out: Partial<Record<HealthArea, HealthVerdict>> = {};
  const p = h.plan;
  out.plan = !p.total
    ? { level: 'empty', reason: 'O edifício ainda não tem plano de manutenção.' }
    : p.overdue
      ? { level: 'attention', reason: `${plural(p.overdue, 'manutenção atrasada', 'manutenções atrasadas')} de ${p.total}.` }
      : { level: 'ok', reason: `As ${p.total} manutenções do plano estão em dia.` };
  if (h.warranties) {
    const w = h.warranties;
    out.warranties = !w.active
      ? { level: 'empty', reason: 'Nenhuma garantia da construção vigente cadastrada.' }
      : w.maintenanceOverdue
        ? {
            level: 'attention',
            reason: `${plural(w.maintenanceOverdue, 'garantia tem', 'garantias têm')} manutenção exigida atrasada. Confira o termo.`,
          }
        : { level: 'ok', reason: `${plural(w.active, 'garantia vigente', 'garantias vigentes')}, manutenção exigida em dia.` };
  }
  if (h.inspections) {
    const i = h.inspections;
    const recent = i.last && i.last.performedOn >= addDays(h.today, -HEALTH_INSPECTION_MONTHS * 30);
    const t = i.lastTechnical;
    out.inspections = !i.last
      ? { level: 'empty', reason: 'Nenhuma vistoria ou inspeção finalizada.' }
      : t && t.openFindings && t.risks.critical
        ? { level: 'urgent', reason: 'A última inspeção técnica tem problema crítico ainda em aberto.' }
        : t && t.openFindings
          ? { level: 'attention', reason: `${plural(t.openFindings, 'problema da inspeção técnica segue', 'problemas da inspeção técnica seguem')} em aberto.` }
          : !recent
            ? { level: 'attention', reason: `Nenhuma vistoria finalizada nos últimos ${HEALTH_INSPECTION_MONTHS} meses.` }
            : { level: 'ok', reason: 'Vistoria recente e sem problema em aberto.' };
  }
  if (h.issues) {
    const s = h.issues;
    const old = s.oldestOpenOn && s.oldestOpenOn < addDays(h.today, -30);
    out.issues = !s.open
      ? { level: 'ok', reason: 'Nenhuma solicitação em aberto.' }
      : s.highPriority
        ? { level: 'urgent', reason: `${plural(s.highPriority, 'solicitação urgente', 'solicitações urgentes')} em aberto.` }
        : old
          ? { level: 'attention', reason: `${plural(s.open, 'solicitação aberta', 'solicitações abertas')}, a mais antiga há mais de 30 dias.` }
          : { level: 'ok', reason: s.open === 1 ? '1 solicitação aberta, recente.' : `${s.open} solicitações abertas, todas recentes.` };
  }
  if (h.documents) {
    const d = h.documents;
    out.documents = d.expired.length
      ? { level: 'urgent', reason: `${plural(d.expired.length, 'documento vencido', 'documentos vencidos')}: ${d.expired.map((x) => x.title).join(', ')}.` }
      : d.expiring.length
        ? { level: 'attention', reason: `${plural(d.expiring.length, 'documento vence', 'documentos vencem')} em breve.` }
        : d.missingEssential.length
          ? { level: 'attention', reason: `${plural(d.missingEssential.length, 'documento essencial falta', 'documentos essenciais faltam')} no Zelo.` }
          : { level: 'ok', reason: 'Documentos essenciais em dia.' };
  }
  return out;
}

/** O que a aba Edifício da unidade recebe: o painel, ou que ainda não há ligação. */
export type UnitBuildingState = { linked: false } | ({ linked: true } & BuildingPanel);

// ---------------------------------------------------------------------------
// Histórico da saúde: um retrato por semana, tirado pelo job diário e nunca editado. Guarda
// as situações como foram calculadas na época (com a versão das regras), para que uma regra
// nova não reescreva o passado, e só contagens: nenhum título, nome ou unidade.
// ---------------------------------------------------------------------------

/** Sobe quando healthVerdicts muda: os retratos antigos continuam com a regra da época. */
export const HEALTH_RULES_VERSION = 1;
/** Quantas semanas a aba mostra (o banco guarda todas). */
export const HEALTH_HISTORY_WEEKS = 26;

export interface HealthMetrics {
  unitsTotal: number;
  unitsLinked: number;
  planTotal: number;
  planOverdue: number;
  /** Null quando o retrato não tem a área (o papel de quem vê não a alcança). */
  issuesOpen: number | null;
  issuesHighPriority: number | null;
  issuesFromResidents: number | null;
  warrantiesActive: number | null;
  warrantiesMaintenanceOverdue: number | null;
  inspectionOpenFindings: number | null;
  documentsExpired: number | null;
  documentsExpiring: number | null;
  documentsMissingEssential: number | null;
}

export interface HealthSnapshot {
  /** Segunda-feira da semana do retrato. */
  periodStart: IsoDate;
  takenAt: string;
  rulesVersion: number;
  levels: Partial<Record<HealthArea, HealthLevel>>;
  metrics: HealthMetrics;
}

/** Segunda-feira da semana de `date`. */
export function weekStart(date: IsoDate): IsoDate {
  const d = new Date(`${date}T12:00:00Z`);
  const offset = (d.getUTCDay() + 6) % 7;
  return addDays(date, -offset);
}

/** O retrato de uma saúde completa (calculada como síndico): situações e contagens. */
export function healthSnapshotOf(h: BuildingHealth): Pick<HealthSnapshot, 'levels' | 'metrics'> {
  const v = healthVerdicts(h);
  const levels = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x!.level])) as HealthSnapshot['levels'];
  return {
    levels,
    metrics: {
      unitsTotal: h.units.total,
      unitsLinked: h.units.linked,
      planTotal: h.plan.total,
      planOverdue: h.plan.overdue,
      issuesOpen: h.issues?.open ?? null,
      issuesHighPriority: h.issues?.highPriority ?? null,
      issuesFromResidents: h.issues?.fromResidents ?? null,
      warrantiesActive: h.warranties?.active ?? null,
      warrantiesMaintenanceOverdue: h.warranties?.maintenanceOverdue ?? null,
      inspectionOpenFindings: h.inspections ? (h.inspections.lastTechnical?.openFindings ?? 0) : null,
      documentsExpired: h.documents?.expired.length ?? null,
      documentsExpiring: h.documents?.expiring.length ?? null,
      documentsMissingEssential: h.documents?.missingEssential.length ?? null,
    },
  };
}

/** As áreas que um retrato mostra a quem não vê tudo: o resto sai, situação e contagem. */
export function trimSnapshot(s: HealthSnapshot, show: { issues: boolean; documents: boolean; inspections: boolean }): HealthSnapshot {
  const levels = { ...s.levels };
  const m = { ...s.metrics };
  if (!show.issues) {
    delete levels.issues;
    m.issuesOpen = m.issuesHighPriority = m.issuesFromResidents = null;
  }
  if (!show.documents) {
    delete levels.documents;
    delete levels.warranties;
    m.documentsExpired = m.documentsExpiring = m.documentsMissingEssential = null;
    m.warrantiesActive = m.warrantiesMaintenanceOverdue = null;
  }
  if (!show.inspections) {
    delete levels.inspections;
    m.inspectionOpenFindings = null;
  }
  return { ...s, levels, metrics: m };
}
