import { z } from 'zod';
import { emailSchema } from './auth';
import { addMonths, type IsoDate } from './dates';
import { monthOf } from './finance';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema, type MaintenanceTask } from './properties';
import type { InspectionSummary } from './inspections';

// ---------------------------------------------------------------------------
// Locação: o contrato (período, valor, reajuste, garantia), o aluguel de cada mês marcado
// como recebido à mão (o Zelo não cobra nem movimenta dinheiro) e o acesso do inquilino.
// O aluguel recebido é uma entrada do financeiro (categoria Aluguel), como a indenização.
// ---------------------------------------------------------------------------

export const LEASE_STATUSES = { active: 'Em vigor', ended: 'Encerrada' } as const;
export type LeaseStatus = keyof typeof LEASE_STATUSES;

export const ADJUSTMENT_INDEXES = {
  igpm: 'IGP-M',
  ipca: 'IPCA',
  ivar: 'IVAR',
  inpc: 'INPC',
  fixed: 'Percentual combinado',
  none: 'Sem reajuste',
} as const;
export type AdjustmentIndex = keyof typeof ADJUSTMENT_INDEXES;

export const GUARANTEE_KINDS = {
  none: 'Sem garantia',
  deposit: 'Caução',
  guarantor: 'Fiador',
  surety_insurance: 'Seguro-fiança',
  capitalization: 'Título de capitalização',
} as const;
export type GuaranteeKind = keyof typeof GUARANTEE_KINDS;

export const MAX_LEASES_PER_PROPERTY = 50;
/** Teto do calendário de aluguéis de um contrato (20 anos). */
export const MAX_RENT_MONTHS = 240;
/** Dias de atraso até o aviso de aluguel não marcado como recebido. */
export const RENT_OVERDUE_NOTICE_DAYS = 3;

/** Mês de referência, AAAA-MM. */
export type YearMonth = string;
export const yearMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês inválido.');

const adjustmentEnum = z.enum(Object.keys(ADJUSTMENT_INDEXES) as [AdjustmentIndex, ...AdjustmentIndex[]], {
  error: 'Escolha o índice de reajuste.',
});
const guaranteeEnum = z.enum(Object.keys(GUARANTEE_KINDS) as [GuaranteeKind, ...GuaranteeKind[]], {
  error: 'Escolha a garantia.',
});
const rentSchema = z
  .number({ error: 'Informe o valor do aluguel.' })
  .int()
  .positive('Informe o valor do aluguel.')
  .max(100_000_000_00, 'Valor alto demais.');

const leaseFields = {
  tenantName: z
    .string({ error: 'Informe o nome do inquilino.' })
    .trim()
    .min(2, 'Informe o nome do inquilino.')
    .max(120, 'Use no máximo 120 caracteres.'),
  tenantEmail: emailSchema.nullable().optional(),
  tenantPhone: optionalText(30, 'Telefone longo demais.'),
  startsOn: isoDateSchema,
  /** Fim do prazo do contrato. Depois dele a locação segue até ser encerrada aqui. */
  endsOn: isoDateSchema.nullable().optional(),
  /** Primeiro vencimento; os seguintes caem no mesmo dia dos meses seguintes. */
  firstDueOn: isoDateSchema,
  adjustmentIndex: adjustmentEnum.default('igpm'),
  adjustmentNotes: optionalText(300, 'Texto longo demais.'),
  guaranteeKind: guaranteeEnum.default('none'),
  guaranteeCents: costCentsSchema.nullable().optional(),
  guaranteeNotes: optionalText(500, 'Texto longo demais.'),
  contractDocumentId: z.uuid().nullable().optional(),
  notes: optionalText(2000, 'Observação longa demais.'),
};

function checkDates(v: { startsOn?: IsoDate; endsOn?: IsoDate | null; firstDueOn?: IsoDate }, ctx: z.RefinementCtx) {
  if (v.startsOn && v.endsOn && v.endsOn <= v.startsOn) {
    ctx.addIssue({ code: 'custom', path: ['endsOn'], message: 'O fim precisa ser depois do início.' });
  }
  if (v.startsOn && v.firstDueOn && v.firstDueOn < v.startsOn) {
    ctx.addIssue({ code: 'custom', path: ['firstDueOn'], message: 'O primeiro vencimento não pode ser antes do início.' });
  }
}

export const leaseInput = z.object({ ...leaseFields, rentCents: rentSchema }).superRefine(checkDates);
export type LeaseInput = z.input<typeof leaseInput>;

/** O valor do aluguel muda pelo reajuste (com o mês em que passa a valer), não pela edição. */
export const updateLeaseInput = patchSchema(z.object(leaseFields)).superRefine(checkDates);
export type UpdateLeaseInput = z.input<typeof updateLeaseInput>;

export const adjustRentInput = z.object({ fromMonth: yearMonthSchema, rentCents: rentSchema });
export type AdjustRentInput = z.infer<typeof adjustRentInput>;

export const receiveRentInput = z.object({
  month: yearMonthSchema,
  /** O que entrou de fato (pode diferir do previsto: desconto, multa, parte paga). */
  amountCents: rentSchema,
  receivedOn: isoDateSchema,
});
export type ReceiveRentInput = z.infer<typeof receiveRentInput>;

export const endLeaseInput = z.object({
  endedOn: isoDateSchema,
  reason: optionalText(500, 'Texto longo demais.'),
});
export type EndLeaseInput = z.input<typeof endLeaseInput>;

export const tenantInviteInput = z.object({ email: emailSchema });

