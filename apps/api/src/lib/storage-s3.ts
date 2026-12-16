import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  S3Client,
  type ObjectIdentifier,
} from '@aws-sdk/client-s3';
import { FileTooLargeError, assertValidKey, type Storage } from './storage';

/** O mínimo do cliente S3 que o adaptador usa (permite um cliente falso nos testes). */
export type S3Sender = Pick<S3Client, 'send'>;

export interface S3StorageOptions {
  bucket: string;
  /**
   * Excluir apaga também as versões antigas do objeto. Com o versionamento do bucket ligado,
   * sem isso um arquivo "excluído" continuaria guardado, contrariando a exclusão de dados (LGPD).
   * A proteção contra perda fica com o backup independente, numa conta separada.
   */
  purgeVersions?: boolean;
}

export function createS3Client(opts: {
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle?: boolean;
}) {
  return new S3Client({
    region: opts.region,
    endpoint: opts.endpoint,
    forcePathStyle: opts.forcePathStyle,
    credentials:
      opts.accessKeyId && opts.secretAccessKey
        ? { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey }
        : undefined,
    // Só envia checksums quando o próprio Zelo pede: compatível com serviços "S3-compatíveis".
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

function isNotFound(err: unknown) {
  const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
  return e?.name === 'NoSuchKey' || e?.name === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

/**
 * Anexos num armazenamento de objetos compatível com S3 (Amazon S3, bucket do Lightsail...).
 *
 * O envio passa primeiro por um arquivo temporário: assim o tamanho e o SHA-256 ficam
 * conhecidos antes de subir, o limite de tamanho vale sem segurar o arquivo na memória,
 * e o S3 confere o SHA-256 ao receber (o objeto não é gravado se chegar corrompido).
 */
export class S3Storage implements Storage {
  private readonly bucket: string;
  private readonly purgeVersions: boolean;

  constructor(
    private readonly client: S3Sender,
    opts: S3StorageOptions,
  ) {
    this.bucket = opts.bucket;
    this.purgeVersions = opts.purgeVersions ?? true;
  }

  async put(key: string, data: Readable, maxBytes: number) {
    assertValidKey(key);
    const dir = await mkdtemp(path.join(tmpdir(), 'zelo-up-'));
    const tmpPath = path.join(dir, randomUUID());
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
      const digest = hash.digest();
      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: createReadStream(tmpPath),
          ContentLength: size,
          ChecksumSHA256: digest.toString('base64'),
          ContentType: 'application/octet-stream',
        }),
      );
      return { sizeBytes: size, sha256: digest.toString('hex'), head: Buffer.concat(chunks) };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  get(key: string): Readable {
    assertValidKey(key);
    // A interface é síncrona (como um createReadStream): o conteúdo chega quando o S3 responder,
    // e um arquivo inexistente vira um erro no próprio fluxo.
    const out = new PassThrough();
    this.client
      .send(new GetObjectCommand({ Bucket: this.bucket, Key: key }))
      .then((res) => pipeline(res.Body as Readable, out))
      .catch((err: unknown) => out.destroy(err as Error));
    return out;
  }

  async hash(key: string) {
    assertValidKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      const hash = createHash('sha256');
      await pipeline(res.Body as Readable, hash);
      return hash.digest('hex');
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  async delete(key: string) {
    assertValidKey(key);
    await this.deleteMatching(key, (k) => k === key);
  }

  async deletePrefix(prefix: string) {
    assertValidKey(prefix);
    await this.deleteMatching(`${prefix}/`, () => true);
  }

  /**
   * Apaga os objetos sob o prefixo. Com `purgeVersions`, lista e apaga cada versão
   * (e marcador de exclusão) individualmente; sem, só cria o marcador de exclusão.
   * A listagem inteira vem antes de apagar: apagar no meio da paginação desloca os marcadores.
   */
  private async deleteMatching(prefix: string, accept: (key: string) => boolean) {
    const ids: ObjectIdentifier[] = [];
    let keyMarker: string | undefined;
    let versionMarker: string | undefined;
    do {
      const page = await this.client.send(
        new ListObjectVersionsCommand({
          Bucket: this.bucket,
          Prefix: prefix,
          KeyMarker: keyMarker,
          VersionIdMarker: versionMarker,
        }),
      );
      if (this.purgeVersions) {
        for (const v of [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])]) {
          if (v.Key && accept(v.Key)) ids.push({ Key: v.Key, VersionId: v.VersionId ?? undefined });
        }
      } else {
        for (const v of page.Versions ?? []) {
          if (v.Key && v.IsLatest && accept(v.Key)) ids.push({ Key: v.Key });
        }
      }
      keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
      versionMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
    } while (keyMarker);

    // DeleteObjects aceita até 1.000 itens por chamada.
    for (let i = 0; i < ids.length; i += 1000) {
      const res = await this.client.send(
        new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: ids.slice(i, i + 1000), Quiet: true } }),
      );
      if (res.Errors?.length) {
        throw new Error(`Falha ao excluir ${res.Errors.length} objeto(s) do armazenamento: ${res.Errors[0]?.Code}`);
      }
    }
  }
}
