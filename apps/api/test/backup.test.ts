import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultFeatures, todayIn } from '@zelo/shared';
import { eq } from 'drizzle-orm';
import { buildApp } from '../src/app';
import { loadConfig } from '../src/config';
import type { Db } from '../src/db/client';
import { attachments, backupCopies } from '../src/db/schema';
import { BackupFormatError, decryptStream, encryptStream, parsePrivateKey, parsePublicKey } from '../src/lib/backup-crypto';
import { runBackup } from '../src/modules/backup/run';
import { FakeS3 } from './fake-s3';
import { TEST_DATABASE_URL } from './global-setup';
import { setupTestApp, validUser } from './helpers';

const t = setupTestApp();

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 3072,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

async function transform(data: Buffer, stream: NodeJS.ReadWriteStream) {
  const chunks: Buffer[] = [];
  await pipeline(Readable.from([data]), stream, async function* (src) {
    for await (const c of src) chunks.push(Buffer.from(c as Uint8Array));
  });
  return Buffer.concat(chunks);
}

describe('cifra dos backups', () => {
  const pub = parsePublicKey(publicKey);
  const priv = parsePrivateKey(privateKey);

  it('cifra e decifra, inclusive arquivo vazio', async () => {
    const data = Buffer.from('PGDMP'.repeat(10_000));
    const enc = await transform(data, encryptStream(pub));
    expect(enc.subarray(0, 8).toString()).toBe('ZELOBAK1');
    expect(enc.includes(Buffer.from('PGDMPPGDMP'))).toBe(false);
    expect((await transform(enc, decryptStream(priv))).equals(data)).toBe(true);

    const empty = await transform(Buffer.alloc(0), encryptStream(pub));
    expect((await transform(empty, decryptStream(priv))).length).toBe(0);
  });

  it('aceita a chave em base64 (variável de ambiente de uma linha)', () => {
    expect(() => parsePublicKey(Buffer.from(publicKey).toString('base64'))).not.toThrow();
    expect(() => parsePublicKey(publicKey.replace(/\n/g, '\\n'))).not.toThrow();
  });

  it('recusa chave RSA curta', () => {
    const weak = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    expect(() => parsePublicKey(weak.publicKey)).toThrow();
  });

  it('detecta adulteração, corte e chave errada', async () => {
    const enc = await transform(Buffer.from('dados importantes'), encryptStream(pub));
    const tampered = Buffer.from(enc);
    tampered[tampered.length - 20]! ^= 1;
    await expect(transform(tampered, decryptStream(priv))).rejects.toBeInstanceOf(BackupFormatError);
    await expect(transform(enc.subarray(0, enc.length - 5), decryptStream(priv))).rejects.toBeInstanceOf(BackupFormatError);
    const other = generateKeyPairSync('rsa', {
      modulusLength: 3072,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    await expect(transform(enc, decryptStream(parsePrivateKey(other.privateKey)))).rejects.toThrow();
  });
});

describe('/api/health', () => {
  it('responde ok com o banco no ar', async () => {
    const res = await (await t.appPromise).inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('responde 503 quando o banco não responde', async () => {
    const config = loadConfig({ NODE_ENV: 'test', DATABASE_URL: TEST_DATABASE_URL, APP_URL: 'http://localhost:5173' });
    const db = { execute: () => Promise.reject(new Error('fora do ar')) } as unknown as Db;
    const app = await buildApp({ config, db, storage: t.storage, rateLimit: false, logger: false });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ status: 'unavailable', checks: { database: 'down' } });
    await app.close();
  });
});

function hasPgDump() {
  try {
    execFileSync('pg_dump', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

describe.skipIf(!hasPgDump())('backup independente', () => {
  const config = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    APP_URL: 'http://localhost:5173',
    BACKUP_ENABLED: 'true',
    BACKUP_S3_BUCKET: 'zelo-backup',
    BACKUP_S3_REGION: 'sa-east-1',
    BACKUP_PUBLIC_KEY: Buffer.from(publicKey).toString('base64'),
  });
  const silent = { error: () => {}, warn: () => {}, info: () => {} } as never;
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3, 4, 5]);

  async function withAttachments(n: number) {
    await t.sql`TRUNCATE backup_copies`;
    const c = await t.client();
    await c.post('/api/auth/register', validUser);
    const property = (await c.post('/api/properties', { name: 'Casa', kind: 'house', features: defaultFeatures('house') })).json()
      .property as { id: string };
    const record = (
      await c.post(`/api/properties/${property.id}/records`, {
        title: 'Pintura',
        category: 'electrical',
        performedOn: todayIn('America/Sao_Paulo'),
      })
    ).json().record as { id: string };
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const up = await c.upload(`/api/properties/${property.id}/attachments?recordId=${record.id}`, JPEG, `f${i}.jpg`);
      expect(up.statusCode).toBe(201);
      ids.push(up.json().attachment.id);
    }
    return { c, ids };
  }

  it('dump cifrado restaurável + cópia incremental dos arquivos', async () => {
    const { c, ids } = await withAttachments(2);
    const s3 = new FakeS3();
    const deps = { config, db: t.db, storage: t.storage, backup: s3, log: silent, now: new Date('2026-12-01T12:00:00Z') };

    const first = await runBackup(deps);
    expect(first.failures).toEqual([]);
    expect(first.filesCopied).toBe(2);
    expect(first.dumpKey).toMatch(/^db\/daily\/zelo-2026-12-01T12-00-00-000Z\.dump\.enc$/);
    const dump = s3.current('zelo-backup', first.dumpKey)!;
    // Dia 1º: também uma cópia mensal.
    expect([...s3.buckets.get('zelo-backup')!.keys()].some((k) => k.startsWith('db/monthly/'))).toBe(true);
    const plain = await transform(dump, decryptStream(parsePrivateKey(privateKey)));
    expect(plain.subarray(0, 5).toString()).toBe('PGDMP');
    // O dump é um arquivo válido para o pg_restore (lista o conteúdo sem restaurar).
    const file = path.join(t.storageDir, 'restore.dump');
    writeFileSync(file, plain);
    const listing = execFileSync('pg_restore', ['--list', file]).toString();
    expect(listing).toContain('TABLE public attachments');
    expect(listing).not.toContain('pgboss');

    // Segunda execução: nada novo para copiar.
    const second = await runBackup({ ...deps, now: new Date('2026-12-02T12:00:00Z') });
    expect(second.filesCopied).toBe(0);
    expect([...s3.buckets.get('zelo-backup')!.keys()].filter((k) => k.startsWith('db/monthly/'))).toHaveLength(1);

    // Anexo excluído no Zelo sai do backup (com marcador; a versão antiga expira pela regra do bucket).
    const [removed] = await t.db.select().from(attachments).where(eq(attachments.id, ids[0]!));
    expect((await c.delete(`/api/attachments/${ids[0]}`)).statusCode).toBe(204);
    const third = await runBackup(deps);
    expect(third.filesRemoved).toBe(1);
    expect(s3.current('zelo-backup', `files/${removed!.storageKey}`)).toBeNull();
    expect(await t.db.select().from(backupCopies)).toHaveLength(1);
  });

  it('arquivo adulterado aparece como falha de conferência e não é copiado', async () => {
    const { ids } = await withAttachments(1);
    const [att] = await t.db.select().from(attachments).where(eq(attachments.id, ids[0]!));
    // Mesmo tamanho, conteúdo diferente: só a conferência do SHA-256 pega.
    writeFileSync(path.join(t.storageDir, att!.storageKey), Buffer.from('trocado-16-bytes'));
    const s3 = new FakeS3();
    const res = await runBackup({ config, db: t.db, storage: t.storage, backup: s3, log: silent });
    expect(res.filesCopied).toBe(0);
    expect(res.failures).toEqual([expect.objectContaining({ key: att!.storageKey, reason: 'checksum' })]);
    expect(await t.db.select().from(backupCopies)).toHaveLength(0);
  });

  it('arquivo sumido vira falha sem derrubar o processo', async () => {
    const { ids } = await withAttachments(1);
    const [att] = await t.db.select().from(attachments).where(eq(attachments.id, ids[0]!));
    await t.storage.delete(att!.storageKey);
    const res = await runBackup({ config, db: t.db, storage: t.storage, backup: new FakeS3(), log: silent });
    expect(res.failures).toEqual([expect.objectContaining({ key: att!.storageKey, reason: 'error' })]);
  });

  it('pg_dump com erro faz o backup falhar', async () => {
    const bad = { ...config, DATABASE_URL: TEST_DATABASE_URL.replace(/\/[^/]+$/, '/banco_que_nao_existe') };
    await expect(runBackup({ config: bad, db: t.db, storage: t.storage, backup: new FakeS3(), log: silent })).rejects.toThrow(
      /pg_dump/,
    );
  });
});
