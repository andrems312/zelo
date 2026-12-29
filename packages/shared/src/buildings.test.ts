import { describe, expect, it } from 'vitest';
import { FEATURES, featuresFor, templatesFor, defaultFeatures, UNIT_KINDS } from './catalog';
import { formatUnitCode, linkUnitInput, normalizeUnitCode, unitName, unitsByFloor } from './buildings';
import { suggestedRooms } from './rooms';

describe('edifícios', () => {
  it('gera as unidades por andar', () => {
    const units = unitsByFloor(1, 2, 4);
    expect(units.map((u) => u.label)).toEqual(['Apto 11', 'Apto 12', 'Apto 13', 'Apto 14', 'Apto 21', 'Apto 22', 'Apto 23', 'Apto 24']);
    expect(units[0]!.floor).toBe('1º');
    expect(unitsByFloor(10, 10, 12, 'Sala').at(-1)!.label).toBe('Sala 1012');
  });

  it('lê o código como a pessoa digitar', () => {
    expect(normalizeUnitCode(' abcde-fghjk ')).toBe('ABCDEFGHJK');
    expect(formatUnitCode('ABCDEFGHJK')).toBe('ABCDE-FGHJK');
    expect(linkUnitInput.safeParse({ code: 'abcde fghjk' }).success).toBe(true);
    expect(linkUnitInput.safeParse({ code: 'abc' }).success).toBe(false);
    expect(unitName({ label: 'Apto 84', block: 'Bloco B' })).toBe('Bloco B · Apto 84');
  });

  it('o catálogo do edifício é das áreas comuns e o da unidade não muda', () => {
    const building = templatesFor('building', defaultFeatures('building'));
    const keys = building.map((t) => t.key);
    expect(keys).toEqual(expect.arrayContaining(['elevator_service', 'reservoir_cleaning', 'spda_inspection', 'building_inspection', 'roof_inspection']));
    // Nada da rotina de dentro da unidade (ralos, rejuntes, DR do apartamento).
    expect(keys).not.toContain('drains_cleaning');
    expect(keys).not.toContain('grout_sealing');
    // A unidade nunca recebe tarefa do prédio, mesmo que a característica venha marcada por engano.
    for (const kind of UNIT_KINDS) {
      const unit = templatesFor(kind, [...defaultFeatures(kind), 'elevator', 'spda']).map((t) => t.key);
      expect(unit).not.toContain('elevator_service');
      expect(unit).not.toContain('building_inspection');
      expect(unit).toContain('drains_cleaning');
    }
    expect(featuresFor('house').some((f) => f.key === 'elevator')).toBe(false);
    expect(featuresFor('building').some((f) => f.key === 'air_conditioning')).toBe(false);
    expect(FEATURES.length).toBeGreaterThan(featuresFor('building').length);
  });

  it('as periodicidades que dependem de regra local pedem confirmação', () => {
    const flagged = templatesFor('building', defaultFeatures('building')).filter((t) => t.checkRules).map((t) => t.key);
    expect(flagged).toEqual(expect.arrayContaining(['elevator_service', 'reservoir_cleaning', 'spda_inspection', 'fire_equipment_inspection', 'building_inspection']));
  });

  it('sugere as áreas comuns no lugar dos cômodos', () => {
    const rooms = suggestedRooms('building', ['water_reservoirs', 'roof']).map((r) => r.name);
    expect(rooms).toContain('Portaria e hall');
    expect(rooms).toContain('Barrilete e reservatórios');
    expect(rooms).not.toContain('Cozinha');
  });
});
