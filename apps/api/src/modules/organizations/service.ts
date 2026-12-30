import { randomInt } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lte } from 'drizzle-orm';
import {
  addDays,
  CONSTRUCTION_SYSTEMS,
  DOCUMENT_TYPES,
  HEALTH_RULES_VERSION,
  healthScore,
  healthVerdicts,
  MAX_ORG_STAFF_PER_BUILDING,
  orgCan,
  PORTFOLIO_DEADLINE_DAYS,
  PORTFOLIO_TREND_WEEKS,
  staffBuildingRole,
  trimSnapshot,
  weekStart,
  worsenedAreas,
  can,
  type BuildingAdministration,
  type BuildingManagement,
  type HealthArea,
  type HealthLevel,
  type HealthMetrics,
  type IsoDate,
  type ManagementAccess,
  type OrgPermission,
  type OrgRole,
  type Portfolio,
  type PortfolioBuilding,
  type PortfolioDeadline,
  type PortfolioIssue,
  type MemberRole,
  type DocumentType,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  buildingDrafts,
  buildingHealthSnapshots,
  buildingManagements,
  managementAssignments,
  organizationInvites,
  organizationMembers,
  organizations,
  properties,
  propertyMembers,
  users,
  type BuildingManagementRow,
} from '../../db/schema';
import { AppError, errors } from '../../lib/errors';
import { buildingHealth } from '../buildings/service';
import { snapshotBuilding } from '../buildings/history';
import { removeMembers } from '../sharing/routes';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | Tx;

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export function generateOrgCode(): string {
  let code = '';
  for (let i = 0; i < 8; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * Quem não é da administradora não descobre que ela existe (404); quem é, mas sem a
 * permissão, recebe 403 com o motivo.
 */
export async function requireOrgMember(db: Executor, userId: string, organizationId: string, permission: OrgPermission = 'org.view') {
  const [row] = await db
    .select({ role: organizationMembers.role, org: organizations })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
    .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.userId, userId)));
  if (!row) throw errors.notFound('Administradora não encontrada.');
  const role = row.role as OrgRole;
  if (!orgCan(role, permission)) throw errors.forbidden('Só quem administra a administradora pode fazer isso.');
  return { role, org: row.org };
}

/**
 * Mantém as linhas de acesso da equipe num edifício iguais ao vínculo: administradores sempre,
 * os outros só se atribuídos, cada um com o papel que o teto e o papel na administradora dão.
 * Quem já tem acesso direto ao edifício (convidado pelo síndico, ou o próprio síndico) fica
 * com o acesso direto. Nada aqui toca as unidades.
 */
export async function syncManagementAccess(tx: Tx, managementId: string) {
  const m = await tx.query.buildingManagements.findFirst({ where: eq(buildingManagements.id, managementId) });
  if (!m || !m.organizationId) return;
  const current = await tx
    .select({ userId: propertyMembers.userId, role: propertyMembers.role })
    .from(propertyMembers)
    .where(and(eq(propertyMembers.propertyId, m.buildingId), eq(propertyMembers.organizationId, m.organizationId)));

  const desired = new Map<string, ManagementAccess>();
  if (!m.endedAt) {
    const staff = await tx
      .select({ userId: organizationMembers.userId, role: organizationMembers.role, assigned: managementAssignments.userId })
      .from(organizationMembers)
      .leftJoin(
        managementAssignments,
        and(eq(managementAssignments.managementId, m.id), eq(managementAssignments.userId, organizationMembers.userId)),
      )
      .where(eq(organizationMembers.organizationId, m.organizationId))
      .orderBy(asc(organizationMembers.createdAt));
    const direct = new Set(
      (
        await tx
          .select({ userId: propertyMembers.userId })
          .from(propertyMembers)
          .where(and(eq(propertyMembers.propertyId, m.buildingId), isNull(propertyMembers.organizationId)))
      ).map((r) => r.userId),
    );
    // Administradores primeiro: se passar do limite, quem fica de fora é quem foi atribuído por último.
    const ordered = [...staff.filter((s) => s.role === 'admin'), ...staff.filter((s) => s.role !== 'admin' && s.assigned)];
    for (const s of ordered) {
      if (direct.has(s.userId) || desired.size >= MAX_ORG_STAFF_PER_BUILDING) continue;
      desired.set(s.userId, staffBuildingRole(s.role as OrgRole, m.access as ManagementAccess));
    }
  }

  const gone = current.filter((c) => !desired.has(c.userId) && c.role !== 'owner').map((c) => c.userId);
  await removeMembers(tx, m.buildingId, gone);
  for (const c of current) {
    const want = desired.get(c.userId);
    if (want && want !== c.role && c.role !== 'owner') {
      await tx
        .update(propertyMembers)
        .set({ role: want })
        .where(and(eq(propertyMembers.propertyId, m.buildingId), eq(propertyMembers.userId, c.userId)));
    }
  }
  const have = new Set(current.map((c) => c.userId));
  const missing = [...desired].filter(([userId]) => !have.has(userId));
  if (missing.length) {
    await tx
      .insert(propertyMembers)
      .values(missing.map(([userId, role]) => ({ propertyId: m.buildingId, userId, role, organizationId: m.organizationId })))
      .onConflictDoNothing();
  }
}

