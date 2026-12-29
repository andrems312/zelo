import { createHash } from 'node:crypto';
import multipart from '@fastify/multipart';
import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  can,
  csvMappingInput,
  detectCsvMapping,
  IMPORT_UNDO_HOURS,
  looksLikeHeader,
  MAX_ATTACHMENT_BYTES,
  MAX_EXPENSES_PER_PROPERTY,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  parseCsv,
  retargetRowData,
  todayIn,
  updateImportRowInput,
  validateImportRow,
  type ImportBatch,
  type ImportBatchSummary,
  type ImportIssue,
  type ImportRow,
  type ImportSource,
  type ImportTarget,
  type MemberRole,
  type Permission,
} from '@zelo/shared';
import type { Db } from '../../db/client';
import {
  attachments,
  equipment,
  expenses,
  importBatches,
  importRows,
  providers,
  serviceRecords,
  users,
  type ImportBatchRow,
  type ImportRowRow,
} from '../../db/schema';
import { requirePermission } from '../../lib/access';
import { audit } from '../../lib/audit';
import { AppError, errors } from '../../lib/errors';
import { sniffMimeType } from '../../lib/storage';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { aiStatus, readDocumentWithAi } from '../ai/service';
import { logEquipmentEvent, MAX_EQUIPMENT_PER_PROPERTY } from '../equipment/routes';
import { MAX_RECORDS_PER_PROPERTY } from '../records/routes';
import { decodeText, guessMappingByContent, rowFromCsv } from './csv';
import { InvoiceError, parseInvoiceXml, rowsFromInvoice, type ProposedRow } from './nfe';

const idParams = z.object({ id: z.uuid() });
const uploadQuery = z.object({
  source: z.enum(['csv', 'nfe', 'ai']),
  target: z.enum(['expense', 'record']).default('expense'),
});

/** Permissão que cada destino pede. */
const TARGET_PERMISSION: Record<ImportTarget, Permission> = {
  expense: 'finance.edit',
  record: 'records.edit',
  equipment: 'equipment.edit',
};

type Executor = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** Avisos da leitura + validação de agora + permissão do papel para o destino. */
function issuesOf(row: ImportRowRow, role: MemberRole, today: string): ImportIssue[] {
  if (row.status !== 'pending') return [];
  const target = row.target as ImportTarget;
  const issues = [...row.notices, ...validateImportRow(target, row.data, today)];
  if (!can(role, TARGET_PERMISSION[target])) {
    issues.unshift({
      level: 'error',
      field: null,
      message: target === 'expense' ? 'Você não pode lançar gastos neste imóvel: troque o destino ou desmarque.' : 'Você não pode cadastrar isto neste imóvel.',
    });
  }
  // Um erro da leitura (recebimento, valor negativo) segue valendo; aviso repetido sai.
  const seen = new Set<string>();
  return issues.filter((i) => !seen.has(i.message) && seen.add(i.message));
}

function toRow(r: ImportRowRow, role: MemberRole, today: string): ImportRow {
  return {
    id: r.id,
    position: r.position,
    target: r.target as ImportTarget,
    include: r.include,
    data: r.data,
    source: { ...r.source, cells: undefined },
    confidence: r.confidence,
    issues: issuesOf(r, role, today),
    status: r.status as ImportRow['status'],
    createdId: r.createdId,
    error: r.error,
  };
}

function summary(b: ImportBatchRow, rows: ImportRow[]): ImportBatchSummary {
  const included = rows.filter((r) => r.include && r.status === 'pending');
  return {
    id: b.id,
    propertyId: b.propertyId,
    source: b.source as ImportSource,
    status: b.status as ImportBatch['status'],
    filename: b.filename,
    defaultTarget: b.defaultTarget as ImportTarget,
    invoice: b.source === 'nfe' ? { number: b.invoiceNumber, issuer: b.invoiceIssuer, key: b.invoiceKey, totalCents: b.invoiceTotalCents, issuedOn: b.invoiceIssuedOn } : null,
    ai: b.source === 'ai' ? { provider: b.aiProvider ?? '', model: b.aiModel ?? '', documentId: b.documentId, documentTitle: null } : null,
    error: b.error,
    createdAt: b.createdAt.toISOString(),
    finishedAt: b.finishedAt?.toISOString() ?? null,
    undoableUntil:
      b.status === 'done' && b.finishedAt ? new Date(b.finishedAt.getTime() + IMPORT_UNDO_HOURS * 3600_000).toISOString() : null,
    counts: {
      total: rows.length,
      included: included.length,
      errors: included.filter((r) => r.issues.some((i) => i.level === 'error')).length,
      warnings: included.filter((r) => r.issues.some((i) => i.level === 'warning')).length,
      created: rows.filter((r) => r.status === 'created').length,
    },
  };
}

