import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { FileTooLargeError, LocalStorage, withHashCache, type Storage } from '../src/lib/storage';
import { S3Storage } from '../src/lib/storage-s3';
import { FakeS3 } from './fake-s3';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function readAll(stream: Readable) {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(chunks);
}

const bytes = (text: string) => Readable.from([Buffer.from(text)]);

const drivers: [string, () => Storage][] = [
  [
    'local',
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'zelo-st-'));
      dirs.push(dir);
      return new LocalStorage(dir);
    },
  ],
  ['s3', () => new S3Storage(new FakeS3(), { bucket: 'anexos' })],
];

describe.each(drivers)('armazenamento %s', (_name, make) => {
  it('grava, lê, confere e exclui', async () => {
    const s = make();
    const info = await s.put('properties/p1/a1', bytes('%PDF-conteudo'), 1000);
    expect(info.sizeBytes).toBe(13);
    expect(info.head.toString()).toBe('%PDF-conteudo'.slice(0, 13));
    expect(await s.hash('properties/p1/a1')).toBe(info.sha256);
    expect((await readAll(s.get('properties/p1/a1'))).toString()).toBe('%PDF-conteudo');

    await s.delete('properties/p1/a1');
    expect(await s.hash('properties/p1/a1')).toBeNull();
    await expect(readAll(s.get('properties/p1/a1'))).rejects.toThrow();
  });

  it('recusa arquivo grande sem gravar nada', async () => {
    const s = make();
    await expect(s.put('properties/p1/big', bytes('x'.repeat(50)), 10)).rejects.toBeInstanceOf(FileTooLargeError);
    expect(await s.hash('properties/p1/big')).toBeNull();
  });

  it('exclui um imóvel inteiro sem tocar nos outros', async () => {
    const s = make();
    await s.put('properties/p1/a', bytes('a'), 10);
    await s.put('properties/p1/dossiers/d', bytes('d'), 10);
    await s.put('properties/p10/b', bytes('b'), 10);
    await s.deletePrefix('properties/p1');
    expect(await s.hash('properties/p1/a')).toBeNull();
    expect(await s.hash('properties/p1/dossiers/d')).toBeNull();
    expect(await s.hash('properties/p10/b')).not.toBeNull();
  });

  it('recusa chaves inválidas', async () => {
    const s = make();
    await expect(s.put('../fora', bytes('x'), 10)).rejects.toThrow();
    expect(() => s.get('a/../../b')).toThrow();
  });
});

describe('armazenamento s3: detalhes', () => {
  it('não deixa temporários para trás, nem quando o arquivo é grande demais', async () => {
    const before = readdirSync(tmpdir()).filter((f) => f.startsWith('zelo-up-')).length;
    const s = new S3Storage(new FakeS3(), { bucket: 'b' });
    await s.put('k/ok', bytes('ok'), 10);
    await expect(s.put('k/big', bytes('x'.repeat(20)), 10)).rejects.toBeInstanceOf(FileTooLargeError);
    expect(readdirSync(tmpdir()).filter((f) => f.startsWith('zelo-up-')).length).toBe(before);
  });

  it('excluir apaga todas as versões (LGPD), mesmo com muitas páginas', async () => {
    const s3 = new FakeS3(2); // páginas pequenas para exercitar a paginação
    const s = new S3Storage(s3, { bucket: 'b' });
    for (let i = 0; i < 3; i++) await s.put('properties/p/a', bytes(`v${i}`), 10);
    for (let i = 0; i < 5; i++) await s.put(`properties/p/f${i}`, bytes('x'), 10);
    await s.put('properties/p/a-outro', bytes('fica'), 10);
    expect(s3.versionCount('b', 'properties/p/a')).toBe(3);

    await s.delete('properties/p/a');
    expect(s3.versionCount('b', 'properties/p/a')).toBe(0);
    expect(s3.current('b', 'properties/p/a-outro')?.toString()).toBe('fica');

    await s.deletePrefix('properties/p');
    expect(s3.versionCount('b')).toBe(0);
  });

  it('sem purgeVersions, só cria o marcador de exclusão', async () => {
    const s3 = new FakeS3();
    const s = new S3Storage(s3, { bucket: 'b', purgeVersions: false });
    await s.put('k/a', bytes('a'), 10);
    await s.delete('k/a');
    expect(s3.current('b', 'k/a')).toBeNull();
    expect(s3.versionCount('b', 'k/a')).toBe(2);
  });

  it('envia o SHA-256 para o S3 conferir o recebimento', async () => {
    const s3 = new FakeS3();
    const sent: unknown[] = [];
    const spy = { send: (c: any) => (sent.push(c.input), s3.send(c)) };
    const s = new S3Storage(spy, { bucket: 'b' });
    const info = await s.put('k/a', bytes('abc'), 10);
    const put = sent[0] as { ChecksumSHA256: string; ContentLength: number };
    expect(Buffer.from(put.ChecksumSHA256, 'base64').toString('hex')).toBe(info.sha256);
    expect(put.ContentLength).toBe(3);
  });
});

