import { describe, expect, it } from 'vitest';
import { isActiveIssue, issueInput, issueNoteInput, issueQuoteInput, resolveIssueInput, updateIssueInput } from './index';

describe('solicitações', () => {
  it('"concluída" e "cancelada" não são escolhidas à mão; o padrão é prioridade normal', () => {
    expect(issueInput.safeParse({ title: 'Pia', status: 'done' }).success).toBe(false);
    expect(issueInput.safeParse({ title: 'Pia', status: 'canceled' }).success).toBe(false);
    expect(issueInput.parse({ title: 'Pia' })).toMatchObject({ category: 'other', priority: 'normal' });
    expect(updateIssueInput.parse({ title: 'Pia' })).toEqual({ title: 'Pia' });
    expect(resolveIssueInput.parse({ performedOn: '2026-12-01' })).toMatchObject({ kind: 'repair' });
    expect(isActiveIssue('in_progress')).toBe(true);
    expect(isActiveIssue('done')).toBe(false);
  });

  it('orçamento exige valor; prazo em dias inteiros; observação não pode ser vazia', () => {
    expect(issueQuoteInput.safeParse({}).success).toBe(false);
    expect(issueQuoteInput.safeParse({ amountCents: 1000, estimatedDays: 2.5 }).success).toBe(false);
    expect(issueQuoteInput.parse({ amountCents: 1000, estimatedDays: 3 })).toMatchObject({ amountCents: 1000, estimatedDays: 3 });
    expect(issueNoteInput.safeParse({ text: '   ' }).success).toBe(false);
  });
});
