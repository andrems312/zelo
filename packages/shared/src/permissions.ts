import type { MemberRole } from './properties';

/**
 * O que cada papel pode fazer num imóvel, ação por ação. A API confere a permissão da rota e
 * a interface usa a mesma tabela para mostrar ou esconder cada botão.
 *
 * O inquilino e o profissional têm conjuntos próprios. O do inquilino não contém o de outro papel: vê o manual do imóvel
 * (ambientes e equipamentos), as tarefas que são dele, o contrato e as vistorias dele, e abre
 * e acompanha as próprias solicitações. Finanças, documentos e o histórico do dono ficam fora.
 * O profissional trabalha no imóvel todo, mas sem o dinheiro, os seguros e a locação do dono.
 * Por isso não há uma escala "leitor < editor < proprietário": o que não está no conjunto de
 * um papel é negado.
 */
export const PERMISSIONS = [
  'property.view',
  'property.edit',
  /** Mandar para a lixeira e restaurar. */
  'property.delete',
  /** Baixar todos os dados e arquivos do imóvel num ZIP (portabilidade). */
  'property.export',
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
  /** Abrir solicitações e acompanhar as próprias (o inquilino). */
  'issues.report',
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
  'leases.view',
  /** Contratos, aluguel recebido e quem cuida de cada tarefa. */
  'leases.edit',
  'inspections.view',
  'inspections.edit',
  /** O próprio contrato, as tarefas dele e as vistorias dele (o inquilino). */
  'tenancy.view',
  'dossiers.manage',
  'members.view',
  /** Convidar, mudar o papel e remover outras pessoas. */
  'members.manage',
  'ownership.view',
  'transfer.manage',
  /** O painel do edifício ao qual a unidade está ligada (docs/EDIFICIOS.md). */
  'building.view',
  /** Ligar e desligar a unidade de um edifício. */
  'building.link',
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
  'leases.view',
  'inspections.view',
  'members.view',
  'ownership.view',
  'building.view',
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
  'leases.edit',
  'inspections.edit',
];

/** O inquilino: o manual do imóvel, as solicitações dele e a locação dele. */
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

/**
 * O profissional (engenheiro, arquiteto, técnico) que cuida do imóvel a pedido do dono: plano,
 * histórico, equipamentos, documentos, solicitações, reformas e vistorias. Fora: o dinheiro do
 * dono (financeiro, orçamentos e pagamentos), seguros, a locação e quem mais tem acesso.
 */
const PROFESSIONAL: Permission[] = [
  'property.view',
  'plan.view',
  'plan.edit',
  'records.view',
  'records.edit',
  'equipment.view',
  'equipment.edit',
  'documents.view',
  'documents.edit',
  'providers.view',
  'rooms.view',
  'rooms.edit',
  'issues.view',
  'issues.edit',
  'files.view',
  'files.edit',
  'renovations.view',
  'renovations.edit',
  'inspections.view',
  'inspections.edit',
];

const OWN: Permission[] = [
  'property.delete',
  'property.export',
  'records.void',
  'dossiers.manage',
  'members.manage',
  'transfer.manage',
  'building.link',
];

export const ROLE_PERMISSIONS: Record<MemberRole, ReadonlySet<Permission>> = {
  viewer: new Set(VIEW),
  editor: new Set([...VIEW, ...EDIT]),
  owner: new Set([...VIEW, ...EDIT, ...OWN]),
  tenant: new Set(TENANT),
  professional: new Set(PROFESSIONAL),
};

/** Os papéis que têm a permissão (para filtrar em SQL listas que cruzam imóveis). */
export function rolesWith(permission: Permission): MemberRole[] {
  return (Object.keys(ROLE_PERMISSIONS) as MemberRole[]).filter((role) => can(role, permission));
}

export function can(role: MemberRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].has(permission);
}

/** Só o proprietário tem esta permissão (muda a mensagem de recusa). */
export function ownerOnly(permission: Permission): boolean {
  return (Object.keys(ROLE_PERMISSIONS) as MemberRole[]).every((role) => role === 'owner' || !can(role, permission));
}

/** O papel acompanha o imóvel todo (não é o inquilino, que vê só o que é dele). */
export function seesWholeProperty(role: MemberRole): boolean {
  return can(role, 'plan.view');
}
