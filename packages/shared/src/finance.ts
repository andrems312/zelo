import { z } from 'zod';
import { addMonths, type IsoDate } from './dates';
import { costCentsSchema, isoDateSchema, optionalText, patchSchema } from './properties';
import type { DataOrigin } from './imports';
import type { Attachment, RecordKind } from './records';

/**
 * Financeiro do imóvel. Uma regra evita contar o mesmo dinheiro duas vezes: manutenção, conserto
 * e reforma vêm só dos serviços registrados no histórico (com o valor pago); as despesas avulsas
 * e as contas cobrem o resto (condomínio, IPTU, seguro, contas de consumo...).
 */
export const FINANCE_CATEGORIES = {
  maintenance: 'Manutenção e consertos',
  renovation: 'Reformas e melhorias',
  condo: 'Condomínio',
  tax: 'IPTU e taxas',
  insurance: 'Seguro',
  utilities: 'Água, luz, gás e internet',
  household: 'Limpeza e serviços da casa',
  furnishing: 'Móveis e eletrodomésticos',
  other: 'Outros',
} as const;
export type FinanceCategory = keyof typeof FINANCE_CATEGORIES;

/** Dinheiro que entra por causa do imóvel. Por ora, só indenizações de seguro (geradas pelo sinistro). */
export const INCOME_CATEGORIES = { indemnity: 'Indenização de seguro', rent: 'Aluguel' } as const;
export type IncomeCategory = keyof typeof INCOME_CATEGORIES;

/** Categorias que vêm dos serviços do histórico, nunca de uma despesa avulsa. */
export const SERVICE_FINANCE_CATEGORIES = ['maintenance', 'renovation'] as const satisfies readonly FinanceCategory[];
export const EXPENSE_CATEGORIES = (Object.keys(FINANCE_CATEGORIES) as FinanceCategory[]).filter(
  (c) => !(SERVICE_FINANCE_CATEGORIES as readonly string[]).includes(c),
) as Exclude<FinanceCategory, (typeof SERVICE_FINANCE_CATEGORIES)[number]>[];
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];
const expenseCategoryEnum = z.enum(EXPENSE_CATEGORIES as [ExpenseCategory, ...ExpenseCategory[]], {
  error: 'Escolha a categoria. Serviços e consertos entram pelo Histórico.',
});

export function financeCategoryOfRecord(kind: RecordKind | null): 'maintenance' | 'renovation' {
  return kind === 'renovation' ? 'renovation' : 'maintenance';
}

export const RECURRENCE_MONTHS = { 1: 'Todo mês', 2: 'A cada 2 meses', 3: 'A cada 3 meses', 6: 'A cada 6 meses', 12: 'Uma vez por ano' } as const;
export type RecurrenceMonths = 1 | 2 | 3 | 6 | 12;
const recurrenceEnum = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(6), z.literal(12)], {
  error: 'Escolha a frequência.',
});

export const MAX_EXPENSES_PER_PROPERTY = 5000;
export const MAX_RECURRING_PER_PROPERTY = 50;
/** Contas recorrentes viram contas a pagar com esta antecedência (o resto fica só na previsão). */
export const BILL_HORIZON_DAYS = 45;
/** Aviso padrão de conta avulsa: dias antes do vencimento. */
export const BILL_REMIND_DAYS = 3;
/** Uma conta atrasada continua avisando na central por este tempo. */
export const BILL_OVERDUE_NOTICE_DAYS = 30;

const title = z
  .string({ error: 'Descreva a despesa.' })
  .trim()
  .min(2, 'Use pelo menos 2 caracteres.')
  .max(80, 'Use no máximo 80 caracteres.');
const amount = costCentsSchema.refine((v) => v > 0, { error: 'Informe o valor.' });

export const expenseInput = z.object({
  title,
  category: expenseCategoryEnum,
  amountCents: amount,
  /** Vencimento. Uma despesa já paga, sem vencimento, usa o dia do pagamento. */
  dueOn: isoDateSchema,
  paidOn: isoDateSchema.nullable().optional(),
  notes: optionalText(500, 'Observação longa demais.'),
});
export type ExpenseInput = z.input<typeof expenseInput>;
export const updateExpenseInput = patchSchema(expenseInput);
export type UpdateExpenseInput = z.input<typeof updateExpenseInput>;

/** Marcar como paga: o valor pode ser outro que o previsto (a conta de luz variou). */
export const payExpenseInput = z.object({ paidOn: isoDateSchema, amountCents: amount.optional() });
export type PayExpenseInput = z.input<typeof payExpenseInput>;

export const recurringInput = z.object({
  title,
  category: expenseCategoryEnum,
  /** Valor de cada vez; aproximado quando varia (cada conta pode ser ajustada ao pagar). */
  amountCents: amount,
  intervalMonths: recurrenceEnum,
  firstDueOn: isoDateSchema,
  endsOn: isoDateSchema.nullable().optional(),
  remindDays: z.number().int().min(0, 'Use 0 ou mais.').max(30, 'Use no máximo 30 dias.').default(BILL_REMIND_DAYS),
  notes: optionalText(500, 'Observação longa demais.'),
});
export type RecurringInput = z.input<typeof recurringInput>;
export const updateRecurringInput = patchSchema(recurringInput);
export type UpdateRecurringInput = z.input<typeof updateRecurringInput>;

