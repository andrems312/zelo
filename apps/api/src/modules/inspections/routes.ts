import { and, desc, eq, inArray, isNotNull, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  can,
  categoryForItem,
  needsRisk,
  registryLabel,
  RISK_LEVELS,
  RISK_PRIORITY,
  RISKS_THAT_OPEN_ISSUES,
  todayIn,
  type Council,
  type ItemCondition,
  type InspectionKind,
  type RiskLevel,
  inspectionAckInput,
  inspectionInput,
  inspectionItemInput,
  INSPECTION_KINDS,
  MAX_INSPECTIONS_PER_PROPERTY,
  MAX_ITEMS_PER_INSPECTION,
  updateInspectionInput,
  updateInspectionItemInput,
} from '@zelo/shared';
import { attachments, inspectionItems, inspections, issues, leases, professionalProfiles, properties, rooms, type InspectionRow } from '../../db/schema';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { readAll } from '../dossiers/routes';
import { logIssueEvent } from '../issues/routes';
import { refreshIssueAlerts } from '../notifications/issue-alerts';
import { propertyIdentity } from '../properties/service';
import { renderInspectionPdf } from './pdf';
import { computeFingerprint, initialItems, isReopenable, loadInspectionDetail, loadInspections } from './service';

const idParams = z.object({ id: z.uuid() });
const MAX_PDF_PHOTOS = 120;

