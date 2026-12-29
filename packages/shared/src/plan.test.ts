import { describe, expect, it } from 'vitest';
import { FEATURE_KEYS, TEMPLATES, defaultFeatures, templatesFor } from './catalog';
import { addInterval, addMonths, diffDays, formatInterval, isIsoDate, todayIn } from './dates';
import { buildInitialPlan, taskStatus } from './plan';

describe('datas', () => {
  it('soma meses respeitando o fim do mês', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-08-15', 6)).toBe('2027-02-15');
  });

  it('soma semanas e anos', () => {
    expect(addInterval('2026-12-28', 1, 'week')).toBe('2027-01-04');
    expect(addInterval('2028-02-29', 1, 'year')).toBe('2029-02-28');
  });

  it('calcula diferença em dias', () => {
    expect(diffDays('2026-12-15', '2027-01-15')).toBe(31);
    expect(diffDays('2026-12-15', '2026-12-10')).toBe(-5);
  });

  it('valida datas de calendário', () => {
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2026-02-28')).toBe(true);
    expect(isIsoDate('28/02/2026')).toBe(false);
  });

  it('usa o fuso do usuário para "hoje"', () => {
    // 01:00 UTC do dia 16 ainda é dia 15 em São Paulo (UTC-3).
    expect(todayIn('America/Sao_Paulo', new Date('2026-12-16T01:00:00Z'))).toBe('2026-12-15');
  });

  it('descreve intervalos', () => {
    expect(formatInterval(1, 'month')).toBe('Todo mês');
    expect(formatInterval(6, 'month')).toBe('A cada 6 meses');
    expect(formatInterval(3, 'year')).toBe('A cada 3 anos');
  });
});

describe('catálogo', () => {
  it('tem chaves únicas e características existentes', () => {
    const keys = TEMPLATES.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const t of TEMPLATES) if (t.feature) expect(FEATURE_KEYS).toContain(t.feature);
  });

  it('toda característica tem pelo menos uma tarefa', () => {
    for (const key of FEATURE_KEYS) expect(TEMPLATES.some((t) => t.feature === key)).toBe(true);
  });

  it('casa tem mais tarefas padrão que apartamento', () => {
    const house = templatesFor('house', defaultFeatures('house'));
    const apt = templatesFor('apartment', defaultFeatures('apartment'));
    expect(house.length).toBeGreaterThan(apt.length);
    expect(house.some((t) => t.key === 'water_tank_cleaning')).toBe(true);
    expect(apt.some((t) => t.key === 'water_tank_cleaning')).toBe(false);
  });
});

describe('plano inicial', () => {
  const today = '2026-12-15';
  const templates = templatesFor('house', defaultFeatures('house'));

  it('não começa com nada vencido nem tudo no mesmo dia', () => {
    const plan = buildInitialPlan(templates, today);
    expect(plan.every((p) => p.nextDueDate > today)).toBe(true);
    expect(new Set(plan.map((p) => p.nextDueDate)).size).toBeGreaterThan(5);
  });

  it('nenhuma primeira data passa do próprio intervalo', () => {
    for (const p of buildInitialPlan(templates, today)) {
      expect(p.nextDueDate <= addInterval(today, p.template.interval.value, p.template.interval.unit)).toBe(true);
    }
  });

  it('em imóvel recém-entregue, conta a partir da entrega', () => {
    const plan = buildInitialPlan(templates, today, '2026-10-01');
    const tank = plan.find((p) => p.template.key === 'water_tank_cleaning')!;
    expect(tank.nextDueDate).toBe('2027-04-01');
  });
});

describe('status', () => {
  it('classifica pela data', () => {
    expect(taskStatus('2026-12-14', '2026-12-15')).toBe('overdue');
    expect(taskStatus('2026-12-15', '2026-12-15')).toBe('due_soon');
    expect(taskStatus('2026-12-29', '2026-12-15')).toBe('due_soon');
    expect(taskStatus('2026-12-30', '2026-12-15')).toBe('scheduled');
  });
});
