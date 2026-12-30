import { and, desc, eq, gte, isNull } from 'drizzle-orm';
import {
  addDays,
  can,
  DEFAULT_TIMEZONE,
  HEALTH_HISTORY_WEEKS,
  HEALTH_RULES_VERSION,
  healthSnapshotOf,
  todayIn,
  trimSnapshot,
  weekStart,
  type HealthMetrics,
  type HealthSnapshot,
  type IsoDate,
  type MemberRole,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { buildingHealthSnapshots, properties } from '../../db/schema';
import { buildingHealth } from './service';

/**
 * Histórico da saúde do edifício.
 *
 * - Um retrato por semana (a segunda-feira é a chave). O primeiro retrato da semana fica:
 *   a linha nunca é atualizada, e a chave única impede um segundo.
 * - O retrato é sempre calculado com a visão completa (a do síndico) e no fuso padrão, para
 *   não depender de quem abriu a aba. Na leitura, cada papel vê só as áreas que já veria.
 * - Guarda a versão das regras: quando healthVerdicts mudar, o passado continua como foi.
 */
export async function snapshotBuilding(db: Db, buildingId: string, now: Date = new Date()) {
  const today = todayIn(DEFAULT_TIMEZONE, now);
  const periodStart = weekStart(today);
  const exists = await db.query.buildingHealthSnapshots.findFirst({
    where: and(eq(buildingHealthSnapshots.propertyId, buildingId), eq(buildingHealthSnapshots.periodStart, periodStart)),
    columns: { id: true },
  });
  if (exists) return false;
  const { levels, metrics } = healthSnapshotOf(await buildingHealth(db, buildingId, 'owner', today));
  const inserted = await db
    .insert(buildingHealthSnapshots)
    .values({ propertyId: buildingId, periodStart, rulesVersion: HEALTH_RULES_VERSION, levels, metrics: { ...metrics } })
    .onConflictDoNothing()
    .returning({ id: buildingHealthSnapshots.id });
  return inserted.length > 0;
}

/** Job diário: retrata os edifícios que ainda não têm o retrato da semana. */
export async function snapshotAllBuildings(db: Db, now: Date = new Date()) {
  const buildings = await db
    .select({ id: properties.id })
    .from(properties)
    .where(and(eq(properties.kind, 'building'), isNull(properties.deletedAt)));
  let taken = 0;
  for (const b of buildings) if (await snapshotBuilding(db, b.id, now)) taken++;
  return { buildings: buildings.length, taken };
}

export async function healthHistory(db: Db, buildingId: string, role: MemberRole, today: IsoDate): Promise<HealthSnapshot[]> {
  const since = addDays(weekStart(today), -7 * (HEALTH_HISTORY_WEEKS - 1));
  const rows = await db
    .select()
    .from(buildingHealthSnapshots)
    .where(and(eq(buildingHealthSnapshots.propertyId, buildingId), gte(buildingHealthSnapshots.periodStart, since)))
    .orderBy(desc(buildingHealthSnapshots.periodStart));
  const show = { issues: can(role, 'issues.view'), documents: can(role, 'documents.view'), inspections: can(role, 'inspections.view') };
  return rows.map((r) =>
    trimSnapshot(
      {
        periodStart: r.periodStart,
        takenAt: r.takenAt.toISOString(),
        rulesVersion: r.rulesVersion,
        levels: r.levels as HealthSnapshot['levels'],
        metrics: r.metrics as unknown as HealthMetrics,
      },
      show,
    ),
  );
}