/** Depois de mudar a equipe: todos os vínculos ativos da administradora. */
export async function syncOrganization(tx: Tx, organizationId: string) {
  const active = await tx
    .select({ id: buildingManagements.id })
    .from(buildingManagements)
    .where(and(eq(buildingManagements.organizationId, organizationId), isNull(buildingManagements.endedAt)));
  for (const m of active) await syncManagementAccess(tx, m.id);
}

/** Encerra um vínculo: a equipe perde o acesso, e o edifício fica com tudo o que foi feito. */
export async function endManagement(tx: Tx, managementId: string, endedById: string, reason: 'revoked' | 'replaced' | 'left') {
  const [ended] = await tx
    .update(buildingManagements)
    .set({ endedAt: new Date(), endedById, endReason: reason })
    .where(and(eq(buildingManagements.id, managementId), isNull(buildingManagements.endedAt)))
    .returning();
  if (!ended) return null;
  await tx.delete(managementAssignments).where(eq(managementAssignments.managementId, managementId));
  await syncManagementAccess(tx, managementId);
  return ended;
}

export async function activeManagement(db: Executor, buildingId: string) {
  return db.query.buildingManagements.findFirst({
    where: and(eq(buildingManagements.buildingId, buildingId), isNull(buildingManagements.endedAt)),
  });
}

