import { createHash, randomInt, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod, ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  createDossierInput,
  DOSSIER_CODE_ALPHABET,
  DOSSIER_CODE_LENGTH,
  DOSSIERS_PER_HOUR,
  dossierValidityLimit,
  normalizeDossierCode,
  summarizeManifest,
  todayIn,
  updateDossierInput,
  type DossierAuthenticity,
  type DossierManifest,
  type PublicDossierDetails,
  type PublicDossierFile,
  type Category,
  type Dossier,
  type PublicDossier,
} from '@zelo/shared';
import {
  attachments,
  dossierReceipts,
  dossiers,
  equipment,
  expenses,
  issueQuotes,
  issues,
  maintenanceTasks,
  properties,
  propertyInvites,
  propertyMembers,
  providers,
  renovations,
  serviceRecords,
  users,
  type AttachmentRow,
  type DossierReceiptRow,
  type DossierRow,
} from '../../db/schema';
import type { Db } from '../../db/client';
import { dossierVisibleSql, fromPreviousOwnerSql, periodName, requireItemPermission, requirePermission } from '../../lib/access';
import { audit } from '../../lib/audit';
import { AppError, errors } from '../../lib/errors';
import type { Storage } from '../../lib/storage';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { getPropertySummary, propertyIdentity } from '../properties/service';
import { verifyProperty } from '../records/seal';
import { buildManifest, compareManifest, manifestHash } from './manifest';
import { noPhotosLeftOut } from '../../lib/photos-left-out';
import { renderDossierPdf } from './pdf';

const idParams = z.object({ id: z.uuid() });
const MAX_PHOTOS = 12;
const MAX_DOSSIER_BYTES = 80 * 1024 * 1024;

export function generateDossierCode() {
  let code = '';
  for (let i = 0; i < DOSSIER_CODE_LENGTH; i++) code += DOSSIER_CODE_ALPHABET[randomInt(DOSSIER_CODE_ALPHABET.length)];
  return code;
}

/** Nome de quem emitiu o dossiê (a conta pode ter sido excluída). */
async function creatorName(db: Db, createdById: string | null) {
  if (!createdById) return null;
  const creator = await db.query.users.findFirst({ where: eq(users.id, createdById), columns: { name: true } });
  return creator?.name ?? null;
}

