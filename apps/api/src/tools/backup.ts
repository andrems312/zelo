/**
 * Ferramenta de backup, para rodar no servidor ou numa máquina de restauração.
 *
 *   node dist/tools/backup.js run
 *       Faz um backup agora, com a mesma configuração do servidor (variáveis de ambiente).
 *
 *   node dist/tools/backup.js decrypt <arquivo.dump.enc> <saida.dump> <chave-privada.pem>
 *       Decifra um dump. Para restaurar: pg_restore --no-owner -d "$URL_DO_BANCO" saida.dump
 *       A senha da chave privada, se houver, vem de BACKUP_KEY_PASSPHRASE.
 */
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import type { FastifyBaseLogger } from 'fastify';
import { loadConfig } from '../config';
import { createDb } from '../db/client';
import { decryptStream, parsePrivateKey } from '../lib/backup-crypto';
import { createBackupClient, createStorage } from '../lib/storage-factory';
import { runBackup } from '../modules/backup/run';

const [command, ...args] = process.argv.slice(2);

if (command === 'run') {
  const config = loadConfig();
  if (!config.BACKUP_ENABLED) {
    console.error('Ligue BACKUP_ENABLED e configure o bucket de backup antes.');
    process.exit(2);
  }
  const { db, sql } = createDb(config.DATABASE_URL);
  const log = consoleLogger();
  try {
    const result = await runBackup({ config, db, storage: createStorage(config), backup: createBackupClient(config), log });
    log.info(result, result.failures.length ? 'Backup concluído com falhas' : 'Backup concluído');
    process.exitCode = result.failures.length ? 1 : 0;
  } finally {
    await sql.end();
  }
} else if (command === 'decrypt' && args.length === 3) {
  const [input, output, keyFile] = args as [string, string, string];
  const key = parsePrivateKey(readFileSync(keyFile, 'utf8'), process.env.BACKUP_KEY_PASSPHRASE);
  try {
    await pipeline(createReadStream(input), decryptStream(key), createWriteStream(output, { flags: 'wx' }));
    console.log(`Decifrado em ${output}. Restaure com: pg_restore --no-owner -d "$URL_DO_BANCO" ${output}`);
  } catch (err) {
    // Conteúdo parcial de um arquivo adulterado não pode ficar para trás.
    await rm(output, { force: true });
    console.error(`Falha: ${(err as Error).message}`);
    process.exitCode = 1;
  }
} else {
  console.error('Uso:\n  backup.js run\n  backup.js decrypt <entrada.dump.enc> <saida.dump> <chave-privada.pem>');
  process.exitCode = 2;
}

/** Logger mínimo para a linha de comando, no formato que o resto do código espera. */
function consoleLogger(): FastifyBaseLogger {
  const at =
    (level: string) =>
    (obj: unknown, msg?: string) =>
      console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...(typeof obj === 'object' ? obj : { msg: obj }) }));
  const log = { info: at('info'), warn: at('warn'), error: at('error'), debug: () => {}, trace: () => {}, fatal: at('fatal'), level: 'info', silent: () => {} };
  return { ...log, child: () => log } as unknown as FastifyBaseLogger;
}