/** Os vínculos com a equipe atual (nome e papel), do mais recente para o mais antigo. */
export async function loadManagements(db: Executor, rows: BuildingManagementRow[]): Promise<BuildingManagement[]> {
  if (!rows.length) return [];
  const buildingIds = [...new Set(rows.map((r) => r.buildingId))];
  const userIds = [...new Set(rows.flatMap((r) => [r.grantedById, r.endedById]).filter((x): x is string => Boolean(x)))];
  const draftIds = rows.map((r) => r.draftId).filter((x): x is string => Boolean(x));
  const drafts = draftIds.length
    ? await db
        .select({ id: buildingDrafts.id, createdAt: buildingDrafts.createdAt, endedAt: buildingDrafts.endedAt, linkedExisting: buildingDrafts.linkedExisting })
        .from(buildingDrafts)
        .where(inArray(buildingDrafts.id, draftIds))
    : [];
  const draftById = new Map(drafts.map((d) => [d.id, d]));
  const [buildings, names, team] = await Promise.all([
    db
      .select({ id: properties.id, name: properties.name, city: properties.city, state: properties.state })
      .from(properties)
      .where(inArray(properties.id, buildingIds)),
    userIds.length ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : Promise.resolve([]),
    db
      .select({
        buildingId: propertyMembers.propertyId,
        organizationId: propertyMembers.organizationId,
        userId: users.id,
        name: users.name,
        buildingRole: propertyMembers.role,
        orgRole: organizationMembers.role,
      })
      .from(propertyMembers)
      .innerJoin(users, eq(users.id, propertyMembers.userId))
      .innerJoin(
        organizationMembers,
        and(eq(organizationMembers.userId, propertyMembers.userId), eq(organizationMembers.organizationId, propertyMembers.organizationId)),
      )
      .where(inArray(propertyMembers.propertyId, buildingIds))
      .orderBy(asc(users.name)),
  ]);
  const buildingById = new Map(buildings.map((b) => [b.id, b]));
  const nameById = new Map(names.map((n) => [n.id, n.name]));
  return rows.map((r) => ({
    id: r.id,
    building: buildingById.get(r.buildingId) ?? { id: r.buildingId, name: '—', city: null, state: null },
    organization: { id: r.organizationId, name: r.organizationName },
    access: r.access as ManagementAccess,
    startedAt: r.startedAt.toISOString(),
    grantedByName: r.grantedById ? (nameById.get(r.grantedById) ?? null) : null,
    endedAt: r.endedAt?.toISOString() ?? null,
    endedByName: r.endedById ? (nameById.get(r.endedById) ?? null) : null,
    endReason: (r.endReason as BuildingManagement['endReason']) ?? null,
    fromDraft: (() => {
      const d = r.draftId ? draftById.get(r.draftId) : undefined;
      return d ? { createdAt: d.createdAt.toISOString(), acceptedAt: d.endedAt?.toISOString() ?? null, linkedExisting: d.linkedExisting } : null;
    })(),
    team: r.endedAt
      ? []
      : team
          .filter((t) => t.buildingId === r.buildingId && t.organizationId === r.organizationId)
          .map((t) => ({ userId: t.userId, name: t.name, role: t.orgRole as OrgRole, buildingRole: t.buildingRole as ManagementAccess })),
  }));
}

export async function buildingAdministration(db: Executor, buildingId: string): Promise<BuildingAdministration> {
  const rows = await db
    .select()
    .from(buildingManagements)
    .where(eq(buildingManagements.buildingId, buildingId))
    .orderBy(desc(buildingManagements.startedAt));
  const all = await loadManagements(db, rows);
  return { current: all.find((m) => !m.endedAt) ?? null, history: all.filter((m) => m.endedAt) };
}

// ---------------------------------------------------------------------------
// Carteira
// ---------------------------------------------------------------------------

type Levels = Partial<Record<HealthArea, HealthLevel>>;

/**
 * A carteira de quem consulta: o administrador vê todos os edifícios da administradora; os
 * outros, os atribuídos a eles. Tudo vem do próprio edifício (saúde, plano, solicitações,
 * documentos e garantias), calculado com o papel que a pessoa tem lá: nada das unidades.
 */
