import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { DOSSIER_CODE_ALPHABET, defaultFeatures } from '@zelo/shared';
import { dossierReceipts } from '../src/db/schema';
import { pruneExpiredReceipts } from '../src/modules/dossiers/receipts';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();
/** Código válido (mesmo alfabeto dos códigos emitidos), sorteado para não colidir. */
const code = () => Array.from({ length: 12 }, () => DOSSIER_CODE_ALPHABET[Math.floor(Math.random() * DOSSIER_CODE_ALPHABET.length)]).join('');
const DAY = 86_400_000;

describe('guarda do registro mínimo dos dossiês', () => {
  it('apaga só o registro sem dossiê depois de 5 anos da emissão', async () => {
    const now = new Date();
    const removedOld = code();
    const removedRecent = code();
    await t.db.insert(dossierReceipts).values([
      // Imóvel excluído, emitido há mais de 5 anos: sai.
      { code: removedOld, issuedAt: new Date(now.getTime() - 1900 * DAY), recordsCount: 3, retainUntil: new Date(now.getTime() - DAY), closedAt: new Date(now.getTime() - 400 * DAY) },
      // Imóvel excluído, ainda dentro do prazo: fica.
      { code: removedRecent, issuedAt: new Date(now.getTime() - 100 * DAY), recordsCount: 1, retainUntil: new Date(now.getTime() + 1700 * DAY), closedAt: now },
    ]);

    // Dossiê que ainda existe, com o prazo de guarda vencido: fica (o dossiê responde como vencido).
    const c = await t.client();
    await c.post('/api/auth/register', { ...validUser, email: `r${randomUUID()}@exemplo.com` });
    const propertyId = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json().property.id;
    const live = (await c.post(`/api/properties/${propertyId}/dossiers`, { includePhotos: false })).json().dossier;
    await t.db.update(dossierReceipts).set({ retainUntil: new Date(now.getTime() - DAY) }).where(eq(dossierReceipts.code, live.code));

    const anon = await t.client();
    expect((await anon.get(`/api/public/dossiers/${removedOld}`)).json().dossier.authenticity.state).toBe('removed');

    const res = await pruneExpiredReceipts(t.db, { now });
    expect(res.deleted).toBeGreaterThanOrEqual(1);
    const left = await t.db
      .select({ code: dossierReceipts.code })
      .from(dossierReceipts)
      .where(inArray(dossierReceipts.code, [removedOld, removedRecent, live.code]));
    expect(left.map((r) => r.code).sort()).toEqual([removedRecent, live.code].sort());

    // Depois da guarda, o código é desconhecido, e a resposta explica o prazo.
    const gone = await anon.get(`/api/public/dossiers/${removedOld}`);
    expect(gone.statusCode).toBe(404);
    expect(gone.json().error.message).toContain('5 anos depois da emissão');

    // De novo, não faz nada com o que ficou.
    await pruneExpiredReceipts(t.db, { now });
    expect(await t.db.$count(dossierReceipts, inArray(dossierReceipts.code, [removedRecent, live.code]))).toBe(2);
  });
});
