import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  addMonths,
  CLAIM_FIELD_LABELS,
  claimInput,
  claimNoteInput,
  ISSUE_UNDO_HOURS,
  MAX_CLAIMS_PER_PROPERTY,
  MAX_POLICIES_PER_PROPERTY,
  policyInput,
  todayIn,
  updateClaimInput,
  updatePolicyInput,
  type ClaimEventAction,
  type Permission,
} from '@zelo/shared';
import { claimEvents, expenses, insuranceClaims, insurancePolicies, issues, propertyDocuments, users } from '../../db/schema';
import { ownershipSince, periodName, requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { logIssueEvent } from '../issues/routes';
import { dismissNotices } from '../notifications/dismiss';
import { loadClaims, loadPolicies, logClaimEvent, syncClaimIncome } from './service';

const idParams = z.object({ id: z.uuid() });

function assertPeriod(startsOn: string, endsOn: string) {
  if (endsOn < startsOn) {
    throw new AppError('VALIDATION_ERROR', 'O fim da vigência não pode ser antes do início.', { endsOn: 'Escolha uma data depois do início.' });
  }
}

export const insuranceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  /** Item do proprietário atual; o de um dono anterior não existe para quem comprou. */
  async function visible<T extends { propertyId: string; createdAt: Date }>(row: T | undefined) {
    if (!row) return undefined;
    const since = await ownershipSince(db, row.propertyId);
    return !since || row.createdAt >= since ? row : undefined;
  }

  async function requirePolicy(userId: string, id: string, permission: Permission) {
    const row = await visible(await db.query.insurancePolicies.findFirst({ where: eq(insurancePolicies.id, id) }));
    return (await requireItemPermission(db, userId, row, permission, 'Apólice não encontrada.')).item;
  }

  async function requireClaim(userId: string, id: string, permission: Permission) {
    const row = await visible(await db.query.insuranceClaims.findFirst({ where: eq(insuranceClaims.id, id) }));
    return (await requireItemPermission(db, userId, row, permission, 'Sinistro não encontrado.')).item;
  }

  /** O documento da apólice precisa ser deste imóvel. */
  async function resolveDocument(propertyId: string, documentId: string | null | undefined) {
    if (!documentId) return null;
    const doc = await db.query.propertyDocuments.findFirst({
      where: and(eq(propertyDocuments.id, documentId), eq(propertyDocuments.propertyId, propertyId)),
      columns: { id: true },
    });
    if (!doc) throw new AppError('VALIDATION_ERROR', 'Documento não encontrado neste imóvel.', { documentId: 'Escolha um documento deste imóvel.' });
    return doc.id;
  }

  const policyById = async (id: string, today: string) => (await loadPolicies(db, and(eq(insurancePolicies.id, id)), today))[0]!;
  const claimById = async (id: string) => (await loadClaims(db, and(eq(insuranceClaims.id, id))))[0]!;

  app.get('/properties/:id/insurance', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'insurance.view');
    const today = todayIn(user.timezone);
    const [policies, claims] = await Promise.all([
      loadPolicies(db, and(eq(insurancePolicies.propertyId, req.params.id)), today),
      loadClaims(db, and(eq(insuranceClaims.propertyId, req.params.id))),
    ]);
    return { policies, claims };
  });

  // -------------------------------------------------------------------------
  // Apólices
  // -------------------------------------------------------------------------

  app.post('/properties/:id/policies', { schema: { params: idParams, body: policyInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'insurance.edit');
    if ((await db.$count(insurancePolicies, eq(insurancePolicies.propertyId, propertyId))) >= MAX_POLICIES_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_POLICIES_PER_PROPERTY} apólices por imóvel atingido.`);
    }
    const { premiumToFinance, ...b } = req.body;
    assertPeriod(b.startsOn, b.endsOn);
    const documentId = await resolveDocument(propertyId, b.documentId);
    const today = todayIn(user.timezone);
    if (premiumToFinance && !b.premiumCents) {
      throw new AppError('VALIDATION_ERROR', 'Informe o valor do prêmio para lançar no financeiro.', { premiumCents: 'Informe o valor do prêmio.' });
    }
    if (premiumToFinance?.paid && premiumToFinance.firstDueOn > today) {
      throw new AppError('VALIDATION_ERROR', 'O pagamento não pode estar no futuro.', { firstDueOn: 'Use hoje ou uma data passada.' });
    }
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(insurancePolicies)
        .values({
          propertyId,
          kind: b.kind,
          insurer: b.insurer,
          policyNumber: b.policyNumber ?? null,
          startsOn: b.startsOn,
          endsOn: b.endsOn,
          premiumCents: b.premiumCents ?? null,
          deductibleCents: b.deductibleCents ?? null,
          coverages: b.coverages,
          assistancePhone: b.assistancePhone ?? null,
          broker: b.broker ?? null,
          documentId,
          notes: b.notes ?? null,
          createdById: user.id,
        })
        .returning({ id: insurancePolicies.id });
      if (premiumToFinance && b.premiumCents) {
        // Parcelas com centavos exatos: a diferença do arredondamento vai na primeira.
        const n = premiumToFinance.paid ? 1 : premiumToFinance.installments;
        const base = Math.floor(b.premiumCents / n);
        await tx.insert(expenses).values(
          Array.from({ length: n }, (_, i) => {
            const dueOn = addMonths(premiumToFinance.firstDueOn, i);
            return {
              propertyId,
              policyId: row!.id,
              title: n === 1 ? `Seguro ${b.insurer}` : `Seguro ${b.insurer} (${i + 1}/${n})`,
              category: 'insurance',
              amountCents: i === 0 ? b.premiumCents! - base * (n - 1) : base,
              dueOn,
              paidOn: premiumToFinance.paid ? dueOn : null,
              createdById: user.id,
            };
          }),
        );
      }
      return row!.id;
    });
    return reply.status(201).send({ policy: await policyById(id, today) });
  });

  app.patch('/policies/:id', { schema: { params: idParams, body: updatePolicyInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requirePolicy(user.id, req.params.id, 'insurance.edit');
    const b = req.body;
    assertPeriod(b.startsOn ?? item.startsOn, b.endsOn ?? item.endsOn);
    const documentId = b.documentId !== undefined ? await resolveDocument(item.propertyId, b.documentId) : undefined;
    await db.transaction(async (tx) => {
      await tx
        .update(insurancePolicies)
        .set({ ...b, ...(documentId !== undefined && { documentId }), updatedAt: new Date() })
        .where(eq(insurancePolicies.id, item.id));
      // Outra data de fim: o aviso de renovação do fim antigo não vale mais.
      if (b.endsOn && b.endsOn !== item.endsOn) await dismissNotices(tx, { policyId: item.id }, { dueDate: item.endsOn });
    });
    return { policy: await policyById(item.id, todayIn(user.timezone)) };
  });

  /** Excluir só a apólice sem sinistro: o sinistro é memória do imóvel e depende dela. */
  app.delete('/policies/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requirePolicy(user.id, req.params.id, 'insurance.edit');
    if ((await db.$count(insuranceClaims, eq(insuranceClaims.policyId, item.id))) > 0) {
      throw new AppError('CONFLICT', 'Esta apólice tem sinistro registrado e não pode ser excluída.');
    }
    await db.delete(insurancePolicies).where(eq(insurancePolicies.id, item.id));
    return reply.status(204).send();
  });

  // -------------------------------------------------------------------------
  // Sinistros
  // -------------------------------------------------------------------------

  app.post('/properties/:id/claims', { schema: { params: idParams, body: claimInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'insurance.edit');
    if ((await db.$count(insuranceClaims, eq(insuranceClaims.propertyId, propertyId))) >= MAX_CLAIMS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_CLAIMS_PER_PROPERTY} sinistros por imóvel atingido.`);
    }
    const b = req.body;
    const policy = await visible(await db.query.insurancePolicies.findFirst({ where: eq(insurancePolicies.id, b.policyId) }));
    if (!policy || policy.propertyId !== propertyId) {
      throw new AppError('VALIDATION_ERROR', 'Apólice não encontrada neste imóvel.', { policyId: 'Escolha uma apólice deste imóvel.' });
    }
    if (b.issueId) {
      const issue = await db.query.issues.findFirst({ where: and(eq(issues.id, b.issueId), eq(issues.propertyId, propertyId)) });
      if (!issue) throw new AppError('VALIDATION_ERROR', 'Ocorrência não encontrada neste imóvel.', { issueId: 'Escolha uma ocorrência deste imóvel.' });
      if (issue.kind !== 'incident') {
        throw new AppError('VALIDATION_ERROR', 'Só uma ocorrência pode virar sinistro.', { issueId: 'Escolha uma ocorrência.' });
      }
      const taken = await db.query.insuranceClaims.findFirst({ where: eq(insuranceClaims.issueId, issue.id), columns: { id: true } });
      if (taken) throw new AppError('CONFLICT', 'Esta ocorrência já tem um sinistro registrado.');
    }
    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(insuranceClaims)
        .values({
          propertyId,
          policyId: policy.id,
          issueId: b.issueId ?? null,
          claimNumber: b.claimNumber ?? null,
          openedOn: b.openedOn ?? todayIn(user.timezone),
          claimedCents: b.claimedCents ?? null,
          notes: b.notes ?? null,
          createdById: user.id,
        })
        .returning();
      await logClaimEvent(tx, row!.id, user.id, 'created', { insurer: policy.insurer });
      if (b.issueId) await logIssueEvent(tx, b.issueId, user.id, 'claim_opened', { claimId: row!.id, insurer: policy.insurer });
      return row!.id;
    });
    return reply.status(201).send({ claim: await claimById(id) });
  });

  app.get('/claims/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireClaim(user.id, req.params.id, 'insurance.view');
    const events = await db
      .select({
        e: claimEvents,
        userName: periodName(users.name, insuranceClaims.propertyId, claimEvents.createdAt, claimEvents.userId, null),
      })
      .from(claimEvents)
      .innerJoin(insuranceClaims, eq(insuranceClaims.id, claimEvents.claimId))
      .leftJoin(users, eq(users.id, claimEvents.userId))
      .where(eq(claimEvents.claimId, item.id))
      .orderBy(desc(claimEvents.createdAt), desc(claimEvents.id));
    return {
      claim: {
        ...(await claimById(item.id)),
        events: events.map(({ e, userName }) => ({
          id: e.id,
          action: e.action as ClaimEventAction,
          data: e.data ?? null,
          at: e.createdAt.toISOString(),
          userName,
        })),
      },
    };
  });

  /**
   * Mudar a situação e os valores. "Indenização paga" exige valor e data, e só então o dinheiro
   * entra no financeiro; sair de "paga" tira o recebimento.
   */
  app.patch('/claims/:id', { schema: { params: idParams, body: updateClaimInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireClaim(user.id, req.params.id, 'insurance.edit');
    const b = req.body;
    const today = todayIn(user.timezone);
    const next = { ...item, ...b };
    if (next.status === 'paid') {
      const fields: Record<string, string> = {};
      if (!next.paidCents) fields.paidCents = 'Informe quanto a seguradora pagou.';
      if (!next.paidOn) fields.paidOn = 'Informe quando o dinheiro entrou.';
      else if (next.paidOn > today) fields.paidOn = 'Use hoje ou uma data passada.';
      if (Object.keys(fields).length) throw new AppError('VALIDATION_ERROR', 'Faltam dados da indenização.', fields);
    }
    const policy = (await db.query.insurancePolicies.findFirst({ where: eq(insurancePolicies.id, item.policyId) }))!;
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(insuranceClaims)
        .set({ ...b, updatedAt: new Date() })
        .where(eq(insuranceClaims.id, item.id))
        .returning();
      const statusChanged = Boolean(b.status && b.status !== item.status);
      // Os valores que acompanham a nova situação já aparecem nela; não repetem como edição.
      const withStatus = statusChanged ? ['approvedCents', 'paidCents', 'paidOn'] : [];
      const changed = Object.keys(CLAIM_FIELD_LABELS).filter(
        (k) =>
          !withStatus.includes(k) &&
          (b as Record<string, unknown>)[k] !== undefined &&
          (b as Record<string, unknown>)[k] !== (item as Record<string, unknown>)[k],
      );
      if (statusChanged && row!.status !== 'paid') {
        await logClaimEvent(tx, item.id, user.id, 'status_changed', {
          from: item.status,
          to: b.status,
          ...(row!.status === 'approved' && row!.approvedCents !== null && { approvedCents: row!.approvedCents }),
        });
      }
      if (changed.length) await logClaimEvent(tx, item.id, user.id, 'updated', { fields: changed.map((k) => CLAIM_FIELD_LABELS[k]) });
      if (row!.status === 'paid' && item.status !== 'paid') {
        await logClaimEvent(tx, item.id, user.id, 'paid', { amountCents: row!.paidCents, paidOn: row!.paidOn });
      }
      await syncClaimIncome(tx, row!, policy.insurer, user.id);
    });
    return { claim: await claimById(item.id) };
  });

  app.post('/claims/:id/notes', { schema: { params: idParams, body: claimNoteInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireClaim(user.id, req.params.id, 'insurance.edit');
    await logClaimEvent(db, item.id, user.id, 'note', { text: req.body.text });
    return reply.status(201).send({ ok: true });
  });

  /** Excluir só o sinistro aberto por engano, nas primeiras horas; depois, "desistência". */
  app.delete('/claims/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireClaim(user.id, req.params.id, 'insurance.edit');
    if (Date.now() - item.createdAt.getTime() >= ISSUE_UNDO_HOURS * 60 * 60 * 1000) {
      throw new AppError(
        'CONFLICT',
        `O sinistro só podia ser excluído nas primeiras ${ISSUE_UNDO_HOURS} horas. Marque como desistência se ele não vai seguir.`,
      );
    }
    await db.delete(insuranceClaims).where(eq(insuranceClaims.id, item.id));
    return reply.status(204).send();
  });
};
