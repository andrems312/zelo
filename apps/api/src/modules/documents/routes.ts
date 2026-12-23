import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  DOCUMENT_UNDO_HOURS,
  documentInput,
  documentValidity,
  MAX_DOCUMENTS_PER_PROPERTY,
  todayIn,
  updateDocumentInput,
  type DocumentType,
  type PropertyDocument,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import { attachments, propertyDocuments, users, type PropertyDocumentRow } from '../../db/schema';
import { periodName, requireItemRole, requirePropertyRole } from '../../lib/access';
import { AppError, errors } from '../../lib/errors';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { toAttachment } from '../records/service';
import { deleteWithFiles, fileTargets } from '../../lib/storage-deletions';
import { dismissNotices } from '../notifications/dismiss';

const idParams = z.object({ id: z.uuid() });
const UNDO_MS = DOCUMENT_UNDO_HOURS * 60 * 60 * 1000;

/** Ainda dentro do prazo de correção (criado há menos de 48h). */
export function withinUndoWindow(createdAt: Date, now = new Date()) {
  return now.getTime() - createdAt.getTime() < UNDO_MS;
}

export function assertWithinUndoWindow(
  createdAt: Date,
  what: string,
  hint = 'Arquive o documento se ele não vale mais.',
) {
  if (!withinUndoWindow(createdAt)) {
    throw new AppError('VALIDATION_ERROR', `${what} já faz parte da memória do imóvel e não pode mais ser excluído. ${hint}`);
  }
}

function checkDates(today: string, issuedOn?: string | null, expiresOn?: string | null) {
  if (issuedOn && issuedOn > today) {
    throw new AppError('VALIDATION_ERROR', 'A data de emissão não pode estar no futuro.', {
      issuedOn: 'A data de emissão não pode estar no futuro.',
    });
  }
  if (issuedOn && expiresOn && expiresOn < issuedOn) {
    throw new AppError('VALIDATION_ERROR', 'O vencimento não pode ser antes da emissão.', {
      expiresOn: 'O vencimento não pode ser antes da emissão.',
    });
  }
}

async function listDocuments(db: Db, where: ReturnType<typeof eq>, today: string): Promise<PropertyDocument[]> {
  const rows = await db
    .select({
      d: propertyDocuments,
      createdByName: periodName(
        users.name,
        propertyDocuments.propertyId,
        propertyDocuments.createdAt,
        propertyDocuments.createdById,
        null,
      ),
    })
    .from(propertyDocuments)
    .leftJoin(users, eq(users.id, propertyDocuments.createdById))
    .where(where)
    // Os que vencem antes primeiro; os sem vencimento, do mais novo para o mais antigo.
    .orderBy(sql`${propertyDocuments.expiresOn} asc nulls last`, desc(propertyDocuments.createdAt));
  const ids = rows.map((r) => r.d.id);
  const files = ids.length
    ? await db.select().from(attachments).where(inArray(attachments.documentId, ids)).orderBy(asc(attachments.createdAt))
    : [];
  const byDoc = new Map<string, PropertyDocument['attachments']>();
  for (const f of files) {
    byDoc.set(f.documentId!, [...(byDoc.get(f.documentId!) ?? []), { ...toAttachment(f), deletable: withinUndoWindow(f.createdAt) }]);
  }
  return rows.map(({ d, createdByName }) => toDocument(d, createdByName, today, byDoc.get(d.id) ?? []));
}

function toDocument(
  d: PropertyDocumentRow,
  createdByName: string | null,
  today: string,
  files: PropertyDocument['attachments'],
): PropertyDocument {
  return {
    id: d.id,
    propertyId: d.propertyId,
    type: d.type as DocumentType,
    title: d.title,
    issuedOn: d.issuedOn,
    expiresOn: d.expiresOn,
    validity: d.archivedAt ? 'none' : documentValidity(d.expiresOn, today),
    notes: d.notes,
    createdAt: d.createdAt.toISOString(),
    createdByName,
    archivedAt: d.archivedAt?.toISOString() ?? null,
    deletable: withinUndoWindow(d.createdAt),
    attachments: files,
  };
}

