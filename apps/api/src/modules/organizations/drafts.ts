import { and, count, desc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  acceptBuildingDraftInput,
  BUILDING_DRAFT_DAYS,
  buildingInviteTokenInput,
  buildingNameKey,
  buildingsMatch,
  createBuildingDraftInput,
  DECLINE_REASONS,
  declineBuildingDraftInput,
  defaultFeatures,
  DRAFT_CONTACT_RETENTION_DAYS,
  draftUnitsCount,
  MAX_DRAFTS_PER_DAY,
  MAX_PENDING_DRAFTS,
  orgCan,
  todayIn,
  unitsByFloor,
  updateBuildingDraftInput,
  type BuildingDraft,
  type BuildingDraftData,
  type BuildingDraftStatus,
  type BuildingInvitePreview,
  type DeclineReason,
  type ManagementAccess,
  type OrgRole,
  type OwnBuildingOption,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  buildingDrafts,
  buildingManagements,
  buildingUnits,
  organizationMembers,
  organizations,
  properties,
  propertyMembers,
  users,
  type BuildingDraftRow,
} from '../../db/schema';
import { audit } from '../../lib/audit';
import { generateToken, hashToken } from '../../lib/crypto';
import { buildingDraftAnsweredMessage, buildingDraftInviteMessage } from '../../lib/email-templates';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { addCatalogTasks } from '../properties/service';
import { activeManagement, endManagement, requireOrgMember, syncManagementAccess } from './service';

const idParams = z.object({ id: z.uuid() });
const MAX_SENDS = 5;
const DAY = 24 * 60 * 60 * 1000;
const INVALID = 'Este convite expirou, foi cancelado ou já foi respondido.';

function statusOf(row: BuildingDraftRow, now = new Date()): BuildingDraftStatus {
  if (row.status === 'pending' && row.expiresAt <= now) return 'expired';
  return row.status as BuildingDraftStatus;
}
function dedupeKey(d: BuildingDraftData) {
  return buildingNameKey(d.name, d.city);
}
function toDraft(row: BuildingDraftRow & { createdByName?: string | null }, showContact: boolean): BuildingDraft {
  return {
    id: row.id,
    data: row.data,
    unitsCount: draftUnitsCount(row.data.units),
    status: statusOf(row),
    managerName: showContact ? row.managerName : null,
    managerEmail: showContact ? row.managerEmail : null,
    proposedAccess: row.proposedAccess as ManagementAccess,
    message: row.message,
    expiresAt: row.expiresAt.toISOString(),
    sentCount: row.sentCount,
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByName ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
    declineReason: (row.declineReason as DeclineReason | null) ?? null,
    buildingId: row.buildingId,
    linkedExisting: row.linkedExisting,
  };
}

/** Compara valores do jsonb sem depender da ordem das chaves. */
function stable(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (typeof v !== 'object') return JSON.stringify(v);
  return `{${Object.keys(v as object)
    .sort()
    .map((k) => `${k}:${stable((v as Record<string, unknown>)[k])}`)
    .join(',')}}`;
}

/** Pré-cadastros abertos: ainda aceitam correção, reenvio e cancelamento. */
const openDraft = () => eq(buildingDrafts.status, 'pending');

/**
 * Contato do síndico de convites vencidos há mais de 30 dias sem reenvio: o pré-cadastro fecha
 * como expirado e o nome e o e-mail somem (job diário).
 */
export async function closeExpiredDrafts(db: Db, now = new Date()) {
  const closed = await db
    .update(buildingDrafts)
    .set({ status: 'expired', endedAt: now, managerName: null, managerEmail: null, tokenHash: null })
    .where(and(openDraft(), lt(buildingDrafts.expiresAt, new Date(now.getTime() - DRAFT_CONTACT_RETENTION_DAYS * DAY))))
    .returning({ id: buildingDrafts.id });
  return closed.length;
}

/**
 * Pré-cadastro de edifício pela administradora, com convite ao síndico (docs/ADMINISTRADORAS.md §8).
 * Até o aceite não existe imóvel: a administradora só vê o que ela mesma informou.
 */