/**
 * Parecidos com o que já está no imóvel (mesmo valor e data; mesmo nome de equipamento) ou
 * repetidos na própria planilha: entram desmarcados, com aviso. Uma consulta por destino.
 */
async function markDuplicates(db: Db, propertyId: string, rows: ProposedRow[]) {
  const dates = rows.map((r) => r.data.date).filter((d): d is string => Boolean(d));
  const min = dates.reduce((a, b) => (a < b ? a : b), '9999-12-31');
  const max = dates.reduce((a, b) => (a > b ? a : b), '0000-01-01');
  const [existingExpenses, existingRecords, existingEquipment] = await Promise.all([
    dates.length
      ? db
          .select({ title: expenses.title, amount: expenses.amountCents, due: expenses.dueOn, paid: expenses.paidOn })
          .from(expenses)
          .where(and(eq(expenses.propertyId, propertyId), or(and(gte(expenses.dueOn, min), lte(expenses.dueOn, max)), and(gte(expenses.paidOn, min), lte(expenses.paidOn, max)))))
      : [],
    dates.length
      ? db
          .select({ title: serviceRecords.title, amount: serviceRecords.costCents, on: serviceRecords.performedOn })
          .from(serviceRecords)
          .where(and(eq(serviceRecords.propertyId, propertyId), gte(serviceRecords.performedOn, min), lte(serviceRecords.performedOn, max)))
      : [],
    db.select({ name: equipment.name }).from(equipment).where(and(eq(equipment.propertyId, propertyId), isNull(equipment.retiredOn))),
  ]);
  const seen = new Set<string>();
  const br = (d: string) => d.split('-').reverse().join('/');
  for (const row of rows) {
    const d = row.data;
    let match: string | null = null;
    if (row.target === 'expense' && d.date && d.amountCents) {
      const hit = existingExpenses.find((e) => e.amount === d.amountCents && (e.due === d.date || e.paid === d.date));
      if (hit) match = `“${hit.title}” de ${br(d.date)}`;
    } else if (row.target === 'record' && d.date) {
      const hit = existingRecords.find((e) => e.on === d.date && (e.amount === d.amountCents || e.title.toLowerCase() === d.title?.toLowerCase()));
      if (hit) match = `“${hit.title}” de ${br(d.date)}`;
    } else if (row.target === 'equipment' && d.title) {
      const hit = existingEquipment.find((e) => e.name.toLowerCase() === d.title!.toLowerCase());
      if (hit) match = `o equipamento “${hit.name}”`;
    }
    const key = [row.target, d.date, d.amountCents, d.title?.toLowerCase()].join('|');
    if (match) {
      row.include = false;
      row.notices.push({ level: 'warning', field: null, message: `Parece que já está no imóvel: ${match}. Ficou desmarcada.` });
    } else if (row.target !== 'equipment' && seen.has(key)) {
      row.include = false;
      row.notices.push({ level: 'warning', field: null, message: 'Linha repetida nesta planilha. Ficou desmarcada.' });
    }
    seen.add(key);
  }
}