export async function portfolio(db: Db, organizationId: string, userId: string, orgRole: OrgRole, today: IsoDate): Promise<Portfolio> {
  const org = await db.query.organizations.findFirst({ where: eq(organizations.id, organizationId) });
  const managements = await db
    .select({ m: buildingManagements, p: properties, myRole: propertyMembers.role })
    .from(buildingManagements)
    .innerJoin(properties, and(eq(properties.id, buildingManagements.buildingId), isNull(properties.deletedAt)))
    .leftJoin(propertyMembers, and(eq(propertyMembers.propertyId, buildingManagements.buildingId), eq(propertyMembers.userId, userId)))
    .where(and(eq(buildingManagements.organizationId, organizationId), isNull(buildingManagements.endedAt)))
    .orderBy(asc(properties.name));
  const assigned = new Set(
    (
      await db
        .select({ managementId: managementAssignments.managementId })
        .from(managementAssignments)
        .where(eq(managementAssignments.userId, userId))
    ).map((r) => r.managementId),
  );
  // Sem acesso ao edifício, ele não entra; quem não administra vê só os atribuídos a ele.
  const visible = managements.filter((r) => r.myRole && (orgRole === 'admin' || assigned.has(r.m.id)));
  const teams = await db
    .select({ buildingId: propertyMembers.propertyId, name: users.name })
    .from(propertyMembers)
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        eq(propertyMembers.organizationId, organizationId),
        visible.length ? inArray(propertyMembers.propertyId, visible.map((v) => v.p.id)) : undefined,
      ),
    )
    .orderBy(asc(users.name));

  const buildings: PortfolioBuilding[] = [];
  const issues: PortfolioIssue[] = [];
  const deadlines: PortfolioDeadline[] = [];
  const until = addDays(today, PORTFOLIO_DEADLINE_DAYS);
  const compareUntil = addDays(weekStart(today), -7 * PORTFOLIO_TREND_WEEKS);

  for (const { m, p, myRole } of visible) {
    const role = myRole as MemberRole;
    const h = await buildingHealth(db, p.id, role, today);
    const verdicts = healthVerdicts(h);
    const levels = Object.fromEntries(Object.entries(verdicts).map(([k, v]) => [k, v!.level])) as Levels;

    // A comparação usa só retratos guardados (nunca editados) com a regra de hoje.
    await snapshotBuilding(db, p.id);
    const snaps = await db
      .select()
      .from(buildingHealthSnapshots)
      .where(and(eq(buildingHealthSnapshots.propertyId, p.id), lte(buildingHealthSnapshots.periodStart, weekStart(today))))
      .orderBy(desc(buildingHealthSnapshots.periodStart))
      .limit(PORTFOLIO_TREND_WEEKS + 4);
    const older = snaps.filter((s) => s.periodStart < weekStart(today) && s.rulesVersion === HEALTH_RULES_VERSION);
    const baseRow = older.find((s) => s.periodStart <= compareUntil) ?? older.at(-1) ?? null;
    const show = { issues: can(role, 'issues.view'), documents: can(role, 'documents.view'), inspections: can(role, 'inspections.view') };
    const base = baseRow
      ? trimSnapshot(
          {
            periodStart: baseRow.periodStart,
            takenAt: baseRow.takenAt.toISOString(),
            rulesVersion: baseRow.rulesVersion,
            levels: baseRow.levels as Levels,
            metrics: baseRow.metrics as unknown as HealthMetrics,
          },
          show,
        )
      : null;
    const worsened = base ? worsenedAreas(base.levels, levels) : [];
    const score = healthScore(levels);
    const trend = !base ? 'new' : worsened.length ? 'worse' : score < healthScore(base.levels) ? 'better' : 'same';

    const own: PortfolioDeadline[] = [];
    if (h.documents) {
      for (const d of [...h.documents.expired, ...h.documents.expiring]) {
        if (d.expiresOn > until) continue;
        own.push({
          buildingId: p.id,
          buildingName: p.name,
          kind: 'document',
          label: DOCUMENT_TYPES[d.type as DocumentType] ?? 'Documento',
          title: d.title,
          date: d.expiresOn,
          expired: d.expiresOn < today,
        });
      }
    }
    if (h.warranties) {
      for (const w of h.warranties.ending) {
        if (w.endsOn > until) continue;
        own.push({
          buildingId: p.id,
          buildingName: p.name,
          kind: 'warranty',
          label: CONSTRUCTION_SYSTEMS[w.system] ?? 'Garantia',
          title: w.title,
          date: w.endsOn,
          expired: w.endsOn < today,
        });
      }
    }
    own.sort((a, b) => a.date.localeCompare(b.date));
    deadlines.push(...own);

    if (h.issues) {
      const old = addDays(today, -30);
      for (const i of h.issues.openList) {
        const reason = i.priority === 'high' ? 'urgent' : i.requestedOn < old ? 'old' : null;
        if (reason) issues.push({ ...i, buildingId: p.id, buildingName: p.name, reason });
      }
    }

    buildings.push({
      managementId: m.id,
      buildingId: p.id,
      name: p.name,
      city: p.city,
      state: p.state,
      access: m.access as ManagementAccess,
      mine: assigned.has(m.id),
      team: teams.filter((t) => t.buildingId === p.id).map((t) => t.name),
      units: h.units,
      levels,
      score,
      trend,
      worsened,
      comparedTo: base?.periodStart ?? null,
      issues: h.issues ? { open: h.issues.open, urgent: h.issues.highPriority, oldestOpenOn: h.issues.oldestOpenOn } : null,
      planOverdue: h.plan.overdue,
      nextDeadline: own[0] ?? null,
    });
  }

  // Os que pedem mais atenção primeiro; entre iguais, os que pioraram.
  buildings.sort((a, b) => b.score - a.score || Number(b.trend === 'worse') - Number(a.trend === 'worse') || a.name.localeCompare(b.name));
  issues.sort((a, b) => Number(b.reason === 'urgent') - Number(a.reason === 'urgent') || a.requestedOn.localeCompare(b.requestedOn));
  deadlines.sort((a, b) => a.date.localeCompare(b.date));

  const pendingDrafts = await db.$count(buildingDrafts, and(eq(buildingDrafts.organizationId, organizationId), eq(buildingDrafts.status, 'pending')));
  const any = (b: PortfolioBuilding, l: HealthLevel) => Object.values(b.levels).includes(l);
  return {
    organization: { id: organizationId, name: org?.name ?? '', myRole: orgRole },
    today,
    scope: orgRole === 'admin' ? 'all' : 'assigned',
    totals: {
      buildings: buildings.length,
      urgent: buildings.filter((b) => any(b, 'urgent')).length,
      attention: buildings.filter((b) => !any(b, 'urgent') && any(b, 'attention')).length,
      worsened: buildings.filter((b) => b.trend === 'worse').length,
      openIssues: buildings.reduce((s, b) => s + (b.issues?.open ?? 0), 0),
      urgentIssues: buildings.reduce((s, b) => s + (b.issues?.urgent ?? 0), 0),
      expired: deadlines.filter((d) => d.expired).length,
      expiringSoon: deadlines.filter((d) => !d.expired).length,
      planOverdue: buildings.reduce((s, b) => s + b.planOverdue, 0),
      unitsTotal: buildings.reduce((s, b) => s + b.units.total, 0),
      unitsLinked: buildings.reduce((s, b) => s + b.units.linked, 0),
      pendingDrafts,
    },
    buildings,
    issues: issues.slice(0, 50),
    deadlines: deadlines.slice(0, 100),
  };
}

