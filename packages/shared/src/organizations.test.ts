import { describe, expect, it } from 'vitest';
import { connectOrganizationInput, createOrganizationInput, healthScore, monthRange, orgCan, staffBuildingRole, worsenedAreas } from './organizations';

describe('administradoras', () => {
  it('o assistente só consulta; o teto do síndico vale para todos', () => {
    expect(staffBuildingRole('admin', 'editor')).toBe('editor');
    expect(staffBuildingRole('manager', 'editor')).toBe('editor');
    expect(staffBuildingRole('assistant', 'editor')).toBe('viewer');
    expect(staffBuildingRole('manager', 'viewer')).toBe('viewer');
    expect(staffBuildingRole('admin', 'viewer')).toBe('viewer');
  });

  it('só quem administra mexe na equipe, nos edifícios e no código', () => {
    expect(orgCan('admin', 'org.team')).toBe(true);
    expect(orgCan('manager', 'org.team')).toBe(false);
    expect(orgCan('assistant', 'org.code')).toBe(false);
    expect(orgCan('assistant', 'org.view')).toBe(true);
  });

  it('piorar é subir de nível numa área que já tinha retrato; "sem dados" conta como em dia', () => {
    expect(worsenedAreas({ plan: 'ok', issues: 'attention' }, { plan: 'attention', issues: 'urgent', documents: 'urgent' })).toEqual(['plan', 'issues']);
    expect(worsenedAreas({ plan: 'empty' }, { plan: 'ok' })).toEqual([]);
    expect(worsenedAreas({ plan: 'urgent' }, { plan: 'ok' })).toEqual([]);
    expect(healthScore({ plan: 'urgent', issues: 'attention', documents: 'ok', warranties: 'empty' })).toBe(3);
  });

  it('o mês vai do dia 1 ao último dia', () => {
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('o código aceita minúsculas e hífen; o CNPJ guarda só os números', () => {
    expect(connectOrganizationInput.parse({ code: 'abcd-2345' })).toEqual({ code: 'ABCD2345', access: 'editor' });
    expect(createOrganizationInput.parse({ name: 'Adm', taxId: '12.345.678/0001-90' }).taxId).toBe('12345678000190');
    expect(createOrganizationInput.parse({ name: 'Adm', taxId: '' }).taxId).toBeNull();
    expect(createOrganizationInput.safeParse({ name: 'Adm', taxId: '123' }).success).toBe(false);
  });
});

describe('pré-cadastro: duplicidade e unidades', () => {
  it('reconhece o mesmo prédio pelo nome (sem "Edifício/Condomínio") ou pelo endereço', async () => {
    const { buildingsMatch, draftUnitsCount, draftUnitsSchema } = await import('./organizations');
    expect(buildingsMatch({ name: 'Edifício Aroeira', city: 'São Paulo' }, { name: 'Condomínio  aroeira', city: 'sao paulo' })).toBe(true);
    expect(buildingsMatch({ name: 'Aroeira', city: 'Santos' }, { name: 'Aroeira', city: 'São Paulo' })).toBe(false);
    expect(
      buildingsMatch(
        { name: 'Ed. Flores', street: 'Rua das Flores', streetNumber: '100', city: 'Santos' },
        { name: 'Residencial Primavera', street: 'R. das flores', streetNumber: '100', city: 'Santos' },
      ),
    ).toBe(false);
    expect(
      buildingsMatch(
        { name: 'A', street: 'Rua das Flores', streetNumber: '100', city: 'Santos' },
        { name: 'B', street: 'rua das flores', streetNumber: '100', city: 'SANTOS' },
      ),
    ).toBe(true);
    // Sem rua e número, o endereço não serve de critério.
    expect(buildingsMatch({ name: 'A', city: 'Santos' }, { name: 'B', city: 'Santos' })).toBe(false);
    expect(draftUnitsCount({ fromFloor: 1, toFloor: 8, perFloor: 4 })).toBe(32);
    expect(draftUnitsCount(null)).toBe(0);
    expect(draftUnitsSchema.safeParse({ fromFloor: 5, toFloor: 2, perFloor: 4 }).success).toBe(false);
    expect(draftUnitsSchema.safeParse({ fromFloor: 1, toFloor: 200, perFloor: 40 }).success).toBe(false);
  });
});
