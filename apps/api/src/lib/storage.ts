import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Armazenamento dos anexos.
 *
 * A implementação local grava em disco. A interface é pequena de propósito: trocar por
 * um armazenamento de objetos (S3, R2...) não muda o resto do código.
 * As chaves são sempre geradas pelo servidor; nenhum nome vindo do usuário vira caminho.
 */
export interface Storage {
  /** Grava o fluxo, calculando tamanho e SHA-256. Falha com `FileTooLargeError` se passar de `maxBytes`. */
  put(key: string, data: Readable, maxBytes: number): Promise<{ sizeBytes: number; sha256: string; head: Buffer }>;
  get(key: string): Readable;
  /** SHA-256 do conteúdo guardado, ou null se o arquivo sumiu. */
  hash(key: string): Promise<string | null>;
  delete(key: string): Promise<void>;
  deletePrefix(prefix: string): Promise<void>;
}

export class FileTooLargeError extends Error {}

const KEY_RE = /^[a-z0-9-]+(\/[a-z0-9-]+)*$/;

/** As chaves são geradas pelo servidor; qualquer outra coisa é um erro de programação. */
export function assertValidKey(key: string) {
  if (!KEY_RE.test(key)) throw new Error(`Chave de armazenamento inválida: ${key}`);
}

export class LocalStorage implements Storage {
  private readonly root: string;

  constructor(dir: string) {
    this.root = path.resolve(dir);
  }

  private pathFor(key: string) {
    assertValidKey(key);
    return path.join(this.root, ...key.split('/'));
  }

  async put(key: string, data: Readable, maxBytes: number) {
    const finalPath = this.pathFor(key);
    await mkdir(path.dirname(finalPath), { recursive: true });
    const tmpPath = path.join(path.dirname(finalPath), `.tmp-${randomUUID()}`);
    const hash = createHash('sha256');
    let size = 0;
    const chunks: Buffer[] = [];
    let headLen = 0;

    const meter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        size += chunk.length;
        if (size > maxBytes) return cb(new FileTooLargeError());
        if (headLen < 16) {
          chunks.push(chunk.subarray(0, 16 - headLen));
          headLen += Math.min(chunk.length, 16 - headLen);
        }
        hash.update(chunk);
        cb(null, chunk);
      },
    });

    try {
      await pipeline(data, meter, createWriteStream(tmpPath, { flags: 'wx' }));
      await rename(tmpPath, finalPath);
    } catch (err) {
      await rm(tmpPath, { force: true });
      throw err;
    }
    return { sizeBytes: size, sha256: hash.digest('hex'), head: Buffer.concat(chunks) };
  }

  get(key: string) {
    return createReadStream(this.pathFor(key));
  }

  async hash(key: string) {
    const file = this.pathFor(key);
    try {
      await stat(file);
    } catch {
      return null;
    }
    const hash = createHash('sha256');
    await pipeline(createReadStream(file), hash);
    return hash.digest('hex');
  }

  async delete(key: string) {
    await rm(this.pathFor(key), { force: true });
  }

  async deletePrefix(prefix: string) {
    await rm(this.pathFor(prefix), { recursive: true, force: true });
  }
}

/**
 * Guarda por um tempo o resultado de `hash()`. As chaves nunca são reaproveitadas e os
 * arquivos não são sobrescritos, então reler um arquivo remoto a cada verificação do
 * histórico só gastaria tráfego. Adulterações no armazenamento continuam sendo detectadas,
 * no máximo `ttlMs` depois (e o backup diário confere o SHA-256 de cada arquivo que copia).
 */
export function withHashCache(storage: Storage, ttlMs: number, now = () => Date.now()): Storage {
  if (ttlMs <= 0) return storage;
  const cache = new Map<string, { hash: string; at: number }>();
  const MAX_ENTRIES = 50_000;
  return {
    put: (key, data, maxBytes) => {
      cache.delete(key);
      return storage.put(key, data, maxBytes);
    },
    get: (key) => storage.get(key),
    async hash(key) {
      const hit = cache.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.hash;
      const hash = await storage.hash(key);
      // Arquivo ausente nunca fica em cache: o relatório mostra o problema na hora.
      if (hash === null) cache.delete(key);
      else {
        if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value!);
        cache.set(key, { hash, at: now() });
      }
      return hash;
    },
    async delete(key) {
      cache.delete(key);
      await storage.delete(key);
    },
    async deletePrefix(prefix) {
      for (const key of cache.keys()) if (key.startsWith(`${prefix}/`)) cache.delete(key);
      await storage.deletePrefix(prefix);
    },
  };
}

/** Identifica o tipo pelo conteúdo (assinatura no início do arquivo), não pela extensão. */
export function sniffMimeType(head: Buffer) {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
  if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  if (head.length >= 5 && head.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** Nome de arquivo seguro para exibir e baixar. */
export function cleanFilename(name: string | undefined, mime: string) {
  const base = path
    .basename(name ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f"\\/<>:|?*]+/g, '')
    .trim()
    .slice(-120);
  const fallbackExt = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' }[mime];
  return base || `arquivo.${fallbackExt ?? 'bin'}`;
}