/** Quem cuida de cada tarefa do plano durante a locação. */
export const tenantDutiesInput = z.object({
  tenantTaskIds: z.array(z.uuid()).max(500),
});

export interface RentStep {
  from: YearMonth;
  cents: number;
}

export type RentMonthStatus = 'received' | 'pending' | 'overdue';

export interface RentMonth {
  month: YearMonth;
  dueOn: IsoDate;
  /** O valor do contrato para o mês (o reajuste em vigor). */
  expectedCents: number;
  status: RentMonthStatus;
  received: { incomeId: string; amountCents: number; receivedOn: IsoDate } | null;
}

export interface Lease {
  id: string;
  propertyId: string;
  status: LeaseStatus;
  tenantName: string;
  tenantEmail: string | null;
  tenantPhone: string | null;
  startsOn: IsoDate;
  endsOn: IsoDate | null;
  endedOn: IsoDate | null;
  endReason: string | null;
  firstDueOn: IsoDate;
  /** O valor em vigor hoje. */
  rentCents: number;
  rentSteps: RentStep[];
  adjustmentIndex: AdjustmentIndex;
  adjustmentNotes: string | null;
  /** Próximo aniversário do contrato, quando há reajuste. */
  nextAdjustmentOn: IsoDate | null;
  guaranteeKind: GuaranteeKind;
  guaranteeCents: number | null;
  guaranteeNotes: string | null;
  contractDocument: { id: string; title: string } | null;
  notes: string | null;
  /** O acesso do inquilino ao Zelo: ninguém convidado, convite enviado ou já entrou. */
  access: { status: 'none' | 'invited' | 'active'; email: string | null; name: string | null };
  rent: { overdueMonths: number; overdueCents: number; receivedCents: number };
  createdAt: string;
}

export interface LeaseDetail extends Lease {
  months: RentMonth[];
  inspections: InspectionSummary[];
}

/** O que o inquilino vê do imóvel: o próprio contrato, as tarefas dele e as vistorias. */
export interface TenancyView {
  lease: Pick<
    Lease,
    | 'id'
    | 'status'
    | 'tenantName'
    | 'startsOn'
    | 'endsOn'
    | 'firstDueOn'
    | 'rentCents'
    | 'adjustmentIndex'
    | 'nextAdjustmentOn'
    | 'guaranteeKind'
  > & { months: RentMonth[] };
  tasks: MaintenanceTask[];
  inspections: InspectionSummary[];
}

// ---------------------------------------------------------------------------
// Calendário do aluguel (sem banco: a API e a tela usam as mesmas contas)
// ---------------------------------------------------------------------------

/** O dia de vencimento de `firstDueOn` no mês `month`, ajustado ao fim de meses curtos. */
export function dueOnFor(firstDueOn: IsoDate, month: YearMonth): IsoDate {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const day = Number(firstDueOn.slice(8, 10));
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

export function nextMonth(month: YearMonth): YearMonth {
  return monthOf(addMonths(`${month}-01`, 1));
}

/** O valor do contrato no mês: o último reajuste que já valia. */
export function rentForMonth(steps: readonly RentStep[], month: YearMonth): number {
  let cents = steps[0]?.cents ?? 0;
  for (const s of [...steps].sort((a, b) => a.from.localeCompare(b.from))) if (s.from <= month) cents = s.cents;
  return cents;
}

/** Junta um reajuste aos degraus: o do mesmo mês é substituído. */
export function withAdjustment(steps: readonly RentStep[], step: RentStep): RentStep[] {
  return [...steps.filter((s) => s.from !== step.from), step].sort((a, b) => a.from.localeCompare(b.from));
}

/** Próximo aniversário do contrato a partir de hoje (o reajuste costuma ser anual). */
export function nextAnniversary(startsOn: IsoDate, today: IsoDate): IsoDate {
  let at = addMonths(startsOn, 12);
  while (at <= today) at = addMonths(at, 12);
  return at;
}

/**
 * Os meses do contrato, do primeiro vencimento até o mês seguinte ao de hoje (ou até o
 * encerramento). O prazo do contrato não corta o calendário: vencido o prazo, a locação
 * continua até ser encerrada.
 */
export function rentSchedule(
  lease: { firstDueOn: IsoDate; endedOn: IsoDate | null; rentSteps: readonly RentStep[] },
  received: ReadonlyMap<YearMonth, RentMonth['received']>,
  today: IsoDate,
): RentMonth[] {
  const last = lease.endedOn ? monthOf(lease.endedOn) : monthOf(addMonths(today, 1));
  const months: RentMonth[] = [];
  for (let m = monthOf(lease.firstDueOn); m <= last && months.length < MAX_RENT_MONTHS; m = nextMonth(m)) {
    const dueOn = dueOnFor(lease.firstDueOn, m);
    // Encerrada antes do vencimento do último mês: o mês só aparece se já tinha sido recebido.
    if (lease.endedOn && dueOn > lease.endedOn && !received.get(m)) continue;
    const got = received.get(m) ?? null;
    months.push({
      month: m,
      dueOn,
      expectedCents: rentForMonth(lease.rentSteps, m),
      status: got ? 'received' : dueOn < today ? 'overdue' : 'pending',
      received: got,
    });
  }
  return months;
}

const MONTH_NAMES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
/** "dez 2026". */
export function monthLabel(month: YearMonth): string {
  const [y, m] = month.split('-');
  return `${MONTH_NAMES[Number(m) - 1]} ${y}`;
}
