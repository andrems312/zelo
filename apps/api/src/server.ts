import { buildApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { startJobs } from './jobs';
import { requestSerializer } from './lib/log';

const config = loadConfig();

/** Logs coloridos só em desenvolvimento e só se o pino-pretty estiver instalado (não vai na imagem Docker). */
function prettyLogsAvailable() {
  if (config.isProduction) return false;
  try {
    import.meta.resolve('pino-pretty');
    return true;
  } catch {
    return false;
  }
}
const { db, sql } = createDb(config.DATABASE_URL);

const app = await buildApp({
  config,
  db,
  rateLimit: !config.RATE_LIMIT_DISABLED,
  logger: {
    level: config.LOG_LEVEL ?? (config.isProduction ? 'info' : 'debug'),
    // Nunca registrar cookies ou cabeçalhos de autenticação nos logs.
    serializers: { req: requestSerializer },
    redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    ...(prettyLogsAvailable() && {
      transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
    }),
  },
});

const boss = config.JOBS_ENABLED ? await startJobs({ config, db, mailer: app.mailer, storage: app.storage, log: app.log }) : null;

async function shutdown(signal: string) {
  app.log.info(`Recebido ${signal}, encerrando...`);
  await app.close();
  await boss?.stop({ graceful: true, timeout: 10_000 });
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.PORT, host: config.HOST });
