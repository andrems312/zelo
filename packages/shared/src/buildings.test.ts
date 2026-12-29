import { describe, expect, it } from 'vitest';
import { FEATURES, featuresFor, templatesFor, defaultFeatures, UNIT_KINDS } from './catalog';
import { formatUnitCode, healthVerdicts, linkUnitInput, normalizeUnitCode, unitName, unitsByFloor, type BuildingHealth } from './buildings';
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

describe('saúde do edifício', () => {
  const base: BuildingHealth = {
    today: '2026-12-29',
    units: { total: 10, linked: 3 },
    plan: { total: 12, overdue: 0, dueSoon: 1, doneLast12Months: 8, toConfirm: 4, overdueTasks: [] },
    warranties: { active: 2, maintenanceOverdue: 0, ending: [] },
    inspections: { last: { id: 'i', kind: 'routine', performedOn: '2026-06-01' }, lastTechnical: null, drafts: 0 },
    issues: { open: 1, highPriority: 0, fromResidents: 1, oldestOpenOn: '2026-12-20', doneLast90Days: 2, openList: [] },
    documents: { expired: [], expiring: [], missingEssential: [], lastMeeting: null },
  };

  it('em dia quando nada pede atenção', () => {
    const v = healthVerdicts(base);
    expect(Object.values(v).map((x) => x.level)).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
  });

  it('as regras do produto: atraso, crítico em aberto, urgente, vencido e vistoria antiga', () => {
    const v = healthVerdicts({
      ...base,
      plan: { ...base.plan, overdue: 2 },
      inspections: {
        last: { id: 't', kind: 'technical', performedOn: '2026-01-10' },
        lastTechnical: { id: 't', performedOn: '2026-01-10', risks: { critical: 1, medium: 0, minimal: 2 }, openFindings: 1 },
        drafts: 0,
      },
      issues: { ...base.issues!, highPriority: 1 },
      documents: { ...base.documents!, expired: [{ id: 'd', title: 'AVCB', type: 'fire_certificate', expiresOn: '2026-12-01' }] },
    });
    expect(v.plan).toMatchObject({ level: 'attention' });
    expect(v.inspections).toMatchObject({ level: 'urgent' });
    expect(v.issues).toMatchObject({ level: 'urgent' });
    expect(v.documents).toMatchObject({ level: 'urgent', reason: expect.stringContaining('AVCB') });
    const old = healthVerdicts({ ...base, inspections: { last: { id: 'i', kind: 'routine', performedOn: '2024-06-01' }, lastTechnical: null, drafts: 0 } });
    expect(old.inspections!.level).toBe('attention');
  });

  it('a área que o papel não vê não tem veredito', () => {
    const v = healthVerdicts({ ...base, warranties: null, documents: null, issues: null, inspections: null });
    expect(Object.keys(v)).toEqual(['plan']);
  });
});
