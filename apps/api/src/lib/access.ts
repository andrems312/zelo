import { and, eq, gte, isNotNull, max, sql, type SQL } from 'drizzle-orm';
import { can, ownerOnly, rolesWith, type MemberRole, type Permission } from '@zelo/shared';
import type { Db } from '../db/client';
import { maintenanceTasks, properties, propertyInvites, propertyMembers, type MaintenanceTaskRow } from '../db/schema';
import { errors } from './errors';

type Ref = SQL | SQL.Aliased | { getSQL(): SQL };

/**
 * Ex-proprietário que, ao vender, escolheu continuar vendo o histórico: é leitor desde antes da
 * venda que ele mesmo fez. Vê só os serviços registrados até a venda e as datas de passagem de
 * dono; nada do que o novo proprietário faz (plano, gastos, documentos, avisos...).
 * Quem o novo dono convida depois, ou promove a editor, deixa de ser tratado assim.
 */
export function historyOnlySql(m: { propertyId: Ref; userId: Ref; role: Ref; createdAt: Ref }): SQL {
  return sql`(${m.role} = 'viewer' and exists (
    select 1 from ${propertyInvites} hi
    where hi.property_id = ${m.propertyId} and hi.kind = 'transfer' and hi.invited_by_id = ${m.userId}
      and hi.accepted_at >= ${m.createdAt}))`;
}

/**
 * O papel do vínculo dá a permissão. Para listas que cruzam imóveis (agenda, avisos, lembretes):
 * o que um papel não pode ver numa rota também não aparece nelas.
 */
export function roleCanSql(role: Ref, permission: Permission): SQL {
  const roles = rolesWith(permission);
  if (!roles.length) return sql`false`;
  return sql`${role} in (${sql.join(
    roles.map((r) => sql`${r}`),
    sql`, `,
  )})`;
}

/** A tarefa aparece para o vínculo: quem vê o plano vê todas; o inquilino, só as dele. */
export const taskVisibleSql = (role: Ref, tenantDuty: Ref): SQL =>
  sql`(${roleCanSql(role, 'plan.view')} or (${roleCanSql(role, 'tenancy.view')} and ${tenantDuty}))`;

/** A solicitação aparece para o vínculo: quem vê as solicitações vê todas; o inquilino, as que abriu. */
export const issueVisibleSql = (role: Ref, createdById: Ref, userId: Ref | string): SQL =>
  sql`(${roleCanSql(role, 'issues.view')} or (${roleCanSql(role, 'issues.report')} and ${createdById} = ${userId}))`;

/** O imóvel não está na lixeira. */
export const propertyActiveSql = (propertyId: Ref) =>
  sql<boolean>`not exists (select 1 from ${properties} tp where tp.id = ${propertyId} and tp.deleted_at is not null)`;

/**
 * Vínculo ativo com o imóvel: o imóvel não está na lixeira e a pessoa não é o ex-proprietário que
 * ficou só com o histórico. É o filtro de tudo que lista ou avisa sobre o estado atual (agenda,
 * solicitações, notificações, lembretes).
 */
export const activeMemberSql = (m: Parameters<typeof historyOnlySql>[0]) =>
  sql`(not ${historyOnlySql(m)} and ${propertyActiveSql(m.propertyId)})`;
export const activeMember = () => activeMemberSql(propertyMembers);
/** O mesmo, para SQL cru com a tabela de vínculos sob um apelido (ex.: `m`). */
export const activeMemberAs = (alias: string) =>
  activeMemberSql({
    propertyId: sql.raw(`${alias}.property_id`),
    userId: sql.raw(`${alias}.user_id`),
    role: sql.raw(`${alias}.role`),
    createdAt: sql.raw(`${alias}.created_at`),
  });

/** Para um vínculo de leitor: até quando ele vê o histórico (a venda que ele fez), ou null. */
export async function historyUntil(db: Db, member: { propertyId: string; userId: string; role: MemberRole; createdAt: Date }) {
  if (member.role !== 'viewer') return null;
  const [row] = await db
    .select({ at: max(propertyInvites.acceptedAt) })
    .from(propertyInvites)
    .where(
      and(
        eq(propertyInvites.propertyId, member.propertyId),
        eq(propertyInvites.kind, 'transfer'),
        eq(propertyInvites.invitedById, member.userId),
        isNotNull(propertyInvites.acceptedAt),
        gte(propertyInvites.acceptedAt, member.createdAt),
      ),
    );
  return row?.at ?? null;
}

/**
 * Início da posse atual: a última transferência aceita (null se o imóvel nunca mudou de dono).
 * O que foi criado antes pertence a períodos de proprietários anteriores.
 */
export const currentOwnershipSince = (propertyId: Ref) =>
  sql`(select max(ct.accepted_at) from ${propertyInvites} ct where ct.property_id = ${propertyId} and ct.kind = 'transfer')`;

