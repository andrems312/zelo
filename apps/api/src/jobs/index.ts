import { PgBoss } from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import { DEFAULT_TIMEZONE, SEAL_AFTER_HOURS } from '@zelo/shared';
import type { Config } from '../config';
import type { Db } from '../db/client';
import type { Mailer } from '../lib/mailer';
import type { Storage } from '../lib/storage';
import { createBackupClient } from '../lib/storage-factory';
import { runBackup } from '../modules/backup/run';
import { pruneAuditEvents } from '../lib/audit';
import { deleteExpiredSessions } from '../modules/auth/sessions';
import { runReminderScan } from '../modules/notifications/reminders';
import { snapshotAllBuildings } from '../modules/buildings/history';
import { closeExpiredDrafts } from '../modules/organizations/drafts';
import { sealPendingRecords } from '../modules/records/seal';
import { backfillDossierPdfHashes, pruneExpiredReceipts } from '../modules/dossiers/receipts';
import { purgeTrashedProperties } from '../modules/properties/purge';
import { processStorageDeletions, STUCK_AFTER_ATTEMPTS } from '../lib/storage-deletions';

/**
 * Jobs agendados, numa fila guardada no próprio PostgreSQL (pg-boss): sem Redis nem
 * outro serviço. Com várias instâncias da API, cada job agendado roda uma única vez.
 * O processo de jobs pode ser separado da API no futuro sem mudar este código.
 */
export async function startJobs(deps: {
  config: Config;
  db: Db;
  mailer: Mailer;
  storage: Storage;
  log: FastifyBaseLogger;
}) {
  const { config, log } = deps;
  const boss = new PgBoss({ connectionString: config.DATABASE_URL, schema: 'pgboss' });
  boss.on('error', (err) => log.error({ err }, 'Erro na fila de jobs'));
  await boss.start();

  const jobs: { name: string; cron: string; expireInSeconds?: number; run: () => Promise<unknown> }[] = [
    // 7h55 no horário de Brasília: os lembretes chegam no começo do dia.
    { name: 'reminders-daily', cron: '55 7 * * *', run: () => runReminderScan(deps) },
    // De madrugada: o retrato semanal da saúde de cada edifício (o primeiro da semana fica).
    { name: 'building-health-snapshot', cron: '41 4 * * *', run: () => snapshotAllBuildings(deps.db) },
    // Pré-cadastros vencidos há 30 dias fecham e perdem o contato do síndico (docs/ADMINISTRADORAS.md §8).
    { name: 'building-drafts-cleanup', cron: '29 4 * * *', run: () => closeExpiredDrafts(deps.db) },
    {
      name: 'sessions-cleanup',
      cron: '17 3 * * *',
      run: async () => {
        await deleteExpiredSessions(deps.db);
        await pruneAuditEvents(deps.db);
      },
    },
    // De hora em hora: sela os registros que passaram do prazo de correção.
    { name: 'records-seal', cron: '23 * * * *', run: () => sealPendingRecords(deps.db, SEAL_AFTER_HOURS) },
    // A cada 15 minutos: apaga os arquivos cuja ordem ficou na fila (falha do armazenamento).
    {
      name: 'storage-cleanup',
      cron: '*/15 * * * *',
      run: async () => {
        const result = await processStorageDeletions(deps.db, deps.storage);
        if (result.stuck > 0) {
          log.error(
            { stuck: result.stuck },
            `Arquivos que não saem do armazenamento depois de ${STUCK_AFTER_ATTEMPTS} tentativas: confira a tabela storage_deletions`,
          );
        }
        return result;
      },
    },
    // Diário: registra o SHA-256 do PDF dos dossiês antigos que ainda não têm (não faz nada quando acabar).
    {
      name: 'dossier-pdf-backfill',
      cron: '13 4 * * *',
      run: () => backfillDossierPdfHashes(deps.db, deps.storage),
    },
    // Diário: apaga o registro mínimo dos dossiês já removidos, 5 anos depois da emissão.
    { name: 'dossier-receipts-retention', cron: '47 4 * * *', run: () => pruneExpiredReceipts(deps.db) },
    // De hora em hora: exclusão definitiva dos imóveis cuja lixeira venceu (fica o registro mínimo dos dossiês).
    { name: 'properties-purge', cron: '37 * * * *', run: () => purgeTrashedProperties(deps.db, deps.storage) },
  ];

  if (config.BACKUP_ENABLED) {
    const backup = createBackupClient(config);
    // 3h41 no horário de Brasília, fora do horário de uso. Pode levar mais tempo que os outros.
    jobs.push({
      name: 'backup-daily',
      cron: '41 3 * * *',
      expireInSeconds: 3 * 60 * 60,
      run: async () => {
        const { failures, ...summary } = await runBackup({ ...deps, backup });
        return { ...summary, failures: failures.length };
      },
    });
  } else if (config.isProduction) {
    log.warn('BACKUP_ENABLED desligado: nenhum backup independente está sendo feito.');
  }

  for (const job of jobs) {
    await boss.createQueue(job.name, job.expireInSeconds ? { expireInSeconds: job.expireInSeconds } : undefined);
    await boss.schedule(job.name, job.cron, null, { tz: DEFAULT_TIMEZONE });
    await boss.work(job.name, async () => {
      const result = await job.run();
      log.info({ job: job.name, result }, 'Job concluído');
    });
  }
  log.info('Fila de jobs iniciada');
  return boss;
}
