import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';

interface Version {
  versionId: string;
  body: Buffer | null; // null = marcador de exclusão
}

function s3Error(name: string, status: number) {
  return Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
}

async function readBody(body: unknown): Promise<Buffer> {
  if (body == null) return Buffer.alloc(0);
  if (typeof body === 'string' || body instanceof Uint8Array) return Buffer.from(body as Uint8Array);
  const chunks: Buffer[] = [];
  for await (const chunk of body as Readable) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks);
}

/**
 * Bucket S3 em memória, com versionamento ligado: o suficiente para testar o adaptador e o
 * backup sem rede. Confere ChecksumSHA256 e ContentLength como o S3 de verdade.
 */
export class FakeS3 {
  readonly buckets = new Map<string, Map<string, Version[]>>();
  readonly calls: string[] = [];

  constructor(private readonly pageSize = 1000) {}

  private bucket(name: string) {
    let b = this.buckets.get(name);
    if (!b) this.buckets.set(name, (b = new Map()));
    return b;
  }

  /** Conteúdo atual (ou null se não existe / excluído). */
  current(bucket: string, key: string) {
    const versions = this.bucket(bucket).get(key);
    return versions?.at(-1)?.body ?? null;
  }

  versionCount(bucket: string, key?: string) {
    const b = this.bucket(bucket);
    if (key) return b.get(key)?.length ?? 0;
    return [...b.values()].reduce((n, v) => n + v.length, 0);
  }

  async send(command: unknown): Promise<any> {
    const input = (command as { input: any }).input;
    this.calls.push((command as object).constructor.name);
    const b = this.bucket(input.Bucket);

    if (command instanceof PutObjectCommand) {
      const body = await readBody(input.Body);
      if (input.ContentLength != null && input.ContentLength !== body.length) throw s3Error('IncompleteBody', 400);
      if (input.ChecksumSHA256 && createHash('sha256').update(body).digest('base64') !== input.ChecksumSHA256) {
        throw s3Error('BadDigest', 400);
      }
      const versions = b.get(input.Key) ?? [];
      versions.push({ versionId: randomUUID(), body });
      b.set(input.Key, versions);
      return {};
    }

    if (command instanceof GetObjectCommand) {
      const body = this.current(input.Bucket, input.Key);
      if (!body) throw s3Error('NoSuchKey', 404);
      return { Body: Readable.from([body]) };
    }

    if (command instanceof ListObjectVersionsCommand) {
      // Ordem do S3: por chave, e dentro da chave da versão mais nova para a mais antiga.
      const all = [...b.entries()]
        .filter(([key]) => key.startsWith(input.Prefix ?? ''))
        .sort(([a], [z]) => (a < z ? -1 : a > z ? 1 : 0))
        .flatMap(([key, versions]) =>
          versions.map((v, i) => ({ key, v, isLatest: i === versions.length - 1 })).reverse(),
        );
      let start = 0;
      if (input.KeyMarker) {
        const i = all.findIndex((e) => e.key === input.KeyMarker && e.v.versionId === input.VersionIdMarker);
        start = i >= 0 ? i + 1 : all.findIndex((e) => e.key > input.KeyMarker);
        if (start < 0) start = all.length;
      }
      const page = all.slice(start, start + this.pageSize);
      const truncated = start + this.pageSize < all.length;
      const last = page.at(-1);
      return {
        Versions: page
          .filter((e) => e.v.body)
          .map((e) => ({ Key: e.key, VersionId: e.v.versionId, IsLatest: e.isLatest })),
        DeleteMarkers: page
          .filter((e) => !e.v.body)
          .map((e) => ({ Key: e.key, VersionId: e.v.versionId, IsLatest: e.isLatest })),
        IsTruncated: truncated,
        NextKeyMarker: truncated ? last?.key : undefined,
        NextVersionIdMarker: truncated ? last?.v.versionId : undefined,
      };
    }

    if (command instanceof DeleteObjectsCommand) {
      for (const obj of input.Delete.Objects) this.deleteOne(b, obj.Key, obj.VersionId);
      return { Errors: [] };
    }

    if (command instanceof DeleteObjectCommand) {
      this.deleteOne(b, input.Key, input.VersionId);
      return {};
    }

    throw new Error(`Comando não suportado no FakeS3: ${(command as object).constructor.name}`);
  }

  private deleteOne(b: Map<string, Version[]>, key: string, versionId?: string) {
    const versions = b.get(key) ?? [];
    if (versionId) {
      const left = versions.filter((v) => v.versionId !== versionId);
      if (left.length) b.set(key, left);
      else b.delete(key);
    } else {
      versions.push({ versionId: randomUUID(), body: null });
      b.set(key, versions);
    }
  }
}
