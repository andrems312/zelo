import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { DEFAULT_TIMEZONE, todayIn } from '@zelo/shared';
import type { Config } from '../../config';
import type { Db } from '../../db/client';
import { attachments, backupCopies, dossiers } from '../../db/schema';
import { encryptStream, parsePublicKey } from '../../lib/backup-crypto';
import type { Storage } from '../../lib/storage';
import type { S3Sender } from '../../lib/storage-s3';

export interface BackupDeps {
  config: Config;
  db: Db;
  storage: Storage;
  /** Cliente do bucket de backup (outra conta). */
  backup: S3Sender;
  log: FastifyBaseLogger;
  now?: Date;
}

export interface BackupResult {
  dumpKey: string;
  dumpBytes: number;
  filesCopied: number;
  filesRemoved: number;
  /** Arquivos que não puderam ser copiados; `checksum` indica conteúdo diferente do registrado. */
  failures: { key: string; reason: 'checksum' | 'error'; detail?: string }[];
}

/** Conexão do pg_dump sem a senha na linha de comando (visível para outros processos). */
function pgDumpConnection(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  return { dbname: url.toString(), env: { ...process.env, PGPASSWORD: password } };
}

async function dumpDatabase(config: Config, outPath: string) {
  const { dbname, env } = pgDumpConnection(config.DATABASE_URL);
  const child = spawn(
    config.PG_DUMP_PATH,
    // A fila de jobs (pgboss) é recriada sozinha: não entra no backup.
    ['--format=custom', '--no-owner', '--no-privileges', '--exclude-schema=pgboss', `--dbname=${dbname}`],
    { env, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => {
    stderr = (stderr + d.toString()).slice(-2000);
  });
  const exited = new Promise<number>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => resolve(code ?? -1));
  });
  await pipeline(child.stdout, encryptStream(parsePublicKey(config.BACKUP_PUBLIC_KEY!)), createWriteStream(outPath));
  const code = await exited;
  if (code !== 0) throw new Error(`pg_dump terminou com código ${code}: ${stderr.trim()}`);
}

function isChecksumError(err: unknown) {
  const name = (err as { name?: string; Code?: string })?.name ?? (err as { Code?: string })?.Code;
  return name === 'BadDigest' || name === 'InvalidDigest' || name === 'XAmzContentSHA256Mismatch';
}

/**
 * Backup independente, feito uma vez por dia:
 *  1. dump do banco, cifrado com a chave pública, em `db/daily/` (e `db/monthly/` no dia 1º);
 *  2. cópia dos arquivos novos em `files/<chave>`. O SHA-256 registrado no banco vai junto e o
 *     bucket recusa a cópia se o conteúdo não bater: um anexo adulterado aparece como falha;
 *  3. remove do backup os arquivos que já não existem no Zelo (exclusão de dados). Com o
 *     versionamento ligado no bucket de backup, a versão anterior ainda fica pelo prazo da
 *     regra de expiração configurada lá: uma exclusão indevida tem volta por esse tempo.
 */
export async function runBackup(deps: BackupDeps): Promise<BackupResult> {
  const { config, db, storage, backup, log } = deps;
  const now = deps.now ?? new Date();
  const bucket = config.BACKUP_S3_BUCKET!;
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const dir = await mkdtemp(path.join(tmpdir(), 'zelo-backup-'));
  const result: BackupResult = { dumpKey: `db/daily/zelo-${stamp}.dump.enc`, dumpBytes: 0, filesCopied: 0, filesRemoved: 0, failures: [] };

  try {
    // 1. Banco.
    const dumpPath = path.join(dir, 'zelo.dump.enc');
    await dumpDatabase(config, dumpPath);
    result.dumpBytes = (await stat(dumpPath)).size;
    const targets = [result.dumpKey];
    if (todayIn(DEFAULT_TIMEZONE, now).endsWith('-01')) targets.push(`db/monthly/zelo-${stamp}.dump.enc`);
    for (const key of targets) {
      await backup.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: createReadStream(dumpPath), ContentLength: result.dumpBytes }),
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // 2. Arquivos novos.
  const files = [
    ...(await db.select({ key: attachments.storageKey, size: attachments.sizeBytes, sha256: attachments.sha256 }).from(attachments)),
    ...(await db.select({ key: dossiers.storageKey, size: dossiers.sizeBytes }).from(dossiers)).map((d) => ({ ...d, sha256: null })),
  ];
  const copied = new Set((await db.select({ key: backupCopies.storageKey }).from(backupCopies)).map((r) => r.key));
  for (const f of files) {
    if (copied.has(f.key)) continue;
    const body = storage.get(f.key);
    // O erro de leitura (arquivo sumido) chega pelo envio; sem ouvinte ele derrubaria o processo.
    body.on('error', () => {});
    try {
      await backup.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: `files/${f.key}`,
          Body: body,
          ContentLength: f.size,
          ...(f.sha256 && { ChecksumSHA256: Buffer.from(f.sha256, 'hex').toString('base64') }),
        }),
      );
      await db.insert(backupCopies).values({ storageKey: f.key, sizeBytes: f.size }).onConflictDoNothing();
      result.filesCopied++;
    } catch (err) {
      body.destroy();
      const reason = isChecksumError(err) ? 'checksum' : 'error';
      result.failures.push({ key: f.key, reason, detail: (err as Error).message?.slice(0, 200) });
    }
  }

  // 3. Arquivos que saíram do Zelo saem também do backup.
  const current = new Set(files.map((f) => f.key));
  for (const key of copied) {
    if (current.has(key)) continue;
    try {
      await backup.send(new DeleteObjectCommand({ Bucket: bucket, Key: `files/${key}` }));
      await db.delete(backupCopies).where(eq(backupCopies.storageKey, key));
      result.filesRemoved++;
    } catch (err) {
      result.failures.push({ key, reason: 'error', detail: (err as Error).message?.slice(0, 200) });
    }
  }

  if (result.failures.length) {
    log.error(
      { failures: result.failures.slice(0, 20), total: result.failures.length },
      'Backup com falhas: confira os arquivos listados',
    );
  }
  return result;
}
