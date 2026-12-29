import { describe, expect, it } from 'vitest';
import { buildInitialPlan } from './plan';
import { TEMPLATES } from './catalog';
import { inRainySeason, nextSeasonStart, rainPrep, rainySeason, RAINY_SEASONS, seasonEnd, seasonLabel } from './climate';
import { BR_STATES } from './properties';

const task = (id: string, templateKey: string | null, nextDueDate: string, active = true) => ({
  id,
  title: id,
  templateKey,
  nextDueDate,
  active,
});

describe('calendário de chuvas', () => {
  it('cobre todos os estados e respeita a virada do ano', () => {
    expect(Object.keys(RAINY_SEASONS).sort()).toEqual([...BR_STATES].sort());
    const sp = rainySeason('SP')!;
    expect(seasonLabel(sp)).toBe('outubro a março');
    expect(inRainySeason(sp, '2026-01-15')).toBe(true);
    expect(inRainySeason(sp, '2026-07-15')).toBe(false);
    expect(nextSeasonStart(sp, '2026-07-15')).toBe('2026-10-01');
    expect(nextSeasonStart(sp, '2026-11-15')).toBe('2027-10-01');
    expect(seasonEnd(sp, '2026-10-01')).toBe('2027-03-31');
    expect(seasonEnd(rainySeason('RR')!, '2027-04-01')).toBe('2027-09-30');
    expect(rainySeason('RS')).toBeNull();
    expect(rainySeason(null)).toBeNull();
  });

  it('o preparo aparece até 120 dias antes, com o que vence durante as chuvas para antecipar', () => {
    const tasks = [
      task('calhas', 'gutters_cleaning', '2026-11-10'),
      task('telhado', 'roof_inspection', '2026-09-01'),
      task('filtro', 'ac_filters', '2026-11-10'),
      task('pausada', 'window_sealing', '2026-11-10', false),
    ];
    const prep = rainPrep('SP', '2026-07-15', tasks)!;
    expect(prep.start).toBe('2026-10-01');
    expect(prep.daysToStart).toBe(78);
    expect(prep.toAnticipate.map((t) => [t.id, t.suggested])).toEqual([['calhas', '2026-09-11']]);
    expect(prep.ready.map((t) => t.id)).toEqual(['telhado']);
    // Longe demais, já chovendo, estado sem estação ou sem tarefa: nada.
    expect(rainPrep('SP', '2026-04-15', tasks)).toBeNull();
    expect(rainPrep('SP', '2026-12-15', tasks)).toBeNull();
    expect(rainPrep('RS', '2026-07-15', tasks)).toBeNull();
    expect(rainPrep('SP', '2026-07-15', [task('filtro', 'ac_filters', '2026-11-10')])).toBeNull();
    // Em cima da hora, a sugestão é amanhã.
    expect(rainPrep('SP', '2026-09-25', tasks)!.toAnticipate[0]!.suggested).toBe('2026-09-26');
  });

  it('o plano novo põe calhas e telhado antes das chuvas do estado', () => {
    const templates = TEMPLATES.filter((t) => t.key === 'gutters_cleaning' || t.key === 'drains_cleaning');
    const withState = buildInitialPlan(templates, '2026-06-01', null, 'SP');
    expect(withState.find((p) => p.template.key === 'gutters_cleaning')!.nextDueDate).toBe('2026-09-11');
    const without = buildInitialPlan(templates, '2026-06-01', null, null);
    expect(without.find((p) => p.template.key === 'gutters_cleaning')!.nextDueDate).not.toBe('2026-09-11');
    // A limpeza de ralos não depende das chuvas: mesma data com ou sem estado.
    expect(withState.find((p) => p.template.key === 'drains_cleaning')!.nextDueDate).toBe(
      without.find((p) => p.template.key === 'drains_cleaning')!.nextDueDate,
    );
  });
});
