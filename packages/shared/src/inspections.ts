import { z } from 'zod';
import type { Category } from './catalog';
import type { IsoDate } from './dates';
import { isoDateSchema, optionalText, patchSchema } from './properties';
import type { Attachment } from './records';
import type { RoomKind } from './rooms';

// ---------------------------------------------------------------------------
// Vistoria: o estado do imóvel, ambiente por ambiente e item por item, com fotos. Ao ser
// finalizada ganha uma impressão digital (SHA-256 do conteúdo e das fotos) e vira PDF.
// A de saída nasce da de entrada do mesmo contrato, com os mesmos itens, para comparar.
// ---------------------------------------------------------------------------

export const INSPECTION_KINDS = { move_in: 'Entrada', move_out: 'Saída', routine: 'Periódica', technical: 'Inspeção técnica' } as const;
export type InspectionKind = keyof typeof INSPECTION_KINDS;

/** "Vistoria de entrada", "Inspeção técnica" (o nome que aparece nas listas e no PDF). */
export function inspectionTitle(kind: InspectionKind): string {
  return kind === 'technical' ? 'Inspeção técnica' : `Vistoria de ${INSPECTION_KINDS[kind].toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Inspeção técnica (laudo): feita por um profissional, classifica cada problema pelo risco, no
// estilo da NBR 16747 (inspeção predial). Os problemas críticos e médios viram solicitações.
// ---------------------------------------------------------------------------

export const RISK_LEVELS = { critical: 'Crítico', medium: 'Médio', minimal: 'Mínimo' } as const;
export type RiskLevel = keyof typeof RISK_LEVELS;
export const RISK_DESCRIPTION: Record<RiskLevel, string> = {
  critical: 'Risco à saúde ou à segurança, ou perda grande de desempenho. Corrigir já.',
  medium: 'Perda parcial de desempenho ou de função, sem parar o uso. Programar a correção.',
  minimal: 'Pequeno prejuízo à estética ou à manutenção. Acompanhar.',
};
/** A prioridade da solicitação que nasce do problema. */
export const RISK_PRIORITY = { critical: 'high', medium: 'normal', minimal: 'low' } as const;
/** Só estes riscos geram solicitações; o mínimo fica no laudo, para acompanhar. */
export const RISKS_THAT_OPEN_ISSUES: readonly RiskLevel[] = ['critical', 'medium'];

/** Itens que pedem classificação de risco na inspeção técnica. */
export const PROBLEM_CONDITIONS: readonly ItemCondition[] = ['fair', 'damaged', 'missing'];
export function needsRisk(kind: InspectionKind, condition: ItemCondition | null): boolean {
  return kind === 'technical' && condition !== null && PROBLEM_CONDITIONS.includes(condition);
}

/** A categoria da solicitação que nasce de um item, pelo nome dele (o profissional pode trocar depois). */
const CATEGORY_HINTS: [RegExp, Category][] = [
  [/ar[- ]condicionado|\bsplit\b|climatiz|exaustor|coifa/i, 'climate'],
  [/dedetiz|cupim|praga|desratiz|descupiniz/i, 'pests'],
  [/el[ée]tric|tomada|interruptor|ilumina|quadro|disjuntor|spda|para-?raio/i, 'electrical'],
  [/g[áa]s\b/i, 'gas'],
  [/hidr[áa]ul|torneira|registro|ralo|esgoto|vaso|chuveiro|caixa d|tanque|pia|aquecedor/i, 'hydraulic'],
  [/estrutura|trinca|fissura|armadura|imperme|infiltra|telhado|cobertura|calha|rufo|fachada|laje/i, 'structure'],
  [/inc[êe]ndio|extintor|port[ãa]o|fechadura|grade|guarda-corpo/i, 'security'],
  [/piso|parede|pintura|teto|revestimento|porta|janela|vidro|esquadria|box|arm[áa]rio|bancada/i, 'finishes'],
  [/jardim|muro/i, 'leisure'],
];
export function categoryForItem(label: string): Category {
  return CATEGORY_HINTS.find(([re]) => re.test(label))?.[1] ?? 'other';
}

/** Na inspeção técnica, um bloco "Sistemas" com o que o profissional confere no imóvel todo. */
export const TECHNICAL_ROOM_NAME = 'Sistemas';
export const TECHNICAL_SYSTEMS = [
  'Estrutura (trincas, fissuras, armaduras)',
  'Impermeabilização e infiltrações',
  'Instalações elétricas e quadro',
  'Instalações hidráulicas e esgoto',
  'Gás',
  'Esquadrias e vidros',
  'Revestimentos e fachada',
  'Cobertura, calhas e rufos',
  'Prevenção e combate a incêndio',
];

export const INSPECTION_STATUSES = { draft: 'Em andamento', done: 'Finalizada' } as const;
export type InspectionStatus = keyof typeof INSPECTION_STATUSES;

export const ITEM_CONDITIONS = {
  new: 'Novo',
  good: 'Bom',
  fair: 'Regular',
  damaged: 'Danificado',
  missing: 'Faltando',
  na: 'Não se aplica',
} as const;
export type ItemCondition = keyof typeof ITEM_CONDITIONS;

/** Ordem de piora: comparar entrada e saída. "Não se aplica" fica fora da conta. */
export const CONDITION_RANK: Record<ItemCondition, number | null> = { new: 0, good: 1, fair: 2, damaged: 3, missing: 4, na: null };

export const MAX_INSPECTIONS_PER_PROPERTY = 100;
export const MAX_ITEMS_PER_INSPECTION = 400;
/** Uma vistoria finalizada pode ser reaberta neste prazo, se o inquilino ainda não deu ciência. */
export const INSPECTION_REOPEN_HOURS = 48;

/** Itens sugeridos ao começar uma vistoria, por tipo de ambiente. São só ponto de partida. */
const BASE = ['Piso', 'Paredes e pintura', 'Teto', 'Portas e fechaduras', 'Janelas e vidros', 'Tomadas e interruptores', 'Iluminação'];
const WET = ['Revestimentos', 'Torneiras e registros', 'Ralos e escoamento'];
export const DEFAULT_CHECKLIST: Record<RoomKind, string[]> = {
  living: BASE,
  bedroom: [...BASE, 'Armários'],
  office: BASE,
  kitchen: [...BASE, ...WET, 'Pia e bancada', 'Armários'],
  bathroom: [...BASE, ...WET, 'Vaso sanitário', 'Pia e gabinete', 'Box', 'Chuveiro', 'Espelho e acessórios'],
  laundry: [...BASE, ...WET, 'Tanque'],
  balcony: ['Piso', 'Paredes e pintura', 'Guarda-corpo', 'Portas e vidros', 'Ralos e escoamento', 'Iluminação'],
  garage: ['Piso', 'Paredes e pintura', 'Portão', 'Iluminação'],
  outdoor: ['Piso', 'Muros e grades', 'Portão', 'Jardim', 'Iluminação'],
  roof: ['Telhado', 'Calhas e rufos', 'Fachada'],
  technical: ['Quadro de luz', 'Medidores', 'Aquecedor', 'Caixa d’água'],
  hall: ['Piso', 'Paredes e pintura', 'Portas e fechaduras', 'Iluminação', 'Iluminação de emergência', 'Extintores e sinalização'],
  leisure: [...BASE, 'Equipamentos', 'Mobiliário'],
  other: BASE,
};
/** Itens do imóvel como um todo, fora dos ambientes. */
export const GENERAL_ITEMS = ['Chaves entregues', 'Leitura do medidor de luz', 'Leitura do medidor de água', 'Leitura do medidor de gás'];
export const GENERAL_ROOM_NAME = 'Geral';

const kindEnum = z.enum(Object.keys(INSPECTION_KINDS) as [InspectionKind, ...InspectionKind[]], {
  error: 'Escolha o tipo de vistoria.',
});
const conditionEnum = z.enum(Object.keys(ITEM_CONDITIONS) as [ItemCondition, ...ItemCondition[]], {
  error: 'Escolha o estado.',
});
const labelSchema = z
  .string({ error: 'Dê um nome ao item.' })
  .trim()
  .min(2, 'Dê um nome ao item.')
  .max(80, 'Use no máximo 80 caracteres.');

const inspectionFields = {
  performedOn: isoDateSchema,
  inspectorName: optionalText(120, 'Nome longo demais.'),
  notes: optionalText(4000, 'Observação longa demais.'),
  /** Responsável técnico do laudo (inspeção técnica). */
  technicalRegistry: optionalText(40, 'Registro longo demais.'),
  artNumber: optionalText(60, 'Número longo demais.'),
};
const riskEnum = z.enum(Object.keys(RISK_LEVELS) as [RiskLevel, ...RiskLevel[]], { error: 'Escolha o risco.' });

export const inspectionInput = z.object({
  ...inspectionFields,
  kind: kindEnum,
  leaseId: z.uuid().nullable().optional(),
  /** Os ambientes vistoriados; vazio = todos. */
  roomIds: z.array(z.uuid()).max(60).default([]),
  /** Copiar os itens de outra vistoria (a de entrada, na saída). */
  fromInspectionId: z.uuid().nullable().optional(),
});
export type InspectionInput = z.input<typeof inspectionInput>;

export const updateInspectionInput = patchSchema(z.object(inspectionFields));
export type UpdateInspectionInput = z.input<typeof updateInspectionInput>;

export const inspectionItemInput = z.object({
  roomId: z.uuid().nullable().optional(),
  /** Para itens fora de um ambiente cadastrado ("Geral"). */
  roomName: optionalText(60, 'Nome longo demais.'),
  label: labelSchema,
});
export type InspectionItemInput = z.input<typeof inspectionItemInput>;

export const updateInspectionItemInput = patchSchema(
  z.object({
    label: labelSchema,
    condition: conditionEnum.nullable(),
    notes: optionalText(1000, 'Observação longa demais.'),
    risk: riskEnum.nullable(),
  }),
);
export type UpdateInspectionItemInput = z.input<typeof updateInspectionItemInput>;

export const inspectionAckInput = z.object({
  /** Ressalvas do inquilino ("o box já estava trincado"). */
  note: optionalText(2000, 'Texto longo demais.'),
});

export interface InspectionSummary {
  id: string;
  propertyId: string;
  leaseId: string | null;
  tenantName: string | null;
  kind: InspectionKind;
  status: InspectionStatus;
  performedOn: IsoDate;
  inspectorName: string | null;
  technicalRegistry: string | null;
  artNumber: string | null;
  itemCount: number;
  filledCount: number;
  /** Itens danificados ou faltando. */
  problemCount: number;
  photoCount: number;
  /** Problemas por risco (só na inspeção técnica). */
  riskCounts: Record<RiskLevel, number>;
  fingerprint: string | null;
  finalizedAt: string | null;
  tenantAck: { at: string; note: string | null; name: string | null } | null;
  createdAt: string;
}

export interface InspectionItem {
  id: string;
  roomId: string | null;
  roomName: string;
  label: string;
  condition: ItemCondition | null;
  notes: string | null;
  risk: RiskLevel | null;
  /** A solicitação aberta para corrigir o problema. */
  issueId: string | null;
  position: number;
  attachments: Attachment[];
}

export interface InspectionDetail extends InspectionSummary {
  notes: string | null;
  finalizedByName: string | null;
  /** Pode reabrir: finalizada há menos de 48 h e sem ciência do inquilino. */
  reopenable: boolean;
  items: InspectionItem[];
  /** A vistoria de entrada do mesmo contrato, para comparar (só nas de saída). */
  compareWithId: string | null;
}

// ---------------------------------------------------------------------------
// Entrada × saída
// ---------------------------------------------------------------------------

const itemKey = (i: { roomName: string; label: string }) => `${i.roomName.trim().toLowerCase()}|${i.label.trim().toLowerCase()}`;

export interface ComparisonRow {
  roomName: string;
  label: string;
  before: InspectionItem | null;
  after: InspectionItem | null;
  /**
   * O estado piorou da entrada para a saída. De novo para bom é desgaste natural, não piora:
   * conta quando o item chega a regular ou pior.
   */
  worse: boolean;
}

/** Casa os itens pelo ambiente e pelo nome, na ordem da vistoria de entrada. */
export function compareInspections(before: readonly InspectionItem[], after: readonly InspectionItem[]): ComparisonRow[] {
  const rest = new Map(after.map((i) => [itemKey(i), i]));
  const rows: ComparisonRow[] = [];
  const row = (b: InspectionItem | null, a: InspectionItem | null): ComparisonRow => {
    const rb = b?.condition ? CONDITION_RANK[b.condition] : null;
    const ra = a?.condition ? CONDITION_RANK[a.condition] : null;
    return {
      roomName: (b ?? a)!.roomName,
      label: (b ?? a)!.label,
      before: b,
      after: a,
      worse: rb !== null && ra !== null && ra > rb && ra >= CONDITION_RANK.fair!,
    };
  };
  for (const b of [...before].sort((x, y) => x.position - y.position)) {
    const a = rest.get(itemKey(b)) ?? null;
    rest.delete(itemKey(b));
    rows.push(row(b, a));
  }
  for (const a of [...rest.values()].sort((x, y) => x.position - y.position)) rows.push(row(null, a));
  return rows;
}