/** Documentos do imóvel: escritura, habite-se, manual, plantas, laudos, apólices... */
export const documentRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  async function requireDocument(userId: string, id: string, minRole: 'viewer' | 'editor') {
    const row = await db.query.propertyDocuments.findFirst({ where: eq(propertyDocuments.id, id) });
    return (await requireItemRole(db, userId, row, minRole, 'Documento não encontrado.')).item;
  }

  async function one(id: string, timezone: string) {
    const [doc] = await listDocuments(db, eq(propertyDocuments.id, id), todayIn(timezone));
    return doc!;
  }

  app.get('/properties/:id/documents', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'viewer');
    return { documents: await listDocuments(db, eq(propertyDocuments.propertyId, req.params.id), todayIn(user.timezone)) };
  });

  app.post('/properties/:id/documents', { schema: { params: idParams, body: documentInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePropertyRole(db, user.id, req.params.id, 'editor');
    if ((await db.$count(propertyDocuments, eq(propertyDocuments.propertyId, req.params.id))) >= MAX_DOCUMENTS_PER_PROPERTY) {
      throw errors.forbidden(`Limite de ${MAX_DOCUMENTS_PER_PROPERTY} documentos por imóvel atingido.`);
    }
    const b = req.body;
    checkDates(todayIn(user.timezone), b.issuedOn, b.expiresOn);
    const [row] = await db
      .insert(propertyDocuments)
      .values({
        propertyId: req.params.id,
        type: b.type,
        title: b.title,
        issuedOn: b.issuedOn ?? null,
        expiresOn: b.expiresOn ?? null,
        notes: b.notes ?? null,
        createdById: user.id,
      })
      .returning({ id: propertyDocuments.id });
    return reply.status(201).send({ document: await one(row!.id, user.timezone) });
  });

  app.patch('/documents/:id', { schema: { params: idParams, body: updateDocumentInput } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireDocument(user.id, req.params.id, 'editor');
    const b = req.body;
    checkDates(
      todayIn(user.timezone),
      b.issuedOn !== undefined ? b.issuedOn : item.issuedOn,
      b.expiresOn !== undefined ? b.expiresOn : item.expiresOn,
    );
    if (Object.keys(b).length) await db.update(propertyDocuments).set(b).where(eq(propertyDocuments.id, item.id));
    return { document: await one(item.id, user.timezone) };
  });

  /** Arquivar tira o documento da lista principal (e dos avisos de vencimento), sem apagar nada. */
  app.post('/documents/:id/archive', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireDocument(user.id, req.params.id, 'editor');
    await db.transaction(async (tx) => {
      await tx
        .update(propertyDocuments)
        .set({ archivedAt: sql`coalesce(${propertyDocuments.archivedAt}, now())` })
        .where(eq(propertyDocuments.id, item.id));
      await dismissNotices(tx, { documentId: item.id });
    });
    return { document: await one(item.id, user.timezone) };
  });

  app.post('/documents/:id/unarchive', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const item = await requireDocument(user.id, req.params.id, 'editor');
    await db.update(propertyDocuments).set({ archivedAt: null }).where(eq(propertyDocuments.id, item.id));
    return { document: await one(item.id, user.timezone) };
  });

  /** Excluir de vez só serve para corrigir um engano, logo depois de cadastrar. */
  app.delete('/documents/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const item = await requireDocument(user.id, req.params.id, 'editor');
    assertWithinUndoWindow(item.createdAt, 'Este documento');
    await deleteWithFiles(db, storage, 'document_deleted', async (tx) => {
      const files = await tx.select({ key: attachments.storageKey }).from(attachments).where(eq(attachments.documentId, item.id));
      await tx.delete(propertyDocuments).where(eq(propertyDocuments.id, item.id));
      return { files: fileTargets(files.map((f) => f.key)), result: null };
    });
    return reply.status(204).send();
  });
};

/** Documento aceita arquivos novos? (existe no imóvel e não está arquivado) */
export async function requireOpenDocument(db: Db, propertyId: string, documentId: string) {
  const doc = await db.query.propertyDocuments.findFirst({
    where: and(eq(propertyDocuments.id, documentId), eq(propertyDocuments.propertyId, propertyId)),
  });
  if (!doc) throw errors.notFound('Documento não encontrado.');
  if (doc.archivedAt) throw new AppError('VALIDATION_ERROR', 'Este documento está arquivado. Desarquive para anexar arquivos.');
  return doc;
}
