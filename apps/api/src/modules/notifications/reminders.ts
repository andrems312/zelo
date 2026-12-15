import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { addDays, todayIn, WARRANTY_REMIND_DAYS, type IsoDate } from '@zelo/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/client';
import {
  equipment,
  maintenanceTasks,
  notifications,
  properties,
  propertyMembers,
  serviceRecords,
  users,
} from '../../db/schema';
import { remindersDigestMessage, type DigestItem } from '../../lib/email-templates';
import type { Mailer } from '../../lib/mailer';

/** Antecedência do primeiro aviso. */
export const REMIND_DAYS_BEFORE = 7;

/**
 * Job diário de lembretes.
 *
 * Para cada membro de cada imóvel, cria avisos de tarefas que vencem nos próximos
 * 7 dias ("due_soon") ou que já venceram ("overdue"). A chave única da tabela impede
 * avisos repetidos, então rodar o job duas vezes no mesmo dia não duplica nada.
 * Também avisa 30 dias antes do fim das garantias de equipamentos e de serviços.
 * Cada pessoa recebe no máximo um e-mail por execução, com todos os avisos novos.
 *
 * `now` permite testar o job como se fosse outro dia.
 */
export async function runReminderScan(deps: { db: Db; mailer: Mailer; config: Config }, now: Date = new Date()) {
  const { db } = deps;

  // Candidatos: tarefas ativas que vencem até daqui a 7 dias (pelo fuso mais adiantado possível, +1 dia de folga).
  const horizon = addDays(todayIn('UTC', now), REMIND_DAYS_BEFORE + 1);
  const candidates = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      taskId: maintenanceTasks.id,
      dueDate: maintenanceTasks.nextDueDate,
    })
    .from(maintenanceTasks)
    .innerJoin(propertyMembers, eq(propertyMembers.propertyId, maintenanceTasks.propertyId))
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(and(eq(maintenanceTasks.active, true), lte(maintenanceTasks.nextDueDate, horizon)));

  const todayByTz = new Map<string, IsoDate>();
  const rows: NewNotification[] = candidates.flatMap((c): NewNotification[] => {
    let today = todayByTz.get(c.timezone);
    if (!today) {
      today = todayIn(c.timezone, now);
      todayByTz.set(c.timezone, today);
    }
    if (c.dueDate > addDays(today, REMIND_DAYS_BEFORE)) return [];
    const kind = c.dueDate < today ? ('overdue' as const) : ('due_soon' as const);
    return [{ userId: c.userId, subjectId: c.taskId, taskId: c.taskId, kind, dueDate: c.dueDate }];
  });

  rows.push(...(await warrantyCandidates(db, now)));

  let created: { id: string }[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const batch = await db
      .insert(notifications)
      .values(rows.slice(i, i + 500))
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    created = created.concat(batch);
  }

  const emailed = await sendDigests(deps);
  return { candidates: rows.length, created: created.length, emailed };
}

type NewNotification = typeof notifications.$inferInsert;

/** Garantias (de equipamentos e de serviços não anulados) que acabam nos próximos 30 dias. */
async function warrantyCandidates(db: Db, now: Date): Promise<NewNotification[]> {
  // Janela larga em UTC; o corte exato é feito no fuso de cada pessoa.
  const from = addDays(todayIn('UTC', now), -1);
  const to = addDays(todayIn('UTC', now), WARRANTY_REMIND_DAYS + 1);
  const range = <T extends typeof equipment.warrantyUntil | typeof serviceRecords.warrantyUntil>(col: T) =>
    and(gte(col, from), lte(col, to));

  const equip = await db
    .select({ userId: users.id, timezone: users.timezone, subjectId: equipment.id, until: equipment.warrantyUntil })
    .from(equipment)
    .innerJoin(propertyMembers, eq(propertyMembers.propertyId, equipment.propertyId))
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(range(equipment.warrantyUntil));
  const services = await db
    .select({ userId: users.id, timezone: users.timezone, subjectId: serviceRecords.id, until: serviceRecords.warrantyUntil })
    .from(serviceRecords)
    .innerJoin(propertyMembers, eq(propertyMembers.propertyId, serviceRecords.propertyId))
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(and(range(serviceRecords.warrantyUntil), isNull(serviceRecords.voidedAt)));

  const inWindow = (tz: string, until: IsoDate) => {
    const today = todayIn(tz, now);
    return until >= today && until <= addDays(today, WARRANTY_REMIND_DAYS);
  };
  return [
    ...equip
      .filter((e) => inWindow(e.timezone, e.until!))
      .map((e) => ({ userId: e.userId, subjectId: e.subjectId, equipmentId: e.subjectId, kind: 'warranty_expiring' as const, dueDate: e.until! })),
    ...services
      .filter((r) => inWindow(r.timezone, r.until!))
      .map((r) => ({ userId: r.userId, subjectId: r.subjectId, recordId: r.subjectId, kind: 'warranty_expiring' as const, dueDate: r.until! })),
  ];
}

/** Envia um e-mail por pessoa com os avisos ainda não enviados. */
async function sendDigests({ db, mailer, config }: { db: Db; mailer: Mailer; config: Config }) {
  const pending = await db
    .select({
      notificationId: notifications.id,
      userId: users.id,
      email: users.email,
      name: users.name,
      kind: notifications.kind,
      dueDate: notifications.dueDate,
      title: sql<string>`coalesce(${maintenanceTasks.title}, ${equipment.name}, ${serviceRecords.title})`,
      propertyName: properties.name,
    })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .leftJoin(maintenanceTasks, eq(maintenanceTasks.id, notifications.taskId))
    .leftJoin(equipment, eq(equipment.id, notifications.equipmentId))
    .leftJoin(serviceRecords, eq(serviceRecords.id, notifications.recordId))
    .innerJoin(
      properties,
      eq(properties.id, sql`coalesce(${maintenanceTasks.propertyId}, ${equipment.propertyId}, ${serviceRecords.propertyId})`),
    )
    .where(
      and(
        isNull(notifications.emailedAt),
        isNull(notifications.readAt),
        eq(users.emailReminders, true),
        sql`${users.emailVerifiedAt} is not null`,
      ),
    )
    .orderBy(notifications.dueDate);

  const byUser = new Map<string, { email: string; name: string; ids: string[]; items: DigestItem[] }>();
  for (const p of pending) {
    const entry = byUser.get(p.userId) ?? { email: p.email, name: p.name, ids: [], items: [] };
    entry.ids.push(p.notificationId);
    entry.items.push({ title: p.title, propertyName: p.propertyName, dueDate: p.dueDate, kind: p.kind });
    byUser.set(p.userId, entry);
  }

  for (const entry of byUser.values()) {
    // Marca antes de enviar: em caso de falha no meio, preferimos não reenviar a spammar.
    await db.update(notifications).set({ emailedAt: new Date() }).where(inArray(notifications.id, entry.ids));
    await mailer.send(remindersDigestMessage(entry.email, entry.name, entry.items, `${config.APP_URL}/app`));
  }
  return byUser.size;
}
