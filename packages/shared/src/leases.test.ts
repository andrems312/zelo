import { describe, expect, it } from 'vitest';
import { compareInspections, type InspectionItem } from './inspections';
import { dueOnFor, nextAnniversary, rentForMonth, rentSchedule, withAdjustment } from './leases';

describe('calendário do aluguel', () => {
  it('cai no mesmo dia, ajustado em meses curtos', () => {
    expect(dueOnFor('2026-01-31', '2026-02')).toBe('2026-02-28');
    expect(dueOnFor('2026-01-31', '2028-02')).toBe('2028-02-29');
    expect(dueOnFor('2026-01-10', '2026-11')).toBe('2026-11-10');
  });

  it('usa o reajuste a partir do mês em que vale', () => {
    const steps = withAdjustment([{ from: '2026-01', cents: 250000 }], { from: '2027-01', cents: 262500 });
    expect(rentForMonth(steps, '2026-12')).toBe(250000);
    expect(rentForMonth(steps, '2027-01')).toBe(262500);
    // Corrigir o valor inicial substitui o degrau do mesmo mês.
    expect(withAdjustment(steps, { from: '2026-01', cents: 240000 })).toEqual([
      { from: '2026-01', cents: 240000 },
      { from: '2027-01', cents: 262500 },
    ]);
  });

  it('vai até o mês seguinte ao de hoje e marca atrasos', () => {
    const received = new Map([['2026-10', { incomeId: 'i1', amountCents: 250000, receivedOn: '2026-10-05' }]]);
    const months = rentSchedule({ firstDueOn: '2026-10-05', endedOn: null, rentSteps: [{ from: '2026-10', cents: 250000 }] }, received, '2026-12-29');
    expect(months.map((m) => [m.month, m.status])).toEqual([
      ['2026-10', 'received'],
      ['2026-11', 'overdue'],
      ['2026-12', 'overdue'],
      ['2027-01', 'pending'],
    ]);
  });

  it('para no encerramento, sem cobrar o mês que não chegou a vencer', () => {
    const months = rentSchedule({ firstDueOn: '2026-10-05', endedOn: '2026-12-02', rentSteps: [{ from: '2026-10', cents: 1 }] }, new Map(), '2026-12-29');
    expect(months.map((m) => m.month)).toEqual(['2026-10', '2026-11']);
  });

  it('acha o próximo aniversário do contrato', () => {
    expect(nextAnniversary('2025-03-01', '2026-12-29')).toBe('2027-03-01');
    expect(nextAnniversary('2026-12-29', '2026-12-29')).toBe('2027-12-29');
  });
});

describe('entrada × saída', () => {
  const item = (roomName: string, label: string, condition: InspectionItem['condition'], position: number): InspectionItem => ({
    id: `${roomName}-${label}-${position}`,
    roomId: null,
    roomName,
    label,
    condition,
    notes: null,
    risk: null,
    issueId: null,
    position,
    attachments: [],
  });

  it('casa os itens pelo ambiente e nome e aponta o que piorou', () => {
    const rows = compareInspections(
      [item('Sala', 'Piso', 'good', 0), item('Sala', 'Paredes e pintura', 'new', 1), item('Banheiro', 'Box', 'good', 2)],
      [item('sala', 'piso', 'damaged', 0), item('Sala', 'Paredes e pintura', 'good', 1), item('Cozinha', 'Armários', 'good', 2)],
    );
    expect(rows.map((r) => [r.roomName, r.label, r.worse, Boolean(r.before), Boolean(r.after)])).toEqual([
      ['Sala', 'Piso', true, true, true],
      // De novo para bom é desgaste natural.
      ['Sala', 'Paredes e pintura', false, true, true],
      ['Banheiro', 'Box', false, true, false],
      ['Cozinha', 'Armários', false, false, true],
    ]);
  });

  it('não conta "não se aplica" como piora', () => {
    const [row] = compareInspections([item('Sala', 'Piso', 'na', 0)], [item('Sala', 'Piso', 'damaged', 0)]);
    expect(row!.worse).toBe(false);
  });
});
