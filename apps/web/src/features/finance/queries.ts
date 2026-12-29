import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  DataOrigin,
  BudgetInput,
  Expense,
  ExpenseInput,
  FinanceCategory,
  FinanceOverview,
  IncomeCategory,
  IsoDate,
  PayExpenseInput,
  RecordKind,
  RecurringExpense,
  RecurringInput,
  Category,
} from '@zelo/shared';
import { api } from '@/lib/api';

/** Um lançamento do histórico financeiro: serviço do histórico, despesa ou recebimento (indenização). */
export interface LedgerEntry {
  id: string;
  source: 'service' | 'expense' | 'income';
  date: IsoDate;
  title: string;
  category: FinanceCategory | IncomeCategory;
  serviceCategory: Category | null;
  cents: number;
  status: 'paid' | 'pending' | 'overdue' | 'received';
  renovationId: string | null;
  leaseId: string | null;
  providerName: string | null;
  recordKind: RecordKind | null;
  planned: boolean;
  recurring: boolean;
  origin: DataOrigin;
  files: number;
}

export const overviewQuery = (propertyId: string, year: number) =>
  queryOptions({
    queryKey: ['finance', 'overview', { propertyId, year }],
    queryFn: () =>
      api<{ overview: FinanceOverview }>('GET', `/properties/${propertyId}/finance/overview?year=${year}`).then((r) => r.overview),
  });

export const entriesQuery = (propertyId: string, year: number) =>
  queryOptions({
    queryKey: ['finance', 'entries', { propertyId, year }],
    queryFn: () =>
      api<{ entries: LedgerEntry[] }>('GET', `/properties/${propertyId}/finance/entries?year=${year}`).then((r) => r.entries),
  });

export const expensesQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['finance', 'expenses', { propertyId }],
    queryFn: () => api<{ expenses: Expense[] }>('GET', `/properties/${propertyId}/expenses`).then((r) => r.expenses),
  });

export const recurringQuery = (propertyId: string) =>
  queryOptions({
    queryKey: ['finance', 'recurring', { propertyId }],
    queryFn: () =>
      api<{ recurring: RecurringExpense[] }>('GET', `/properties/${propertyId}/recurring-expenses`).then((r) => r.recurring),
  });

/** Qualquer mudança em dinheiro mexe no panorama, nas contas a pagar e nos avisos. */
function useInvalidateFinance() {
  const qc = useQueryClient();
  return () =>
    Promise.all(['finance', 'notifications', 'overview'].map((key) => qc.invalidateQueries({ queryKey: [key] })));
}

export function useSaveExpense(propertyId: string, id?: string) {
  const invalidate = useInvalidateFinance();
  return useMutation({
    mutationFn: (input: ExpenseInput) =>
      (id
        ? api<{ expense: Expense }>('PATCH', `/expenses/${id}`, input)
        : api<{ expense: Expense }>('POST', `/properties/${propertyId}/expenses`, input)
      ).then((r) => r.expense),
    onSuccess: invalidate,
  });
}

export function usePayExpense() {
  const invalidate = useInvalidateFinance();
  return useMutation({
    mutationFn: ({ id, ...input }: PayExpenseInput & { id: string }) =>
      api<{ expense: Expense }>('POST', `/expenses/${id}/pay`, input).then((r) => r.expense),
    onSuccess: invalidate,
  });
}

export function useDeleteExpense() {
  const invalidate = useInvalidateFinance();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/expenses/${id}`), onSuccess: invalidate });
}

export function useSaveRecurring(propertyId: string, id?: string) {
  const invalidate = useInvalidateFinance();
  return useMutation({
    mutationFn: (input: RecurringInput) =>
      (id
        ? api<{ recurring: RecurringExpense }>('PATCH', `/recurring-expenses/${id}`, input)
        : api<{ recurring: RecurringExpense }>('POST', `/properties/${propertyId}/recurring-expenses`, input)
      ).then((r) => r.recurring),
    onSuccess: invalidate,
  });
}

export function useDeleteRecurring() {
  const invalidate = useInvalidateFinance();
  return useMutation({ mutationFn: (id: string) => api('DELETE', `/recurring-expenses/${id}`), onSuccess: invalidate });
}

export function useSaveBudget(propertyId: string) {
  const invalidate = useInvalidateFinance();
  return useMutation({
    mutationFn: (input: BudgetInput) =>
      api<{ overview: FinanceOverview }>('POST', `/properties/${propertyId}/budget`, input).then((r) => r.overview),
    onSuccess: invalidate,
  });
}

export function financeCsvUrl(propertyId: string, year: number | null) {
  return `/api/properties/${propertyId}/finance/export.csv${year ? `?year=${year}` : ''}`;
}
