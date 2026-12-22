import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { and, eq, lte } from 'drizzle-orm';
import { defaultFeatures } from '@zelo/shared';
import { attachments, properties, storageDeletions } from '../src/db/schema';
import { enqueueStorageDeletion, processStorageDeletions } from '../src/lib/storage-deletions';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
const PDF = new TextEncoder().encode('%PDF-1.4\n%arquivo de teste\n');

async function propertyWithFile() {
  const c = await t.client();
  await c.post('/api/auth/register', { ...validUser, email: `p${randomUUID()}@exemplo.com` });
  const propertyId = (await c.post('/api/properties', { name: 'Casa Teste', kind: 'house', features: defaultFeatures('house') })).json()
    .property.id as string;
  const doc = (await c.post(`/api/properties/${propertyId}/documents`, { type: 'deed', title: 'Escritura' })).json().document;
  const up = await c.upload(`/api/properties/${propertyId}/attachments?documentId=${doc.id}`, PDF, 'escritura.pdf');
  expect(up.statusCode).toBe(201);
  const [file] = await t.db.select().from(attachments).where(eq(attachments.documentId, doc.id));
  return { c, propertyId, doc, key: file!.storageKey };
}

/** Faz o armazenamento falhar nas exclusões enquanto `fn` roda. */
async function withBrokenStorage<T>(fn: () => Promise<T>) {
  const { storage } = t;
  const original = { delete: storage.delete, deletePrefix: storage.deletePrefix };
  storage.delete = async () => {
    throw new Error('armazenamento fora do ar');
  };
  storage.deletePrefix = storage.delete;
  try {
    return await fn();
  } finally {
    storage.delete = original.delete;
    storage.deletePrefix = original.deletePrefix;
  }
}

describe('fila de exclusão de arquivos', () => {
  it('apaga o arquivo depois do commit, na hora, sem deixar ordem na fila', async () => {
    const { c, doc, key } = await propertyWithFile();
    expect(await t.storage.hash(key)).not.toBeNull();
    expect((await c.delete(`/api/documents/${doc.id}`)).statusCode).toBe(204);
    expect(await t.storage.hash(key)).toBeNull();
    expect(await t.db.$count(storageDeletions, eq(storageDeletions.key, key))).toBe(0);
  });

  it('com o armazenamento fora do ar, o dado sai, a ordem fica e o job termina depois', async () => {
    const { c, propertyId, key } = await propertyWithFile();
    // A exclusão da conta apaga de vez os imóveis dela que estão na lixeira.
    expect((await c.post(`/api/properties/${propertyId}/trash`, { password: validUser.password })).statusCode).toBe(204);
    const res = await withBrokenStorage(() => c.post('/api/account/delete', { password: validUser.password }));
    expect(res.statusCode).toBe(204);
    expect(await t.db.$count(properties, eq(properties.id, propertyId))).toBe(0);
    // O arquivo continua lá, mas não há mais linha no banco que leve a ele.
    expect(await t.storage.hash(key)).not.toBeNull();
    const [pending] = await t.db.select().from(storageDeletions).where(eq(storageDeletions.key, `properties/${propertyId}`));
    expect(pending).toMatchObject({ isPrefix: true, reason: 'account_deleted', attempts: 1 });
    expect(pending!.lastError).toContain('fora do ar');

    // Antes do prazo, o job não tenta de novo; depois, termina o serviço.
    const due = (now: Date) =>
      t.db.select({ id: storageDeletions.id }).from(storageDeletions).where(and(eq(storageDeletions.id, pending!.id), lte(storageDeletions.nextAttemptAt, now)));
    expect(await due(new Date())).toEqual([]);
    const later = new Date(Date.now() + 2 * 60 * 60_000);
    expect(await due(later)).toHaveLength(1);
    expect(await processStorageDeletions(t.db, t.storage, { ids: [pending!.id], now: later })).toMatchObject({ deleted: 1, failed: 0 });
    expect(await t.storage.hash(key)).toBeNull();
    expect(await t.db.$count(storageDeletions, eq(storageDeletions.id, pending!.id))).toBe(0);
  });

  it('espera 1h, 6h e depois 24h entre tentativas, e avisa quando empaca', async () => {
    const id = randomUUID();
    const [qid] = await enqueueStorageDeletion(t.db, [{ key: `properties/${id}/${randomUUID()}` }], 'teste');
    let now = new Date('2027-01-01T00:00:00Z');
    const waits: number[] = [];
    let stuck = 0;
    await withBrokenStorage(async () => {
      for (let i = 0; i < 5; i++) {
        stuck = (await processStorageDeletions(t.db, t.storage, { ids: [qid!], now })).stuck;
        const [row] = await t.db.select().from(storageDeletions).where(eq(storageDeletions.id, qid!));
        waits.push((row!.nextAttemptAt.getTime() - now.getTime()) / 3_600_000);
        now = row!.nextAttemptAt;
      }
    });
    expect(waits).toEqual([1, 6, 24, 24, 24]);
    expect(stuck).toBeGreaterThanOrEqual(1);
    await t.db.delete(storageDeletions).where(eq(storageDeletions.id, qid!));
  });

  it('se a transação volta atrás, a ordem some junto e nada é apagado', async () => {
    const { key } = await propertyWithFile();
    await expect(
      t.db.transaction(async (tx) => {
        await enqueueStorageDeletion(tx, [{ key }], 'teste');
        throw new Error('desistiu');
      }),
    ).rejects.toThrow('desistiu');
    expect(await t.db.$count(storageDeletions, eq(storageDeletions.key, key))).toBe(0);
    expect(await t.storage.hash(key)).not.toBeNull();
  });

  it('só aceita chaves geradas pelo servidor e o prefixo de um imóvel', async () => {
    for (const bad of [{ prefix: '' }, { prefix: 'properties' }, { prefix: `properties/${randomUUID()}/x` }, { key: '../etc' }, { key: 'properties/x/y' }]) {
      await expect(enqueueStorageDeletion(t.db, [bad as never], 'teste')).rejects.toThrow(/inválid/);
    }
    // Repetir a mesma ordem não duplica.
    const key = `properties/${randomUUID()}/dossiers/${randomUUID()}`;
    await enqueueStorageDeletion(t.db, [{ key }], 'teste');
    await enqueueStorageDeletion(t.db, [{ key }], 'teste');
    expect(await t.db.$count(storageDeletions, eq(storageDeletions.key, key))).toBe(1);
  });
});