function toDossier(row: DossierRow & { createdByName: string | null; fromPreviousOwner?: boolean }): Dossier {
  return {
    id: row.id,
    fromPreviousOwner: row.fromPreviousOwner ?? false,
    code: row.code,
    recordsCount: row.recordsCount,
    headHash: row.headHash,
    includeCosts: row.includeCosts,
    includePhotos: row.includePhotos,
    includeIdentity: row.includeIdentity,
    sizeBytes: row.sizeBytes,
    createdAt: row.createdAt.toISOString(),
    createdByName: row.createdByName,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    manifest: row.manifest && row.manifestHash ? summarizeManifest(row.manifest, row.manifestHash) : null,
    expiresAt: row.expiresAt.toISOString(),
    allowFiles: row.allowFiles,
    views: { count: row.viewCount, lastAt: row.lastViewedAt?.toISOString() ?? null },
    fileDownloads: row.fileDownloads,
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Prazo do link: `days` a partir de `from`, nunca além de 5 anos da emissão (null = o máximo). */
function expiresFrom(issuedAt: Date, from: Date, days: number | null) {
  const limit = dossierValidityLimit(issuedAt);
  if (days === null) return limit;
  const wanted = new Date(from.getTime() + days * DAY_MS);
  return wanted < limit ? wanted : limit;
}

/** Camada de autenticidade a partir do registro mínimo (e do dossiê, enquanto ele existe). */
function authenticityOf(
  receipt: DossierReceiptRow,
  row: DossierRow | undefined,
  trashed: boolean,
  now = new Date(),
): DossierAuthenticity {
  const pdf =
    receipt.pdfSha256 && receipt.pdfSha256Source
      ? {
          sha256: receipt.pdfSha256,
          source: receipt.pdfSha256Source,
          recordedAt: (receipt.pdfSha256RecordedAt ?? receipt.issuedAt).toISOString(),
        }
      : null;
  const base = {
    code: receipt.code,
    issuedAt: receipt.issuedAt.toISOString(),
    recordsCount: receipt.recordsCount,
    headHash: receipt.headHash,
    manifestHash: receipt.manifestHash,
    pdf,
  };
  if (!row) {
    // O dossiê saiu (imóvel excluído, ou o emissor excluiu a conta): o estado ficou congelado no fechamento.
    return {
      ...base,
      state: 'removed',
      revokedAt: receipt.finalRevokedAt?.toISOString() ?? null,
      expiresAt: receipt.finalExpiresAt?.toISOString() ?? null,
      removedAt: receipt.closedAt?.toISOString() ?? null,
    };
  }
  return {
    ...base,
    state: publicState(row, trashed, now),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    removedAt: null,
  };
}

/** Os arquivos da fotografia, com o documento, equipamento ou serviço a que cada um pertence. */
function manifestFiles(manifest: DossierManifest, recordTitles: Map<string, string>) {
  return [
    ...manifest.documents.flatMap((d) => d.files.map((f) => ({ ...f, group: 'document' as const, context: d.title }))),
    ...manifest.equipment.flatMap((e) => e.files.map((f) => ({ ...f, group: 'equipment' as const, context: e.name }))),
    ...manifest.photos.map(({ recordId, ...f }) => ({
      ...f,
      group: 'photo' as const,
      context: recordTitles.get(recordId) ?? 'Serviço',
    })),
  ];
}

/** O dossiê público só abre se não foi revogado nem venceu, e se o imóvel não está na lixeira. */
function publicState(row: DossierRow, propertyTrashed: boolean, now = new Date()) {
  if (row.revokedAt) return 'revoked' as const;
  if (row.expiresAt.getTime() <= now.getTime()) return 'expired' as const;
  if (propertyTrashed) return 'unavailable' as const;
  return 'active' as const;
}

async function propertyTrashed(db: Db, propertyId: string) {
  const p = await db.query.properties.findFirst({ where: eq(properties.id, propertyId), columns: { deletedAt: true } });
  return !p || p.deletedAt !== null;
}

/** Quem tem acesso ao imóvel (o dono conferindo o próprio link) não entra na contagem. */
async function isMember(db: Db, userId: string | undefined, propertyId: string) {
  if (!userId) return false;
  const m = await db.query.propertyMembers.findFirst({
    where: and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.userId, userId)),
    columns: { userId: true },
  });
  return Boolean(m);
}

export async function readAll(storage: Storage, key: string, maxBytes: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of storage.get(key)) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) return null;
      chunks.push(chunk as Buffer);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks);
}

