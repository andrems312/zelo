import { and, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import {
  addDays,
  DOCUMENT_EXPIRED_NOTICE_DAYS,
  EMAIL_NOTIFICATION_KINDS,
  DOCUMENT_REMIND_DAYS,
  BILL_OVERDUE_NOTICE_DAYS,
  BILL_REMIND_DAYS,
  POLICY_REMIND_DAYS,
  RENT_OVERDUE_NOTICE_DAYS,
  rentSchedule,
  todayIn,
  WARRANTY_REMIND_DAYS,
  WARRANTY_ENDING_DAYS,
  type IsoDate,
} from '@zelo/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/client';
import {
  buildingMeetings,
  equipment,
  expenses,
  incomes,
  insurancePolicies,
  issues,
  leases,
  constructionWarranties,
  maintenanceTasks,
  recurringExpenses,
  notifications,
  properties,
  propertyDocuments,
  propertyMembers,
  serviceRecords,
  users,
} from '../../db/schema';
import { remindersDigestMessage, type DigestItem } from '../../lib/email-templates';
import type { Mailer } from '../../lib/mailer';
import { issueAlertCandidates } from './issue-alerts';
import { buildingNoticeVisibleSql } from '../buildings/notices';
import { activeMember, roleCanSql, taskVisibleSql } from '../../lib/access';
import { currentPeriodExpense, materializeBills } from '../finance/service';
import { currentPolicy } from '../insurance/service';

/** Antecedência do primeiro aviso. */
export const REMIND_DAYS_BEFORE = 7;

/**
 * Job diário de lembretes.
 *
 * Para cada membro de cada imóvel, cria avisos de tarefas que vencem nos próximos
 * 7 dias ("due_soon") ou que já venceram ("overdue"). A chave única da tabela impede
 * avisos repetidos, então rodar o job duas vezes no mesmo dia não duplica nada.
 * Também avisa 30 dias antes do fim das garantias de equipamentos e de serviços,
 * 60 dias antes do vencimento de cada documento e de novo quando ele vence.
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
      propertyId: maintenanceTasks.propertyId,
      taskId: maintenanceTasks.id,
      dueDate: maintenanceTasks.nextDueDate,
    })
    .from(maintenanceTasks)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, maintenanceTasks.propertyId),
        activeMember(),
        // O inquilino é avisado só das tarefas que são dele.
        taskVisibleSql(propertyMembers.role, maintenanceTasks.tenantDuty),
      ),
    )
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
    return [{ userId: c.userId, propertyId: c.propertyId, subjectId: c.taskId, taskId: c.taskId, kind, dueDate: c.dueDate }];
  });

  rows.push(...(await warrantyCandidates(db, now)));
  rows.push(...(await documentCandidates(db, now)));
  rows.push(...(await billCandidates(db, now)));
  rows.push(...(await policyCandidates(db, now)));
  rows.push(...(await rentCandidates(db, now)));
  // Solicitações esperando decisão de orçamento e com serviço marcado para os próximos dias.
  rows.push(...(await issueAlertCandidates(db, now)));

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

/** Nome do assunto do aviso; usado com os leftJoins de tarefa, equipamento, serviço, documento e solicitação. */
export const subjectTitle = sql<string>`coalesce(${maintenanceTasks.title}, ${equipment.name}, ${serviceRecords.title}, ${propertyDocuments.title}, ${issues.title}, ${expenses.title}, ${insurancePolicies.insurer}, ${leases.tenantName}, ${constructionWarranties.title}, ${buildingMeetings.title})`;

/** Garantias (de equipamentos e de serviços não anulados) que acabam nos próximos 30 dias. */
async function warrantyCandidates(db: Db, now: Date): Promise<NewNotification[]> {
  // Janela larga em UTC; o corte exato é feito no fuso de cada pessoa.
  const from = addDays(todayIn('UTC', now), -1);
  const to = addDays(todayIn('UTC', now), WARRANTY_REMIND_DAYS + 1);
  const range = <T extends typeof equipment.warrantyUntil | typeof serviceRecords.warrantyUntil>(col: T) =>
    and(gte(col, from), lte(col, to));

  const equip = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      propertyId: equipment.propertyId,
      subjectId: equipment.id,
      until: equipment.warrantyUntil,
    })
    .from(equipment)
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, equipment.propertyId), activeMember(), roleCanSql(propertyMembers.role, 'records.view')),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(and(range(equipment.warrantyUntil), isNull(equipment.retiredOn)));
  const services = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      propertyId: serviceRecords.propertyId,
      subjectId: serviceRecords.id,
      until: serviceRecords.warrantyUntil,
    })
    .from(serviceRecords)
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, serviceRecords.propertyId), activeMember(), roleCanSql(propertyMembers.role, 'records.view')),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(and(range(serviceRecords.warrantyUntil), isNull(serviceRecords.voidedAt)));

  // Garantia da construção: aviso com 90 dias, tempo de vistoriar e acionar a construtora.
  const construction = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      propertyId: constructionWarranties.propertyId,
      subjectId: constructionWarranties.id,
      until: constructionWarranties.endsOn,
    })
    .from(constructionWarranties)
    .innerJoin(
      propertyMembers,
      and(
        eq(propertyMembers.propertyId, constructionWarranties.propertyId),
        activeMember(),
        roleCanSql(propertyMembers.role, 'documents.view'),
      ),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        gte(constructionWarranties.endsOn, from),
        lte(constructionWarranties.endsOn, addDays(todayIn('UTC', now), WARRANTY_ENDING_DAYS + 1)),
      ),
    );

  const inWindow = (tz: string, until: IsoDate, days = WARRANTY_REMIND_DAYS) => {
    const today = todayIn(tz, now);
    return until >= today && until <= addDays(today, days);
  };
  return [
    ...equip
      .filter((e) => inWindow(e.timezone, e.until!))
      .map((e) => ({
        userId: e.userId,
        propertyId: e.propertyId,
        subjectId: e.subjectId,
        equipmentId: e.subjectId,
        kind: 'warranty_expiring' as const,
        dueDate: e.until!,
      })),
    ...construction
      .filter((w) => inWindow(w.timezone, w.until, WARRANTY_ENDING_DAYS))
      .map((w) => ({
        userId: w.userId,
        propertyId: w.propertyId,
        subjectId: w.subjectId,
        warrantyId: w.subjectId,
        kind: 'warranty_expiring' as const,
        dueDate: w.until,
      })),
    ...services
      .filter((r) => inWindow(r.timezone, r.until!))
      .map((r) => ({
        userId: r.userId,
        propertyId: r.propertyId,
        subjectId: r.subjectId,
        recordId: r.subjectId,
        kind: 'warranty_expiring' as const,
        dueDate: r.until!,
      })),
  ];
}

