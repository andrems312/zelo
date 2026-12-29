import type { MemberRole } from './properties';

/**
 * O que cada papel pode fazer num imóvel, ação por ação. A API confere a permissão da rota e
 * a interface usa a mesma tabela para mostrar ou esconder cada botão.
 *
 * Papéis novos (inquilino, profissional) entram aqui com o próprio conjunto, que não precisa
 * conter o de outro papel: por isso não há uma escala "leitor < editor < proprietário".
 */
export const PERMISSIONS = [
  'property.view',
  'property.edit',
  /** Mandar para a lixeira e restaurar. */
  'property.delete',
  'plan.view',
  'plan.edit',
  'records.view',
  'records.edit',
  /** Anular um serviço selado. */
  'records.void',
  'equipment.view',
  'equipment.edit',
  'documents.view',
  'documents.edit',
  'providers.view',
  'providers.edit',
  'rooms.view',
  'rooms.edit',
  'issues.view',
  'issues.edit',
  'files.view',
  'files.edit',
  'finance.view',
  /** Lançar despesas, contas recorrentes e o orçamento. */
  'finance.edit',
  'insurance.view',
  /** Apólices e sinistros. */
  'insurance.edit',
  'renovations.view',
  /** Reformas e os pagamentos delas. */
  'renovations.edit',
  'dossiers.manage',
  'members.view',
  /** Convidar, mudar o papel e remover outras pessoas. */
  'members.manage',
  'ownership.view',
  'transfer.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const VIEW: Permission[] = [
  'property.view',
  'plan.view',
  'records.view',
  'equipment.view',
  'documents.view',
  'providers.view',
  'rooms.view',
  'issues.view',
  'files.view',
  'finance.view',
  'insurance.view',
  'renovations.view',
  'members.view',
  'ownership.view',
];

const EDIT: Permission[] = [
  'property.edit',
  'plan.edit',
  'records.edit',
  'equipment.edit',
  'documents.edit',
  'providers.edit',
  'rooms.edit',
  'issues.edit',
  'files.edit',
  'finance.edit',
  'insurance.edit',
  'renovations.edit',
];

const OWN: Permission[] = ['property.delete', 'records.void', 'dossiers.manage', 'members.manage', 'transfer.manage'];

export const ROLE_PERMISSIONS: Record<MemberRole, ReadonlySet<Permission>> = {
  viewer: new Set(VIEW),
  editor: new Set([...VIEW, ...EDIT]),
  owner: new Set([...VIEW, ...EDIT, ...OWN]),
};

export function can(role: MemberRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

/** Só o proprietário tem esta permissão (muda a mensagem de recusa). */
export function ownerOnly(permission: Permission): boolean {
  return (Object.keys(ROLE_PERMISSIONS) as MemberRole[]).every((role) => role === 'owner' || !can(role, permission));
}