export const importRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);
  await app.register(multipart, { limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 1, fields: 0, parts: 1, headerPairs: 100 } });

  /** O lote é um rascunho de quem enviou: só essa pessoa o vê, e só enquanto pode editar o imóvel. */
  async function requireBatch(userId: string, batchId: string) {
    const batch = await db.query.importBatches.findFirst({ where: eq(importBatches.id, batchId) });
    if (!batch || batch.createdById !== userId) throw errors.notFound('Importação não encontrada.');
    const me = await requirePermission(db, userId, batch.propertyId, 'property.view').catch(() => {
      throw errors.notFound('Importação não encontrada.');
    });
    return { batch, role: me.role };
  }

  async function load(batch: ImportBatchRow, role: MemberRole, timezone: string): Promise<ImportBatch> {
    const today = todayIn(timezone);
    const rows = (await db.select().from(importRows).where(eq(importRows.batchId, batch.id)).orderBy(importRows.position)).map((r) =>
      toRow(r, role, today),
    );
    return {
      ...summary(batch, rows),
      csv: batch.source === 'csv' ? { headers: batch.csvHeaders ?? [], mapping: batch.csvMapping ?? {} } : null,
      rows,
    };
  }

  function insertRows(tx: Executor, batchId: string, rows: ProposedRow[]) {
    if (!rows.length) return Promise.resolve();
    return tx.insert(importRows).values(
      rows.map((r, i) => ({
        batchId,
        position: i,
        target: r.target,
        include: r.include,
        data: r.data,
        source: r.source,
        notices: r.notices,
        confidence: r.confidence ?? {},
      })),
    );
  }

  // -------------------------------------------------------------------------
  // IA: estado e consentimento
  // -------------------------------------------------------------------------

  app.get('/ai/status', async (req) => {
    const { user } = currentAuth(req);
    return { ai: await aiStatus(db, app.config, app.ai, user) };
  });

  app.put('/ai/consent', { schema: { body: z.object({ consent: z.boolean() }) } }, async (req) => {
    const { user } = currentAuth(req);
    const at = req.body.consent ? new Date() : null;
    await db.update(users).set({ aiConsentAt: at, updatedAt: new Date() }).where(eq(users.id, user.id));
    await audit(db, req, req.body.consent ? 'ai_consent_given' : 'ai_consent_revoked', { userId: user.id });
    return { ai: await aiStatus(db, app.config, app.ai, { id: user.id, aiConsentAt: at }) };
  });

  // -------------------------------------------------------------------------
  // Enviar: planilha, nota fiscal ou foto/PDF para a IA
  // -------------------------------------------------------------------------

  app.post(
    '/properties/:id/imports',
    { schema: { params: idParams, querystring: uploadQuery }, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      const { source, target } = req.query;
      const me = await requirePermission(db, user.id, propertyId, 'property.view');
      const allowed = source === 'csv' ? can(me.role, TARGET_PERMISSION[target]) : (['finance.edit', 'records.edit', 'equipment.edit'] as const).some((p) => can(me.role, p));
      if (!allowed) throw errors.forbidden('Você não pode importar para este imóvel.');

      const file = await req.file();
      if (!file) throw new AppError('VALIDATION_ERROR', 'Envie um arquivo.');
      let bytes: Buffer;
      try {
        bytes = await file.toBuffer();
      } catch (err) {
        if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw new AppError('VALIDATION_ERROR', 'Arquivo grande demais.');
        throw err;
      }
      if (!bytes.length) throw new AppError('VALIDATION_ERROR', 'O arquivo está vazio.');
      if (source !== 'ai' && bytes.length > MAX_IMPORT_BYTES) {
        throw new AppError('VALIDATION_ERROR', `O arquivo passa de ${MAX_IMPORT_BYTES / 1024 / 1024} MB. Divida a planilha em partes.`);
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const filename = (file.filename || 'arquivo').slice(0, 200);
      const base = { propertyId, createdById: user.id, source, filename, fileSha256: sha256 };

      if (source === 'csv') {
        const cells = parseCsv(decodeText(bytes));
        if (!cells.length) throw new AppError('VALIDATION_ERROR', 'A planilha está vazia.');
        const hasHeader = looksLikeHeader(cells[0]!);
        const width = Math.max(...cells.map((r) => r.length));
        const headers = hasHeader ? cells[0]!.map((h, i) => h || `Coluna ${i + 1}`) : Array.from({ length: width }, (_, i) => `Coluna ${i + 1}`);
        const body = hasHeader ? cells.slice(1) : cells;
        if (!body.length) throw new AppError('VALIDATION_ERROR', 'A planilha só tem o cabeçalho.');
        if (body.length > MAX_IMPORT_ROWS) throw new AppError('VALIDATION_ERROR', `A planilha tem mais de ${MAX_IMPORT_ROWS} linhas. Divida em partes.`);
        const mapping = guessMappingByContent(body, hasHeader ? detectCsvMapping(headers) : {});
        const rows = body.map((r, i) => rowFromCsv(r, headers, mapping, target, i + (hasHeader ? 2 : 1)));
        await markDuplicates(db, propertyId, rows);
        const id = await db.transaction(async (tx) => {
          const [b] = await tx.insert(importBatches).values({ ...base, defaultTarget: target, csvHeaders: headers, csvMapping: mapping }).returning({ id: importBatches.id });
          await insertRows(tx, b!.id, rows);
          return b!.id;
        });
        const batch = (await db.query.importBatches.findFirst({ where: eq(importBatches.id, id) }))!;
        return reply.status(201).send({ batch: await load(batch, me.role, user.timezone) });
      }

      if (source === 'nfe') {
        let invoice;
        try {
          invoice = parseInvoiceXml(decodeText(bytes));
        } catch (err) {
          if (err instanceof InvoiceError) throw new AppError('VALIDATION_ERROR', err.message);
          throw err;
        }
        const rows = rowsFromInvoice(invoice);
        const previous = invoice.key
          ? await db.query.importBatches.findFirst({
              where: and(eq(importBatches.propertyId, propertyId), eq(importBatches.invoiceKey, invoice.key), eq(importBatches.status, 'done')),
            })
          : null;
        if (previous) {
          for (const r of rows) {
            r.include = false;
            r.notices.unshift({ level: 'warning', field: null, message: `Esta nota já foi importada em ${previous.finishedAt?.toLocaleDateString('pt-BR') ?? 'outra ocasião'}. Ficou desmarcada.` });
          }
        } else await markDuplicates(db, propertyId, rows);
        const id = await db.transaction(async (tx) => {
          const [b] = await tx
            .insert(importBatches)
            .values({
              ...base,
              defaultTarget: rows[0]!.target,
              invoiceNumber: invoice.number,
              invoiceIssuer: invoice.issuer,
              invoiceKey: invoice.key,
              invoiceTotalCents: invoice.totalCents,
              invoiceIssuedOn: invoice.issuedOn,
            })
            .returning({ id: importBatches.id });
          await insertRows(tx, b!.id, rows);
          return b!.id;
        });
        const batch = (await db.query.importBatches.findFirst({ where: eq(importBatches.id, id) }))!;
        return reply.status(201).send({ batch: await load(batch, me.role, user.timezone) });
      }

      // IA: a foto ou o PDF vai para o provedor e não fica guardado no Zelo.
      const mimeType = sniffMimeType(bytes.subarray(0, 64));
      if (!mimeType) throw new AppError('VALIDATION_ERROR', 'Envie uma foto (JPG, PNG, WebP) ou um PDF.');
      const [b] = await db
        .insert(importBatches)
        .values({ ...base, status: 'processing', defaultTarget: 'expense', aiProvider: app.ai?.id ?? null })
        .returning();
      try {
        const { rows, model } = await readDocumentWithAi({
          db,
          config: app.config,
          ai: app.ai,
          user,
          propertyId,
          batchId: b!.id,
          document: { filename, mimeType, bytes, sha256, title: filename, type: 'receipt', text: null },
        });
        await markDuplicates(db, propertyId, rows);
        await db.transaction(async (tx) => {
          await insertRows(tx, b!.id, rows);
          await tx.update(importBatches).set({ status: 'review', aiModel: model, updatedAt: new Date() }).where(eq(importBatches.id, b!.id));
        });
      } catch (err) {
        await db.delete(importBatches).where(eq(importBatches.id, b!.id));
        throw err;
      }
      const batch = (await db.query.importBatches.findFirst({ where: eq(importBatches.id, b!.id) }))!;
      return reply.status(201).send({ batch: await load(batch, me.role, user.timezone) });
    },
  );

  app.get('/properties/:id/imports', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const me = await requirePermission(db, user.id, req.params.id, 'property.view');
    const batches = await db
      .select()
      .from(importBatches)
      .where(and(eq(importBatches.propertyId, req.params.id), eq(importBatches.createdById, user.id)))
      .orderBy(desc(importBatches.createdAt))
      .limit(20);
    const today = todayIn(user.timezone);
    const rows = batches.length ? await db.select().from(importRows).where(inArray(importRows.batchId, batches.map((b) => b.id))) : [];
    return {
      imports: batches.map((b) => summary(b, rows.filter((r) => r.batchId === b.id).map((r) => toRow(r, me.role, today)))),
    };
  });

  app.get('/imports/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { batch, role } = await requireBatch(user.id, req.params.id);
    return { batch: await load(batch, role, user.timezone) };
  });

  app.delete('/imports/:id', { schema: { params: idParams } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const { batch } = await requireBatch(user.id, req.params.id);
    if (batch.status === 'done') throw new AppError('CONFLICT', 'Esta importação já entrou no imóvel. Para tirar, use Desfazer.');
    await db.delete(importBatches).where(eq(importBatches.id, batch.id));
    return reply.status(204).send();
  });

  // -------------------------------------------------------------------------
  // Revisão
  // -------------------------------------------------------------------------

  /** Trocar o que cada coluna significa refaz a leitura das linhas que a pessoa ainda não mexeu. */
  app.patch('/imports/:id/mapping', { schema: { params: idParams, body: csvMappingInput } }, async (req) => {
    const { user } = currentAuth(req);
    const { batch, role } = await requireBatch(user.id, req.params.id);
    if (batch.source !== 'csv' || batch.status !== 'review') throw new AppError('CONFLICT', 'Só dá para trocar as colunas de uma planilha em revisão.');
    const headers = batch.csvHeaders ?? [];
    const mapping = req.body.mapping;
    for (const v of Object.values(mapping)) if (v !== null && v >= headers.length) throw new AppError('VALIDATION_ERROR', 'Coluna inexistente.');
    const rows = await db.select().from(importRows).where(and(eq(importRows.batchId, batch.id), eq(importRows.edited, false)));
    const proposed = rows.map((r) => rowFromCsv(r.source.cells ?? [], headers, mapping, batch.defaultTarget as ImportTarget, Number(r.source.label.replace(/\D/g, '')) || r.position + 1));
    await markDuplicates(db, batch.propertyId, proposed);
    await db.transaction(async (tx) => {
      await tx.update(importBatches).set({ csvMapping: mapping, updatedAt: new Date() }).where(eq(importBatches.id, batch.id));
      for (const [i, r] of rows.entries()) {
        const p = proposed[i]!;
        await tx.update(importRows).set({ target: p.target, include: p.include, data: p.data, notices: p.notices }).where(eq(importRows.id, r.id));
      }
    });
    const fresh = (await db.query.importBatches.findFirst({ where: eq(importBatches.id, batch.id) }))!;
    return { batch: await load(fresh, role, user.timezone) };
  });

  app.patch('/import-rows/:id', { schema: { params: idParams, body: updateImportRowInput } }, async (req) => {
    const { user } = currentAuth(req);
    const row = await db.query.importRows.findFirst({ where: eq(importRows.id, req.params.id) });
    if (!row) throw errors.notFound('Linha não encontrada.');
    const { batch, role } = await requireBatch(user.id, row.batchId);
    if (batch.status !== 'review' || row.status !== 'pending') throw new AppError('CONFLICT', 'Esta importação já foi concluída.');
    const { include, target, data } = req.body;
    let next = { ...row.data, ...(data ?? {}) };
    let notices = row.notices;
    if (target && target !== row.target) {
      next = retargetRowData(row.target as ImportTarget, target, next);
      // Os avisos da leitura falavam do destino antigo.
      notices = notices.filter((n) => n.level === 'error' && n.field === null);
    }
    if (data) {
      const changed = new Set(Object.keys(data));
      notices = notices.filter((n) => !n.field || !changed.has(n.field));
    }
    const [updated] = await db
      .update(importRows)
      .set({
        include: include ?? row.include,
        target: target ?? row.target,
        data: next,
        notices,
        edited: row.edited || Boolean(data || target),
      })
      .where(eq(importRows.id, row.id))
      .returning();
    return { row: toRow(updated!, role, todayIn(user.timezone)) };
  });

  // -------------------------------------------------------------------------
  // Confirmar e desfazer
  // -------------------------------------------------------------------------

  app.post('/imports/:id/commit', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { batch, role } = await requireBatch(user.id, req.params.id);
    if (batch.status !== 'review') throw new AppError('CONFLICT', 'Esta importação já foi concluída.');
    const today = todayIn(user.timezone);
    const all = await db.select().from(importRows).where(eq(importRows.batchId, batch.id)).orderBy(importRows.position);
    const chosen = all.filter((r) => r.include && r.status === 'pending');
    if (!chosen.length) throw new AppError('VALIDATION_ERROR', 'Marque pelo menos uma linha para importar.');
    const withErrors = chosen.filter((r) => issuesOf(r, role, today).some((i) => i.level === 'error'));
    if (withErrors.length) {
      throw new AppError('VALIDATION_ERROR', `Corrija ou desmarque ${withErrors.length === 1 ? 'a linha com erro' : `as ${withErrors.length} linhas com erro`} antes de importar.`);
    }
    const per = (t: ImportTarget) => chosen.filter((r) => r.target === t).length;
    const [nExp, nRec, nEq] = await Promise.all([
      db.$count(expenses, eq(expenses.propertyId, batch.propertyId)),
      db.$count(serviceRecords, eq(serviceRecords.propertyId, batch.propertyId)),
      db.$count(equipment, eq(equipment.propertyId, batch.propertyId)),
    ]);
    if (nExp + per('expense') > MAX_EXPENSES_PER_PROPERTY) throw errors.forbidden(`O imóvel passaria do limite de ${MAX_EXPENSES_PER_PROPERTY} gastos.`);
    if (nRec + per('record') > MAX_RECORDS_PER_PROPERTY) throw errors.forbidden(`O imóvel passaria do limite de ${MAX_RECORDS_PER_PROPERTY} serviços.`);
    if (nEq + per('equipment') > MAX_EQUIPMENT_PER_PROPERTY) throw errors.forbidden(`O imóvel passaria do limite de ${MAX_EQUIPMENT_PER_PROPERTY} equipamentos.`);

    const known = await db.select({ id: providers.id, name: providers.name }).from(providers).where(eq(providers.propertyId, batch.propertyId));
    const providerFor = (name: string | null) => (name ? (known.find((p) => p.name.toLowerCase() === name.trim().toLowerCase()) ?? null) : null);
    const origin = batch.source === 'ai' ? 'ai_confirmed' : 'import';
    const link = { origin, importBatchId: batch.id };

    await db.transaction(async (tx) => {
      for (const r of chosen) {
        const d = r.data;
        let createdId: string;
        if (r.target === 'expense') {
          const [row] = await tx
            .insert(expenses)
            .values({
              propertyId: batch.propertyId,
              title: d.title!.trim(),
              category: d.category!,
              amountCents: d.amountCents!,
              dueOn: d.date!,
              paidOn: d.paid ? d.date : null,
              notes: d.notes?.trim() || null,
              createdById: user.id,
              ...link,
            })
            .returning({ id: expenses.id });
          createdId = row!.id;
        } else if (r.target === 'record') {
          const provider = providerFor(d.providerName);
          const [row] = await tx
            .insert(serviceRecords)
            .values({
              propertyId: batch.propertyId,
              title: d.title!.trim(),
              description: d.notes?.trim() || null,
              category: d.category ?? 'other',
              performedOn: d.date!,
              providerId: provider?.id ?? null,
              providerName: provider?.name ?? (d.providerName?.trim() || null),
              costCents: d.amountCents,
              warrantyUntil: d.warrantyUntil,
              kind: d.kind,
              createdById: user.id,
              ...link,
            })
            .returning({ id: serviceRecords.id });
          createdId = row!.id;
        } else {
          const provider = providerFor(d.providerName);
          const [row] = await tx
            .insert(equipment)
            .values({
              propertyId: batch.propertyId,
              name: d.title!.trim(),
              category: d.category ?? 'other',
              brand: d.brand?.trim() || null,
              model: d.model?.trim() || null,
              serialNumber: d.serialNumber?.trim() || null,
              installedOn: d.date,
              warrantyUntil: d.warrantyUntil,
              providerId: provider?.id ?? null,
              notes: d.notes?.trim() || null,
              ...link,
            })
            .returning({ id: equipment.id });
          createdId = row!.id;
          await logEquipmentEvent(tx, createdId, user.id, 'created', { origin: { from: null, to: origin } });
        }
        await tx.update(importRows).set({ status: 'created', createdId }).where(eq(importRows.id, r.id));
      }
      await tx.update(importBatches).set({ status: 'done', finishedAt: new Date(), updatedAt: new Date() }).where(eq(importBatches.id, batch.id));
    });
    await audit(db, req, 'import_committed', { userId: user.id, subject: batch.id, metadata: { propertyId: batch.propertyId, source: batch.source, rows: chosen.length } });
    const fresh = (await db.query.importBatches.findFirst({ where: eq(importBatches.id, batch.id) }))!;
    return { batch: await load(fresh, role, user.timezone) };
  });

  /**
   * Desfazer: some o que a importação criou e ainda não ganhou vida própria. Fica o serviço já
   * selado ou com arquivos, e o equipamento com serviço ou arquivo ligado (com o motivo).
   */
  app.post('/imports/:id/undo', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const { batch, role } = await requireBatch(user.id, req.params.id);
    if (batch.status !== 'done' || !batch.finishedAt) throw new AppError('CONFLICT', 'Só dá para desfazer uma importação concluída.');
    if (Date.now() - batch.finishedAt.getTime() > IMPORT_UNDO_HOURS * 3600_000) {
      throw new AppError('CONFLICT', `O prazo para desfazer (${IMPORT_UNDO_HOURS} horas) já passou. Exclua ou anule os itens um a um.`);
    }
    for (const target of ['expense', 'record', 'equipment'] as const) {
      const has = await db.$count(importRows, and(eq(importRows.batchId, batch.id), eq(importRows.status, 'created'), eq(importRows.target, target)));
      if (has && !can(role, TARGET_PERMISSION[target])) throw errors.forbidden('Você não tem mais permissão para desfazer esta importação.');
    }
    const kept: { title: string; reason: string }[] = [];
    await db.transaction(async (tx) => {
      const created = await tx.select().from(importRows).where(and(eq(importRows.batchId, batch.id), eq(importRows.status, 'created')));
      const order: ImportTarget[] = ['expense', 'record', 'equipment'];
      for (const target of order) {
        for (const r of created.filter((x) => x.target === target && x.createdId)) {
          const id = r.createdId!;
          let removed = 0;
          let reason = '';
          if (target === 'expense') {
            // Com comprovante juntado depois, a despesa já não é só o que veio da planilha: fica.
            removed = (
              await tx
                .delete(expenses)
                .where(
                  and(
                    eq(expenses.id, id),
                    eq(expenses.importBatchId, batch.id),
                    sql`not exists (select 1 from attachments a where a.expense_id = expenses.id)`,
                  ),
                )
                .returning({ id: expenses.id })
            ).length;
            reason = 'já foi alterado';
          } else if (target === 'record') {
            removed = (
              await tx
                .delete(serviceRecords)
                .where(
                  and(
                    eq(serviceRecords.id, id),
                    eq(serviceRecords.importBatchId, batch.id),
                    isNull(serviceRecords.sealedAt),
                    isNull(serviceRecords.completionId),
                    sql`not exists (select 1 from ${attachments} a where a.record_id = ${serviceRecords.id})`,
                  ),
                )
                .returning({ id: serviceRecords.id })
            ).length;
            reason = 'já foi selado ou ganhou arquivos';
          } else {
            removed = (
              await tx
                .delete(equipment)
                .where(
                  and(
                    eq(equipment.id, id),
                    eq(equipment.importBatchId, batch.id),
                    sql`not exists (select 1 from ${attachments} a where a.equipment_id = ${equipment.id})`,
                    sql`not exists (select 1 from ${serviceRecords} s where s.equipment_id = ${equipment.id})`,
                  ),
                )
                .returning({ id: equipment.id })
            ).length;
            reason = 'já tem serviço ou arquivo ligado';
          }
          if (removed) await tx.update(importRows).set({ status: 'undone' }).where(eq(importRows.id, r.id));
          else kept.push({ title: r.data.title ?? 'Item', reason });
        }
      }
      if (!kept.length) await tx.update(importBatches).set({ status: 'undone', updatedAt: new Date() }).where(eq(importBatches.id, batch.id));
    });
    await audit(db, req, 'import_undone', { userId: user.id, subject: batch.id, metadata: { propertyId: batch.propertyId, kept: kept.length } });
    const fresh = (await db.query.importBatches.findFirst({ where: eq(importBatches.id, batch.id) }))!;
    return { batch: await load(fresh, role, user.timezone), kept };
  });
};
