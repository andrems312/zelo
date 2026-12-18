import { z } from 'zod';
import { CATEGORIES, type Category } from './catalog';
import type { IsoDate } from './dates';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema } from './properties';
import { recordKindEnum, type RecordKind } from './records';

/**
 * Pendências: o que apareceu fora do plano (um vazamento, uma tomada solta) e está sendo
 * resolvido. Acompanham o orçamento e a data marcada; ao resolver, viram um registro de
 * serviço no histórico, pelo mesmo caminho da conclusão de uma tarefa.
 */

export const ISSUE_STATUSES = {
  open: 'Aberta',
  quoted: 'Orçada',
  scheduled: 'Agendada',
  resolved: 'Resolvida',
} as const;
export type IssueStatus = keyof typeof ISSUE_STATUSES;
/** Situações que a pessoa escolhe; "resolvida" só pelo "resolver", que cria o registro. */
export const OPEN_ISSUE_STATUSES = ['open', 'quoted', 'scheduled'] as const;
export type OpenIssueStatus = (typeof OPEN_ISSUE_STATUSES)[number];

export const MAX_ISSUES_PER_PROPERTY = 1000;

const categoryEnum = z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]);

export const issueInput = z.object({
  title: z
    .string({ error: 'Descreva a pendência.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  description: optionalText(2000, 'Descrição longa demais.'),
  category: categoryEnum.default('other'),
  /** Sem situação, vale a que os dados indicam: com data, agendada; com orçamento, orçada. */
  status: z.enum(OPEN_ISSUE_STATUSES, { error: 'Escolha a situação.' }).optional(),
  providerId: z.uuid().nullable().optional(),
  equipmentId: z.uuid().nullable().optional(),
  quoteCents: costCentsSchema.nullable().optional(),
  scheduledOn: isoDateSchema.nullable().optional(),
});
export type IssueInput = z.input<typeof issueInput>;
export const updateIssueInput = patchSchema(issueInput);
export type UpdateIssueInput = z.input<typeof updateIssueInput>;

/** A situação de uma pendência nova, quando a pessoa não escolheu. */
export function inferIssueStatus(input: { scheduledOn?: string | null; quoteCents?: number | null }): OpenIssueStatus {
  if (input.scheduledOn) return 'scheduled';
  if (input.quoteCents !== null && input.quoteCents !== undefined) return 'quoted';
  return 'open';
}

/**
 * Resolver: o serviço que foi feito. Prestador e equipamento vêm da pendência quando não
 * informados; o valor pago não é copiado do orçamento (quem diz quanto pagou é a pessoa).
 */
export const resolveIssueInput = z.object({
  performedOn: isoDateSchema,
  kind: recordKindEnum.default('repair'),
  notes: optionalText(4000, 'Observação longa demais.'),
  providerId: z.uuid().nullable().optional(),
  equipmentId: z.uuid().nullable().optional(),
  costCents: costCentsSchema.nullable().optional(),
  warrantyUntil: isoDateSchema.nullable().optional(),
});
export type ResolveIssueInput = z.input<typeof resolveIssueInput>;

export interface Issue {
  id: string;
  propertyId: string;
  title: string;
  description: string | null;
  category: Category;
  status: IssueStatus;
  provider: { id: string; name: string } | null;
  equipment: { id: string; name: string } | null;
  quoteCents: number | null;
  scheduledOn: IsoDate | null;
  createdAt: string;
  createdByName: string | null;
  /** Quando resolvida: o registro de serviço que ela virou. */
  resolved: { at: string; recordId: string | null; performedOn: IsoDate | null; kind: RecordKind | null } | null;
}

/** Pendência em aberto no painel e na agenda, com o imóvel. */
export interface OpenIssueItem {
  id: string;
  propertyId: string;
  propertyName: string;
  title: string;
  category: Category;
  status: OpenIssueStatus;
  scheduledOn: IsoDate | null;
  quoteCents: number | null;
  providerName: string | null;
}