export const budgetInput = z.object({
  year: z.number().int().min(2000).max(2100),
  items: z
    .array(
      z.object({
        category: z.enum(Object.keys(FINANCE_CATEGORIES) as [FinanceCategory, ...FinanceCategory[]]),
        /** null ou 0 tira a categoria do orçamento. */
        amountCents: costCentsSchema.nullable(),
      }),
    )
    .max(Object.keys(FINANCE_CATEGORIES).length),
});
export type BudgetInput = z.input<typeof budgetInput>;

export type ExpenseStatus = 'paid' | 'pending' | 'overdue';

export function expenseStatus(e: { dueOn: IsoDate; paidOn: IsoDate | null }, today: IsoDate): ExpenseStatus {
  if (e.paidOn) return 'paid';
  return e.dueOn < today ? 'overdue' : 'pending';
}

export interface Expense {
  id: string;
  propertyId: string;
  title: string;
  /** Pagamento de reforma tem a categoria Reforma, que não se escolhe numa despesa avulsa. */
  category: ExpenseCategory | 'renovation';
  amountCents: number;
  dueOn: IsoDate;
  paidOn: IsoDate | null;
  status: ExpenseStatus;
  recurringId: string | null;
  /** Pagamento de uma reforma (edita-se por ela) ou parcela do prêmio de uma apólice. */
  renovationId: string | null;
  policyId: string | null;
  notes: string | null;
  /** De onde veio: cadastrado à mão, importado de nota ou planilha, ou sugerido pela IA. */
  origin: DataOrigin;
  /** Comprovantes (boleto pago, nota, recibo). Saem com a despesa e não passam ao comprador. */
  attachments: Attachment[];
  createdAt: string;
}

export interface RecurringExpense {
  id: string;
  propertyId: string;
  title: string;
  category: ExpenseCategory;
  amountCents: number;
  intervalMonths: RecurrenceMonths;
  firstDueOn: IsoDate;
  endsOn: IsoDate | null;
  remindDays: number;
  notes: string | null;
  /** Próximo vencimento ainda não pago (null quando a recorrência terminou). */
  nextDueOn: IsoDate | null;
  /** Quanto custa por ano, para comparar contas de frequências diferentes. */
  yearlyCents: number;
}

/**
 * Datas de uma recorrência entre `from` e `to` (inclusive). Cada data é contada a partir da
 * primeira (e não da anterior), para que o dia 31 não vire 28 para sempre depois de fevereiro.
 */
export function recurrenceDates(
  rule: { firstDueOn: IsoDate; intervalMonths: number; endsOn: IsoDate | null },
  from: IsoDate,
  to: IsoDate,
  max = 400,
): IsoDate[] {
  const out: IsoDate[] = [];
  const last = rule.endsOn && rule.endsOn < to ? rule.endsOn : to;
  for (let k = 0; out.length < max; k++) {
    const date = addMonths(rule.firstDueOn, k * rule.intervalMonths);
    if (date > last) break;
    if (date >= from) out.push(date);
  }
  return out;
}

/** "2027-03" */
export type IsoMonth = string;
export const monthOf = (date: IsoDate): IsoMonth => date.slice(0, 7);

/** Um item da previsão: o que se sabe que vai custar (confirmado) ou o que se estima. */
export interface ForecastItem {
  date: IsoDate;
  title: string;
  category: FinanceCategory;
  /** null: manutenção do plano sem valor de referência (sem estimativa e sem serviço anterior com valor). */
  cents: number | null;
  /** renovation: o que falta do orçamento de uma reforma em planejamento ou em obra. */
  source: 'bill' | 'recurring' | 'plan' | 'quote' | 'renovation';
  certainty: 'confirmed' | 'estimated';
  /** Conta já vencida e não paga: entra no mês atual. */
  overdue?: boolean;
}

export interface FinanceOverview {
  year: number;
  today: IsoDate;
  /** O ano escolhido: gasto (pago), ainda a pagar e orçamento. */
  totals: {
    spentCents: number;
    servicesCents: number;
    expensesCents: number;
    pendingCents: number;
    budgetCents: number | null;
    /** Recebido no ano (indenizações), e o gasto menos o recebido. */
    receivedCents: number;
    netCents: number;
  };
  byCategory: { category: FinanceCategory; spentCents: number; pendingCents: number; budgetCents: number | null }[];
  /** Contas a pagar: atrasadas e as que vencem nos próximos 45 dias. */
  bills: Expense[];
  /** Últimos 12 meses, terminando no mês atual: o que foi pago. */
  history: { month: IsoMonth; servicesCents: number; expensesCents: number }[];
  /** Próximos 12 meses, começando no mês atual: o que ainda vai ser pago. */
  forecast: { month: IsoMonth; confirmedCents: number; estimatedCents: number }[];
  forecastItems: ForecastItem[];
  /** Tarefas do plano previstas sem valor de referência (a previsão fica abaixo do real). */
  forecastUnknown: number;
}
