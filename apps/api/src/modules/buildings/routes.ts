import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  bulkUnitsInput,
  MAX_MEETINGS_PER_BUILDING,
  meetingInput,
  updateMeetingInput,
  linkUnitInput,
  managerHandoverInput,
  MAX_ISSUES_PER_PROPERTY,
  MAX_UNITS_PER_BUILDING,
  residentIssueInput,
  todayIn,
  unitName,
  updateUnitInput,
  type UnitBuildingState,
} from '@zelo/shared';
import { buildingMeetings, buildingUnits, issues, properties, propertyDocuments, propertyMembers } from '../../db/schema';
import { requireItemPermission, requirePermission, type AccessOptions } from '../../lib/access';
import { audit } from '../../lib/audit';
import { AppError, errors } from '../../lib/errors';
import { queryBoolean } from '../../lib/sanitize';
import { sendAttachment } from '../../lib/send-file';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { logIssueEvent } from '../issues/routes';
import { refreshIssueAlerts } from '../notifications/issue-alerts';
import { notifyResidents, retractResidentNotices } from './notices';
import { healthHistory, snapshotBuilding } from './history';
import {
  activeLink,
  buildingHealth,
  buildingPanel,
  loadMeetings,
  codeExpiresAt,
  generateUnitCode,
  notExpiredCode,
  requireBuildingKind,
  residentFile,
  toBuildingUnit,
  unitCodeHash,
  unitCount,
} from './service';

const idParams = z.object({ id: z.uuid() });
const fileParams = z.object({ id: z.uuid(), fileId: z.uuid() });

const isUniqueViolation = (err: unknown) => (err as { code?: string }).code === '23505';

/**
 * Edifícios e unidades (docs/EDIFICIOS.md).
 *
 * - Lado do edifício: a gestão cadastra as unidades e gera os códigos de ligação. Vê de cada
 *   unidade só o rótulo e se está ligada.
 * - Lado da unidade: o dono liga a unidade com o código, e quem é da unidade vê o painel do
 *   edifício por aqui. Ninguém da unidade vira membro do edifício.
 */
