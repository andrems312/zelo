import { describe, expect, it } from 'vitest';
import { inferIssueStatus, issueInput, resolveIssueInput, updateIssueInput } from './index';

describe('pendências', () => {
  it('a situação inferida segue os dados: data marcada > orçamento > aberta', () => {
    expect(inferIssueStatus({})).toBe('open');
    expect(inferIssueStatus({ quoteCents: 0 })).toBe('quoted');
    expect(inferIssueStatus({ quoteCents: 100, scheduledOn: '2027-01-10' })).toBe('scheduled');
  });

  it('"resolvida" não é escolhida à mão; o resolver assume conserto por padrão', () => {
    expect(issueInput.safeParse({ title: 'Pia', status: 'resolved' }).success).toBe(false);
    expect(issueInput.parse({ title: 'Pia' })).toMatchObject({ category: 'other' });
    expect(updateIssueInput.parse({ title: 'Pia' })).toEqual({ title: 'Pia' });
    expect(resolveIssueInput.parse({ performedOn: '2026-12-01' })).toMatchObject({ kind: 'repair' });
  });
});
