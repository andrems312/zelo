import { randomUUID } from 'node:crypto';
import multipart from '@fastify/multipart';
import { and, eq, sum } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS_PER_ITEM,
  PROPERTY_STORAGE_QUOTA_BYTES,
  can,
  photoStageSchema,
  type MemberRole,
  type Permission,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, equipment, expenses, inspectionItems, inspections, issues, leases, renovations, serviceRecords } from '../../db/schema';
import { currentPeriodExpense } from '../finance/service';
import { assertWithinUndoWindow, logDocumentEvent, requireOpenDocument } from '../documents/routes';
import { requireItemPermission, requirePermission } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { cleanFilename, FileTooLargeError, sniffMimeType } from '../../lib/storage';
import { queryBoolean } from '../../lib/sanitize';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { assertNotSealed, toAttachment } from '../records/service';
import { logEquipmentEvent } from '../equipment/routes';
import { logIssueEvent } from '../issues/routes';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';

const idParams = z.object({ id: z.uuid() });
const COMPLEMENT_HINT = 'Ele fica junto do registro, fora do selo.';
const MB = 1024 * 1024;

/**
 * Registro aceita arquivo novo? Antes do selo, sim (entra no selo). Depois, também, como
 * comprovante complementar. Registro anulado não recebe mais nada: ele só existe para a
 * corrente de selos ficar completa.
 */
function assertAcceptsFiles(record: { voidedAt: Date | null }) {
  if (record.voidedAt) throw new AppError('CONFLICT', 'Este registro foi anulado e não recebe mais arquivos.');
}

type Target = {
  recordId?: string | null;
  equipmentId?: string | null;
  documentId?: string | null;
  issueId?: string | null;
  renovationId?: string | null;
  inspectionItemId?: string | null;
  expenseId?: string | null;
};

/**
 * O arquivo segue a permissão do item a que pertence: quem não vê os serviços não abre a nota
 * de um serviço, mesmo tendo o id. O inquilino alcança só as fotos das solicitações que abriu,
 * os arquivos dos equipamentos (o manual) e, para ver, as fotos das vistorias do contrato dele.
 * O comprovante de uma despesa segue o financeiro, e só no período do dono atual: depois de uma
 * venda, os da vendedora ficam com ela, como as próprias despesas.
 */
async function canReach(db: Db, role: MemberRole, userId: string, t: Target, mode: 'view' | 'edit'): Promise<boolean> {
  const need = (area: 'records' | 'equipment' | 'documents' | 'renovations') => can(role, `${area}.${mode}` as Permission);
  if (t.recordId) return need('records');
  if (t.equipmentId) return need('equipment');
  if (t.documentId) return need('documents');
  if (t.renovationId) return need('renovations');
  if (t.expenseId) {
    if (!can(role, `finance.${mode}` as Permission)) return false;
    return (await db.$count(expenses, and(eq(expenses.id, t.expenseId), currentPeriodExpense))) > 0;
  }
  if (t.issueId) {
    if (can(role, `issues.${mode}` as Permission)) return true;
    if (!can(role, 'issues.report')) return false;
    const issue = await db.query.issues.findFirst({ where: eq(issues.id, t.issueId), columns: { createdById: true } });
    return issue?.createdById === userId;
  }
  if (t.inspectionItemId) {
    if (can(role, `inspections.${mode}` as Permission)) return true;
    if (mode !== 'view' || !can(role, 'tenancy.view')) return false;
    const [row] = await db
      .select({ tenantUserId: leases.tenantUserId })
      .from(inspectionItems)
      .innerJoin(inspections, eq(inspections.id, inspectionItems.inspectionId))
      .innerJoin(leases, eq(leases.id, inspections.leaseId))
      .where(eq(inspectionItems.id, t.inspectionItemId));
    return row?.tenantUserId === userId;
  }
  return false;
}

