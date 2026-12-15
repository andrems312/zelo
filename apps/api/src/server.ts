import { buildApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db/client';
import { deleteExpiredSessions } from './modules/auth/sessions';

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
  logger: {
    level: config.LOG_LEVEL ?? (config.isProduction ? 'info' : 'debug'),
    // Nunca registrar cookies ou cabeçalhos de autenticação nos logs.
    redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers["set-cookie"]'],
    ...(prettyLogsAvailable() && {
      transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' } },
    }),
  },
});

// Limpeza periódica de sessões expiradas. (Na Fase 2, vira um job agendado na fila.)
const cleanup = setInterval(() => {
  deleteExpiredSessions(db).catch((err) => app.log.error({ err }, 'Falha na limpeza de sessões'));
}, 60 * 60 * 1000);
cleanup.unref();

async function shutdown(signal: string) {
  app.log.info(`Recebido ${signal}, encerrando...`);
  clearInterval(cleanup);
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ port: config.PORT, host: config.HOST });
