import { z } from 'zod';
import { CATEGORIES, type Category } from './catalog';
import type { IsoDate } from './dates';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema } from './properties';
import { recordKindEnum, type Attachment, type RecordKind } from './records';
import type { RoomRef } from './rooms';

/**
 * Solicitações de serviço (o código ainda as chama de "issues", o nome de quando eram
 * pendências). Uma solicitação acompanha um problema do imóvel do pedido até a conclusão:
 * orçamentos (opcionais), aprovação, execução e, no fim, se a pessoa confirmar, o registro
 * do serviço no histórico, pelo mesmo caminho da conclusão de uma tarefa.
 */

export const ISSUE_STATUSES = {
  open: 'Aberta',
  awaiting_quote: 'Aguardando orçamento',
  awaiting_approval: 'Aguardando aprovação',
  approved: 'Aprovada',
  in_progress: 'Em execução',
  done: 'Concluída',
  canceled: 'Cancelada',
} as const;
export type IssueStatus = keyof typeof ISSUE_STATUSES;

/**
 * Situações de uma solicitação em andamento, que a pessoa escolhe à vontade (não há ordem
 * obrigatória: uma solicitação simples vai de "aberta" direto para "em execução").
 * "Concluída" e "cancelada" só pelos botões próprios, que registram o encerramento.
 */
export const ACTIVE_ISSUE_STATUSES = ['open', 'awaiting_quote', 'awaiting_approval', 'approved', 'in_progress'] as const;
export type ActiveIssueStatus = (typeof ACTIVE_ISSUE_STATUSES)[number];
/** Nome antigo, mantido para quem já usava. */
export const OPEN_ISSUE_STATUSES = ACTIVE_ISSUE_STATUSES;
export type OpenIssueStatus = ActiveIssueStatus;

/** O que cada situação quer dizer, em palavras simples (aparece na tela). */
export const ISSUE_STATUS_HINTS: Record<IssueStatus, string> = {
  open: 'Anotada. Ainda não foi pedido orçamento nem chamado ninguém.',
  awaiting_quote: 'Você pediu orçamento e está esperando a resposta.',
  awaiting_approval: 'Chegou orçamento. Falta decidir qual aprovar.',
  approved: 'Orçamento aprovado. Falta o serviço começar.',
  in_progress: 'O serviço está sendo feito.',
  done: 'O serviço terminou.',
  canceled: 'Não vai mais ser feito.',
};

export const ISSUE_PRIORITIES = {
  low: 'Baixa',
  normal: 'Normal',
  high: 'Urgente',
} as const;
export type IssuePriority = keyof typeof ISSUE_PRIORITIES;

export const QUOTE_STATUSES = {
  pending: 'Aguardando decisão',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
} as const;
export type QuoteStatus = keyof typeof QUOTE_STATUSES;

/**
 * Solicitação comum (um pedido de serviço) ou ocorrência: algo que aconteceu de repente
 * (vazamento, alagamento, curto, arrombamento) e precisa de registro detalhado, com hora,
 * causa e danos, porque pode virar sinistro no seguro.
 */
export const ISSUE_KINDS = {
  request: 'Solicitação',
  incident: 'Ocorrência',
} as const;
export type IssueKind = keyof typeof ISSUE_KINDS;

/** Causas de ocorrência, nos termos que as apólices residenciais costumam usar. */
export const INCIDENT_CAUSES = {
  leak: 'Vazamento ou infiltração',
  flood: 'Alagamento ou enchente',
  electrical: 'Dano elétrico (curto, queda de raio)',
  fire: 'Incêndio ou explosão',
  theft: 'Roubo, furto ou arrombamento',
  storm: 'Vendaval, granizo ou queda de árvore',
  glass: 'Quebra de vidros',
  structural: 'Rachadura, desabamento ou dano estrutural',
  third_party: 'Dano causado por terceiros ou vizinho',
  other: 'Outra causa',
} as const;
export type IncidentCause = keyof typeof INCIDENT_CAUSES;

export const MAX_ISSUES_PER_PROPERTY = 1000;
export const MAX_QUOTES_PER_ISSUE = 20;
export const MAX_EVENTS_PER_ISSUE = 500;

const categoryEnum = z.enum(Object.keys(CATEGORIES) as [Category, ...Category[]]);
const priorityEnum = z.enum(Object.keys(ISSUE_PRIORITIES) as [IssuePriority, ...IssuePriority[]], {
  error: 'Escolha a prioridade.',
});

export const issueInput = z.object({
  title: z
    .string({ error: 'Descreva a solicitação.' })
    .trim()
    .min(3, 'Use pelo menos 3 caracteres.')
    .max(120, 'Use no máximo 120 caracteres.'),
  description: optionalText(2000, 'Descrição longa demais.'),
  category: categoryEnum.default('other'),
  priority: priorityEnum.default('normal'),
  /** Quando o problema foi notado. Sem data, vale hoje. */
  requestedOn: isoDateSchema.optional(),
  /** Sem situação, a solicitação nasce aberta. */
  status: z.enum(ACTIVE_ISSUE_STATUSES, { error: 'Escolha a situação.' }).optional(),
  providerId: z.uuid().nullable().optional(),
  equipmentId: z.uuid().nullable().optional(),
  roomId: z.uuid().nullable().optional(),
  scheduledOn: isoDateSchema.nullable().optional(),
  kind: z.enum(Object.keys(ISSUE_KINDS) as [IssueKind, ...IssueKind[]]).default('request'),
  /** Ocorrência: quando aconteceu, com hora (ISO). Sem valor, vale o momento do registro. */
  occurredAt: z.iso.datetime({ offset: true, error: 'Informe quando aconteceu.' }).nullable().optional(),
  incidentCause: z
    .enum(Object.keys(INCIDENT_CAUSES) as [IncidentCause, ...IncidentCause[]], { error: 'Escolha a causa.' })
    .nullable()
    .optional(),
  /** Ocorrência: o que foi danificado (paredes, móveis, aparelhos), para o seguro e para a memória do imóvel. */
  damages: optionalText(4000, 'Descrição dos danos longa demais.'),
});
export type IssueInput = z.input<typeof issueInput>;
export const updateIssueInput = patchSchema(issueInput);
export type UpdateIssueInput = z.input<typeof updateIssueInput>;

