import { z } from 'zod';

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
  /** Pasta dos anexos (fotos e documentos). Em contêiner, monte um volume aqui. */
  STORAGE_DIR: z.string().default('./data/uploads'),
  /** Só desenvolvimento e testes: grava cada e-mail como JSON nesta pasta, em vez de enviar. */
  MAIL_OUTBOX_DIR: z.string().optional().transform((v) => v || undefined),
  /** Só testes de ponta a ponta: desliga os limites de tentativas (muitas contas criadas por minuto). */
  RATE_LIMIT_DISABLED: z
    .enum(['true', 'false', '1', '0'])
    .default('false')
    .transform((v) => v === 'true' || v === '1'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).optional(),
});

export type Config = z.infer<typeof envSchema> & {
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
  if (data.NODE_ENV === 'production' && data.RATE_LIMIT_DISABLED) {
    throw new Error('Configuração inválida:\n  - RATE_LIMIT_DISABLED não pode ser usado em produção.');
  }
  return {
    ...data,
    isProduction: data.NODE_ENV === 'production',
    allowedOrigins: [new URL(data.APP_URL).origin],
  };
}