/** O momento `at` é de um período de proprietário anterior? */
export const fromPreviousOwnerSql = (propertyId: Ref, at: Ref) =>
  sql<boolean>`coalesce(${at} < ${currentOwnershipSince(propertyId)}, false)`;

/** Dossiê anexado à transferência que iniciou a posse atual (o que veio com a entrega), se houver. */
export const handoverDossierSql = (propertyId: Ref) =>
  sql`(select hd.dossier_id from ${propertyInvites} hd
    where hd.property_id = ${propertyId} and hd.kind = 'transfer' and hd.accepted_at is not null
    order by hd.accepted_at desc limit 1)`;

/**
 * Dossiês que o proprietário atual vê: os emitidos na posse dele e o que veio anexado à entrega.
 * Os demais, de proprietários anteriores, não aparecem (os links públicos seguem as próprias regras).
 */
export const dossierVisibleSql = (d: { id: Ref; propertyId: Ref; createdAt: Ref }) =>
  sql<boolean>`(not ${fromPreviousOwnerSql(d.propertyId, d.createdAt)} or ${d.id} = ${handoverDossierSql(d.propertyId)})`;

/** Quando começou a posse atual (última transferência aceita), ou null. */
export async function ownershipSince(db: Db, propertyId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: max(propertyInvites.acceptedAt) })
    .from(propertyInvites)
    .where(and(eq(propertyInvites.propertyId, propertyId), eq(propertyInvites.kind, 'transfer')));
  return row?.at ?? null;
}

/**
 * O nome de uma pessoa ligado a algo feito em `at`: some se foi no período de um proprietário
 * anterior, a não ser para a própria pessoa. Como no histórico de proprietários, só as datas passam.
 */
export const periodName = (name: Ref, propertyId: Ref, at: Ref, personId: Ref, viewerId: string | null) =>
  sql<string | null>`case when ${fromPreviousOwnerSql(propertyId, at)} and ${personId} is distinct from ${viewerId}::uuid then null else ${name} end`;

export interface AccessOptions {
  /** A rota serve também ao ex-proprietário que ficou só com o histórico. */
  history?: boolean;
  /** A rota serve também ao imóvel na lixeira (só restaurar). Sem isso, ele não existe (404). */
  trashed?: boolean;
}

/**
 * Garante que o papel do usuário no imóvel dá a `permission`.
 * Quem não é membro recebe 404 (e não 403), para não revelar que o imóvel existe.
 */
export async function requirePermission(
  db: Db,
  userId: string,
  propertyId: string,
  permission: Permission,
  opts: AccessOptions = {},
) {
  const [found] = await db
    .select({ member: propertyMembers, deletedAt: properties.deletedAt })
    .from(propertyMembers)
    .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
    .where(and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, userId)));
  // Na lixeira, o imóvel some para todos, como se não existisse.
  if (!found || (found.deletedAt && !opts.trashed)) throw errors.notFound('Imóvel não encontrado.');
  const member = found.member;
  if (!can(member.role, permission)) {
    throw errors.forbidden(
      ownerOnly(permission)
        ? 'Só o proprietário pode fazer isso.'
        : 'Você tem acesso só de leitura a este imóvel.',
    );
  }
  const until = await historyUntil(db, member);
  if (until && !opts.history) {
    throw errors.forbidden('Você vendeu este imóvel: continua vendo só o histórico de serviços até a venda.');
  }
  return { ...member, historyUntil: until };
}

/** Busca a tarefa e confere o acesso ao imóvel dela numa única etapa. */
export async function requireTaskPermission(
  db: Db,
  userId: string,
  taskId: string,
  permission: Permission,
): Promise<{ task: MaintenanceTaskRow; role: MemberRole }> {
  const task = await db.query.maintenanceTasks.findFirst({ where: eq(maintenanceTasks.id, taskId) });
  if (!task) throw errors.notFound('Tarefa não encontrada.');
  try {
    const member = await requirePermission(db, userId, task.propertyId, permission);
    return { task, role: member.role };
  } catch (err) {
    // Mesmo comportamento para tarefa inexistente e tarefa de imóvel alheio.
    if ((err as { code?: string }).code === 'NOT_FOUND') throw errors.notFound('Tarefa não encontrada.');
    throw err;
  }
}

/**
 * Confere o acesso a qualquer item que pertença a um imóvel (registro, anexo, equipamento...).
 * Item inexistente e item de imóvel alheio dão a mesma resposta 404.
 */
export async function requireItemPermission<T extends { propertyId: string }>(
  db: Db,
  userId: string,
  item: T | undefined,
  permission: Permission,
  notFoundMessage: string,
  opts: AccessOptions = {},
): Promise<{ item: T; role: MemberRole; historyUntil: Date | null }> {
  if (!item) throw errors.notFound(notFoundMessage);
  try {
    const member = await requirePermission(db, userId, item.propertyId, permission, opts);
    return { item, role: member.role, historyUntil: member.historyUntil };
  } catch (err) {
    if ((err as { code?: string }).code === 'NOT_FOUND') throw errors.notFound(notFoundMessage);
    throw err;
  }
}
