import { describe, expect, it } from 'vitest';
import { can, ownerOnly, PERMISSIONS, type Permission } from './permissions';
import type { MemberRole } from './properties';

/** O papel mínimo de cada permissão: é o que valia quando os papéis eram uma escala. */
const MINIMUM: Record<Permission, MemberRole> = {
  'property.view': 'viewer',
  'property.edit': 'editor',
  'property.delete': 'owner',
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
  'files.view': 'viewer',
  'files.edit': 'editor',
  'finance.view': 'viewer',
  'finance.edit': 'editor',
  'insurance.view': 'viewer',
  'insurance.edit': 'editor',
  'renovations.view': 'viewer',
  'renovations.edit': 'editor',
  'dossiers.manage': 'owner',
  'members.view': 'viewer',
  'members.manage': 'owner',
  'ownership.view': 'viewer',
  'transfer.manage': 'owner',
};

const RANK: Record<MemberRole, number> = { viewer: 1, editor: 2, owner: 3 };
const ROLES = Object.keys(RANK) as MemberRole[];

describe('permissões', () => {
  it('reproduzem a escala antiga de papéis, permissão por permissão', () => {
    expect([...PERMISSIONS].sort()).toEqual(Object.keys(MINIMUM).sort());
    for (const permission of PERMISSIONS) {
      for (const role of ROLES) {
        expect(can(role, permission), `${role} → ${permission}`).toBe(RANK[role] >= RANK[MINIMUM[permission]]);
      }
    }
  });

  it('sabem quais ações são só do proprietário', () => {
    expect(ownerOnly('records.void')).toBe(true);
    expect(ownerOnly('transfer.manage')).toBe(true);
    expect(ownerOnly('records.edit')).toBe(false);
    expect(ownerOnly('finance.view')).toBe(false);
  });
});