export const dossierRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage, config } = app;

  await app.register(async (instance) => {
    const scoped = instance.withTypeProvider<ZodTypeProvider>();
    scoped.addHook('onRequest', requireAuth);

    /**
     * Dossiê que o proprietário atual pode ver (os da posse dele e o que veio com a entrega).
     * `inherited`: emitido por um proprietário anterior, só para consulta.
     */
    async function visibleDossier(id: string) {
      const [found] = await db
        .select({ row: dossiers, inherited: fromPreviousOwnerSql(dossiers.propertyId, dossiers.createdAt) })
        .from(dossiers)
        .where(and(eq(dossiers.id, id), dossierVisibleSql(dossiers)));
      return found;
    }
    const INHERITED = 'Este dossiê veio com a entrega e foi emitido pelo proprietário anterior: você pode consultar e baixar, mas o link segue as regras de quem o emitiu.';

    scoped.get('/properties/:id/dossiers', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'dossiers.manage');
      const rows = await db
        .select({
          dossier: dossiers,
          createdByName: periodName(users.name, dossiers.propertyId, dossiers.createdAt, dossiers.createdById, null),
          fromPreviousOwner: fromPreviousOwnerSql(dossiers.propertyId, dossiers.createdAt),
        })
        .from(dossiers)
        .leftJoin(users, eq(users.id, dossiers.createdById))
        .where(and(eq(dossiers.propertyId, req.params.id), dossierVisibleSql(dossiers)))
        .orderBy(desc(dossiers.createdAt))
        .limit(50);
      return {
        dossiers: rows.map((r) => toDossier({ ...r.dossier, createdByName: r.createdByName, fromPreviousOwner: r.fromPreviousOwner })),
      };
    });

    /** Gera o PDF na hora e guarda como foi emitido: baixar de novo devolve exatamente o mesmo arquivo. */
    scoped.post(
      '/properties/:id/dossiers',
      { schema: { params: idParams, body: createDossierInput } },
      async (req, reply) => {
        const { user } = currentAuth(req);
        const propertyId = req.params.id;
        await requirePermission(db, user.id, propertyId, 'dossiers.manage');
        const {
          includeCosts,
          includePhotos,
          includeIdentity,
          includeOpenRequests,
          includeBuilding,
          includeBuildingHealth,
          includeMeetings,
          validDays,
          allowFiles,
        } = req.body;

        const recent = await db.$count(
          dossiers,
          and(eq(dossiers.propertyId, propertyId), gt(dossiers.createdAt, sql`now() - interval '1 hour'`)),
        );
        if (recent >= DOSSIERS_PER_HOUR) {
          throw errors.rateLimited(`Limite de ${DOSSIERS_PER_HOUR} dossiês por hora. Tente de novo mais tarde.`);
        }

        const property = (await db.query.properties.findFirst({ where: eq(properties.id, propertyId) }))!;
        const today = todayIn(user.timezone);
        const [tasks, sealed, unsealedCount, equipmentRows] = await Promise.all([
          db.select().from(maintenanceTasks).where(eq(maintenanceTasks.propertyId, propertyId)),
          db
            .select()
            .from(serviceRecords)
            .where(and(eq(serviceRecords.propertyId, propertyId), isNotNull(serviceRecords.sealSeq)))
            .orderBy(asc(serviceRecords.sealSeq)),
          db.$count(
            serviceRecords,
            and(eq(serviceRecords.propertyId, propertyId), isNull(serviceRecords.sealSeq), isNull(serviceRecords.voidedAt)),
          ),
          db.select().from(equipment).where(eq(equipment.propertyId, propertyId)).orderBy(asc(equipment.name)),
        ]);

        const ids = sealed.map((r) => r.id);
        const files = ids.length
          ? await db
              .select()
              .from(attachments)
              .where(inArray(attachments.recordId, ids))
              .orderBy(desc(attachments.createdAt))
          : [];
        // Comprovantes de cada serviço, pelo nome, na ordem em que foram juntados.
        const fileNames = new Map<string, string[]>();
        for (const f of [...files].reverse()) fileNames.set(f.recordId!, [...(fileNames.get(f.recordId!) ?? []), f.filename]);

        const photos: { data: Buffer; caption: string }[] = [];
        const photosLeftOut = noPhotosLeftOut();
        const photoFiles: (AttachmentRow & { recordId: string })[] = [];
        if (includePhotos) {
          const byId = new Map(sealed.map((r) => [r.id, r]));
          const images = files.filter((f) => f.mimeType.startsWith('image/') && !byId.get(f.recordId!)?.voidedAt);
          const candidates = images
            .filter((f) => f.mimeType === 'image/jpeg' || f.mimeType === 'image/png')
            .sort((a, b) => byId.get(b.recordId!)!.performedOn.localeCompare(byId.get(a.recordId!)!.performedOn));
          photosLeftOut.format = images.length - candidates.length;
          photosLeftOut.limit = Math.max(0, candidates.length - MAX_PHOTOS);
          for (const f of candidates.slice(0, MAX_PHOTOS)) {
            const data = await readAll(storage, f.storageKey, 16 * 1024 * 1024);
            if (!data) photosLeftOut.unreadable++;
            const r = byId.get(f.recordId!)!;
            const [y, m, d] = r.performedOn.split('-');
            if (data) {
              const late = f.addedAfterSeal ? ' · juntada depois do selo' : '';
              photos.push({ data, caption: `${d}/${m}/${y} · ${r.title}${late}` });
              photoFiles.push({ ...f, recordId: f.recordId! });
            }
          }
        }

        const head = sealed.at(-1);
        const code = generateDossierCode();
        const createdAt = new Date();
        const expiresAt = expiresFrom(createdAt, createdAt, validDays);
        const manifest = await buildManifest(db, propertyId, {
          issuedAt: createdAt,
          records: { count: head?.sealSeq ?? 0, headHash: head?.sealHash ?? null },
          photos: photoFiles,
          identity: includeIdentity ? propertyIdentity(property) : undefined,
          includeOpenRequests,
          includeBuilding,
          includeBuildingHealth,
          includeMeetings,
        });
        // Orçamento aprovado: só no PDF, só com os valores liberados, e nunca somado como gasto.
        const requestIds = (manifest.requests ?? []).map((r) => r.id);
        const approvedQuotes =
          includeCosts && requestIds.length
            ? await db
                .select({
                  issueId: issueQuotes.issueId,
                  amountCents: issueQuotes.amountCents,
                  providerName: sql<string | null>`coalesce(${issueQuotes.providerName}, ${providers.name})`,
                })
                .from(issueQuotes)
                .leftJoin(providers, eq(providers.id, issueQuotes.providerId))
                .where(and(inArray(issueQuotes.issueId, requestIds), eq(issueQuotes.status, 'approved')))
            : [];
        const requestOf = ids.length
          ? await db
              .select({ recordId: issues.recordId, title: issues.title })
              .from(issues)
              .where(and(eq(issues.propertyId, propertyId), inArray(issues.recordId, ids)))
          : [];
        const requestTitle = new Map(requestOf.map((r) => [r.recordId!, r.title]));
        // O passaporte de quem emite (o dono vê o imóvel inteiro) e, com valores liberados, o
        // orçamento e o pago de cada reforma (os pagamentos são despesas com a reforma ligada).
        // A subconsulta cita a tabela de fora pelo nome: sem join, o Drizzle escreveria só "id".
        const passport = (await getPropertySummary(db, user.id, propertyId, today))?.passport ?? null;
        const renovationIds = (manifest.renovations ?? []).map((r) => r.id);
        const renovationCosts = new Map<string, { budgetCents: number | null; paidCents: number }>();
        if (includeCosts && renovationIds.length) {
          const rows = await db
            .select({
              id: renovations.id,
              budgetCents: renovations.budgetCents,
              paidCents: sql<number>`coalesce((select sum(e.amount_cents) from ${expenses} e where e.renovation_id = renovations.id and e.paid_on is not null), 0)`.mapWith(Number),
            })
            .from(renovations)
            .where(inArray(renovations.id, renovationIds));
          for (const r of rows) renovationCosts.set(r.id, { budgetCents: r.budgetCents, paidCents: r.paidCents });
        }
        const fingerprint = manifestHash(manifest);
        const equipmentNames = new Map(equipmentRows.map((e) => [e.id, e.name]));
        const pdf = await renderDossierPdf({
          code,
          createdAt,
          generatedByName: user.name,
          verifyUrl: `${config.APP_URL}/verificar/${code}`,
          property,
          today,
          tasks,
          records: sealed.map((r) => ({
            ...r,
            attachmentCount: fileNames.get(r.id)?.length ?? 0,
            attachmentNames: fileNames.get(r.id) ?? [],
            equipmentName: r.equipmentId ? (equipmentNames.get(r.equipmentId) ?? null) : null,
            requestTitle: requestTitle.get(r.id) ?? null,
          })),
          approvedQuotes: new Map(approvedQuotes.map((q) => [q.issueId, q])),
          allowFiles,
          passport,
          renovationCosts,
          unsealedCount,
          equipment: equipmentRows,
          photos,
          photosLeftOut,
          maxPhotos: MAX_PHOTOS,
          includeCosts,
          headHash: head?.sealHash ?? null,
          manifest,
          manifestHash: fingerprint,
          expiresAt,
        });

        const id = randomUUID();
        const storageKey = `properties/${propertyId}/dossiers/${id}`;
        const stored = await storage.put(storageKey, Readable.from(pdf), MAX_DOSSIER_BYTES);
        const pdfSha256 = createHash('sha256').update(pdf).digest('hex');
        const row = await db.transaction(async (tx) => {
          const [inserted] = await tx
          .insert(dossiers)
          .values({
            id,
            propertyId,
            code,
            headHash: head?.sealHash ?? null,
            recordsCount: head?.sealSeq ?? 0,
            includeCosts,
            includePhotos,
            includeIdentity,
            allowFiles,
            expiresAt,
            storageKey,
            sizeBytes: stored.sizeBytes,
            manifest,
            manifestHash: fingerprint,
            createdById: user.id,
            createdAt,
          })
          .returning();
          // O registro de autenticidade nasce junto com o dossiê, já com a impressão digital do PDF.
          await tx.insert(dossierReceipts).values({
            code,
            dossierId: id,
            issuedAt: createdAt,
            headHash: head?.sealHash ?? null,
            manifestHash: fingerprint,
            recordsCount: head?.sealSeq ?? 0,
            pdfSha256,
            pdfSha256Source: 'emission',
            pdfSha256RecordedAt: createdAt,
            retainUntil: dossierValidityLimit(createdAt),
          });
          return inserted;
        });
        await audit(db, req, 'dossier_created', { userId: user.id, subject: propertyId, metadata: { code } });
        return reply.status(201).send({ dossier: toDossier({ ...row!, createdByName: user.name }) });
      },
    );

    scoped.get('/dossiers/:id/pdf', { schema: { params: idParams } }, async (req, reply) => {
      const { user } = currentAuth(req);
      const found = await visibleDossier(req.params.id);
      const { item } = await requireItemPermission(db, user.id, found?.row, 'dossiers.manage', 'Dossiê não encontrado.');
      const property = await db.query.properties.findFirst({ where: eq(properties.id, item.propertyId) });
      const slug = (property?.name ?? 'imovel')
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase()
        .slice(0, 40);
      return reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `attachment; filename="dossie-${slug || 'imovel'}-${item.code}.pdf"`)
        .header('cache-control', 'private, no-store')
        .header('x-content-type-options', 'nosniff')
        .send(storage.get(item.storageKey));
    });

    /**
     * A fotografia completa da emissão. `intact` recalcula a impressão digital a partir do que
     * está guardado: se alguém mexesse no manifesto direto no banco, apareceria aqui.
     */
    scoped.get('/dossiers/:id/manifest', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const found = await visibleDossier(req.params.id);
      const { item } = await requireItemPermission(db, user.id, found?.row, 'dossiers.manage', 'Dossiê não encontrado.');
      if (!item.manifest || !item.manifestHash) {
        throw errors.notFound('Este dossiê foi emitido antes da fotografia do conteúdo existir.');
      }
      return { manifest: item.manifest, hash: item.manifestHash, intact: manifestHash(item.manifest) === item.manifestHash };
    });

    /**
     * Prorrogar o prazo (contado a partir de agora, sem passar de 5 anos da emissão) e liberar
     * ou fechar os arquivos.
     */
    scoped.patch('/dossiers/:id', { schema: { params: idParams, body: updateDossierInput } }, async (req) => {
      const { user } = currentAuth(req);
      const found = await visibleDossier(req.params.id);
      const { item } = await requireItemPermission(db, user.id, found?.row, 'dossiers.manage', 'Dossiê não encontrado.');
      if (found!.inherited) throw errors.forbidden(INHERITED);
      if (item.revokedAt) throw new AppError('CONFLICT', 'Este dossiê foi revogado. Gere um novo.');
      const { validDays, allowFiles } = req.body;
      const limit = dossierValidityLimit(item.createdAt);
      if (validDays !== undefined && limit.getTime() <= Date.now()) {
        throw new AppError('CONFLICT', 'Este dossiê já chegou ao prazo máximo de 5 anos desde a emissão. Gere um novo.');
      }
      const [updated] = await db
        .update(dossiers)
        .set({
          ...(validDays !== undefined && { expiresAt: expiresFrom(item.createdAt, new Date(), validDays) }),
          ...(allowFiles !== undefined && { allowFiles }),
        })
        .where(eq(dossiers.id, item.id))
        .returning();
      await audit(db, req, 'dossier_updated', {
        userId: user.id,
        subject: item.propertyId,
        metadata: { code: item.code, validDays, allowFiles },
      });
      return { dossier: toDossier({ ...updated!, createdByName: await creatorName(db, item.createdById) }) };
    });

    /** Revogar não apaga o PDF de quem já recebeu, mas a página de verificação passa a dizer que foi revogado. */
    scoped.post('/dossiers/:id/revoke', { schema: { params: idParams } }, async (req) => {
      const { user } = currentAuth(req);
      const found = await visibleDossier(req.params.id);
      const { item } = await requireItemPermission(db, user.id, found?.row, 'dossiers.manage', 'Dossiê não encontrado.');
      if (found!.inherited) throw errors.forbidden(INHERITED);
      const [updated] = await db
        .update(dossiers)
        .set({ revokedAt: sql`coalesce(${dossiers.revokedAt}, now())` })
        .where(eq(dossiers.id, item.id))
        .returning();
      await audit(db, req, 'dossier_revoked', { userId: user.id, subject: item.propertyId, metadata: { code: item.code } });
      return { dossier: toDossier({ ...updated!, createdByName: await creatorName(db, item.createdById) }) };
    });
  });

  // -------------------------------------------------------------------------
  // Verificação pública: quem recebeu o PDF confere se o histórico continua o mesmo.
  // -------------------------------------------------------------------------
  app.get(
    '/public/dossiers/:code',
    {
      schema: { params: z.object({ code: z.string().max(40) }) },
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    async (req, reply): Promise<{ dossier: PublicDossier }> => {
      const code = normalizeDossierCode(req.params.code);
      // A autenticidade vem do registro mínimo, que continua existindo depois que o imóvel sai do Zelo.
      const receipt = code ? await db.query.dossierReceipts.findFirst({ where: eq(dossierReceipts.code, code) }) : undefined;
      if (!receipt) throw errors.notFound(
          'Não encontramos um dossiê com esse código. Confira se digitou certo. Os códigos do Zelo podem ser conferidos por 5 anos depois da emissão; passado esse prazo, o registro é apagado.',
        );
      reply.header('cache-control', 'no-store');
      reply.header('x-robots-tag', 'noindex');

      const row = receipt.dossierId
        ? await db.query.dossiers.findFirst({ where: eq(dossiers.id, receipt.dossierId) })
        : undefined;
      const authenticity = authenticityOf(receipt, row, row ? await propertyTrashed(db, row.propertyId) : false);
      if (!row || authenticity.state !== 'active') return { dossier: { authenticity, details: null } };

      if (!(await isMember(db, req.auth?.user.id, row.propertyId))) {
        await db
          .update(dossiers)
          .set({ viewCount: sql`${dossiers.viewCount} + 1`, lastViewedAt: new Date() })
          .where(eq(dossiers.id, row.id));
      }

      const property = (await db.query.properties.findFirst({ where: eq(properties.id, row.propertyId) }))!;
      // Se o imóvel mudou de dono depois da emissão, quem tem este link (dado pelo dono anterior)
      // não acompanha a posse nova: a conferência para na data da transferência.
      const [ownerChange] = await db
        .select({ at: propertyInvites.acceptedAt })
        .from(propertyInvites)
        .where(
          and(
            eq(propertyInvites.propertyId, row.propertyId),
            eq(propertyInvites.kind, 'transfer'),
            gt(propertyInvites.acceptedAt, row.createdAt),
          ),
        )
        .orderBy(asc(propertyInvites.acceptedAt))
        .limit(1);
      const frozenAt = ownerChange?.at ?? null;
      const report = await verifyProperty(db, storage, row.propertyId, { checkFiles: false });
      const records = await db
        .select({
          id: serviceRecords.id,
          seq: serviceRecords.sealSeq,
          performedOn: serviceRecords.performedOn,
          title: serviceRecords.title,
          category: serviceRecords.category,
          providerName: serviceRecords.providerName,
          hash: serviceRecords.sealHash,
          voidedAt: serviceRecords.voidedAt,
        })
        .from(serviceRecords)
        .where(and(eq(serviceRecords.propertyId, row.propertyId), lte(serviceRecords.sealSeq, row.recordsCount)))
        .orderBy(asc(serviceRecords.sealSeq));
      const [{ total } = { total: 0 }] = await db
        .select({ total: count() })
        .from(serviceRecords)
        .where(
          and(
            eq(serviceRecords.propertyId, row.propertyId),
            isNotNull(serviceRecords.sealSeq),
            frozenAt ? lt(serviceRecords.createdAt, frozenAt) : undefined,
          ),
        );

      let files: PublicDossierFile[] = [];
      if (row.allowFiles && row.manifest) {
        const listed = manifestFiles(row.manifest, new Map(records.map((r) => [r.id, r.title])));
        const current = listed.length
          ? await db
              .select({ id: attachments.id, sha256: attachments.sha256 })
              .from(attachments)
              .where(and(eq(attachments.propertyId, row.propertyId), inArray(attachments.id, listed.map((f) => f.id))))
          : [];
        const shaById = new Map(current.map((a) => [a.id, a.sha256]));
        files = listed.map((f) => ({ ...f, available: shaById.get(f.id) === f.sha256 }));
      }

      // Nome e cidade da emissão; nos dossiês anteriores à versão 3, os de hoje, mas só se o
      // imóvel continua com o mesmo dono.
      const snapshot = row.manifest?.profile;
      const issuedAs =
        snapshot?.name !== undefined
          ? { name: snapshot.name, city: snapshot.city ?? null, state: snapshot.state ?? null }
          : frozenAt
            ? { name: null, city: null, state: null }
            : { name: property.name, city: property.city, state: property.state };
      const lastHash = records.at(-1)?.hash ?? null;
      const intact =
        !report.problems.some((p) => p.seq <= row.recordsCount) &&
        records.length === row.recordsCount &&
        lastHash === row.headHash;

      const details: PublicDossierDetails = {
          code: row.code,
          createdAt: row.createdAt.toISOString(),
          property: issuedAs,
          recordsCount: row.recordsCount,
          headHash: row.headHash,
          intact,
          newerRecords: Math.max(0, total - row.recordsCount),
          ownerChangedAt: frozenAt?.toISOString() ?? null,
          expiresAt: row.expiresAt.toISOString(),
          files,
          content:
            row.manifest && row.manifestHash
              ? await compareManifest(db, row.propertyId, {
                  manifest: row.manifest,
                  hash: row.manifestHash,
                  today: todayIn('America/Sao_Paulo'),
                  // Identificação mexida depois da transferência: não compara (seria a do novo dono).
                  identity: frozenAt && property.updatedAt > frozenAt ? null : propertyIdentity(property),
                  frozenAt,
                })
              : null,
          records: records.map((r) => ({
            seq: r.seq!,
            performedOn: r.performedOn,
            title: r.title,
            category: r.category as Category,
            providerName: r.providerName,
            hash: r.hash!,
            // A anulação acontece depois do selo e não altera o conteúdo selado.
            voided: r.voidedAt !== null,
          })),
      };
      return { dossier: { authenticity, details } };
    },
  );
  /**
   * Arquivo liberado pelo dono: só os da fotografia da emissão, e só se continuam iguais
   * (mesma impressão digital). Um arquivo trocado ou apagado depois não é servido.
   */
  app.get(
    '/public/dossiers/:code/files/:fileId',
    {
      schema: {
        params: z.object({ code: z.string().max(40), fileId: z.uuid() }),
        querystring: z.object({ download: z.enum(['1', 'true']).optional() }),
      },
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
    },
    async (req, reply) => {
      const code = normalizeDossierCode(req.params.code);
      const row = code ? await db.query.dossiers.findFirst({ where: eq(dossiers.code, code) }) : undefined;
      const unavailable = () => errors.notFound('Este arquivo não está disponível.');
      if (!row || !row.allowFiles || !row.manifest) throw unavailable();
      if (publicState(row, await propertyTrashed(db, row.propertyId)) !== 'active') throw unavailable();
      const listed = manifestFiles(row.manifest, new Map()).find((f) => f.id === req.params.fileId);
      if (!listed) throw unavailable();
      const item = await db.query.attachments.findFirst({
        where: and(eq(attachments.id, listed.id), eq(attachments.propertyId, row.propertyId)),
      });
      if (!item || item.sha256 !== listed.sha256) throw unavailable();

      if (!(await isMember(db, req.auth?.user.id, row.propertyId))) {
        await db
          .update(dossiers)
          .set({ fileDownloads: sql`${dossiers.fileDownloads} + 1` })
          .where(eq(dossiers.id, row.id));
      }
      const ascii = item.filename.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '') || 'arquivo';
      return reply
        .type(item.mimeType)
        .header('content-length', item.sizeBytes)
        .header(
          'content-disposition',
          `${req.query.download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(item.filename)}`,
        )
        // O dono pode fechar o acesso a qualquer momento: nada fica guardado em cache.
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .header('x-robots-tag', 'noindex')
        .header(
          'content-security-policy',
          item.mimeType === 'application/pdf'
            ? "default-src 'none'; object-src 'self'"
            : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        )
        .send(storage.get(item.storageKey));
    },
  );
};