/** Fotos e documentos de registros de serviço, de equipamentos, dos documentos do imóvel e de solicitações. */
export const attachmentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);
  await app.register(multipart, {
    limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 0, parts: 1, headerPairs: 100 },
  });

  /** Um arquivo por requisição: dá para mostrar o progresso e repetir só o que falhou. */
  app.post(
    '/properties/:id/attachments',
    {
      schema: {
        params: idParams,
        querystring: z
          .object({
            recordId: z.uuid().optional(),
            equipmentId: z.uuid().optional(),
            documentId: z.uuid().optional(),
            issueId: z.uuid().optional(),
            renovationId: z.uuid().optional(),
            inspectionItemId: z.uuid().optional(),
            expenseId: z.uuid().optional(),
            /** Etapa da foto de reforma (antes, durante, depois). */
            stage: photoStageSchema.optional(),
          })
          .refine((q) => [q.recordId, q.equipmentId, q.documentId, q.issueId, q.renovationId, q.inspectionItemId, q.expenseId].filter(Boolean).length === 1, {
            error: 'Informe o registro, o equipamento, o documento, a solicitação, a reforma, o item da vistoria ou a despesa.',
          }),
      },
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      const member = await requirePermission(db, user.id, propertyId, 'files.edit');
      const { recordId, equipmentId, documentId, issueId, renovationId, inspectionItemId, expenseId, stage } = req.query;
      if (!(await canReach(db, member.role, user.id, req.query, 'edit'))) {
        throw errors.forbidden('Você não pode juntar arquivos a este item.');
      }

      if (recordId) {
        const record = await db.query.serviceRecords.findFirst({
          where: and(eq(serviceRecords.id, recordId), eq(serviceRecords.propertyId, propertyId)),
        });
        if (!record) throw errors.notFound('Registro não encontrado.');
        assertAcceptsFiles(record);
      } else if (documentId) {
        await requireOpenDocument(db, propertyId, documentId);
      } else if (issueId) {
        const issue = await db.query.issues.findFirst({
          where: and(eq(issues.id, issueId), eq(issues.propertyId, propertyId)),
          columns: { id: true },
        });
        if (!issue) throw errors.notFound('Solicitação não encontrada.');
      } else if (renovationId) {
        const renovation = await db.query.renovations.findFirst({
          where: and(eq(renovations.id, renovationId), eq(renovations.propertyId, propertyId)),
          columns: { id: true, status: true },
        });
        if (!renovation) throw errors.notFound('Reforma não encontrada.');
        // Concluída: as fotos de antes e depois já foram para o serviço selado.
        if (renovation.status === 'done') {
          throw new AppError('CONFLICT', 'A reforma já foi concluída. Junte o arquivo ao serviço dela no Histórico.');
        }
      } else if (expenseId) {
        const found = await db.$count(expenses, and(eq(expenses.id, expenseId), eq(expenses.propertyId, propertyId)));
        if (!found) throw errors.notFound('Despesa não encontrada.');
      } else if (inspectionItemId) {
        const [found] = await db
          .select({ status: inspections.status })
          .from(inspectionItems)
          .innerJoin(inspections, eq(inspections.id, inspectionItems.inspectionId))
          .where(and(eq(inspectionItems.id, inspectionItemId), eq(inspectionItems.propertyId, propertyId)));
        if (!found) throw errors.notFound('Item da vistoria não encontrado.');
        // Finalizada, a vistoria tem impressão digital: mudar uma foto mudaria o que foi assinado.
        if (found.status !== 'draft') throw new AppError('CONFLICT', 'A vistoria já foi finalizada. Reabra para mudar as fotos.');
      } else {
        const item = await db.query.equipment.findFirst({
          where: and(eq(equipment.id, equipmentId!), eq(equipment.propertyId, propertyId)),
        });
        if (!item) throw errors.notFound('Equipamento não encontrado.');
      }

      const owner = recordId
        ? eq(attachments.recordId, recordId)
        : documentId
          ? eq(attachments.documentId, documentId)
          : issueId
            ? eq(attachments.issueId, issueId)
            : renovationId
              ? eq(attachments.renovationId, renovationId)
              : inspectionItemId
                ? eq(attachments.inspectionItemId, inspectionItemId)
                : expenseId
                  ? eq(attachments.expenseId, expenseId)
                  : eq(attachments.equipmentId, equipmentId!);
      if ((await db.$count(attachments, owner)) >= MAX_ATTACHMENTS_PER_ITEM) {
        throw new AppError('VALIDATION_ERROR', `Cada item aceita até ${MAX_ATTACHMENTS_PER_ITEM} arquivos.`);
      }
      const [usage] = await db
        .select({ bytes: sum(attachments.sizeBytes).mapWith(Number) })
        .from(attachments)
        .where(eq(attachments.propertyId, propertyId));
      const used = usage?.bytes ?? 0;
      if (used >= PROPERTY_STORAGE_QUOTA_BYTES) {
        throw new AppError('VALIDATION_ERROR', 'O espaço de arquivos deste imóvel acabou.');
      }

      const file = await req.file();
      if (!file) throw new AppError('VALIDATION_ERROR', 'Envie um arquivo.');

      const key = `properties/${propertyId}/${randomUUID()}`;
      let stored: Awaited<ReturnType<typeof storage.put>>;
      try {
        stored = await storage.put(key, file.file, MAX_ATTACHMENT_BYTES);
      } catch (err) {
        if (err instanceof FileTooLargeError || (err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') {
          throw new AppError('VALIDATION_ERROR', `O arquivo passa de ${MAX_ATTACHMENT_BYTES / MB} MB.`);
        }
        throw err;
      }

      const mimeType = sniffMimeType(stored.head);
      const problem = !mimeType
        ? 'Formato não aceito. Envie fotos (JPG, PNG, WebP) ou PDF.'
        : stored.sizeBytes === 0
          ? 'O arquivo está vazio.'
          : used + stored.sizeBytes > PROPERTY_STORAGE_QUOTA_BYTES
            ? 'O espaço de arquivos deste imóvel acabou.'
            : null;
      if (problem || !mimeType || !(ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType)) {
        await storage.delete(key);
        throw new AppError('VALIDATION_ERROR', problem ?? 'Formato não aceito.');
      }

      // A trava na linha do registro impede que ele seja selado enquanto o anexo entra:
      // o arquivo fica dentro do selo (chegou antes) ou fora dele (chegou depois), nunca no meio.
      const row = await db
        .transaction(async (tx) => {
          let afterSeal = false;
          if (recordId) {
            const [locked] = await tx
              .select({ sealedAt: serviceRecords.sealedAt, voidedAt: serviceRecords.voidedAt })
              .from(serviceRecords)
              .where(eq(serviceRecords.id, recordId))
              .for('update');
            if (!locked) throw errors.notFound('Registro não encontrado.');
            assertAcceptsFiles(locked);
            afterSeal = locked.sealedAt !== null;
          }
          const [inserted] = await tx
            .insert(attachments)
            .values({
              propertyId,
              recordId: recordId ?? null,
              equipmentId: equipmentId ?? null,
              documentId: documentId ?? null,
              issueId: issueId ?? null,
              renovationId: renovationId ?? null,
              inspectionItemId: inspectionItemId ?? null,
              expenseId: expenseId ?? null,
              stage: renovationId ? (stage ?? 'during') : null,
              filename: cleanFilename(file.filename, mimeType),
              mimeType,
              sizeBytes: stored.sizeBytes,
              sha256: stored.sha256,
              storageKey: key,
              uploadedById: user.id,
              addedAfterSeal: afterSeal,
            })
            .returning();
          if (equipmentId) await logEquipmentEvent(tx, equipmentId, user.id, 'file_added', { filename: inserted!.filename });
          if (documentId) await logDocumentEvent(tx, documentId, user.id, 'file_added', { filename: inserted!.filename });
          if (issueId) await logIssueEvent(tx, issueId, user.id, 'file_added', { filename: inserted!.filename });
          return inserted!;
        })
        .catch(async (err: unknown) => {
          await storage.delete(key);
          throw err;
        });
      return reply.status(201).send({ attachment: toAttachment(row) });
    },
  );

  app.get(
    '/attachments/:id',
    { schema: { params: idParams, querystring: z.object({ download: queryBoolean }) } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const row = await db.query.attachments.findFirst({ where: eq(attachments.id, req.params.id) });
      const { item, role, historyUntil } = await requireItemPermission(db, user.id, row, 'files.view', 'Arquivo não encontrado.', {
        history: true,
      });
      if (!(await canReach(db, role, user.id, item, 'view'))) throw errors.notFound('Arquivo não encontrado.');
      // Ex-proprietário: só os arquivos dos serviços registrados até a venda.
      if (historyUntil) {
        const record = item.recordId
          ? await db.query.serviceRecords.findFirst({ where: eq(serviceRecords.id, item.recordId), columns: { createdAt: true } })
          : undefined;
        if (!record || record.createdAt >= historyUntil || item.createdAt >= historyUntil) {
          throw errors.notFound('Arquivo não encontrado.');
        }
      }

      const etag = `"${item.sha256}"`;
      reply
        .header('etag', etag)
        // O conteúdo de um anexo nunca muda (o id é novo a cada envio).
        .header('cache-control', 'private, max-age=31536000, immutable')
        .header('x-content-type-options', 'nosniff');
      if (req.headers['if-none-match'] === etag) return reply.status(304).send();

      const ascii = item.filename.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '') || 'arquivo';
      const disposition = req.query.download ? 'attachment' : 'inline';
      reply
        .type(item.mimeType)
        .header('content-length', item.sizeBytes)
        .header('content-disposition', `${disposition}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(item.filename)}`)
        // Arquivo aberto direto no navegador não roda nada: só a imagem ou o leitor de PDF.
        .header(
          'content-security-policy',
          item.mimeType === 'application/pdf' ? "default-src 'none'; object-src 'self'" : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        );
      return reply.send(storage.get(item.storageKey));
    },
  );

  app.delete('/attachments/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const row = await db.query.attachments.findFirst({ where: eq(attachments.id, req.params.id) });
    const { item, role } = await requireItemPermission(db, user.id, row, 'files.edit', 'Arquivo não encontrado.');
    if (!(await canReach(db, role, user.id, item, 'edit'))) throw errors.notFound('Arquivo não encontrado.');
    if (item.inspectionItemId) {
      const [found] = await db
        .select({ status: inspections.status })
        .from(inspectionItems)
        .innerJoin(inspections, eq(inspections.id, inspectionItems.inspectionId))
        .where(eq(inspectionItems.id, item.inspectionItemId));
      if (found && found.status !== 'draft') throw new AppError('CONFLICT', 'A vistoria já foi finalizada. Reabra para mudar as fotos.');
    }
    if (item.recordId) {
      const record = await db.query.serviceRecords.findFirst({ where: eq(serviceRecords.id, item.recordId) });
      // Arquivo selado não sai. O complementar só no prazo de correção, como o de um documento.
      if (record && !item.addedAfterSeal) assertNotSealed(record);
      if (item.addedAfterSeal) assertWithinUndoWindow(item.createdAt, 'Este comprovante', COMPLEMENT_HINT);
    }
    // Arquivo de documento ou de equipamento (nota fiscal, manual): só no prazo de correção.
    // Depois, faz parte da memória do imóvel e pode estar na fotografia de um dossiê já emitido.
    if (item.documentId) assertWithinUndoWindow(item.createdAt, 'Este arquivo');
    if (item.equipmentId) {
      assertWithinUndoWindow(item.createdAt, 'Este arquivo', 'Se o equipamento saiu de uso, marque-o como fora de uso.');
    }
    await deleteWithFiles(db, storage, 'attachment_deleted', async (tx) => {
      await tx.delete(attachments).where(eq(attachments.id, item.id));
      if (item.equipmentId) await logEquipmentEvent(tx, item.equipmentId, user.id, 'file_removed', { filename: item.filename });
      if (item.documentId) await logDocumentEvent(tx, item.documentId, user.id, 'file_removed', { filename: item.filename });
      if (item.issueId) await logIssueEvent(tx, item.issueId, user.id, 'file_removed', { filename: item.filename });
      return { files: fileTargets([item.storageKey]), result: null };
    });
    return reply.status(204).send();
  });
};
