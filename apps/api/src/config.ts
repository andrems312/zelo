import { z } from 'zod';

const optionalString = z
  .string()
  .optional()
  .transform((v) => v || undefined);

const boolFlag = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false', '1', '0'])
    .default(fallback)
    .transform((v) => v === 'true' || v === '1');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3333),
  HOST: z.string().default('0.0.0.0'),
  APP_URL: z.url().default('http://localhost:5173'),
  DATABASE_URL: z.string().min(1).default('postgres://zelo:zelo@localhost:5432/zelo'),
  SMTP_HOST: z.string().optional().transform((v) => v || undefined),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional().transform((v) => v || undefined),
  SMTP_PASSWORD: z.string().optional().transform((v) => v || undefined),
  MAIL_FROM: z.string().default('Zelo <nao-responda@zelo.app>'),
  WEB_DIST_DIR: z.string().optional().transform((v) => v || undefined),
  /** Ative quando a API estiver atrás de um proxy reverso (para ler o IP real do cliente). */
  TRUST_PROXY: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  /** Desligue para rodar instâncias só de API, com os jobs num processo separado. */
  JOBS_ENABLED: z
    .enum(['true', 'false', '1', '0'])
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  /** Onde ficam os anexos: `local` (disco, em STORAGE_DIR) ou `s3` (armazenamento de objetos). */
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  /** Pasta dos anexos (fotos e documentos) com STORAGE_DRIVER=local. Em contêiner, monte um volume aqui. */
  STORAGE_DIR: z.string().default('./data/uploads'),
  S3_BUCKET: optionalString,
  S3_REGION: optionalString,
  /** Só para serviços compatíveis com S3 fora da AWS; na AWS, deixe vazio. */
  S3_ENDPOINT: optionalString,
  S3_ACCESS_KEY_ID: optionalString,
  S3_SECRET_ACCESS_KEY: optionalString,
  S3_FORCE_PATH_STYLE: boolFlag('false'),
  /** Excluir um arquivo apaga também as versões antigas guardadas pelo bucket (LGPD). */
  S3_PURGE_VERSIONS: boolFlag('true'),
  /**
   * Por quantas horas a verificação do histórico reaproveita o SHA-256 já conferido de cada
   * arquivo, em vez de baixá-lo de novo. Padrão: 0 no disco local, 24 no S3.
   */
  FILE_CHECK_CACHE_HOURS: z.coerce.number().min(0).max(24 * 30).optional(),
  /** Backup diário do banco (criptografado) e dos arquivos para um bucket de outra conta. */
  BACKUP_ENABLED: boolFlag('false'),
  BACKUP_S3_BUCKET: optionalString,
  BACKUP_S3_REGION: optionalString,
  BACKUP_S3_ENDPOINT: optionalString,
  BACKUP_S3_ACCESS_KEY_ID: optionalString,
  BACKUP_S3_SECRET_ACCESS_KEY: optionalString,
  BACKUP_S3_FORCE_PATH_STYLE: boolFlag('false'),
  /** Chave PÚBLICA RSA (PEM, ou o PEM em base64) que cifra os dumps. A privada fica fora do servidor. */
  BACKUP_PUBLIC_KEY: optionalString,
  /** Caminho do pg_dump (precisa ser da mesma versão do servidor Postgres, ou mais nova). */
  PG_DUMP_PATH: z.string().default('pg_dump'),
  /** Só desenvolvimento e testes: grava cada e-mail como JSON nesta pasta, em vez de enviar. */
  MAIL_OUTBOX_DIR: z.string().optional().transform((v) => v || undefined),
  /** Só testes de ponta a ponta: desliga os limites de tentativas (muitas contas criadas por minuto). */
  RATE_LIMIT_DISABLED: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
  /**
   * Quem lê documentos com IA. `none` desliga tudo (nada sai do Zelo); `fake` é o simulador
   * local, sem custo, só para desenvolvimento e testes. Padrão: `fake` fora de produção e
   * `none` em produção. Provedores pagos entram aqui depois de aprovados.
   */
  AI_PROVIDER: z.enum(['none', 'fake']).optional(),
  /** Documentos que cada pessoa pode mandar para a IA por mês. */
  AI_MONTHLY_DOCS_PER_USER: z.coerce.number().int().min(0).max(1000).default(30),
  /** Teto de gasto do mês com o provedor, em dólares, somando todas as contas. 0 bloqueia qualquer custo. */
  AI_MONTHLY_BUDGET_USD: z.coerce.number().min(0).max(100_000).default(0),
  /** Tempo máximo de uma leitura, em milissegundos. */
  AI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(60_000),
});

export type Config = Omit<z.infer<typeof envSchema>, 'FILE_CHECK_CACHE_HOURS' | 'AI_PROVIDER'> & {
  AI_PROVIDER: 'none' | 'fake';
  /** Já resolvido com o padrão de cada driver. */
  FILE_CHECK_CACHE_HOURS: number;
  isProduction: boolean;
  /** Origens aceitas em requisições que alteram dados. */
  allowedOrigins: string[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuração inválida:\n${issues}`);
  }
  const data = parsed.data;
  if (data.NODE_ENV === 'production' && data.MAIL_OUTBOX_DIR) {
    throw new Error('Configuração inválida:\n  - MAIL_OUTBOX_DIR não pode ser usado em produção.');
  }
  if (data.NODE_ENV === 'production' && data.AI_PROVIDER === 'fake') {
    throw new Error('Configuração inválida:\n  - AI_PROVIDER=fake (simulador) não pode ser usado em produção.');
  }
  if (data.NODE_ENV === 'production' && data.RATE_LIMIT_DISABLED) {
    throw new Error('Configuração inválida:\n  - RATE_LIMIT_DISABLED não pode ser usado em produção.');
  }
  const problems: string[] = [];
  if (data.STORAGE_DRIVER === 's3') {
    if (!data.S3_BUCKET) problems.push('S3_BUCKET é obrigatório com STORAGE_DRIVER=s3.');
    if (!data.S3_REGION) problems.push('S3_REGION é obrigatório com STORAGE_DRIVER=s3.');
  }
  if (data.BACKUP_ENABLED) {
    if (!data.BACKUP_S3_BUCKET) problems.push('BACKUP_S3_BUCKET é obrigatório com BACKUP_ENABLED=true.');
    if (!data.BACKUP_S3_REGION) problems.push('BACKUP_S3_REGION é obrigatório com BACKUP_ENABLED=true.');
    if (!data.BACKUP_PUBLIC_KEY) problems.push('BACKUP_PUBLIC_KEY é obrigatório com BACKUP_ENABLED=true.');
    if (data.STORAGE_DRIVER === 's3' && data.BACKUP_S3_BUCKET === data.S3_BUCKET && !data.BACKUP_S3_ENDPOINT) {
      problems.push('O backup precisa ir para outro bucket (de preferência em outra conta), não para S3_BUCKET.');
    }
  }
  if (problems.length) throw new Error(`Configuração inválida:\n${problems.map((p) => `  - ${p}`).join('\n')}`);

  return {
    ...data,
    FILE_CHECK_CACHE_HOURS: data.FILE_CHECK_CACHE_HOURS ?? (data.STORAGE_DRIVER === 's3' ? 24 : 0),
    AI_PROVIDER: data.AI_PROVIDER ?? (data.NODE_ENV === 'production' ? 'none' : 'fake'),
    isProduction: data.NODE_ENV === 'production',
    allowedOrigins: [new URL(data.APP_URL).origin],
  };
}
