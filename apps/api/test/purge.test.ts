import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { defaultFeatures, todayIn } from '@zelo/shared';
import {
  attachments,
  auditEvents,
  dossierReceipts,
  dossiers,
  properties,
  serviceRecords,
  storageDeletions,
} from '../src/db/schema';
import { purgeTrashedProperties } from '../src/modules/properties/purge';
import { storedSha256 } from '../src/modules/dossiers/receipts';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const today = todayIn('America/Sao_Paulo');
const PDF = new TextEncoder().encode('%PDF-1.4\n%arquivo de teste\n');

/** Imóvel com um serviço com arquivo e dois dossiês (um revogado), já na lixeira. */
async function trashedProperty() {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email: `p${randomUUID()}@exemplo.com` });
  const propertyId = (await c.post('/api/properties', { name: 'Casa do Vale', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  const record = (
    await c.post(`/api/properties/${propertyId}/records`, { title: 'Troca do disjuntor', category: 'electrical', performedOn: today })
  ).json().record;
  expect((await c.upload(`/api/properties/${propertyId}/attachments?recordId=${record.id}`, PDF, 'nota.pdf')).statusCode).toBe(201);
  const kept = (await c.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
  const revoked = (await c.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
  expect((await c.post(`/api/dossiers/${revoked.id}/revoke`)).statusCode).toBe(200);
  expect((await c.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(204);
  const [file] = await t.db.select().from(attachments).where(eq(attachments.propertyId, propertyId));
  const [pdf] = await t.db.select().from(dossiers).where(eq(dossiers.id, kept.id));
  return { c, propertyId, kept, revoked, fileKey: file!.storageKey, pdfKey: pdf!.storageKey };
}

const expire = (propertyId: string) =>
  t.db
    .update(properties)
    .set({ purgeAfter: new Date(Date.now() - 60_000) })
    .where(eq(properties.id, propertyId));

describe('exclusão definitiva da lixeira', () => {
  it('antes do prazo, nada acontece', async () => {
    const { propertyId, fileKey } = await trashedProperty();
    expect(await purgeTrashedProperties(t.db, t.storage, { propertyIds: [propertyId] })).toEqual({ purged: 0, skipped: 0 });
    expect(await t.db.$count(properties, eq(properties.id, propertyId))).toBe(1);
    expect(await t.storage.hash(fileKey)).not.toBeNull();
  });

  it('depois do prazo, apaga o imóvel e os arquivos, e deixa o registro mínimo dos dossiês', async () => {
    const { propertyId, kept, revoked, fileKey, pdfKey } = await trashedProperty();
    const storedPdfHash = await storedSha256(t.storage, pdfKey);
    expect(storedPdfHash).toMatch(/^[0-9a-f]{64}$/);
    // Dossiê antigo, de antes da conferência do PDF: o hash é calculado antes de apagar o arquivo.
    await t.db
      .update(dossierReceipts)
      .set({ pdfSha256: null, pdfSha256Source: null, pdfSha256RecordedAt: null })
      .where(eq(dossierReceipts.code, kept.code));
    await expire(propertyId);

    expect(await purgeTrashedProperties(t.db, t.storage, { propertyIds: [propertyId] })).toEqual({ purged: 1, skipped: 0 });

    expect(await t.db.$count(properties, eq(properties.id, propertyId))).toBe(0);
    expect(await t.db.$count(serviceRecords, eq(serviceRecords.propertyId, propertyId))).toBe(0);
    expect(await t.storage.hash(fileKey)).toBeNull();
    expect(await t.storage.hash(pdfKey)).toBeNull();
    expect(await t.db.$count(storageDeletions, eq(storageDeletions.key, `properties/${propertyId}`))).toBe(0);

    const receipts = await t.db.select().from(dossierReceipts).where(eq(dossierReceipts.code, kept.code));
    expect(receipts[0]).toMatchObject({ dossierId: null, pdfSha256Source: 'backfill', finalRevokedAt: null });
    expect(receipts[0]!.pdfSha256).toBe(storedPdfHash);
    expect(receipts[0]!.closedAt).not.toBeNull();
    expect(receipts[0]!.finalExpiresAt!.toISOString()).toBe(kept.expiresAt);
    const [rev] = await t.db.select().from(dossierReceipts).where(eq(dossierReceipts.code, revoked.code));
    expect(rev!.finalRevokedAt).not.toBeNull();

    // A página pública confirma a emissão, sem nada do imóvel, e a cópia baixada continua conferível.
    const anon = await t.client();
    const pub = (await anon.get(`/api/public/dossiers/${kept.code}`)).json().dossier;
    expect(pub.details).toBeNull();
    expect(pub.authenticity).toMatchObject({ code: kept.code, state: 'removed', revokedAt: null });
    expect(pub.authenticity.removedAt).not.toBeNull();
    expect(pub.authenticity.pdf.sha256).toBe(receipts[0]!.pdfSha256);
    expect(JSON.stringify(pub)).not.toContain('Casa do Vale');
    expect((await anon.get(`/api/public/dossiers/${revoked.code}`)).json().dossier.authenticity.state).toBe('removed');

    const purgedEvents = await t.db.select().from(auditEvents).where(eq(auditEvents.action, 'property_purged'));
    expect(purgedEvents.find((e) => e.metadata?.propertyId === propertyId)?.metadata).toMatchObject({ dossiers: 2 });
  });

  it('com o armazenamento fora do ar, o imóvel sai e os arquivos ficam na fila', async () => {
    const { propertyId, fileKey } = await trashedProperty();
    await expire(propertyId);
    const original = t.storage.deletePrefix;
    t.storage.deletePrefix = async () => {
      throw new Error('armazenamento fora do ar');
    };
    try {
      expect((await purgeTrashedProperties(t.db, t.storage, { propertyIds: [propertyId] })).purged).toBe(1);
    } finally {
      t.storage.deletePrefix = original;
    }
    expect(await t.db.$count(properties, eq(properties.id, propertyId))).toBe(0);
    expect(await t.storage.hash(fileKey)).not.toBeNull();
    const [pending] = await t.db.select().from(storageDeletions).where(eq(storageDeletions.key, `properties/${propertyId}`));
    expect(pending).toMatchObject({ isPrefix: true, reason: 'property_purged', attempts: 1 });
  });

  it('pula o imóvel travado por outra transação (outra instância ou restauração em curso)', async () => {
    const { propertyId } = await trashedProperty();
    await expire(propertyId);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    const tx = t.sql.begin(async (q) => {
      await q`select id from properties where id = ${propertyId} for update`;
      locked();
      await held;
    });
    await isLocked;
    try {
      expect(await purgeTrashedProperties(t.db, t.storage, { propertyIds: [propertyId] })).toEqual({ purged: 0, skipped: 1 });
    } finally {
      release();
      await tx;
    }
    expect((await purgeTrashedProperties(t.db, t.storage, { propertyIds: [propertyId] })).purged).toBe(1);
  });

  it('restaurado a tempo, não é apagado', async () => {
    const { c, propertyId } = await trashedProperty();
    expect((await c.post(`/api/properties/${propertyId}/restore`)).statusCode).toBe(200);
    expect(await purgeTrashedProperties(t.db, t.storage, { propertyIds: [propertyId] })).toEqual({ purged: 0, skipped: 0 });
    expect((await c.get(`/api/properties/${propertyId}`)).statusCode).toBe(200);
  });

  it('vencido, sai da lixeira da proprietária mesmo antes do job', async () => {
    const { c, propertyId } = await trashedProperty();
    await expire(propertyId);
    expect((await c.get('/api/properties/trash')).json().properties).toEqual([]);
  });
});
