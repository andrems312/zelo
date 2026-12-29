import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import {
  constructionWarrantyStatus,
  diffDays,
  taskStatus,

  type ConstructionSystem,
  type ConstructionWarranty,
  type IsoDate,
  type WarrantyMaintenance,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  constructionWarranties,
  constructionWarrantyTasks,
  maintenanceTasks,
  propertyDocuments,
  serviceRecords,
} from '../../db/schema';

type Executor = Pick<Db, 'select'>;

/**
 * Garantias do imóvel com a prova de manutenção: para cada manutenção exigida, a situação no
 * plano e os serviços do histórico (não anulados) registrados para ela dentro do prazo.
 */
export async function listWarranties(db: Executor, propertyId: string, today: IsoDate, ids?: string[]) {
  const rows = await db
    .select({ w: constructionWarranties, documentTitle: propertyDocuments.title })
    .from(constructionWarranties)
    .leftJoin(propertyDocuments, eq(propertyDocuments.id, constructionWarranties.documentId))
    .where(
      and(eq(constructionWarranties.propertyId, propertyId), ids ? inArray(constructionWarranties.id, ids) : undefined),
    )
    .orderBy(asc(constructionWarranties.endsOn), asc(constructionWarranties.title));
  if (!rows.length) return [];

  const links = await db
    .select({
      warrantyId: constructionWarrantyTasks.warrantyId,
      taskId: maintenanceTasks.id,
      title: maintenanceTasks.title,
      active: maintenanceTasks.active,
      nextDueDate: maintenanceTasks.nextDueDate,
    })
    .from(constructionWarrantyTasks)
    .innerJoin(maintenanceTasks, eq(maintenanceTasks.id, constructionWarrantyTasks.taskId))
    .where(
      inArray(
        constructionWarrantyTasks.warrantyId,
        rows.map((r) => r.w.id),
      ),
    )
    .orderBy(asc(maintenanceTasks.title));

  const taskIds = [...new Set(links.map((l) => l.taskId))];
  const done = taskIds.length
    ? await db
        .select({ taskId: serviceRecords.taskId, performedOn: serviceRecords.performedOn })
        .from(serviceRecords)
        .where(and(inArray(serviceRecords.taskId, taskIds), isNull(serviceRecords.voidedAt)))
    : [];

  return rows.map(({ w, documentTitle }): ConstructionWarranty => {
    const status = constructionWarrantyStatus(w.startsOn, w.endsOn, today);
    const maintenance: WarrantyMaintenance[] = links
      .filter((l) => l.warrantyId === w.id)
      .map((l) => {
        const inside = done
          .filter((d) => d.taskId === l.taskId && d.performedOn >= w.startsOn && d.performedOn <= w.endsOn)
          .map((d) => d.performedOn)
          .sort();
        return {
          taskId: l.taskId,
          title: l.title,
          active: l.active,
          status: taskStatus(l.nextDueDate, today),
          nextDueDate: l.nextDueDate,
          doneCount: inside.length,
          lastDoneOn: inside.at(-1) ?? null,
        };
      });
    return {
      id: w.id,
      propertyId: w.propertyId,
      system: w.system as ConstructionSystem,
      title: w.title,
      startsOn: w.startsOn,
      months: w.months,
      endsOn: w.endsOn,
      status,
      daysLeft: diffDays(today, w.endsOn),
      source: w.source,
      documentId: w.documentId,
      documentTitle,
      conditions: w.conditions,
      maintenance,
      maintenanceOverdue:
        (status === 'active' || status === 'ending') && maintenance.some((m) => m.active && m.status === 'overdue'),
      createdAt: w.createdAt.toISOString(),
      updatedAt: w.updatedAt.toISOString(),
    };
  });
}