/**
 * Documentos não arquivados que vencem nos próximos 60 dias ("document_expiring") ou
 * que venceram há no máximo 7 dias ("document_expired"). Se a data de vencimento
 * mudar (documento renovado), a data nova gera avisos novos.
 */
async function documentCandidates(db: Db, now: Date): Promise<NewNotification[]> {
  const utcToday = todayIn('UTC', now);
  const docs = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      propertyId: propertyDocuments.propertyId,
      documentId: propertyDocuments.id,
      expiresOn: propertyDocuments.expiresOn,
    })
    .from(propertyDocuments)
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, propertyDocuments.propertyId), activeMember(), roleCanSql(propertyMembers.role, 'documents.view')),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        isNull(propertyDocuments.archivedAt),
        // Documento de uma apólice: quem avisa é a apólice (com o nome da seguradora), uma vez só.
        sql`not exists (select 1 from ${insurancePolicies} ip where ip.document_id = ${propertyDocuments.id})`,
        gte(propertyDocuments.expiresOn, addDays(utcToday, -DOCUMENT_EXPIRED_NOTICE_DAYS - 1)),
        lte(propertyDocuments.expiresOn, addDays(utcToday, DOCUMENT_REMIND_DAYS + 1)),
      ),
    );

  return docs.flatMap((d): NewNotification[] => {
    const today = todayIn(d.timezone, now);
    const expiresOn = d.expiresOn!;
    const base = { userId: d.userId, propertyId: d.propertyId, subjectId: d.documentId, documentId: d.documentId, dueDate: expiresOn };
    if (expiresOn < today) {
      return expiresOn >= addDays(today, -DOCUMENT_EXPIRED_NOTICE_DAYS) ? [{ ...base, kind: 'document_expired' }] : [];
    }
    return expiresOn <= addDays(today, DOCUMENT_REMIND_DAYS) ? [{ ...base, kind: 'document_expiring' }] : [];
  });
}

