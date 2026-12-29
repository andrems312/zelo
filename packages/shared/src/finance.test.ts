import { describe, expect, it } from 'vitest';
import { EXPENSE_CATEGORIES, expenseInput, expenseStatus, financeCategoryOfRecord, recurrenceDates } from './finance';

describe('financeiro', () => {
  it('recorrência mensal no dia 31 volta ao 31 depois de fevereiro', () => {
    const dates = recurrenceDates({ firstDueOn: '2027-01-31', intervalMonths: 1, endsOn: null }, '2027-01-01', '2027-04-30');
    expect(dates).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
  });

  it('respeita o início da janela e o fim da recorrência', () => {
    const rule = { firstDueOn: '2026-01-10', intervalMonths: 3, endsOn: '2027-01-09' };
    expect(recurrenceDates(rule, '2026-05-01', '2028-01-01')).toEqual(['2026-07-10', '2026-10-10']);
  });

  it('situação da conta', () => {
    expect(expenseStatus({ dueOn: '2027-01-10', paidOn: null }, '2027-01-10')).toBe('pending');
    expect(expenseStatus({ dueOn: '2027-01-09', paidOn: null }, '2027-01-10')).toBe('overdue');
    expect(expenseStatus({ dueOn: '2027-01-09', paidOn: '2027-01-12' }, '2027-01-10')).toBe('paid');
  });

  it('manutenção e reforma só vêm dos serviços', () => {
    expect(EXPENSE_CATEGORIES).not.toContain('maintenance');
    expect(EXPENSE_CATEGORIES).not.toContain('renovation');
    expect(expenseInput.safeParse({ title: 'Conserto', category: 'maintenance', amountCents: 100, dueOn: '2027-01-01' }).success).toBe(false);
    expect(financeCategoryOfRecord('renovation')).toBe('renovation');
    expect(financeCategoryOfRecord(null)).toBe('maintenance');
  });
});