export const issueQuoteInput = z.object({
  providerId: z.uuid().nullable().optional(),
  amountCents: costCentsSchema,
  description: optionalText(2000, 'Descrição longa demais.'),
  estimatedDays: z
    .number({ error: 'Informe o prazo em dias.' })
    .int('Informe o prazo em dias inteiros.')
    .min(0, 'O prazo não pode ser negativo.')
    .max(3650, 'Prazo longo demais.')
    .nullable()
    .optional(),
  /** Dia em que o orçamento foi recebido. Sem data, vale hoje. */
  quotedOn: isoDateSchema.optional(),
});
export type IssueQuoteInput = z.input<typeof issueQuoteInput>;

export const issueNoteInput = z.object({
  text: z
    .string({ error: 'Escreva a observação.' })
    .trim()
    .min(1, 'Escreva a observação.')
    .max(2000, 'Observação longa demais.'),
});
export type IssueNoteInput = z.input<typeof issueNoteInput>;

export const cancelIssueInput = z.object({
  reason: optionalText(500, 'Motivo longo demais.'),
});
export type CancelIssueInput = z.input<typeof cancelIssueInput>;

/**
 * Registrar no histórico: o serviço que foi feito. Prestador e valor vêm do orçamento aprovado
 * quando não informados na tela; o valor pago é o que a pessoa confirma (o orçamento não é gasto).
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

export interface IssueQuote {
  id: string;
  /** Nome copiado no orçamento; `id` fica null se o prestador foi excluído depois. */
  provider: { id: string | null; name: string } | null;
  amountCents: number;
  description: string | null;
  estimatedDays: number | null;
  quotedOn: IsoDate;
  status: QuoteStatus;
  decidedAt: string | null;
  createdAt: string;
}

export type IssueEventAction =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'note'
  | 'quote_added'
  | 'quote_approved'
  | 'quote_rejected'
  | 'quote_removed'
  | 'file_added'
  | 'file_removed'
  | 'completed'
  | 'registered'
  | 'record_unlinked'
  | 'canceled'
  | 'reopened'
  | 'claim_opened';

export interface IssueEvent {
  id: string;
  action: IssueEventAction;
  /** Detalhes: { from, to } numa mudança de situação, o texto da observação, o valor do orçamento... */
  data: Record<string, unknown> | null;
  at: string;
  userName: string | null;
}

export interface Issue {
  id: string;
  propertyId: string;
  propertyName: string;
  kind: IssueKind;
  /** Ocorrência: quando aconteceu (ISO, com hora). */
  occurredAt: string | null;
  incidentCause: IncidentCause | null;
  damages: string | null;
  title: string;
  description: string | null;
  category: Category;
  status: IssueStatus;
  priority: IssuePriority;
  requestedOn: IsoDate;
  provider: { id: string; name: string } | null;
  equipment: { id: string; name: string } | null;
  room: RoomRef | null;
  scheduledOn: IsoDate | null;
  createdAt: string;
  createdByName: string | null;
  /**
   * Num edifício, a unidade de quem comunicou pelo painel do morador (bloco e nome, como a
   * gestão cadastrou). Nada além disso da unidade chega ao edifício.
   */
  unitName: string | null;
  /** Quando foi concluída ou cancelada. */
  closedAt: string | null;
  /** Resumo dos orçamentos, para a lista. */
  quotes: {
    count: number;
    pending: number;
    lowestCents: number | null;
    approved: { id: string; amountCents: number; providerName: string | null } | null;
  };
  /** O registro de serviço no histórico, quando a pessoa registrou. */
  record: { id: string; performedOn: IsoDate; kind: RecordKind } | null;
}

/** A solicitação aberta na sua página: com orçamentos, arquivos e linha do tempo. */
export interface IssueDetail extends Issue {
  /** O sinistro aberto por esta ocorrência, se houver. */
  claim: { id: string; status: import('./insurance').ClaimStatus; insurer: string } | null;
  quoteList: IssueQuote[];
  events: IssueEvent[];
  attachments: Attachment[];
}

/** Solicitação em andamento no painel e na agenda, com o imóvel. */
export interface OpenIssueItem {
  id: string;
  propertyId: string;
  propertyName: string;
  title: string;
  category: Category;
  status: ActiveIssueStatus;
  priority: IssuePriority;
  scheduledOn: IsoDate | null;
  /** Valor do orçamento aprovado, quando há. */
  quoteCents: number | null;
  providerName: string | null;
  /** Num edifício, a unidade de quem comunicou pelo painel. */
  unitName: string | null;
}

export function isActiveIssue(status: IssueStatus): status is ActiveIssueStatus {
  return (ACTIVE_ISSUE_STATUSES as readonly string[]).includes(status);
}

/**
 * Prazo para excluir uma solicitação aberta por engano. Depois, só cancelar: a linha do tempo,
 * os orçamentos e os arquivos fazem parte da memória do imóvel.
 */
export const ISSUE_UNDO_HOURS = 48;