/**
 * Contas não pagas: avisa quem pode pagá-las (proprietário e editores) alguns dias antes do
 * vencimento (o prazo da recorrência, ou 3 dias) e de novo quando atrasam, por até 30 dias.
 * Antes de avisar, gera as contas das recorrências que entraram no horizonte.
 */
async function billCandidates(db: Db, now: Date): Promise<NewNotification[]> {
  const utcToday = todayIn('UTC', now);
  await materializeBills(db, utcToday);
  const bills = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      propertyId: expenses.propertyId,
      expenseId: expenses.id,
      dueOn: expenses.dueOn,
      amountCents: expenses.amountCents,
      remindDays: recurringExpenses.remindDays,
    })
    .from(expenses)
    .leftJoin(recurringExpenses, eq(recurringExpenses.id, expenses.recurringId))
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, expenses.propertyId), activeMember(), roleCanSql(propertyMembers.role, 'finance.edit')),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(
      and(
        isNull(expenses.paidOn),
        currentPeriodExpense,
        gte(expenses.dueOn, addDays(utcToday, -BILL_OVERDUE_NOTICE_DAYS - 1)),
        lte(expenses.dueOn, addDays(utcToday, 31)),
      ),
    );
  return bills.flatMap((b): NewNotification[] => {
    const today = todayIn(b.timezone, now);
    const base = {
      userId: b.userId,
      propertyId: b.propertyId,
      subjectId: b.expenseId,
      expenseId: b.expenseId,
      dueDate: b.dueOn,
      data: { amountCents: b.amountCents },
    };
    if (b.dueOn < today) return b.dueOn >= addDays(today, -BILL_OVERDUE_NOTICE_DAYS) ? [{ ...base, kind: 'bill_overdue' }] : [];
    return b.dueOn <= addDays(today, b.remindDays ?? BILL_REMIND_DAYS) ? [{ ...base, kind: 'bill_due_soon' }] : [];
  });
}

/** Apólices do proprietário atual: aviso de renovação 30 dias antes do fim, para quem pode renová-las. */
async function policyCandidates(db: Db, now: Date): Promise<NewNotification[]> {
  const utcToday = todayIn('UTC', now);
  const rows = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      propertyId: insurancePolicies.propertyId,
      policyId: insurancePolicies.id,
      endsOn: insurancePolicies.endsOn,
    })
    .from(insurancePolicies)
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, insurancePolicies.propertyId), activeMember(), roleCanSql(propertyMembers.role, 'insurance.edit')),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(and(currentPolicy, gte(insurancePolicies.endsOn, addDays(utcToday, -1)), lte(insurancePolicies.endsOn, addDays(utcToday, POLICY_REMIND_DAYS + 1))));
  return rows.flatMap((r): NewNotification[] => {
    const today = todayIn(r.timezone, now);
    if (r.endsOn < today || r.endsOn > addDays(today, POLICY_REMIND_DAYS)) return [];
    return [{ userId: r.userId, propertyId: r.propertyId, subjectId: r.policyId, policyId: r.policyId, dueDate: r.endsOn, kind: 'policy_expiring' }];
  });
}

/**
 * Aluguel que venceu há alguns dias e não foi marcado como recebido: um aviso por mês, para
 * quem cuida do contrato. O Zelo não cobra: o aviso só lembra de conferir e marcar.
 */