export const buildingRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  /** Acesso ao edifício por uma unidade dele; unidade inexistente e de edifício alheio dão 404. */
  async function requireUnit(userId: string, unitId: string, permission: 'property.view' | 'property.edit', opts: AccessOptions = {}) {
    const unit = await db.query.buildingUnits.findFirst({ where: eq(buildingUnits.id, unitId) });
    if (!unit) throw errors.notFound('Unidade não encontrada.');
    try {
      await requirePermission(db, userId, unit.buildingId, permission, opts);
    } catch (err) {
      if ((err as { code?: string }).code === 'NOT_FOUND') throw errors.notFound('Unidade não encontrada.');
      throw err;
    }
    return unit;
  }

  /** A unidade (o imóvel da pessoa) tem de ser apartamento ou casa. */
  async function requireUnitProperty(userId: string, propertyId: string, permission: 'building.view' | 'building.link') {
    await requirePermission(db, userId, propertyId, permission);
    const [row] = await db.select({ kind: properties.kind }).from(properties).where(eq(properties.id, propertyId));
    if (row?.kind === 'building') throw new AppError('VALIDATION_ERROR', 'Um edifício não se liga a outro edifício.');
  }

  // -------------------------------------------------------------------------
  // Lado do edifício
  // -------------------------------------------------------------------------

  /** Saúde do edifício: cada área só aparece para quem vê aquilo no resto do Zelo. */
  app.get('/properties/:id/health', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const member = await requirePermission(db, user.id, req.params.id, 'property.view');
    await requireBuildingKind(db, req.params.id);
    return { health: await buildingHealth(db, req.params.id, member.role, todayIn(user.timezone)) };
  });

  /** A evolução semanal. Um edifício novo ganha o primeiro retrato na primeira consulta. */
  app.get('/properties/:id/health/history', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const member = await requirePermission(db, user.id, req.params.id, 'property.view');
    await requireBuildingKind(db, req.params.id);
    await snapshotBuilding(db, req.params.id);
    return { snapshots: await healthHistory(db, req.params.id, member.role, todayIn(user.timezone)) };
  });

  // Assembleias: o registro do que foi decidido (sem votação, quórum ou rateio).

  /** A ata tem de ser um documento deste mesmo edifício. */
  async function assertMeetingDocument(buildingId: string, documentId: string | null | undefined) {
    if (!documentId) return;
    const [doc] = await db
      .select({ id: propertyDocuments.id })
      .from(propertyDocuments)
      .where(and(eq(propertyDocuments.id, documentId), eq(propertyDocuments.propertyId, buildingId)));
    if (!doc) throw new AppError('VALIDATION_ERROR', 'Escolha uma ata guardada nos documentos deste edifício.');
  }

  async function requireMeeting(userId: string, id: string, permission: 'documents.view' | 'documents.edit') {
    const row = await db.query.buildingMeetings.findFirst({ where: eq(buildingMeetings.id, id) });
    const { item } = await requireItemPermission(db, userId, row, permission, 'Assembleia não encontrada.');
    return item;
  }

  app.get('/properties/:id/meetings', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'documents.view');
    await requireBuildingKind(db, req.params.id);
    return { meetings: await loadMeetings(db, eq(buildingMeetings.propertyId, req.params.id)) };
  });

  app.post('/properties/:id/meetings', { schema: { params: idParams, body: meetingInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const buildingId = req.params.id;
    await requirePermission(db, user.id, buildingId, 'documents.edit');
    await requireBuildingKind(db, buildingId);
    if ((await db.$count(buildingMeetings, eq(buildingMeetings.propertyId, buildingId))) >= MAX_MEETINGS_PER_BUILDING) {
      throw errors.forbidden(`O edifício atingiu o limite de ${MAX_MEETINGS_PER_BUILDING} assembleias.`);
    }
    if (req.body.heldOn > todayIn(user.timezone)) throw new AppError('VALIDATION_ERROR', 'Registre a assembleia depois que ela acontecer.');
    await assertMeetingDocument(buildingId, req.body.documentId);
    const row = await db.transaction(async (tx) => {
      const [inserted] = await tx
        .insert(buildingMeetings)
        .values({ ...req.body, propertyId: buildingId, createdById: user.id })
        .returning({ id: buildingMeetings.id });
      if (req.body.residentsVisible) {
        await notifyResidents(tx, { buildingId, actorId: user.id, meetingId: inserted!.id, heldOn: req.body.heldOn });
      }
      return inserted;
    });
    const [meeting] = await loadMeetings(db, eq(buildingMeetings.id, row!.id));
    return reply.status(201).send({ meeting });
  });

  app.patch('/meetings/:id', { schema: { params: idParams, body: updateMeetingInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireMeeting(user.id, req.params.id, 'documents.edit');
    if (req.body.heldOn && req.body.heldOn > todayIn(user.timezone)) {
      throw new AppError('VALIDATION_ERROR', 'Registre a assembleia depois que ela acontecer.');
    }
    await assertMeetingDocument(item.propertyId, req.body.documentId);
    await db.transaction(async (tx) => {
      await tx.update(buildingMeetings).set({ ...req.body, updatedAt: new Date() }).where(eq(buildingMeetings.id, item.id));
      if (req.body.residentsVisible === true && !item.residentsVisible) {
        await notifyResidents(tx, { buildingId: item.propertyId, actorId: user.id, meetingId: item.id, heldOn: req.body.heldOn ?? item.heldOn });
      } else if (req.body.residentsVisible === false && item.residentsVisible) {
        await retractResidentNotices(tx, { meetingId: item.id });
      }
    });
    const [meeting] = await loadMeetings(db, eq(buildingMeetings.id, item.id));
    return { meeting };
  });

  app.delete('/meetings/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireMeeting(user.id, req.params.id, 'documents.edit');
    await db.delete(buildingMeetings).where(eq(buildingMeetings.id, item.id));
    return reply.status(204).send();
  });

  app.get('/properties/:id/units', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'property.view');
    await requireBuildingKind(db, req.params.id);
    const rows = await db
      .select()
      .from(buildingUnits)
      .where(eq(buildingUnits.buildingId, req.params.id))
      .orderBy(asc(sql`coalesce(${buildingUnits.block}, '')`), asc(sql`length(${buildingUnits.label})`), asc(buildingUnits.label));
    const now = new Date();
    return { units: rows.map((r) => toBuildingUnit(r, now)) };
  });

  app.post('/properties/:id/units', { schema: { params: idParams, body: bulkUnitsInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const buildingId = req.params.id;
    await requirePermission(db, user.id, buildingId, 'property.edit');
    await requireBuildingKind(db, buildingId);
    const { units } = req.body;
    const seen = new Set<string>();
    for (const u of units) {
      const key = `${(u.block ?? '').toLowerCase()}|${u.label.toLowerCase()}`;
      if (seen.has(key)) throw new AppError('VALIDATION_ERROR', `A unidade "${unitName({ label: u.label, block: u.block ?? null })}" está repetida.`);
      seen.add(key);
    }
    if ((await unitCount(db, buildingId)) + units.length > MAX_UNITS_PER_BUILDING) {
      throw errors.forbidden(`Um edifício pode ter até ${MAX_UNITS_PER_BUILDING} unidades.`);
    }
    const rows = await db
      .insert(buildingUnits)
      .values(units.map((u) => ({ buildingId, label: u.label, block: u.block ?? null, floor: u.floor ?? null })))
      .onConflictDoNothing()
      .returning();
    return reply.status(201).send({ units: rows.map((r) => toBuildingUnit(r)), skipped: units.length - rows.length });
  });

  app.patch('/building-units/:id', { schema: { params: idParams, body: updateUnitInput } }, async (req) => {
    const { user } = currentAuth(req);
    const unit = await requireUnit(user.id, req.params.id, 'property.edit');
    const b = req.body;
    try {
      const [row] = await db
        .update(buildingUnits)
        .set({
          ...(b.label !== undefined && { label: b.label }),
          ...(b.block !== undefined && { block: b.block ?? null }),
          ...(b.floor !== undefined && { floor: b.floor ?? null }),
        })
        .where(eq(buildingUnits.id, unit.id))
        .returning();
      return { unit: toBuildingUnit(row!) };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError('CONFLICT', 'Já existe uma unidade com esse nome neste bloco.');
      throw err;
    }
  });

  /** Excluir a unidade desfaz a ligação; as solicitações que vieram dela continuam no edifício. */
  app.delete('/building-units/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const unit = await requireUnit(user.id, req.params.id, 'property.edit');
    await db.delete(buildingUnits).where(eq(buildingUnits.id, unit.id));
    if (unit.unitPropertyId) {
      await audit(db, req, 'building_unit_unlinked', { userId: user.id, subject: unit.buildingId, metadata: { by: 'building', deleted: true } });
    }
    return reply.status(204).send();
  });

  /**
   * Gera o código de ligação de uso único. Só o hash fica guardado: o código aparece uma vez,
   * para a gestão entregar ao morador. Gerar outro invalida o anterior.
   */
  app.post(
    '/building-units/:id/code',
    { schema: { params: idParams }, config: { rateLimit: { max: 200, timeWindow: '1 hour' } } },
    async (req) => {
      const { user } = currentAuth(req);
      const unit = await requireUnit(user.id, req.params.id, 'property.edit');
      if (unit.unitPropertyId) throw new AppError('CONFLICT', 'Esta unidade já está ligada. Desligue antes de gerar outro código.');
      const code = generateUnitCode();
      const now = new Date();
      await db.update(buildingUnits).set({ linkCodeHash: unitCodeHash(code), linkCodeCreatedAt: now }).where(eq(buildingUnits.id, unit.id));
      return { code, expiresAt: codeExpiresAt(now).toISOString() };
    },
  );

  app.delete('/building-units/:id/code', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const unit = await requireUnit(user.id, req.params.id, 'property.edit');
    await db.update(buildingUnits).set({ linkCodeHash: null, linkCodeCreatedAt: null }).where(eq(buildingUnits.id, unit.id));
    return reply.status(204).send();
  });

  /** A gestão desliga a unidade (ex.: ligada por engano): a pessoa deixa de ver o painel. */
  app.post('/building-units/:id/unlink', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const unit = await requireUnit(user.id, req.params.id, 'property.edit');
    const [row] = await db
      .update(buildingUnits)
      .set({ unitPropertyId: null, linkedAt: null, linkedById: null })
      .where(eq(buildingUnits.id, unit.id))
      .returning();
    if (unit.unitPropertyId) {
      await audit(db, req, 'building_unit_unlinked', { userId: user.id, subject: unit.buildingId, metadata: { by: 'building' } });
    }
    return { unit: toBuildingUnit(row!) };
  });

  /**
   * Troca de síndico. Não é venda: o condomínio é o mesmo, então o histórico inteiro continua
   * visível e nada é escondido de ninguém. A pessoa escolhida já precisa ter acesso ao edifício;
   * quem passa a gestão fica como "gestão" (e pode sair depois).
   */
  app.post('/properties/:id/manager-handover', { schema: { params: idParams, body: managerHandoverInput } }, async (req) => {
    const { user } = currentAuth(req);
    const buildingId = req.params.id;
    await requirePermission(db, user.id, buildingId, 'members.manage');
    await requireBuildingKind(db, buildingId);
    if (req.body.userId === user.id) throw new AppError('VALIDATION_ERROR', 'Você já é o síndico.');
    const target = await db.query.propertyMembers.findFirst({
      where: and(eq(propertyMembers.propertyId, buildingId), eq(propertyMembers.userId, req.body.userId)),
    });
    if (!target || target.role === 'owner') throw errors.notFound('Essa pessoa não tem acesso a este edifício.');
    // A equipe da administradora trabalha para o condomínio, mas o síndico é sempre alguém do condomínio.
    if (target.organizationId) {
      throw new AppError('CONFLICT', 'Quem tem acesso pela administradora não pode virar síndico. Convide a pessoa diretamente antes.');
    }
    await db.transaction(async (tx) => {
      // Primeiro sai o síndico atual: o edifício tem sempre um só.
      await tx
        .update(propertyMembers)
        .set({ role: 'editor' })
        .where(and(eq(propertyMembers.propertyId, buildingId), eq(propertyMembers.userId, user.id)));
      await tx
        .update(propertyMembers)
        .set({ role: 'owner' })
        .where(and(eq(propertyMembers.propertyId, buildingId), eq(propertyMembers.userId, target.userId), ne(propertyMembers.role, 'owner')));
    });
    await audit(db, req, 'building_manager_changed', {
      userId: user.id,
      subject: buildingId,
      metadata: { to: target.userId, previousRole: target.role },
    });
    return { ok: true };
  });

  // -------------------------------------------------------------------------
  // Lado da unidade
  // -------------------------------------------------------------------------

  app.get('/properties/:id/building', { schema: { params: idParams } }, async (req): Promise<{ building: UnitBuildingState }> => {
    const { user } = currentAuth(req);
    await requireUnitProperty(user.id, req.params.id, 'building.view');
    const link = await activeLink(db, req.params.id);
    if (!link) return { building: { linked: false } };
    return { building: { linked: true, ...(await buildingPanel(db, link, user.id, todayIn(user.timezone))) } };
  });

  app.post(
    '/properties/:id/building/link',
    { schema: { params: idParams, body: linkUnitInput }, config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (req) => {
      const { user } = currentAuth(req);
      const unitPropertyId = req.params.id;
      await requireUnitProperty(user.id, unitPropertyId, 'building.link');
      if (await activeLink(db, unitPropertyId)) throw new AppError('CONFLICT', 'Este imóvel já está ligado a um edifício. Desligue antes de usar outro código.');
      const invalid = () => new AppError('VALIDATION_ERROR', 'Código não encontrado ou vencido.', { code: 'Confira com a gestão do edifício.' });
      const [found] = await db
        .select({ unit: buildingUnits })
        .from(buildingUnits)
        .innerJoin(properties, eq(properties.id, buildingUnits.buildingId))
        .where(and(eq(buildingUnits.linkCodeHash, unitCodeHash(req.body.code)), notExpiredCode(), isNull(properties.deletedAt)));
      if (!found || found.unit.unitPropertyId || found.unit.buildingId === unitPropertyId) throw invalid();
      try {
        // Uso único: a condição no hash impede que dois pedidos usem o mesmo código.
        const [linked] = await db
          .update(buildingUnits)
          .set({ unitPropertyId, linkedAt: new Date(), linkedById: user.id, linkCodeHash: null, linkCodeCreatedAt: null })
          .where(and(eq(buildingUnits.id, found.unit.id), eq(buildingUnits.linkCodeHash, unitCodeHash(req.body.code)), isNull(buildingUnits.unitPropertyId)))
          .returning({ id: buildingUnits.id });
        if (!linked) throw invalid();
      } catch (err) {
        if (isUniqueViolation(err)) throw new AppError('CONFLICT', 'Este imóvel já está ligado a um edifício.');
        throw err;
      }
      await audit(db, req, 'building_unit_linked', { userId: user.id, subject: found.unit.buildingId, metadata: { unitProperty: unitPropertyId } });
      const link = await activeLink(db, unitPropertyId);
      return { building: { linked: true as const, ...(await buildingPanel(db, link!, user.id, todayIn(user.timezone))) } };
    },
  );

  app.delete('/properties/:id/building/link', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requireUnitProperty(user.id, req.params.id, 'building.link');
    const [row] = await db
      .update(buildingUnits)
      .set({ unitPropertyId: null, linkedAt: null, linkedById: null })
      .where(eq(buildingUnits.unitPropertyId, req.params.id))
      .returning({ buildingId: buildingUnits.buildingId });
    if (row) await audit(db, req, 'building_unit_unlinked', { userId: user.id, subject: row.buildingId, metadata: { by: 'unit' } });
    return reply.status(204).send();
  });

  /** Arquivo de um documento que a gestão liberou aos moradores. */
  app.get(
    '/properties/:id/building/files/:fileId',
    { schema: { params: fileParams, querystring: z.object({ download: queryBoolean }) } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      await requireUnitProperty(user.id, req.params.id, 'building.view');
      const link = await activeLink(db, req.params.id);
      const file = link ? await residentFile(db, link.building.id, req.params.fileId) : null;
      if (!file) throw errors.notFound('Arquivo não encontrado.');
      return sendAttachment(req, reply, storage, file, Boolean(req.query.download));
    },
  );

  /**
   * O morador comunica um problema das áreas comuns. A solicitação nasce no edifício, com a
   * unidade e o nome de quem abriu (o formulário avisa); prestador, data e situação ficam com a gestão.
   */
  app.post(
    '/properties/:id/building/issues',
    { schema: { params: idParams, body: residentIssueInput }, config: { rateLimit: { max: 20, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      await requireUnitProperty(user.id, req.params.id, 'building.view');
      const link = await activeLink(db, req.params.id);
      if (!link) throw new AppError('CONFLICT', 'Este imóvel não está ligado a um edifício.');
      const buildingId = link.building.id;
      if ((await db.$count(issues, eq(issues.propertyId, buildingId))) >= MAX_ISSUES_PER_PROPERTY) {
        throw errors.forbidden('O edifício atingiu o limite de solicitações. Fale com a gestão.');
      }
      const id = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(issues)
          .values({
            propertyId: buildingId,
            title: req.body.title,
            description: req.body.description ?? null,
            category: 'other',
            priority: 'normal',
            requestedOn: todayIn(user.timezone),
            status: 'open',
            kind: 'request',
            createdById: user.id,
            buildingUnitId: link.unit.id,
          })
          .returning({ id: issues.id });
        await logIssueEvent(tx, row!.id, user.id, 'created');
        return row!.id;
      });
      await refreshIssueAlerts(db, id);
      const panel = await buildingPanel(db, link, user.id, todayIn(user.timezone));
      return reply.status(201).send({ issue: panel.myIssues.find((i) => i.id === id) });
    },
  );
};
