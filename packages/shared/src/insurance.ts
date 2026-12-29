import { z } from 'zod';
import { diffDays, type IsoDate } from './dates';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema } from './properties';

// ---------------------------------------------------------------------------
// Seguros: apólices e sinistros. A indenização paga entra no financeiro como recebimento.
// ---------------------------------------------------------------------------

export const POLICY_KINDS = {
  home: 'Residencial',
  fire: 'Incêndio (do financiamento)',
  condo: 'Do condomínio',
  rental: 'Fiança ou seguro do aluguel',
  other: 'Outro',
} as const;
export type PolicyKind = keyof typeof POLICY_KINDS;

/** Coberturas mais comuns no seguro residencial, sugeridas no cadastro. */
export const COMMON_COVERAGES = [
  'Incêndio, raio e explosão',
  'Danos elétricos',
  'Vendaval e granizo',
  'Roubo e furto qualificado',
  'Responsabilidade civil familiar',
  'Quebra de vidros',
  'Danos por água',
  'Perda de aluguel',
] as const;

export const CLAIM_STATUSES = {
  opened: 'Aberto na seguradora',
  in_review: 'Em análise ou vistoria',
  approved: 'Aprovado',
  denied: 'Negado',
  paid: 'Indenização paga',
  withdrawn: 'Desistência',
} as const;
export type ClaimStatus = keyof typeof CLAIM_STATUSES;
/** Situações em que o sinistro ainda está correndo. */
export const OPEN_CLAIM_STATUSES = ['opened', 'in_review', 'approved'] as const satisfies readonly ClaimStatus[];

export const MAX_POLICIES_PER_PROPERTY = 50;
export const MAX_CLAIMS_PER_PROPERTY = 200;
/** O aviso de renovação sai 30 dias antes do fim da vigência (cotar outro seguro leva tempo). */
export const POLICY_REMIND_DAYS = 30;

const kindEnum = z.enum(Object.keys(POLICY_KINDS) as [PolicyKind, ...PolicyKind[]], { error: 'Escolha o tipo de seguro.' });
const claimStatusEnum = z.enum(Object.keys(CLAIM_STATUSES) as [ClaimStatus, ...ClaimStatus[]], {
  error: 'Escolha a situação.',
});
const optionalCents = costCentsSchema.nullable().optional();

const coverage = z.object({
  name: z.string().trim().min(2, 'Dê um nome à cobertura.').max(80, 'Use no máximo 80 caracteres.'),
  limitCents: costCentsSchema.nullable(),
});

const policyFields = {
  kind: kindEnum.default('home'),
  insurer: z
    .string({ error: 'Informe a seguradora.' })
    .trim()
    .min(2, 'Informe a seguradora.')
    .max(80, 'Use no máximo 80 caracteres.'),
  policyNumber: optionalText(60, 'Número longo demais.'),
  startsOn: isoDateSchema,
  endsOn: isoDateSchema,
  premiumCents: optionalCents,
  deductibleCents: optionalCents,
  coverages: z.array(coverage).max(20, 'Use no máximo 20 coberturas.').default([]),
  assistancePhone: optionalText(40, 'Telefone longo demais.'),
  broker: optionalText(120, 'Nome longo demais.'),
  documentId: z.uuid().nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
};

export const policyInput = z.object({
  ...policyFields,
  /**
   * Só no cadastro: lança o prêmio no financeiro, à vista (já pago) ou em parcelas mensais
   * a pagar. Depois disso, as parcelas são contas comuns na aba Gastos.
   */
  premiumToFinance: z
    .object({
      paid: z.boolean(),
      installments: z.number().int().min(1, 'Use de 1 a 12 parcelas.').max(12, 'Use de 1 a 12 parcelas.').default(1),
      firstDueOn: isoDateSchema,
    })
    .nullable()
    .optional(),
});
export type PolicyInput = z.input<typeof policyInput>;
export const updatePolicyInput = patchSchema(z.object(policyFields));
export type UpdatePolicyInput = z.input<typeof updatePolicyInput>;

export const claimInput = z.object({
  policyId: z.uuid({ error: 'Escolha a apólice.' }),
  /** A ocorrência que deu origem ao sinistro. */
  issueId: z.uuid().nullable().optional(),
  claimNumber: optionalText(60, 'Número longo demais.'),
  /** Dia em que o sinistro foi aberto na seguradora. Sem data, vale hoje. */
  openedOn: isoDateSchema.optional(),
  claimedCents: optionalCents,
  notes: optionalText(2000, 'Observação longa demais.'),
});
export type ClaimInput = z.input<typeof claimInput>;

export const updateClaimInput = z.object({
  claimNumber: optionalText(60, 'Número longo demais.'),
  status: claimStatusEnum.optional(),
  openedOn: isoDateSchema.optional(),
  claimedCents: optionalCents,
  approvedCents: optionalCents,
  paidCents: optionalCents,
  paidOn: isoDateSchema.nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
});
export type UpdateClaimInput = z.input<typeof updateClaimInput>;

export const claimNoteInput = z.object({
  text: z.string({ error: 'Escreva a observação.' }).trim().min(1, 'Escreva a observação.').max(2000, 'Observação longa demais.'),
});

export type PolicyStatus = 'future' | 'active' | 'expiring' | 'expired';

export function policyStatus(p: { startsOn: IsoDate; endsOn: IsoDate }, today: IsoDate): PolicyStatus {
  if (p.endsOn < today) return 'expired';
  if (p.startsOn > today) return 'future';
  return diffDays(today, p.endsOn) <= POLICY_REMIND_DAYS ? 'expiring' : 'active';
}

export interface InsurancePolicy {
  id: string;
  propertyId: string;
  kind: PolicyKind;
  insurer: string;
  policyNumber: string | null;
  startsOn: IsoDate;
  endsOn: IsoDate;
  status: PolicyStatus;
  premiumCents: number | null;
  deductibleCents: number | null;
  coverages: { name: string; limitCents: number | null }[];
  assistancePhone: string | null;
  broker: string | null;
  document: { id: string; title: string } | null;
  notes: string | null;
  claimCount: number;
  createdAt: string;
}

export type ClaimEventAction = 'created' | 'status_changed' | 'updated' | 'note' | 'paid';

export interface ClaimEvent {
  id: string;
  action: ClaimEventAction;
  data: Record<string, unknown> | null;
  at: string;
  userName: string | null;
}

export interface InsuranceClaim {
  id: string;
  propertyId: string;
  policy: { id: string; insurer: string; policyNumber: string | null };
  /** A ocorrência de origem (null se ela foi excluída). */
  issue: { id: string; title: string; occurredAt: string | null } | null;
  claimNumber: string | null;
  status: ClaimStatus;
  openedOn: IsoDate;
  claimedCents: number | null;
  approvedCents: number | null;
  paidCents: number | null;
  paidOn: IsoDate | null;
  notes: string | null;
  createdAt: string;
}

export interface InsuranceClaimDetail extends InsuranceClaim {
  events: ClaimEvent[];
}

/** Nomes dos campos do sinistro, para a linha do tempo. */
export const CLAIM_FIELD_LABELS: Record<string, string> = {
  claimNumber: 'número do sinistro',
  openedOn: 'data de abertura',
  claimedCents: 'valor pedido',
  approvedCents: 'valor aprovado',
  paidCents: 'valor pago',
  paidOn: 'data do pagamento',
  notes: 'observações',
};
