import { describe, expect, it } from 'vitest';
import { passportScore, upToDatePercent, type PassportInput } from './index';

const empty: PassportInput = {
  kind: 'apartment',
  identity: { street: null, postalCode: null, privateAreaM2: null, registryNumber: null, registryOffice: null },
  documents: [],
  equipment: { active: 0, withFiles: 0 },
  records: { total: 0, withFiles: 0 },
};

describe('passportScore', () => {
  it('imóvel recém-cadastrado começa em 0% e aponta o que falta', () => {
    const p = passportScore(empty);
    expect(p.percent).toBe(0);
    expect(p.items.map((i) => i.key)).toEqual([
      'address',
      'registry_data',
      'doc_registry',
      'doc_owner_manual',
      'doc_condominium',
      'equipment',
      'records',
    ]);
    expect(p.items.every((i) => i.missing)).toBe(true);
  });

  it('documentos essenciais dependem do tipo de imóvel', () => {
    const house = passportScore({ ...empty, kind: 'house' });
    expect(house.items.filter((i) => i.target === 'documentos').map((i) => i.label)).toEqual([
      'Matrícula ou escritura',
      'Habite-se',
      'Planta ou projeto',
    ]);
  });

  it('documento sem arquivo vale meio ponto; escritura substitui a matrícula', () => {
    const p = passportScore({
      ...empty,
      documents: [
        { type: 'deed', files: 1 },
        { type: 'owner_manual', files: 0 },
      ],
    });
    const byKey = Object.fromEntries(p.items.map((i) => [i.key, i]));
    expect(byKey.doc_registry!.score).toBe(1);
    expect(byKey.doc_registry!.missing).toBeNull();
    expect(byKey.doc_owner_manual!.score).toBe(0.5);
    expect(byKey.doc_owner_manual!.missing).toBe('Falta anexar o arquivo.');
    expect(byKey.doc_condominium!.score).toBe(0);
  });

  it('equipamentos e serviços contam pela fração com arquivo', () => {
    const p = passportScore({ ...empty, equipment: { active: 4, withFiles: 1 }, records: { total: 2, withFiles: 2 } });
    const byKey = Object.fromEntries(p.items.map((i) => [i.key, i]));
    expect(byKey.equipment!.score).toBe(0.25);
    expect(byKey.equipment!.missing).toBe('3 equipamentos sem arquivo.');
    expect(byKey.records!.score).toBe(1);
    expect(byKey.records!.missing).toBeNull();
  });

  it('tudo completo dá 100%', () => {
    const p = passportScore({
      kind: 'house',
      identity: { street: 'Rua A', postalCode: '01000-000', privateAreaM2: 80, registryNumber: '123', registryOffice: '1º RI' },
      documents: [
        { type: 'registry', files: 1 },
        { type: 'occupancy', files: 2 },
        { type: 'floor_plan', files: 1 },
      ],
      equipment: { active: 2, withFiles: 2 },
      records: { total: 5, withFiles: 5 },
    });
    expect(p.percent).toBe(100);
    expect(p.items.every((i) => i.missing === null)).toBe(true);
  });
});

describe('passportScore: itens da Fase 8', () => {
  const full = {
    ...empty,
    today: '2026-12-29' as const,
    rooms: 0,
    insurance: { activeUntil: null, any: false },
    renovations: { technical: 0, withArt: 0 },
    inspections: { lastOn: null },
    dataConfirmedOn: null,
  };
  const byKey = (input: PassportInput) => Object.fromEntries(passportScore(input).items.map((i) => [i.key, i]));

  it('ambientes, seguro, vistoria e dados conferidos entram; reforma técnica só se houver', () => {
    const p = passportScore(full);
    expect(p.items.map((i) => i.key)).toEqual([
      'address',
      'registry_data',
      'data_confirmed',
      'rooms',
      'doc_registry',
      'doc_owner_manual',
      'doc_condominium',
      'equipment',
      'records',
      'insurance',
      'inspection',
    ]);
    expect(p.items.find((i) => i.key === 'insurance')!.group).toBe('care');
    expect(byKey({ ...full, renovations: { technical: 2, withArt: 1 } }).renovations_art).toMatchObject({
      score: 0.5,
      missing: '1 reforma sem o número da ART ou RRT.',
      target: 'reformas',
    });
  });

  it('seguro vencido e vistoria antiga valem meio ponto', () => {
    const k = byKey({
      ...full,
      insurance: { activeUntil: null, any: true },
      inspections: { lastOn: '2024-06-01' },
      dataConfirmedOn: '2025-10-01',
      rooms: 3,
    });
    expect(k.insurance!.score).toBe(0.5);
    expect(k.inspection!.score).toBe(0.5);
    expect(k.inspection!.missing).toBe('A última vistoria tem mais de 2 anos.');
    expect(k.data_confirmed!.score).toBe(0.5);
    expect(k.rooms!.score).toBe(1);
    const fresh = byKey({
      ...full,
      insurance: { activeUntil: '2027-03-01', any: true },
      inspections: { lastOn: '2025-01-10' },
      dataConfirmedOn: '2026-02-01',
    });
    expect([fresh.insurance!.score, fresh.inspection!.score, fresh.data_confirmed!.score]).toEqual([1, 1, 1]);
  });

  it('sem a informação (papel que não vê seguros), o item fica de fora da conta', () => {
    const { insurance: _i, ...rest } = full;
    expect(byKey(rest).insurance).toBeUndefined();
  });
});

describe('upToDatePercent', () => {
  it('sem histórico não diz que está em dia', () => {
    expect(upToDatePercent({ total: 10, overdue: 0, records: 0 })).toBeNull();
    expect(upToDatePercent({ total: 0, overdue: 0, records: 3 })).toBeNull();
  });
  it('com histórico é a fração de tarefas não atrasadas', () => {
    expect(upToDatePercent({ total: 8, overdue: 2, records: 1 })).toBe(75);
  });
});
