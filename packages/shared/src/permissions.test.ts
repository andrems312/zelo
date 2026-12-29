import { describe, expect, it } from 'vitest';
import { can, ownerOnly, PERMISSIONS, rolesWith, type Permission } from './permissions';
import type { MemberRole } from './properties';

/**
 * O papel mínimo de cada permissão na escala leitor < editor < proprietário (null: nenhum
 * dos três). O inquilino fica fora da escala, com a lista própria abaixo.
 */
const MINIMUM: Record<Permission, MemberRole | null> = {
  'property.view': 'viewer',
  'property.edit': 'editor',
  'property.delete': 'owner',
  'property.export': 'owner',
  'plan.view': 'viewer',
  'plan.edit': 'editor',
  'records.view': 'viewer',
  'records.edit': 'editor',
  'records.void': 'owner',
  'equipment.view': 'viewer',
  'equipment.edit': 'editor',
  'documents.view': 'viewer',
  'documents.edit': 'editor',
  'providers.view': 'viewer',
  'providers.edit': 'editor',
  'rooms.view': 'viewer',
  'rooms.edit': 'editor',
  'issues.view': 'viewer',
  'issues.edit': 'editor',
  'issues.report': null,
  'files.view': 'viewer',
  'files.edit': 'editor',
  'finance.view': 'viewer',
  'finance.edit': 'editor',
  'insurance.view': 'viewer',
  'insurance.edit': 'editor',
  'renovations.view': 'viewer',
  'renovations.edit': 'editor',
  'leases.view': 'viewer',
  'leases.edit': 'editor',
  'inspections.view': 'viewer',
  'inspections.edit': 'editor',
  'tenancy.view': null,
  'dossiers.manage': 'owner',
  'members.view': 'viewer',
  'members.manage': 'owner',
  'ownership.view': 'viewer',
  'transfer.manage': 'owner',
  'building.view': 'viewer',
  'building.link': 'owner',
};

const RANK: Record<string, number> = { viewer: 1, editor: 2, owner: 3 };
const ROLES: MemberRole[] = ['viewer', 'editor', 'owner'];

const TENANT: Permission[] = [
  'property.view',
  'rooms.view',
  'equipment.view',
  'files.view',
  'files.edit',
  'issues.report',
  'tenancy.view',
  'building.view',
];

/** O que o profissional NÃO pode, entre o que o editor pode: o dinheiro, os seguros e a locação do dono. */
const PROFESSIONAL_DENIED: Permission[] = [
  'property.edit',
  'providers.edit',
  'finance.view',
  'finance.edit',
  'insurance.view',
  'insurance.edit',
  'leases.view',
  'leases.edit',
  'members.view',
  'ownership.view',
  // O painel do edifício é para quem mora ou é dono da unidade.
  'building.view',
];

describe('permissões', () => {
  it('reproduzem a escala antiga de papéis, permissão por permissão', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(MINIMUM).sort());
    for (const permission of PERMISSIONS) {
      for (const role of ROLES) {
        const min = MINIMUM[permission];
        expect(can(role, permission), `${role} → ${permission}`).toBe(min !== null && RANK[role]! >= RANK[min]!);
      }
    }
  });

  it('dão ao inquilino só o manual, as solicitações e a locação dele', () => {
    for (const permission of PERMISSIONS) {
      expect(can('tenant', permission), `tenant → ${permission}`).toBe(TENANT.includes(permission));
    }
    expect(rolesWith('tenancy.view')).toEqual(['tenant']);
    expect(rolesWith('finance.edit').sort()).toEqual(['editor', 'owner']);
  });

  it('dão ao profissional o trabalho técnico, sem o dinheiro, os seguros e a locação', () => {
    for (const permission of PERMISSIONS) {
      const expected = can('editor', permission) && !PROFESSIONAL_DENIED.includes(permission);
      expect(can('professional', permission), `professional → ${permission}`).toBe(expected);
    }
    expect(can('professional', 'inspections.edit')).toBe(true);
    expect(can('professional', 'records.void')).toBe(false);
    expect(can('professional', 'tenancy.view')).toBe(false);
  });

  it('sabem quais ações são só do proprietário', () => {
    expect(ownerOnly('records.void')).toBe(true);
    expect(ownerOnly('transfer.manage')).toBe(true);
    expect(ownerOnly('records.edit')).toBe(false);
    expect(ownerOnly('finance.view')).toBe(false);
  });
});