export const inspectionRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  /**
   * Acesso a uma vistoria. Quem vê (ou edita) as vistorias do imóvel passa direto; o inquilino vê
   * só as finalizadas do contrato dele, e as outras não existem para ele (404).
   */
  async function requireInspection(userId: string, id: string, mode: 'view' | 'edit') {
    const row = await db.query.inspections.findFirst({ where: eq(inspections.id, id) });
    const { item, role } = await requireItemPermission(db, userId, row, 'property.view', 'Vistoria não encontrada.');
    if (can(role, mode === 'view' ? 'inspections.view' : 'inspections.edit')) return { item, tenant: false };
    if (can(role, 'tenancy.view')) {
      if (mode === 'view' && item.status === 'done' && (await isTenantOf(userId, item.leaseId))) return { item, tenant: true };
      throw errors.notFound('Vistoria não encontrada.');
    }
    throw errors.forbidden('Você tem acesso só de leitura a este imóvel.');
  }

  async function isTenantOf(userId: string, leaseId: string | null) {
    if (!leaseId) return false;
    const lease = await db.query.leases.findFirst({ where: eq(leases.id, leaseId), columns: { tenantUserId: true } });
    return lease?.tenantUserId === userId;
  }

  function assertDraft(i: Pick<InspectionRow, 'status'>) {
    if (i.status !== 'draft') throw new AppError('CONFLICT', 'A vistoria já foi finalizada. Reabra para mudar.');
  }

  async function lockDraft(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) {
    const [current] = await tx.select().from(inspections).where(eq(inspections.id, id)).for('update');
    if (!current) throw errors.notFound('Vistoria não encontrada.');
    assertDraft(current);
    return current;
  }

  async function requireItem(userId: string, id: string) {
    const item = await db.query.inspectionItems.findFirst({ where: eq(inspectionItems.id, id) });
    if (!item) throw errors.notFound('Item não encontrado.');
    const { item: inspection } = await requireInspection(userId, item.inspectionId, 'edit');
    return { item, inspection };
  }

  async function detail(id: string) {
    return (await loadInspectionDetail(db, id))!;
  }

  app.get('/properties/:id/inspections', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'inspections.view');
    return { inspections: await loadInspections(db, eq(inspections.propertyId, req.params.id)) };
  });

  app.post('/properties/:id/inspections', { schema: { params: idParams, body: inspectionInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'inspections.edit');
    if ((await db.$count(inspections, eq(inspections.propertyId, propertyId))) >= MAX_INSPECTIONS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_INSPECTIONS_PER_PROPERTY} vistorias por imóvel atingido.`);
    }
    const b = req.body;
    const technical = b.kind === 'technical';
    // O laudo é do imóvel, não de um contrato.
    if (technical && b.leaseId) throw new AppError('VALIDATION_ERROR', 'A inspeção técnica não é ligada a um contrato.');
    // Quem tem perfil profissional assina o laudo: nome e registro vêm do perfil, se não vierem.
    const profile = technical ? await db.query.professionalProfiles.findFirst({ where: eq(professionalProfiles.userId, user.id) }) : undefined;
    const registry = profile ? registryLabel({ ...profile, council: profile.council as Council }) : null;
    const lease = b.leaseId
      ? await db.query.leases.findFirst({ where: and(eq(leases.id, b.leaseId), eq(leases.propertyId, propertyId)) })
      : undefined;
    if (b.leaseId && !lease) throw errors.notFound('Contrato não encontrado.');
    if (b.roomIds.length) {
      const found = await db.$count(rooms, and(eq(rooms.propertyId, propertyId), inArray(rooms.id, b.roomIds)));
      if (found !== new Set(b.roomIds).size) throw new AppError('VALIDATION_ERROR', 'Escolha ambientes deste imóvel.');
    }
    // A de saída repete os itens da de entrada do mesmo contrato, para comparar lado a lado.
    let fromId = b.fromInspectionId ?? null;
    if (fromId) {
      const from = await db.query.inspections.findFirst({
        where: and(eq(inspections.id, fromId), eq(inspections.propertyId, propertyId)),
        columns: { id: true },
      });
      if (!from) throw errors.notFound('Vistoria de origem não encontrada.');
    } else if (b.kind === 'move_out' && lease) {
      const entry = await db.query.inspections.findFirst({
        where: and(eq(inspections.leaseId, lease.id), eq(inspections.kind, 'move_in')),
        orderBy: [desc(sql`${inspections.status} = 'done'`), desc(inspections.performedOn)],
        columns: { id: true },
      });
      fromId = entry?.id ?? null;
    }
    const items = (await initialItems(db, propertyId, { roomIds: b.roomIds, fromInspectionId: fromId, technical })).slice(
      0,
      MAX_ITEMS_PER_INSPECTION,
    );

    const id = await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(inspections)
        .values({
          propertyId,
          leaseId: lease?.id ?? null,
          kind: b.kind,
          performedOn: b.performedOn,
          inspectorName: b.inspectorName ?? (technical ? user.name : null),
          technicalRegistry: technical ? (b.technicalRegistry ?? registry) : null,
          artNumber: technical ? (b.artNumber ?? null) : null,
          notes: b.notes ?? null,
          createdById: user.id,
        })
        .returning({ id: inspections.id });
      if (items.length) {
        await tx.insert(inspectionItems).values(items.map((it, position) => ({ ...it, inspectionId: row!.id, propertyId, position })));
      }
      return row!.id;
    });
    return reply.status(201).send({ inspection: await detail(id) });
  });

  app.get('/inspections/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, tenant } = await requireInspection(user.id, req.params.id, 'view');
    const inspection = await detail(item.id);
    // O inquilino não reabre nem compara pela vistoria do dono; só vê a dele.
    return { inspection: tenant ? { ...inspection, reopenable: false } : inspection };
  });

  app.patch('/inspections/:id', { schema: { params: idParams, body: updateInspectionInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'edit');
    const b = req.body;
    await db.transaction(async (tx) => {
      await lockDraft(tx, item.id);
      const patch: Partial<typeof inspections.$inferInsert> = {};
      if (b.performedOn !== undefined) patch.performedOn = b.performedOn;
      if (b.inspectorName !== undefined) patch.inspectorName = b.inspectorName ?? null;
      if (b.notes !== undefined) patch.notes = b.notes ?? null;
      if (item.kind === 'technical') {
        if (b.technicalRegistry !== undefined) patch.technicalRegistry = b.technicalRegistry ?? null;
        if (b.artNumber !== undefined) patch.artNumber = b.artNumber ?? null;
      }
      if (Object.keys(patch).length) await tx.update(inspections).set(patch).where(eq(inspections.id, item.id));
    });
    return { inspection: await detail(item.id) };
  });

  app.post('/inspections/:id/items', { schema: { params: idParams, body: inspectionItemInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'edit');
    const b = req.body;
    const room = b.roomId
      ? await db.query.rooms.findFirst({ where: and(eq(rooms.id, b.roomId), eq(rooms.propertyId, item.propertyId)) })
      : undefined;
    if (b.roomId && !room) throw new AppError('VALIDATION_ERROR', 'Escolha um ambiente deste imóvel.');
    const roomName = room?.name ?? b.roomName ?? 'Geral';
    await db.transaction(async (tx) => {
      await lockDraft(tx, item.id);
      if ((await tx.$count(inspectionItems, eq(inspectionItems.inspectionId, item.id))) >= MAX_ITEMS_PER_INSPECTION) {
        throw errors.forbidden(`Uma vistoria tem até ${MAX_ITEMS_PER_INSPECTION} itens.`);
      }
      // Entra no fim do ambiente (ou no fim da vistoria, num ambiente novo).
      const [last] = await tx
        .select({ at: max(inspectionItems.position) })
        .from(inspectionItems)
        .where(and(eq(inspectionItems.inspectionId, item.id), eq(inspectionItems.roomName, roomName)));
      const [end] = await tx.select({ at: max(inspectionItems.position) }).from(inspectionItems).where(eq(inspectionItems.inspectionId, item.id));
      const position = last?.at !== null && last?.at !== undefined ? last.at + 1 : (end?.at ?? -1) + 1;
      await tx
        .update(inspectionItems)
        .set({ position: sql`${inspectionItems.position} + 1` })
        .where(and(eq(inspectionItems.inspectionId, item.id), sql`${inspectionItems.position} >= ${position}`));
      await tx.insert(inspectionItems).values({
        inspectionId: item.id,
        propertyId: item.propertyId,
        roomId: room?.id ?? null,
        roomName,
        label: b.label,
        position,
      });
    });
    return reply.status(201).send({ inspection: await detail(item.id) });
  });

  app.patch('/inspection-items/:id', { schema: { params: idParams, body: updateInspectionItemInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, inspection } = await requireItem(user.id, req.params.id);
    const b = req.body;
    await db.transaction(async (tx) => {
      await lockDraft(tx, inspection.id);
      const patch: Partial<typeof inspectionItems.$inferInsert> = {};
      if (b.label !== undefined) patch.label = b.label;
      if (b.condition !== undefined) patch.condition = b.condition;
      if (b.notes !== undefined) patch.notes = b.notes ?? null;
      // Risco: só nos problemas da inspeção técnica. Item que deixa de ser problema perde o risco.
      const kind = inspection.kind as InspectionKind;
      const condition = (b.condition !== undefined ? b.condition : item.condition) as ItemCondition | null;
      if (b.risk !== undefined && b.risk !== null && !needsRisk(kind, condition)) {
        throw new AppError(
          'VALIDATION_ERROR',
          kind === 'technical' ? 'O risco vale só para itens regulares, danificados ou faltando.' : 'Esta vistoria não classifica risco.',
          { risk: 'Não se aplica a este item.' },
        );
      }
      if (b.risk !== undefined) patch.risk = b.risk;
      if (!needsRisk(kind, condition) && item.risk) patch.risk = null;
      if (Object.keys(patch).length) await tx.update(inspectionItems).set(patch).where(eq(inspectionItems.id, item.id));
    });
    const [updated] = (await detail(inspection.id)).items.filter((i) => i.id === item.id);
    return { item: updated };
  });

  app.delete('/inspection-items/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item, inspection } = await requireItem(user.id, req.params.id);
    await deleteWithFiles(db, storage, 'inspection_item_deleted', async (tx) => {
      await lockDraft(tx, inspection.id);
      const files = await tx.select({ key: attachments.storageKey }).from(attachments).where(eq(attachments.inspectionItemId, item.id));
      await tx.delete(inspectionItems).where(eq(inspectionItems.id, item.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });

  /** Finaliza: todos os itens avaliados, a impressão digital gravada e nada mais muda. */
  app.post('/inspections/:id/finalize', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'edit');
    await db.transaction(async (tx) => {
      await lockDraft(tx, item.id);
      const total = await tx.$count(inspectionItems, eq(inspectionItems.inspectionId, item.id));
      if (!total) throw new AppError('CONFLICT', 'A vistoria não tem nenhum item.');
      const missing = await tx.$count(inspectionItems, and(eq(inspectionItems.inspectionId, item.id), isNull(inspectionItems.condition)));
      if (missing) {
        throw new AppError(
          'CONFLICT',
          missing === 1 ? 'Falta avaliar 1 item. Use "Não se aplica" no que não existe.' : `Faltam avaliar ${missing} itens. Use "Não se aplica" no que não existe.`,
        );
      }
      if (item.kind === 'technical') {
        const unrated = await tx.$count(
          inspectionItems,
          and(eq(inspectionItems.inspectionId, item.id), inArray(inspectionItems.condition, ['fair', 'damaged', 'missing']), isNull(inspectionItems.risk)),
        );
        if (unrated) {
          throw new AppError(
            'CONFLICT',
            unrated === 1 ? 'Falta classificar o risco de 1 problema.' : `Falta classificar o risco de ${unrated} problemas.`,
          );
        }
      }
      const fingerprint = await computeFingerprint(tx, item.id);
      await tx
        .update(inspections)
        .set({ status: 'done', fingerprint, finalizedAt: new Date(), finalizedById: user.id })
        .where(eq(inspections.id, item.id));
    });
    return { inspection: await detail(item.id) };
  });

  /** Reabre para corrigir: só logo depois de finalizar e antes da ciência do inquilino. */
  app.post('/inspections/:id/reopen', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'edit');
    await db.transaction(async (tx) => {
      const [current] = await tx.select().from(inspections).where(eq(inspections.id, item.id)).for('update');
      // Do laudo já saíram solicitações: elas apontam para este conteúdo, que não muda mais.
      const linked = await tx.$count(inspectionItems, and(eq(inspectionItems.inspectionId, item.id), isNotNull(inspectionItems.issueId)));
      if (linked) throw new AppError('CONFLICT', 'Já foram abertas solicitações a partir deste laudo. Para corrigir, faça uma inspeção nova.');
      if (!current || !isReopenable(current)) {
        throw new AppError(
          'CONFLICT',
          current?.tenantAckAt
            ? 'O inquilino já deu ciência desta vistoria. Para registrar uma mudança, faça uma vistoria nova.'
            : 'Passou o prazo para reabrir. Para registrar uma mudança, faça uma vistoria nova.',
        );
      }
      await tx
        .update(inspections)
        .set({ status: 'draft', fingerprint: null, finalizedAt: null, finalizedById: null })
        .where(eq(inspections.id, item.id));
    });
    return { inspection: await detail(item.id) };
  });

  /**
   * Abre uma solicitação para cada problema crítico ou médio do laudo que ainda não tem uma. A
   * prioridade vem do risco; o mínimo fica no laudo, para acompanhar. Chamar de novo não duplica.
   */
  app.post('/inspections/:id/issues', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'edit');
    await requirePermission(db, user.id, item.propertyId, 'issues.edit');
    if (item.kind !== 'technical') throw new AppError('CONFLICT', 'Só a inspeção técnica abre solicitações a partir dos problemas.');
    if (item.status !== 'done') throw new AppError('CONFLICT', 'Finalize o laudo antes de abrir as solicitações.');
    const today = todayIn(user.timezone);
    const created = await db.transaction(async (tx) => {
      await tx.select({ id: inspections.id }).from(inspections).where(eq(inspections.id, item.id)).for('update');
      const pending = await tx
        .select()
        .from(inspectionItems)
        .where(
          and(
            eq(inspectionItems.inspectionId, item.id),
            inArray(inspectionItems.risk, [...RISKS_THAT_OPEN_ISSUES]),
            isNull(inspectionItems.issueId),
          ),
        )
        .orderBy(inspectionItems.position);
      const ids: string[] = [];
      for (const it of pending) {
        const risk = it.risk as RiskLevel;
        const [row] = await tx
          .insert(issues)
          .values({
            propertyId: item.propertyId,
            title: `${it.label} (${it.roomName})`.slice(0, 120),
            description: [
              `Apontado na inspeção técnica de ${item.performedOn.split('-').reverse().join('/')}, risco ${RISK_LEVELS[risk].toLowerCase()}.`,
              it.notes,
            ]
              .filter(Boolean)
              .join('\n\n'),
            category: categoryForItem(`${it.label} ${it.roomName}`),
            priority: RISK_PRIORITY[risk],
            requestedOn: today,
            status: 'open',
            roomId: it.roomId,
            kind: 'request',
            createdById: user.id,
          })
          .returning({ id: issues.id });
        await logIssueEvent(tx, row!.id, user.id, 'created');
        await tx.update(inspectionItems).set({ issueId: row!.id }).where(eq(inspectionItems.id, it.id));
        ids.push(row!.id);
      }
      return ids;
    });
    for (const id of created) await refreshIssueAlerts(db, id);
    return reply.status(created.length ? 201 : 200).send({ created: created.length, inspection: await detail(item.id) });
  });

  /** O inquilino dá ciência, com ressalvas se quiser ("o box já estava trincado"). */
  app.post('/inspections/:id/ack', { schema: { params: idParams, body: inspectionAckInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { item, tenant } = await requireInspection(user.id, req.params.id, 'view');
    if (!tenant) throw errors.forbidden('Só o inquilino do contrato dá ciência da vistoria.');
    const [updated] = await db
      .update(inspections)
      .set({ tenantAckAt: new Date(), tenantAckById: user.id, tenantAckNote: req.body.note ?? null })
      .where(and(eq(inspections.id, item.id), eq(inspections.status, 'done'), isNull(inspections.tenantAckAt)))
      .returning({ id: inspections.id });
    if (!updated) throw new AppError('CONFLICT', 'Você já deu ciência desta vistoria.');
    return { inspection: { ...(await detail(item.id)), reopenable: false } };
  });

  app.get('/inspections/:id/pdf', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'view');
    const [inspection, property] = await Promise.all([detail(item.id), db.query.properties.findFirst({ where: eq(properties.id, item.propertyId) })]);
    const photos = new Map<string, Buffer>();
    const allImages = inspection.items.flatMap((i) => i.attachments).filter((a) => a.mimeType.startsWith('image/'));
    const drawable = allImages.filter((a) => a.mimeType === 'image/jpeg' || a.mimeType === 'image/png');
    const images = drawable.slice(0, MAX_PDF_PHOTOS);
    const photosLeftOut = { format: allImages.length - drawable.length, limit: drawable.length - images.length, unreadable: 0 };
    if (images.length) {
      const rows = await db
        .select({ id: attachments.id, key: attachments.storageKey })
        .from(attachments)
        .where(inArray(attachments.id, images.map((a) => a.id)));
      for (const r of rows) {
        const data = await readAll(storage, r.key, 16 * 1024 * 1024);
        if (data) photos.set(r.id, data);
        else photosLeftOut.unreadable++;
      }
    }
    const pdf = await renderInspectionPdf({
      inspection,
      propertyName: property!.name,
      identity: propertyIdentity(property!),
      place: [property!.city, property!.state].filter(Boolean).join(' - '),
      photos,
      photosLeftOut,
      maxPhotos: MAX_PDF_PHOTOS,
      generatedAt: new Date(),
    });
    const name = `${inspection.kind === 'technical' ? 'laudo' : 'vistoria'}-${INSPECTION_KINDS[inspection.kind].toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '-')}-${inspection.performedOn}.pdf`;
    return reply
      .type('application/pdf')
      .header('content-disposition', `attachment; filename="${name}"`)
      .header('cache-control', 'private, no-store')
      .send(pdf);
  });

  /** Só o rascunho sai de vez; a finalizada fica como registro (pode ser reaberta no prazo). */
  app.delete('/inspections/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { item } = await requireInspection(user.id, req.params.id, 'edit');
    assertDraft(item);
    await deleteWithFiles(db, storage, 'inspection_deleted', async (tx) => {
      await lockDraft(tx, item.id);
      const files = await tx
        .select({ key: attachments.storageKey })
        .from(attachments)
        .innerJoin(inspectionItems, eq(inspectionItems.id, attachments.inspectionItemId))
        .where(eq(inspectionItems.inspectionId, item.id));
      await tx.delete(inspections).where(eq(inspections.id, item.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });

};