/**
 * Exclusão de conta: o último administrador de uma administradora com equipe precisa passar a
 * administração antes. Quem está sozinho leva a administradora junto; os vínculos ficam no
 * histórico dos edifícios, encerrados, com o nome da administradora.
 */
export async function leaveOrganizationsForDeletion(tx: Tx, userId: string, email: string) {
  const mine = await tx
    .select({ id: organizationMembers.organizationId, role: organizationMembers.role, name: organizations.name })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizations.id, organizationMembers.organizationId))
    .where(eq(organizationMembers.userId, userId))
    .for('update', { of: organizations });
  for (const o of mine) {
    const others = await tx
      .select({ userId: organizationMembers.userId, role: organizationMembers.role })
      .from(organizationMembers)
      .where(eq(organizationMembers.organizationId, o.id));
    const rest = others.filter((x) => x.userId !== userId);
    if (o.role === 'admin' && rest.length && !rest.some((x) => x.role === 'admin')) {
      throw new AppError('CONFLICT', `Antes de excluir a conta, torne outra pessoa administradora de “${o.name}”.`);
    }
    if (!rest.length) {
      const active = await tx
        .select({ id: buildingManagements.id })
        .from(buildingManagements)
        .where(and(eq(buildingManagements.organizationId, o.id), isNull(buildingManagements.endedAt)));
      for (const m of active) await endManagement(tx, m.id, userId, 'left');
      await tx.delete(organizations).where(eq(organizations.id, o.id));
    } else {
      await tx.delete(organizationMembers).where(and(eq(organizationMembers.organizationId, o.id), eq(organizationMembers.userId, userId)));
      await syncOrganization(tx, o.id);
    }
  }
  await tx.delete(organizationInvites).where(and(eq(organizationInvites.email, email), isNull(organizationInvites.acceptedAt)));
}
