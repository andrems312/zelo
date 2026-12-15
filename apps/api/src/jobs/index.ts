import { PgBoss } from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import { DEFAULT_TIMEZONE } from '@zelo/shared';
import type { Config } from '../config';
import type { Db } from '../db/client';
import type { Mailer } from '../lib/mailer';
import { deleteExpiredSessions } from '../modules/auth/sessions';
import { runReminderScan } from '../modules/notifications/reminders';

/**
 * Jobs agendados, numa fila guardada no próprio PostgreSQL (pg-boss): sem Redis nem
 * outro serviço. Com várias instâncias da API, cada job agendado roda uma única vez.
 * O processo de jobs pode ser separado da API no futuro sem mudar este código.
 */
export async function startJobs(deps: { config: Config; db: Db; mailer: Mailer; log: FastifyBaseLogger }) {
  const { config, log } = deps;
  const boss = new PgBoss({ connectionString: config.DATABASE_URL, schema: 'pgboss' });
  boss.on('error', (err) => log.error({ err }, 'Erro na fila de jobs'));
  await boss.start();

  const jobs: { name: string; cron: string; run: () => Promise<unknown> }[] = [
    // 7h55 no horário de Brasília: os lembretes chegam no começo do dia.
    { name: 'reminders-daily', cron: '55 7 * * *', run: () => runReminderScan(deps) },
    { name: 'sessions-cleanup', cron: '17 3 * * *', run: () => deleteExpiredSessions(deps.db) },
  ];

  for (const job of jobs) {
    await boss.createQueue(job.name);
    await boss.schedule(job.name, job.cron, null, { tz: DEFAULT_TIMEZONE });
    await boss.work(job.name, async () => {
      const result = await job.run();
      log.info({ job: job.name, result }, 'Job concluído');
    });
  }
  log.info('Fila de jobs iniciada');
  return boss;
}