describe('cache de verificação de arquivos', () => {
  function counting() {
    let calls = 0;
    const base = new S3Storage(new FakeS3(), { bucket: 'b' });
    const wrapped: Storage = {
      ...base,
      put: base.put.bind(base),
      get: base.get.bind(base),
      delete: base.delete.bind(base),
      deletePrefix: base.deletePrefix.bind(base),
      hash: (k) => (calls++, base.hash(k)),
    };
    return { wrapped, calls: () => calls };
  }

  it('reaproveita o hash dentro do prazo e confere de novo depois', async () => {
    let clock = 0;
    const { wrapped, calls } = counting();
    const s = withHashCache(wrapped, 1000, () => clock);
    await s.put('k/a', bytes('a'), 10);
    const h = await s.hash('k/a');
    expect(await s.hash('k/a')).toBe(h);
    expect(calls()).toBe(1);
    clock = 1001;
    await s.hash('k/a');
    expect(calls()).toBe(2);
  });

  it('não guarda ausência e esquece arquivos excluídos', async () => {
    const { wrapped, calls } = counting();
    const s = withHashCache(wrapped, 60_000);
    expect(await s.hash('k/nada')).toBeNull();
    expect(await s.hash('k/nada')).toBeNull();
    expect(calls()).toBe(2);

    await s.put('properties/p/a', bytes('a'), 10);
    await s.hash('properties/p/a');
    await s.deletePrefix('properties/p');
    expect(await s.hash('properties/p/a')).toBeNull();
  });

  it('prazo zero desliga o cache', () => {
    const base = new LocalStorage(tmpdir());
    expect(withHashCache(base, 0)).toBe(base);
  });
});

describe('configuração de armazenamento e backup', () => {
  const base = { NODE_ENV: 'test', DATABASE_URL: 'postgres://x@localhost/x', APP_URL: 'http://localhost:5173' };

  it('padrão local, sem cache; s3 com cache de 24h', () => {
    expect(loadConfig(base).STORAGE_DRIVER).toBe('local');
    expect(loadConfig(base).FILE_CHECK_CACHE_HOURS).toBe(0);
    const s3 = loadConfig({ ...base, STORAGE_DRIVER: 's3', S3_BUCKET: 'anexos', S3_REGION: 'sa-east-1' });
    expect(s3.FILE_CHECK_CACHE_HOURS).toBe(24);
    expect(s3.S3_PURGE_VERSIONS).toBe(true);
  });

  it('exige bucket e região no s3', () => {
    expect(() => loadConfig({ ...base, STORAGE_DRIVER: 's3' })).toThrow(/Configuração inválida/);
  });

  it('backup exige bucket, região e chave pública, num bucket diferente dos anexos', () => {
    expect(() => loadConfig({ ...base, BACKUP_ENABLED: 'true' })).toThrow(/Configuração inválida/);
    expect(() =>
      loadConfig({
        ...base,
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'mesmo',
        S3_REGION: 'sa-east-1',
        BACKUP_ENABLED: 'true',
        BACKUP_S3_BUCKET: 'mesmo',
        BACKUP_S3_REGION: 'sa-east-1',
        BACKUP_PUBLIC_KEY: 'x',
      }),
    ).toThrow(/Configuração inválida/);
  });
});
