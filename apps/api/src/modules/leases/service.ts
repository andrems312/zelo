import { and, desc, eq, inArray, isNotNull, isNull, gt, sql, type SQL } from 'drizzle-orm';
import {
  dueOnFor,
  monthOf,
  nextAnniversary,
  rentForMonth,
  rentSchedule,
  type AdjustmentIndex,
  type GuaranteeKind,
  type IsoDate,
  type Lease,
  type LeaseStatus,
  type RentMonth,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { incomes, leases, propertyDocuments, propertyInvites, propertyMembers, users, type LeaseRow } from '../../db/schema';
import { ownershipSince } from '../../lib/access';
import { currentIncome } from '../insurance/service';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * O primeiro vencimento que conta para o proprietário atual: comprado um imóvel alugado, o
 * calendário dele começa no mês da compra (os aluguéis de antes eram do vendedor).
 */
export function scheduleStart(lease: Pick<LeaseRow, 'firstDueOn'>, since: Date | null): IsoDate {
  if (!since) return lease.firstDueOn;
  const month = monthOf(since.toISOString().slice(0, 10));
  return month > monthOf(lease.firstDueOn) ? dueOnFor(lease.firstDueOn, month) : lease.firstDueOn;
}

/** Os meses do contrato com o que já foi marcado como recebido (na posse atual). */
export async function leaseMonths(db: Executor, lease: LeaseRow, today: IsoDate, since?: Date | null): Promise<RentMonth[]> {
  const from = since === undefined ? await ownershipSince(db as Db, lease.propertyId) : since;
  const got = await db
    .select({ id: incomes.id, month: incomes.refMonth, cents: incomes.amountCents, on: incomes.receivedOn })
    .from(incomes)
    .where(and(eq(incomes.leaseId, lease.id), currentIncome));
  const received = new Map(got.map((g) => [g.month!, { incomeId: g.id, amountCents: g.cents, receivedOn: g.on }]));
  return rentSchedule({ firstDueOn: scheduleStart(lease, from), endedOn: lease.endedOn, rentSteps: lease.rentSteps }, received, today);
}

/** Contratos prontos para a API: o acesso do inquilino e o resumo do aluguel. */
export async function loadLeases(db: Executor, where: SQL | undefined, today: IsoDate): Promise<Lease[]> {
  const rows = await db
    .select({ l: leases, contractTitle: propertyDocuments.title })
    .from(leases)
    .leftJoin(propertyDocuments, eq(propertyDocuments.id, leases.contractDocumentId))
    .where(where)
    .orderBy(sql`case when ${leases.status} = 'active' then 0 else 1 end`, desc(leases.startsOn));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.l.id);
  const [members, invites] = await Promise.all([
    db
      .select({ leaseId: leases.id, name: users.name, email: users.email })
      .from(leases)
      .innerJoin(
        propertyMembers,
        and(eq(propertyMembers.propertyId, leases.propertyId), eq(propertyMembers.userId, leases.tenantUserId), eq(propertyMembers.role, 'tenant')),
      )
      .innerJoin(users, eq(users.id, propertyMembers.userId))
      .where(inArray(leases.id, ids)),
    db
      .select({ leaseId: propertyInvites.leaseId, email: propertyInvites.email })
      .from(propertyInvites)
      .where(
        and(
          inArray(propertyInvites.leaseId, ids),
          isNotNull(propertyInvites.email),
          isNull(propertyInvites.acceptedAt),
          isNull(propertyInvites.revokedAt),
          isNull(propertyInvites.declinedAt),
          gt(propertyInvites.expiresAt, sql`now()`),
        ),
      ),
  ]);
  const since = await ownershipSince(db as Db, rows[0]!.l.propertyId);
  const out: Lease[] = [];
  for (const { l, contractTitle } of rows) {
    const months = await leaseMonths(db, l, today, since);
    const overdue = months.filter((m) => m.status === 'overdue');
    const member = members.find((m) => m.leaseId === l.id);
    const invite = invites.find((i) => i.leaseId === l.id);
    out.push({
      id: l.id,
      propertyId: l.propertyId,
      status: l.status as LeaseStatus,
      tenantName: l.tenantName,
      tenantEmail: l.tenantEmail,
      tenantPhone: l.tenantPhone,
      startsOn: l.startsOn,
      endsOn: l.endsOn,
      endedOn: l.endedOn,
      endReason: l.endReason,
      firstDueOn: l.firstDueOn,
      rentCents: rentForMonth(l.rentSteps, monthOf(today)),
      rentSteps: l.rentSteps,
      adjustmentIndex: l.adjustmentIndex as AdjustmentIndex,
      adjustmentNotes: l.adjustmentNotes,
      nextAdjustmentOn: l.status === 'active' && l.adjustmentIndex !== 'none' ? nextAnniversary(l.startsOn, today) : null,
      guaranteeKind: l.guaranteeKind as GuaranteeKind,
      guaranteeCents: l.guaranteeCents,
      guaranteeNotes: l.guaranteeNotes,
      contractDocument: l.contractDocumentId && contractTitle ? { id: l.contractDocumentId, title: contractTitle } : null,
      notes: l.notes,
      access: member
        ? { status: 'active', email: member.email, name: member.name }
        : invite
          ? { status: 'invited', email: invite.email, name: null }
          : { status: 'none', email: null, name: null },
      rent: {
        overdueMonths: overdue.length,
        overdueCents: overdue.reduce((s, m) => s + m.expectedCents, 0),
        receivedCents: months.reduce((s, m) => s + (m.received?.amountCents ?? 0), 0),
      },
      createdAt: l.createdAt.toISOString(),
    });
  }
  return out;
}

/** Mês de referência válido para o contrato: dentro do calendário dele. */
export function assertMonthInLease(months: RentMonth[], month: string) {
  return months.find((m) => m.month === month) ?? null;
}

