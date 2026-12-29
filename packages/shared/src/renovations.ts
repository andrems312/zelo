import { z } from 'zod';
import type { IsoDate } from './dates';
import type { Expense } from './finance';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema } from './properties';
import { CATEGORIES, type Category } from './catalog';
import type { Attachment } from './records';

// ---------------------------------------------------------------------------
// Reformas: o planejado e o realizado de uma obra, do escopo às fotos de antes e depois.
// Os pagamentos são despesas comuns (categoria Reforma), então entram no financeiro, nos
// avisos de vencimento e no orçamento sem conta dupla. Concluir gera um serviço no Histórico,
// selado como qualquer outro, com as fotos de antes e depois.
// ---------------------------------------------------------------------------

export const RENOVATION_STATUSES = {
  planning: 'Planejando',
  in_progress: 'Em obra',
  done: 'Concluída',
  canceled: 'Cancelada',
} as const;
export type RenovationStatus = keyof typeof RENOVATION_STATUSES;

export const CONDO_APPROVALS = {
  not_needed: 'Não precisa',
  pending: 'Aguardando o condomínio',
  approved: 'Aprovada',
  rejected: 'Recusada',
} as const;
export type CondoApproval = keyof typeof CONDO_APPROVALS;

/** "ART/RRT 123" ou o número como foi digitado, se ele já diz o tipo ("RRT 123", "ART-99"). */
export function responsibilityLabel(number: string, prefix = 'ART/RRT'): string {
  return /^(ART|RRT)\b/i.test(number.trim()) ? number.trim() : `${prefix} ${number.trim()}`;
}

export const PHOTO_STAGES = { before: 'Antes', during: 'Durante', after: 'Depois' } as const;
export type PhotoStage = keyof typeof PHOTO_STAGES;

export const MAX_RENOVATIONS_PER_PROPERTY = 100;
export const MAX_PAYMENTS_PER_RENOVATION = 60;
export const MAX_RENOVATION_ROOMS = 30;

const categoryEnum = z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]], { error: 'Escolha a área.' });
const condoEnum = z.enum(Object.keys(CONDO_APPROVALS) as [CondoApproval, ...CondoApproval[]], {
  error: 'Escolha a situação no condomínio.',
});

const renovationFields = {
  title: z
    .string({ error: 'Dê um nome à reforma.' })
    .trim()
    .min(2, 'Dê um nome à reforma.')
    .max(120, 'Use no máximo 120 caracteres.'),
  /** O que vai ser feito, em palavras: o combinado com quem executa. */
  scope: optionalText(4000, 'Escopo longo demais.'),
  category: categoryEnum.default('finishes'),
  plannedStartOn: isoDateSchema.nullable().optional(),
  plannedEndOn: isoDateSchema.nullable().optional(),
  startedOn: isoDateSchema.nullable().optional(),
  budgetCents: costCentsSchema.nullable().optional(),
  roomIds: z.array(z.uuid()).max(MAX_RENOVATION_ROOMS, `Escolha até ${MAX_RENOVATION_ROOMS} ambientes.`).default([]),
  providerId: z.uuid().nullable().optional(),
  /** Responsável técnico (engenheiro ou arquiteto) e a ART/RRT da obra. */
  technicalName: optionalText(120, 'Nome longo demais.'),
  technicalRegistry: optionalText(40, 'Registro longo demais.'),
  artNumber: optionalText(60, 'Número longo demais.'),
  artDocumentId: z.uuid().nullable().optional(),
  condoApproval: condoEnum.default('not_needed'),
  condoDocumentId: z.uuid().nullable().optional(),
  condoDecidedOn: isoDateSchema.nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
};

export const renovationInput = z.object({
  ...renovationFields,
  /** Uma reforma começa planejada ou já em obra; concluir e cancelar têm ação própria. */
  status: z.enum(['planning', 'in_progress']).default('planning'),
});
export type RenovationInput = z.input<typeof renovationInput>;

export const updateRenovationInput = patchSchema(
  z.object({ ...renovationFields, status: z.enum(['planning', 'in_progress']) }),
);
export type UpdateRenovationInput = z.input<typeof updateRenovationInput>;

export const completeRenovationInput = z.object({
  finishedOn: isoDateSchema,
  /** Garantia do serviço (o prazo dado por quem executou). */
  warrantyUntil: isoDateSchema.nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
});
export type CompleteRenovationInput = z.input<typeof completeRenovationInput>;

export const renovationPaymentInput = z.object({
  title: z
    .string({ error: 'Descreva o pagamento.' })
    .trim()
    .min(2, 'Descreva o pagamento.')
    .max(120, 'Use no máximo 120 caracteres.'),
  amountCents: costCentsSchema.refine((v) => v > 0, 'Informe o valor.'),
  dueOn: isoDateSchema,
  /** Já pago: a data do pagamento. Sem ela, vira conta a pagar com aviso de vencimento. */
  paidOn: isoDateSchema.nullable().optional(),
});
export type RenovationPaymentInput = z.input<typeof renovationPaymentInput>;

export const photoStageSchema = z.enum(Object.keys(PHOTO_STAGES) as [PhotoStage, ...PhotoStage[]]);

export interface Renovation {
  id: string;
  propertyId: string;
  title: string;
  scope: string | null;
  category: Category;
  status: RenovationStatus;
  plannedStartOn: IsoDate | null;
  plannedEndOn: IsoDate | null;
  startedOn: IsoDate | null;
  finishedOn: IsoDate | null;
  budgetCents: number | null;
  /** Realizado: o que já foi pago, e o que está lançado e falta pagar. */
  paidCents: number;
  pendingCents: number;
  rooms: { id: string; name: string }[];
  provider: { id: string; name: string } | null;
  technicalName: string | null;
  technicalRegistry: string | null;
  artNumber: string | null;
  artDocument: { id: string; title: string } | null;
  condoApproval: CondoApproval;
  condoDocument: { id: string; title: string } | null;
  condoDecidedOn: IsoDate | null;
  notes: string | null;
  /** O serviço gerado ao concluir, no Histórico. */
  record: { id: string; sealedAt: string | null } | null;
  photoCounts: Record<PhotoStage, number>;
  createdAt: string;
}

export interface RenovationDetail extends Renovation {
  payments: Expense[];
  attachments: Attachment[];
}

/** Planejado × realizado: quanto do orçamento já foi usado (pago + lançado a pagar). */
export function budgetUse(r: Pick<Renovation, 'budgetCents' | 'paidCents' | 'pendingCents'>) {
  if (!r.budgetCents) return null;
  const committed = r.paidCents + r.pendingCents;
  return { committed, remaining: r.budgetCents - committed, percent: Math.round((committed / r.budgetCents) * 100) };
}
