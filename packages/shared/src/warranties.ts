import { z } from 'zod';
import { addMonths, diffDays, type IsoDate } from './dates';
import { isoDateSchema, optionalText } from './properties';
import type { TaskStatus } from './plan';

/**
 * Garantias da construção, por sistema (estrutura, impermeabilização, instalações...).
 *
 * O Zelo NÃO traz prazos prontos. A ABNT NBR 17170:2022 recomenda prazos e diretrizes para
 * construtoras e incorporadoras, mas o texto é pago e os prazos podem ser outros no termo de
 * garantia de cada empreendimento. Quem cadastra informa o prazo e de onde ele veio (termo,
 * manual, contrato). O que o Zelo faz é guardar, avisar e mostrar a prova da manutenção que o
 * termo exige, a partir do plano e do histórico.
 */
export const CONSTRUCTION_SYSTEMS = {
  structure: 'Estrutura (solidez e segurança)',
  waterproofing: 'Impermeabilização',
  facade: 'Fachada e revestimentos externos',
  roof: 'Cobertura e telhado',
  hydraulic: 'Instalações hidráulicas e esgoto',
  electrical: 'Instalações elétricas',
  gas: 'Instalações de gás',
  frames: 'Esquadrias (portas e janelas)',
  floors: 'Pisos e revestimentos internos',
  paint: 'Pintura',
  equipment: 'Equipamentos industrializados',
  other: 'Outro sistema',
} as const;
export type ConstructionSystem = keyof typeof CONSTRUCTION_SYSTEMS;

/**
 * Manutenções do catálogo que costumam se ligar a cada sistema. É uma sugestão do Zelo para
 * começar, não uma exigência normativa: quem vale é o termo de garantia do imóvel.
 */
export const SYSTEM_SUGGESTED_TASKS: Record<ConstructionSystem, readonly string[]> = {
  structure: ['cracks_inspection', 'building_inspection'],
  waterproofing: ['grout_sealing', 'hidden_leak_test'],
  facade: ['facade_inspection', 'facade_paint'],
  roof: ['roof_inspection', 'gutters_cleaning'],
  hydraulic: ['drains_cleaning', 'faucets_check', 'hidden_leak_test', 'water_tank_cleaning', 'reservoir_cleaning', 'booster_pumps_check'],
  electrical: ['dr_test', 'electrical_panel', 'common_electrical_panels', 'spda_inspection'],
  gas: ['gas_hose', 'gas_central_inspection'],
  frames: ['window_tracks', 'window_sealing'],
  floors: ['grout_sealing'],
  paint: ['interior_paint'],
  equipment: ['elevator_service', 'generator_test', 'pressure_pump_service'],
  other: [],
};

/** Até 50 anos: cobre qualquer prazo de termo sem aceitar erro de digitação absurdo. */
export const MAX_WARRANTY_MONTHS = 600;
/** Garantia que acaba nos próximos 90 dias aparece como "acabando". */
export const WARRANTY_ENDING_DAYS = 90;
export const MAX_WARRANTIES_PER_PROPERTY = 60;

const systemEnum = z.enum(Object.keys(CONSTRUCTION_SYSTEMS) as [ConstructionSystem, ...ConstructionSystem[]], {
  error: 'Escolha o sistema.',
});

export const warrantyInput = z.object({
  system: systemEnum,
  title: z
    .string({ error: 'Descreva o que a garantia cobre.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  /** Início da contagem, como diz o termo (entrega das chaves, habite-se, conclusão...). */
  startsOn: isoDateSchema,
  months: z
    .number({ error: 'Informe o prazo.' })
    .int('Use meses inteiros.')
    .min(1, 'O prazo precisa ter pelo menos 1 mês.')
    .max(MAX_WARRANTY_MONTHS, 'Prazo longo demais.'),
  /** Onde está escrito: "Termo de garantia, item 3.2", "Manual do proprietário, p. 41". */
  source: optionalText(200, 'Fonte longa demais.'),
  /** Documento do imóvel onde está o termo ou o manual. */
  documentId: z.uuid().nullable().optional(),
  /** O que o termo exige para manter a garantia, nas palavras dele. */
  conditions: optionalText(1000, 'Condições longas demais.'),
  /** Manutenções do plano que o termo exige. */
  taskIds: z.array(z.uuid()).max(20, 'No máximo 20 manutenções.').default([]),
});
export type WarrantyInput = z.input<typeof warrantyInput>;
export const updateWarrantyInput = warrantyInput.partial();
export type UpdateWarrantyInput = z.input<typeof updateWarrantyInput>;

export type ConstructionWarrantyStatus = 'active' | 'ending' | 'expired' | 'not_started';

/** A manutenção exigida, com a prova que o histórico tem dela. */
export interface WarrantyMaintenance {
  taskId: string;
  title: string;
  active: boolean;
  status: TaskStatus;
  nextDueDate: IsoDate;
  /** Serviços do histórico registrados para essa tarefa dentro da garantia. */
  doneCount: number;
  lastDoneOn: IsoDate | null;
}

export interface ConstructionWarranty {
  id: string;
  propertyId: string;
  system: ConstructionSystem;
  title: string;
  startsOn: IsoDate;
  months: number;
  endsOn: IsoDate;
  status: ConstructionWarrantyStatus;
  daysLeft: number;
  source: string | null;
  documentId: string | null;
  documentTitle: string | null;
  conditions: string | null;
  maintenance: WarrantyMaintenance[];
  /** Alguma manutenção exigida está atrasada (só enquanto a garantia vale). */
  maintenanceOverdue: boolean;
  createdAt: string;
  updatedAt: string;
}

export function warrantyEnd(startsOn: IsoDate, months: number): IsoDate {
  return addMonths(startsOn, months);
}

export function constructionWarrantyStatus(startsOn: IsoDate, endsOn: IsoDate, today: IsoDate): ConstructionWarrantyStatus {
  if (today < startsOn) return 'not_started';
  if (endsOn < today) return 'expired';
  return diffDays(today, endsOn) <= WARRANTY_ENDING_DAYS ? 'ending' : 'active';
}

/** "5 anos", "1 ano e 6 meses", "18 meses" vira "1 ano e 6 meses". */
export function formatWarrantyMonths(months: number) {
  const y = Math.floor(months / 12);
  const m = months % 12;
  const years = y ? `${y} ${y === 1 ? 'ano' : 'anos'}` : '';
  const rest = m ? `${m} ${m === 1 ? 'mês' : 'meses'}` : '';
  return [years, rest].filter(Boolean).join(' e ');
}