export const buildingDraftRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, mailer, config } = app;
  const carteira = `${config.APP_URL}/app/carteira?aba=edificios`;

  async function sendInvite(row: BuildingDraftRow, token: string, inviterName: string) {
    const org = await db.query.organizations.findFirst({ where: eq(organizations.id, row.organizationId) });
    const url = `${config.APP_URL}/convite-edificio?token=${encodeURIComponent(token)}`;
    await mailer.send(
      buildingDraftInviteMessage(row.managerEmail!, row.managerName ?? '', inviterName, org?.name ?? '', row.data.name, row.message, url),
    );
  }

  async function notifyAdmins(organizationId: string, buildingName: string, accepted: boolean, detail: string) {
    const admins = await db
      .select({ email: users.email })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(and(eq(organizationMembers.organizationId, organizationId), eq(organizationMembers.role, 'admin')));
    for (const a of admins) await mailer.send(buildingDraftAnsweredMessage(a.email, buildingName, accepted, detail, carteira));
  }

  /** Mesmo prédio já na carteira (vínculo ativo) ou já pré-cadastrado: avisa antes de duplicar. */
  async function requireNotDuplicate(organizationId: string, data: BuildingDraftData, exceptId?: string) {
    const active = await db
      .select({ name: properties.name, city: properties.city, street: properties.street, streetNumber: properties.streetNumber })
      .from(buildingManagements)
      .innerJoin(properties, and(eq(properties.id, buildingManagements.buildingId), isNull(properties.deletedAt)))
      .where(and(eq(buildingManagements.organizationId, organizationId), isNull(buildingManagements.endedAt)));
    if (active.some((b) => buildingsMatch(b, data))) {
      throw new AppError('CONFLICT', 'Este edifício já está na carteira. Confira a lista de edifícios.');
    }
    const pending = await db
      .select({ id: buildingDrafts.id, data: buildingDrafts.data })
      .from(buildingDrafts)
      .where(and(eq(buildingDrafts.organizationId, organizationId), openDraft()));
    if (pending.some((p) => p.id !== exceptId && buildingsMatch(p.data, data))) {
      throw new AppError('CONFLICT', 'Já existe um pré-cadastro deste edifício. Corrija ou reenvie o convite dele.');
    }
  }

  async function loadDraftForOrgAdmin(userId: string, id: string) {
    const row = await db.query.buildingDrafts.findFirst({ where: eq(buildingDrafts.id, id) });
    if (!row) throw errors.notFound('Pré-cadastro não encontrado.');
    await requireOrgMember(db, userId, row.organizationId, 'org.buildings');
    return row;
  }

  await app.register(async (instance) => {
    const scoped = instance.withTypeProvider<ZodTypeProvider>();
    scoped.addHook('onRequest', requireAuth);

    scoped.get('/organizations/:id/building-drafts', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const { role } = await requireOrgMember(db, user.id, req.params.id);
      const rows = await db
        .select({ draft: buildingDrafts, createdByName: users.name })
        .from(buildingDrafts)
        .leftJoin(users, eq(users.id, buildingDrafts.createdById))
        .where(eq(buildingDrafts.organizationId, req.params.id))
        .orderBy(sql`case ${buildingDrafts.status} when 'pending' then 0 else 1 end`, desc(buildingDrafts.updatedAt))
        .limit(300);
      const admin = orgCan(role as OrgRole, 'org.buildings');
      return { drafts: rows.map((r) => toDraft({ ...r.draft, createdByName: r.createdByName }, admin)) };
    });

    scoped.post('/organizations/:id/building-drafts', { schema: { params: idParams, body: createBuildingDraftInput } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const { org } = await requireOrgMember(db, user.id, req.params.id, 'org.buildings');
      const input = req.body;
      if (input.managerEmail === user.email) {
        throw new AppError('VALIDATION_ERROR', 'O convite vai para o síndico, não para você.', { managerEmail: 'Use o e-mail do síndico.' });
      }
      await requireNotDuplicate(org.id, input.data);
      const token = generateToken();
      const created = await db.transaction(async (tx) => {
        await tx.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, org.id)).for('update');
        const [open] = await tx.select({ n: count() }).from(buildingDrafts).where(and(eq(buildingDrafts.organizationId, org.id), openDraft()));
        if ((open?.n ?? 0) >= MAX_PENDING_DRAFTS) throw errors.forbidden(`Limite de ${MAX_PENDING_DRAFTS} pré-cadastros abertos.`);
        const today = await tx.$count(
          buildingDrafts,
          and(eq(buildingDrafts.organizationId, org.id), gt(buildingDrafts.createdAt, sql`now() - interval '1 day'`)),
        );
        if (today >= MAX_DRAFTS_PER_DAY) throw errors.rateLimited('Limite de pré-cadastros por hoje. Tente de novo amanhã.');
        const [row] = await tx
          .insert(buildingDrafts)
          .values({
            organizationId: org.id,
            data: input.data,
            dedupeKey: dedupeKey(input.data),
            managerName: input.managerName,
            managerEmail: input.managerEmail,
            proposedAccess: input.proposedAccess,
            message: input.message ?? null,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + BUILDING_DRAFT_DAYS * DAY),
            createdById: user.id,
          })
          .onConflictDoNothing()
          .returning();
        if (!row) throw new AppError('CONFLICT', 'Já existe um pré-cadastro deste edifício. Corrija ou reenvie o convite dele.');
        return row;
      });
      await sendInvite(created, token, user.name);
      await audit(db, req, 'building_draft_created', { userId: user.id, subject: created.id, metadata: { organizationId: org.id } });
      return reply.status(201).send({ draft: toDraft({ ...created, createdByName: user.name }, true) });
    });

    /**
     * Corrige os dados. Mudar o e-mail do síndico gera outro link (o anterior deixa de valer) e
     * manda o convite para o novo endereço; os outros dados aparecem corrigidos no mesmo link.
     */
    scoped.patch('/building-drafts/:id', { schema: { params: idParams, body: updateBuildingDraftInput } }, async (req) => {
      const { user } = currentAuth(req);
      const row = await loadDraftForOrgAdmin(user.id, req.params.id);
      if (row.status !== 'pending') throw new AppError('CONFLICT', 'Este pré-cadastro já foi encerrado.');
      const b = req.body;
      const data = b.data ?? row.data;
      if (b.data) await requireNotDuplicate(row.organizationId, data, row.id);
      const emailChanged = b.managerEmail !== undefined && b.managerEmail !== row.managerEmail;
      if (b.managerEmail === user.email) throw new AppError('VALIDATION_ERROR', 'O convite vai para o síndico, não para você.');
      const token = emailChanged ? generateToken() : null;
      if (emailChanged && row.sentCount >= MAX_SENDS) throw errors.forbidden('Este convite já foi enviado muitas vezes. Cancele e faça outro pré-cadastro.');
      const [updated] = await db
        .update(buildingDrafts)
        .set({
          data,
          dedupeKey: dedupeKey(data),
          ...(b.managerName !== undefined && { managerName: b.managerName }),
          ...(b.managerEmail !== undefined && { managerEmail: b.managerEmail }),
          ...(b.proposedAccess !== undefined && { proposedAccess: b.proposedAccess }),
          ...(b.message !== undefined && { message: b.message ?? null }),
          ...(token && {
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + BUILDING_DRAFT_DAYS * DAY),
            sentCount: row.sentCount + 1,
          }),
        })
        .where(and(eq(buildingDrafts.id, row.id), openDraft()))
        .returning();
      if (!updated) throw new AppError('CONFLICT', 'Este pré-cadastro já foi encerrado.');
      if (token) await sendInvite(updated, token, user.name);
      await audit(db, req, 'building_draft_updated', {
        userId: user.id,
        subject: row.id,
        metadata: { fields: Object.keys(b), newLink: Boolean(token) },
      });
      return { draft: toDraft(updated, true) };
    });

    /** Reenvia com outro link e prazo novo (vale também para o convite expirado). */
    scoped.post('/building-drafts/:id/resend', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const row = await loadDraftForOrgAdmin(user.id, req.params.id);
      if (row.status !== 'pending' || !row.managerEmail) throw new AppError('CONFLICT', 'Este pré-cadastro já foi encerrado.');
      if (row.sentCount >= MAX_SENDS) throw errors.forbidden('Este convite já foi enviado muitas vezes. Cancele e faça outro pré-cadastro.');
      const token = generateToken();
      const [updated] = await db
        .update(buildingDrafts)
        .set({ tokenHash: hashToken(token), expiresAt: new Date(Date.now() + BUILDING_DRAFT_DAYS * DAY), sentCount: row.sentCount + 1 })
        .where(and(eq(buildingDrafts.id, row.id), openDraft()))
        .returning();
      if (!updated) throw new AppError('CONFLICT', 'Este pré-cadastro já foi encerrado.');
      await sendInvite(updated, token, user.name);
      await audit(db, req, 'building_draft_resent', { userId: user.id, subject: row.id, metadata: { sentCount: updated.sentCount } });
      return { draft: toDraft(updated, true) };
    });

    /** Cancela: o link deixa de valer e o contato do síndico é apagado. */
    scoped.delete('/building-drafts/:id', { schema: { params: idParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const row = await loadDraftForOrgAdmin(user.id, req.params.id);
      const [ended] = await db
        .update(buildingDrafts)
        .set({ status: 'canceled', endedAt: new Date(), canceledById: user.id, tokenHash: null, managerName: null, managerEmail: null })
        .where(and(eq(buildingDrafts.id, row.id), openDraft()))
        .returning();
      if (!ended) throw new AppError('CONFLICT', 'Este pré-cadastro já foi encerrado.');
      await audit(db, req, 'building_draft_canceled', { userId: user.id, subject: row.id });
      return reply.status(204).send();
    });

    /**
     * O síndico aceita: cria o edifício com os dados conferidos (ou usa um que já é dele no Zelo),
     * fica como dono e autoriza a administradora no nível que escolheu.
     */
    scoped.post(
      '/building-invites/accept',
      { schema: { body: acceptBuildingDraftInput }, config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
      async (req) => {
        const { user } = currentAuth(req);
        const input = req.body;
        const today = todayIn(user.timezone);
        const result = await db.transaction(async (tx) => {
          const [draft] = await tx
            .select()
            .from(buildingDrafts)
            .where(eq(buildingDrafts.tokenHash, hashToken(input.token)))
            .for('update');
          if (!draft || statusOf(draft) !== 'pending') throw new AppError('INVALID_TOKEN', INVALID);
          if (draft.managerEmail !== user.email) {
            throw errors.forbidden(`Este convite foi enviado para ${draft.managerEmail}. Entre com a conta desse e-mail para responder.`);
          }
          const [org] = await tx.select().from(organizations).where(eq(organizations.id, draft.organizationId)).for('update');
          if (!org) throw new AppError('INVALID_TOKEN', INVALID);

          let buildingId: string;
          let replaced: string | null = null;
          const changed: string[] = [];
          if (input.target.mode === 'new') {
            const owned = await tx.$count(propertyMembers, eq(propertyMembers.userId, user.id));
            if (owned >= 50) throw errors.forbidden('Limite de 50 imóveis por conta atingido.');
            const d = input.target.data;
            for (const k of Object.keys(d) as (keyof BuildingDraftData)[]) {
              if (stable(d[k]) !== stable(draft.data[k])) changed.push(k);
            }
            const [created] = await tx
              .insert(properties)
              .values({
                name: d.name,
                kind: 'building',
                city: d.city ?? null,
                state: d.state ?? null,
                builtYear: d.builtYear ?? null,
                street: d.street ?? null,
                streetNumber: d.streetNumber ?? null,
                neighborhood: d.neighborhood ?? null,
                postalCode: d.postalCode ?? null,
                features: defaultFeatures('building'),
                createdById: user.id,
              })
              .returning();
            await tx.insert(propertyMembers).values({ propertyId: created!.id, userId: user.id, role: 'owner' });
            await addCatalogTasks(tx, created!, today);
            if (d.units) {
              const units = unitsByFloor(d.units.fromFloor, d.units.toFloor, d.units.perFloor);
              await tx.insert(buildingUnits).values(units.map((u) => ({ buildingId: created!.id, label: u.label, floor: u.floor }))).onConflictDoNothing();
            }
            buildingId = created!.id;
          } else {
            // Edifício que já existe no Zelo: só o síndico dele pode usá-lo; o histórico fica como está.
            const [mine] = await tx
              .select({ id: properties.id })
              .from(propertyMembers)
              .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
              .where(
                and(
                  eq(propertyMembers.propertyId, input.target.buildingId),
                  eq(propertyMembers.userId, user.id),
                  eq(propertyMembers.role, 'owner'),
                  eq(properties.kind, 'building'),
                  isNull(properties.deletedAt),
                ),
              )
              .for('update', { of: properties });
            if (!mine) throw errors.notFound('Edifício não encontrado entre os seus.');
            buildingId = mine.id;
            const current = await activeManagement(tx, buildingId);
            if (current?.organizationId === org.id) {
              await tx.update(buildingManagements).set({ access: input.access, draftId: draft.id }).where(eq(buildingManagements.id, current.id));
              await syncManagementAccess(tx, current.id);
            } else if (current) {
              replaced = current.organizationName;
              await endManagement(tx, current.id, user.id, 'replaced');
            }
          }
          const current = await activeManagement(tx, buildingId);
          if (!current) {
            const [m] = await tx
              .insert(buildingManagements)
              .values({ buildingId, organizationId: org.id, organizationName: org.name, access: input.access, grantedById: user.id, draftId: draft.id })
              .returning();
            await syncManagementAccess(tx, m!.id);
          }
          await tx
            .update(buildingDrafts)
            .set({
              status: 'accepted',
              endedAt: new Date(),
              acceptedById: user.id,
              buildingId,
              linkedExisting: input.target.mode === 'existing',
              tokenHash: null,
              // O síndico agora é uma conta do Zelo, dona do edifício: o contato dado pela administradora sai.
              managerName: null,
              managerEmail: null,
            })
            .where(eq(buildingDrafts.id, draft.id));
          return { buildingId, draft, org, changed, replaced };
        });
        await audit(db, req, 'building_draft_accepted', {
          userId: user.id,
          subject: result.buildingId,
          metadata: {
            draftId: result.draft.id,
            organizationId: result.org.id,
            mode: input.target.mode,
            access: input.access,
            corrected: result.changed,
            replaced: result.replaced,
            // A declaração fica registrada; não é prova de representação legal (docs/ADMINISTRADORAS.md §8).
            declaration: 'síndico ou autorizado pelo condomínio',
          },
        });
        await audit(db, req, 'building_management_granted', {
          userId: user.id,
          subject: result.buildingId,
          metadata: { organizationId: result.org.id, access: input.access, fromDraft: result.draft.id },
        });
        await notifyAdmins(
          result.org.id,
          result.draft.data.name,
          true,
          input.access === 'editor' ? 'com acesso de gestão' : 'com acesso só de consulta',
        );
        return { buildingId: result.buildingId };
      },
    );
  });

  // -------------------------------------------------------------------------
  // Sem login: a prévia e a recusa, só com o token do e-mail
  // -------------------------------------------------------------------------

  app.get(
    '/building-invites/preview',
    { schema: { querystring: buildingInviteTokenInput }, config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } },
    async (req): Promise<{ invite: BuildingInvitePreview }> => {
      const [row] = await db
        .select({ draft: buildingDrafts, org: organizations, invitedByName: users.name })
        .from(buildingDrafts)
        .innerJoin(organizations, eq(organizations.id, buildingDrafts.organizationId))
        .leftJoin(users, eq(users.id, buildingDrafts.createdById))
        .where(eq(buildingDrafts.tokenHash, hashToken(req.query.token)));
      if (!row || statusOf(row.draft) !== 'pending') throw new AppError('INVALID_TOKEN', INVALID);
      const d = row.draft;
      // Os edifícios de que a pessoa já é síndica no Zelo: só para ela, logada com o e-mail convidado.
      let ownBuildings: OwnBuildingOption[] | null = null;
      if (req.auth && req.auth.user.email === d.managerEmail) {
        const mine = await db
          .select({
            id: properties.id,
            name: properties.name,
            city: properties.city,
            state: properties.state,
            street: properties.street,
            streetNumber: properties.streetNumber,
            currentOrganization: buildingManagements.organizationName,
          })
          .from(propertyMembers)
          .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
          .leftJoin(buildingManagements, and(eq(buildingManagements.buildingId, properties.id), isNull(buildingManagements.endedAt)))
          .where(
            and(
              eq(propertyMembers.userId, req.auth.user.id),
              eq(propertyMembers.role, 'owner'),
              eq(properties.kind, 'building'),
              isNull(properties.deletedAt),
            ),
          );
        ownBuildings = mine
          .map((b) => ({
            id: b.id,
            name: b.name,
            city: b.city,
            state: b.state,
            match: buildingsMatch(b, d.data),
            currentOrganization: b.currentOrganization,
          }))
          .sort((a, b) => Number(b.match) - Number(a.match));
      }
      return {
        invite: {
          organizationName: row.org.name,
          organizationTaxId: row.org.taxId,
          invitedByName: row.invitedByName,
          email: d.managerEmail ?? '',
          data: d.data,
          unitsCount: draftUnitsCount(d.data.units),
          proposedAccess: d.proposedAccess as ManagementAccess,
          message: d.message,
          expiresAt: d.expiresAt.toISOString(),
          ownBuildings,
        },
      };
    },
  );

  /** Recusar não pede conta: quem recebeu o e-mail por engano também precisa poder dizer não. */
  app.post(
    '/building-invites/decline',
    { schema: { body: declineBuildingDraftInput }, config: { rateLimit: { max: 20, timeWindow: '15 minutes' } } },
    async (req) => {
      const [ended] = await db
        .update(buildingDrafts)
        .set({
          status: 'declined',
          declineReason: req.body.reason,
          endedAt: new Date(),
          tokenHash: null,
          managerName: null,
          managerEmail: null,
        })
        .where(and(eq(buildingDrafts.tokenHash, hashToken(req.body.token)), openDraft(), gt(buildingDrafts.expiresAt, new Date())))
        .returning();
      if (!ended) throw new AppError('INVALID_TOKEN', INVALID);
      await audit(db, req, 'building_draft_declined', {
        userId: req.auth?.user.id ?? null,
        subject: ended.id,
        metadata: { organizationId: ended.organizationId, reason: req.body.reason },
      });
      await notifyAdmins(ended.organizationId, ended.data.name, false, DECLINE_REASONS[req.body.reason].toLowerCase());
      return { ok: true };
    },
  );
};
