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

  it('comprovante de serviço já selado não é prometido como "completar"', () => {
    const sealed = passportScore({ ...empty, records: { total: 5, withFiles: 0, sealedWithoutFiles: 5 } });
    const onlySealed = sealed.items.find((i) => i.key === 'records')!;
    expect(onlySealed).toMatchObject({ score: 0, actionable: false });
    expect(onlySealed.missing).toBe('5 serviços já selados sem comprovante. Nos próximos, anexe a nota ou o recibo ao registrar.');

    const mixed = passportScore({ ...empty, records: { total: 4, withFiles: 1, sealedWithoutFiles: 2 } }).items.find(
      (i) => i.key === 'records',
    )!;
    expect(mixed).toMatchObject({ actionable: true, missing: '3 serviços sem comprovante; 1 ainda aceita o arquivo.' });
    // Sem nenhum serviço, a ação é registrar o primeiro.
    expect(passportScore(empty).items.every((i) => i.actionable)).toBe(true);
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

describe('upToDatePercent', () => {
  it('sem histórico não diz que está em dia', () => {
    expect(upToDatePercent({ total: 10, overdue: 0, records: 0 })).toBeNull();
    expect(upToDatePercent({ total: 0, overdue: 0, records: 3 })).toBeNull();
  });
  it('com histórico é a fração de tarefas não atrasadas', () => {
    expect(upToDatePercent({ total: 8, overdue: 2, records: 1 })).toBe(75);
  });
});
