import { describe, expect, it } from 'vitest';
import { formatDate } from './format';

describe('formatDate', () => {
  it('data pura não volta um dia por causa do fuso', () => {
    expect(formatDate('2027-03-02')).toMatch(/^02 de mar/);
    expect(formatDate('2026-12-31')).toMatch(/^31 de dez/);
  });
});
