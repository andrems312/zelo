import { and, asc, desc, eq, not, sql } from 'drizzle-orm';
import {
  policyStatus,
  type ClaimEventAction,
  type ClaimStatus,
  type InsuranceClaim,
  type InsurancePolicy,
  type IsoDate,
  type PolicyKind,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { claimEvents, incomes, insuranceClaims, insurancePolicies, issues, propertyDocuments, type ClaimRow } from '../../db/schema';
import { fromPreviousOwnerSql } from '../../lib/access';

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Apólices, sinistros e recebimentos do proprietário atual. Os de um dono anterior são contratos
 * e dinheiro de outra pessoa: ficam guardados, mas quem comprou não os vê (como as despesas).
 */
export const currentPolicy = not(fromPreviousOwnerSql(insurancePolicies.propertyId, insurancePolicies.createdAt));
export const currentClaim = not(fromPreviousOwnerSql(insuranceClaims.propertyId, insuranceClaims.createdAt));
export const currentIncome = not(fromPreviousOwnerSql(incomes.propertyId, incomes.createdAt));

export async function loadPolicies(db: Executor, where: ReturnType<typeof and>, today: IsoDate): Promise<InsurancePolicy[]> {
  const rows = await db
    .select({
      p: insurancePolicies,
      documentTitle: propertyDocuments.title,
      claimCount: sql<number>`(select count(*) from ${insuranceClaims} c where c.policy_id = ${insurancePolicies.id})`.mapWith(Number),
    })
    .from(insurancePolicies)
    .leftJoin(propertyDocuments, eq(propertyDocuments.id, insurancePolicies.documentId))
    .where(and(where, currentPolicy))
    .orderBy(desc(insurancePolicies.endsOn), asc(insurancePolicies.insurer));
  return rows.map(({ p, documentTitle, claimCount }) => ({
    id: p.id,
    propertyId: p.propertyId,
    kind: p.kind as PolicyKind,
    insurer: p.insurer,
    policyNumber: p.policyNumber,
    startsOn: p.startsOn,
    endsOn: p.endsOn,
    status: policyStatus(p, today),
    premiumCents: p.premiumCents,
    deductibleCents: p.deductibleCents,
    coverages: p.coverages,
    assistancePhone: p.assistancePhone,
    broker: p.broker,
    document: p.documentId && documentTitle ? { id: p.documentId, title: documentTitle } : null,
    notes: p.notes,
    claimCount,
    createdAt: p.createdAt.toISOString(),
  }));
}

export async function loadClaims(db: Executor, where: ReturnType<typeof and>): Promise<InsuranceClaim[]> {
  const rows = await db
    .select({
      c: insuranceClaims,
      insurer: insurancePolicies.insurer,
      policyNumber: insurancePolicies.policyNumber,
      issueTitle: issues.title,
      occurredAt: issues.occurredAt,
    })
    .from(insuranceClaims)
    .innerJoin(insurancePolicies, eq(insurancePolicies.id, insuranceClaims.policyId))
    .leftJoin(issues, eq(issues.id, insuranceClaims.issueId))
    .where(and(where, currentClaim))
    .orderBy(desc(insuranceClaims.openedOn), desc(insuranceClaims.createdAt));
  return rows.map(({ c, insurer, policyNumber, issueTitle, occurredAt }) => toClaim(c, { insurer, policyNumber, issueTitle, occurredAt }));
}

function toClaim(
  c: ClaimRow,
  x: { insurer: string; policyNumber: string | null; issueTitle: string | null; occurredAt: Date | null },
): InsuranceClaim {
  return {
    id: c.id,
    propertyId: c.propertyId,
    policy: { id: c.policyId, insurer: x.insurer, policyNumber: x.policyNumber },
    issue: c.issueId && x.issueTitle ? { id: c.issueId, title: x.issueTitle, occurredAt: x.occurredAt?.toISOString() ?? null } : null,
    claimNumber: c.claimNumber,
    status: c.status as ClaimStatus,
    openedOn: c.openedOn,
    claimedCents: c.claimedCents,
    approvedCents: c.approvedCents,
    paidCents: c.paidCents,
    paidOn: c.paidOn,
    notes: c.notes,
    createdAt: c.createdAt.toISOString(),
  };
}

export async function logClaimEvent(
  db: Executor,
  claimId: string,
  userId: string | null,
  action: ClaimEventAction,
  data: Record<string, unknown> | null = null,
) {
  await db.insert(claimEvents).values({ claimId, userId, action, data, createdAt: sql`clock_timestamp()` });
}

/**
 * A indenização é uma só fonte de verdade: o sinistro. Pago (com valor e data), ele tem um
 * recebimento no financeiro com o mesmo valor; fora disso, não tem nenhum.
 */
export async function syncClaimIncome(tx: Executor, claim: ClaimRow, insurer: string, userId: string) {
  if (claim.status === 'paid' && claim.paidCents && claim.paidOn) {
    await tx
      .insert(incomes)
      .values({
        propertyId: claim.propertyId,
        title: `Indenização do seguro (${insurer})`,
        category: 'indemnity',
        amountCents: claim.paidCents,
        receivedOn: claim.paidOn,
        claimId: claim.id,
        createdById: userId,
      })
      .onConflictDoUpdate({
        target: incomes.claimId,
        set: { amountCents: claim.paidCents, receivedOn: claim.paidOn, title: `Indenização do seguro (${insurer})`, updatedAt: new Date() },
      });
  } else {
    await tx.delete(incomes).where(eq(incomes.claimId, claim.id));
  }
}
