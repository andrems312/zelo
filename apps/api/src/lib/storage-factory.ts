import type { Config } from '../config';
import { LocalStorage, withHashCache, type Storage } from './storage';
import { S3Storage, createS3Client } from './storage-s3';

/** Monta o armazenamento de anexos conforme a configuração. */
export function createStorage(config: Config): Storage {
  const base =
    config.STORAGE_DRIVER === 's3'
      ? new S3Storage(
          createS3Client({
            region: config.S3_REGION!,
            endpoint: config.S3_ENDPOINT,
            accessKeyId: config.S3_ACCESS_KEY_ID,
            secretAccessKey: config.S3_SECRET_ACCESS_KEY,
            forcePathStyle: config.S3_FORCE_PATH_STYLE,
          }),
          { bucket: config.S3_BUCKET!, purgeVersions: config.S3_PURGE_VERSIONS },
        )
      : new LocalStorage(config.STORAGE_DIR);
  return withHashCache(base, config.FILE_CHECK_CACHE_HOURS * 60 * 60 * 1000);
}

/** Cliente da conta de backup (outra conta/credencial, sem permissão de apagar versões). */
export function createBackupClient(config: Config) {
  return createS3Client({
    region: config.BACKUP_S3_REGION!,
    endpoint: config.BACKUP_S3_ENDPOINT,
    accessKeyId: config.BACKUP_S3_ACCESS_KEY_ID,
    secretAccessKey: config.BACKUP_S3_SECRET_ACCESS_KEY,
    forcePathStyle: config.BACKUP_S3_FORCE_PATH_STYLE,
  });
}