async function rentCandidates(db: Db, now: Date): Promise<NewNotification[]> {
  const active = await db
    .select({
      userId: users.id,
      timezone: users.timezone,
      leaseId: leases.id,
      propertyId: leases.propertyId,
      firstDueOn: leases.firstDueOn,
      rentSteps: leases.rentSteps,
    })
    .from(leases)
    .innerJoin(
      propertyMembers,
      and(eq(propertyMembers.propertyId, leases.propertyId), activeMember(), roleCanSql(propertyMembers.role, 'leases.edit')),
    )
    .innerJoin(users, eq(users.id, propertyMembers.userId))
    .where(eq(leases.status, 'active'));
  if (!active.length) return [];
  const got = await db
    .select({ leaseId: incomes.leaseId, month: incomes.refMonth })
    .from(incomes)
    .where(inArray(incomes.leaseId, [...new Set(active.map((a) => a.leaseId))]));
  const received = new Map<string, Map<string, null>>();
  for (const g of got) received.set(g.leaseId!, (received.get(g.leaseId!) ?? new Map()).set(g.month!, null));

  return active.flatMap((l): NewNotification[] => {
    const today = todayIn(l.timezone, now);
    // Só olha os vencimentos recentes: um contrato antigo não gera dezenas de avisos de uma vez.
    const months = rentSchedule({ firstDueOn: l.firstDueOn, endedOn: null, rentSteps: l.rentSteps }, new Map(), today).filter(
      (m) => !received.get(l.leaseId)?.has(m.month) && m.dueOn <= addDays(today, -RENT_OVERDUE_NOTICE_DAYS) && m.dueOn >= addDays(today, -30),
    );
    return months.map((m) => ({
      userId: l.userId,
      propertyId: l.propertyId,
      subjectId: l.leaseId,
      leaseId: l.leaseId,
      kind: 'rent_overdue' as const,
      dueDate: m.dueOn,
      data: { amountCents: m.expectedCents, month: m.month },
    }));
  });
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
      title: subjectTitle,
      propertyName: properties.name,
      data: notifications.data,
    })
    .from(notifications)
    .innerJoin(users, eq(users.id, notifications.userId))
    .leftJoin(maintenanceTasks, eq(maintenanceTasks.id, notifications.taskId))
    .leftJoin(equipment, eq(equipment.id, notifications.equipmentId))
    .leftJoin(serviceRecords, eq(serviceRecords.id, notifications.recordId))
    .leftJoin(propertyDocuments, eq(propertyDocuments.id, notifications.documentId))
    .leftJoin(issues, eq(issues.id, notifications.issueId))
    .leftJoin(expenses, eq(expenses.id, notifications.expenseId))
    .leftJoin(insurancePolicies, eq(insurancePolicies.id, notifications.policyId))
    .leftJoin(leases, eq(leases.id, notifications.leaseId))
      .leftJoin(constructionWarranties, eq(constructionWarranties.id, notifications.warrantyId))
    .leftJoin(buildingMeetings, eq(buildingMeetings.id, notifications.meetingId))
    .innerJoin(properties, eq(properties.id, notifications.propertyId))
    .where(
      and(
        isNull(notifications.emailedAt),
        // Das solicitações, o e-mail leva só as que um morador abriu pelo painel do edifício:
        // a gestão não acompanha o painel o dia todo. As demais ficam na central.
        or(
          inArray(notifications.kind, [...EMAIL_NOTIFICATION_KINDS]),
          and(
            eq(notifications.kind, 'issue_update'),
            sql`${notifications.data}->>'action' = 'created'`,
            sql`${notifications.data}->>'unitName' is not null`,
          ),
        ),
        // O aviso do edifício só vale enquanto a ligação e a liberação valem (e com a preferência).
        buildingNoticeVisibleSql(),
        or(
          sql`${notifications.kind} not in ('building_document_shared', 'building_meeting_shared', 'building_request_update')`,
          eq(users.buildingNotices, true),
        ),
        // Documento arquivado antes do e-mail sair: o aviso perdeu o sentido.
        isNull(propertyDocuments.archivedAt),
        // Conta paga antes do e-mail sair: o aviso perdeu o sentido.
        isNull(expenses.paidOn),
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
    const d = (p.data ?? {}) as Record<string, unknown>;
    entry.items.push({
      title: p.title,
      propertyName: p.propertyName,
      dueDate: p.dueDate,
      kind: (p.kind === 'issue_update' ? 'resident_request' : p.kind) as DigestItem['kind'],
      detail:
        p.kind === 'issue_update'
          ? `Unidade ${String(d.unitName)}${typeof d.actorName === 'string' ? ` · ${d.actorName}` : ''}`
          : typeof d.buildingName === 'string'
            ? d.buildingName
            : undefined,
    });
    byUser.set(p.userId, entry);
  }

  for (const entry of byUser.values()) {
    // Marca antes de enviar: em caso de falha no meio, preferimos não reenviar a spammar.
    await db.update(notifications).set({ emailedAt: new Date() }).where(inArray(notifications.id, entry.ids));
    await mailer.send(remindersDigestMessage(entry.email, entry.name, entry.items, `${config.APP_URL}/app`));
  }
  return byUser.size;
}
