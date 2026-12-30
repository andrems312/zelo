import { sql } from 'drizzle-orm';
import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { ApiErrorBody } from '@zelo/shared';
import type { Config } from './config';
import type { Db } from './db/client';
import { AppError } from './lib/errors';
import { createAiProvider, type AiProvider } from './lib/ai';
import { createMailer, type Mailer } from './lib/mailer';
import { stripNul } from './lib/sanitize';
import type { Storage } from './lib/storage';
import { createStorage } from './lib/storage-factory';
import { authPlugin } from './plugins/auth';
import { securityPlugin } from './plugins/security';
import { authRoutes } from './modules/auth/routes';
import { accountRoutes } from './modules/account/routes';
import { calendarRoutes } from './modules/calendar/routes';
import { exportRoutes } from './modules/exports/routes';
import { warrantyRoutes } from './modules/warranties/routes';
import { buildingRoutes } from './modules/buildings/routes';
import { organizationRoutes } from './modules/organizations/routes';
import { buildingDraftRoutes } from './modules/organizations/drafts';
import { agendaRoutes } from './modules/agenda/routes';
import { attachmentRoutes } from './modules/attachments/routes';
import { dossierRoutes } from './modules/dossiers/routes';
import { equipmentRoutes } from './modules/equipment/routes';
import { documentRoutes } from './modules/documents/routes';
import { issueRoutes } from './modules/issues/routes';
import { financeRoutes } from './modules/finance/routes';
import { expenseRoutes } from './modules/finance/expense-routes';
import { insuranceRoutes } from './modules/insurance/routes';
import { renovationRoutes } from './modules/renovations/routes';
import { leaseRoutes } from './modules/leases/routes';
import { inspectionRoutes } from './modules/inspections/routes';
import { professionalRoutes } from './modules/professionals/routes';
import { importRoutes } from './modules/imports/routes';
import { notificationRoutes } from './modules/notifications/routes';
import { onboardingRoutes } from './modules/onboarding/routes';
import { propertyRoutes } from './modules/properties/routes';
import { providerRoutes } from './modules/providers/routes';
import { roomRoutes } from './modules/rooms/routes';
import { recordRoutes } from './modules/records/routes';
import { sharingRoutes } from './modules/sharing/routes';
import { taskRoutes } from './modules/tasks/routes';

declare module 'fastify' {
  interface FastifyInstance {
    config: Config;
    db: Db;
    mailer: Mailer;
    storage: Storage;
    /** Provedor de IA configurado; null com a IA desligada. */
    ai: AiProvider | null;
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Tempo esgotado (${ms} ms)`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface BuildAppOptions {
  config: Config;
  db: Db;
  mailer?: Mailer;
  storage?: Storage;
  /** Troca o provedor de IA (testes usam o simulador com respostas gravadas). */
  ai?: AiProvider | null;
  /** Desligue nos testes automatizados, que fazem muitas requisições do mesmo IP. */
  rateLimit?: boolean;
  logger?: FastifyServerOptions['logger'];
  /** Recebe cada rota registrada (usado pelo teste que confere a autorização de todas as rotas). */
  onRoute?: (route: { method: string | string[]; url: string }) => void;
}

export async function buildApp(opts: BuildAppOptions) {
  const { config } = opts;
  const app = Fastify({
    logger: opts.logger ?? false,
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 1024 * 1024, // 1 MiB para JSON; arquivos têm limite próprio na rota de anexos
  }).withTypeProvider<ZodTypeProvider>();

  if (opts.onRoute) app.addHook('onRoute', opts.onRoute);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  app.addHook('preValidation', async (req) => {
    if (req.body && typeof req.body === 'object') req.body = stripNul(req.body);
    if (req.query && typeof req.query === 'object') req.query = stripNul(req.query);
  });

  app.decorate('config', config);
  app.decorate('db', opts.db);
  app.decorate('mailer', opts.mailer ?? createMailer(config, app.log));
  app.decorate('storage', opts.storage ?? createStorage(config));
  app.decorate('ai', opts.ai !== undefined ? opts.ai : createAiProvider(config));

  app.setErrorHandler<FastifyError>((err, req, reply) => {
    let body: ApiErrorBody;
    let status: number;

    if (err instanceof AppError) {
      status = err.statusCode;
      body = { error: { code: err.code, message: err.message, fields: err.fields } };
    } else if (err.validation) {
      status = 400;
      const fields: Record<string, string> = {};
      for (const issue of err.validation) {
        const key = issue.instancePath.replace(/^\//, '').replace(/\//g, '.') || '_';
        fields[key] ??= issue.message ?? 'Valor inválido.';
      }
      if (err.validationContext === 'params') {
        // Um identificador malformado na URL é, para quem usa, um endereço que não existe.
        status = 404;
        body = { error: { code: 'NOT_FOUND', message: 'Não encontramos o que você procurava.' } };
      } else if ('token' in fields) {
        // Links de e-mail cortados ou alterados: a mensagem fala do link, não de "campos".
        body = { error: { code: 'INVALID_TOKEN', message: 'Este link está incompleto ou inválido.' } };
      } else {
        body = { error: { code: 'VALIDATION_ERROR', message: 'Confira os campos destacados.', fields } };
      }
    } else if (err.statusCode === 429) {
      status = 429;
      body = { error: { code: 'RATE_LIMITED', message: 'Muitas tentativas. Aguarde um pouco e tente de novo.' } };
    } else if (err.statusCode && err.statusCode < 500) {
      status = err.statusCode;
      body = { error: { code: 'VALIDATION_ERROR', message: 'Requisição inválida.' } };
    } else {
      req.log.error({ err }, 'Erro inesperado');
      status = 500;
      body = { error: { code: 'INTERNAL_ERROR', message: 'Algo deu errado do nosso lado. Tente de novo em instantes.' } };
    }
    return reply.status(status).send(body);
  });

  await app.register(cookie);
  await app.register(securityPlugin);
  await app.register(rateLimit, {
    global: false,
    // Com rateLimit desligado (testes), os limites por rota viram valores inalcançáveis.
    max: opts.rateLimit === false ? 1_000_000 : 100,
    ...(opts.rateLimit === false && { allowList: () => true }),
  });
  await app.register(authPlugin);

  await app.register(
    async (api) => {
      // Confere também o banco: sem ele o Zelo não funciona, e o monitoramento precisa saber.
      api.get('/health', async (req, reply) => {
        try {
          await withTimeout(opts.db.execute(sql`select 1`), 3000);
          return { status: 'ok' };
        } catch (err) {
          req.log.error({ err }, 'Verificação de saúde: banco indisponível');
          return reply.status(503).send({ status: 'unavailable', checks: { database: 'down' } });
        }
      });
      await api.register(authRoutes, { prefix: '/auth' });
      await api.register(accountRoutes, { prefix: '/account' });
      await api.register(propertyRoutes, { prefix: '/properties' });
      await api.register(taskRoutes, { prefix: '/tasks' });
      await api.register(notificationRoutes, { prefix: '/notifications' });
      await api.register(onboardingRoutes, { prefix: '/onboarding' });
      await api.register(agendaRoutes);
      await api.register(calendarRoutes);
      await api.register(exportRoutes);
      await api.register(warrantyRoutes);
      await api.register(buildingRoutes);
      await api.register(organizationRoutes);
      await api.register(buildingDraftRoutes);
      await api.register(recordRoutes);
      await api.register(attachmentRoutes);
      await api.register(providerRoutes);
      await api.register(roomRoutes);
      await api.register(equipmentRoutes);
      await api.register(documentRoutes);
      await api.register(issueRoutes);
      await api.register(sharingRoutes);
      await api.register(financeRoutes);
      await api.register(expenseRoutes);
      await api.register(insuranceRoutes);
      await api.register(renovationRoutes);
      await api.register(leaseRoutes);
      await api.register(inspectionRoutes);
      await api.register(professionalRoutes);
      await api.register(importRoutes);
      await api.register(dossierRoutes);
      api.setNotFoundHandler((_req, reply) => {
        const body: ApiErrorBody = { error: { code: 'NOT_FOUND', message: 'Rota não encontrada.' } };
        return reply.status(404).send(body);
      });
    },
    { prefix: '/api' },
  );

  // Em produção, a própria API serve o frontend (mesma origem: cookies e CSP mais simples).
  const webDist = config.WEB_DIST_DIR ? path.resolve(config.WEB_DIST_DIR) : undefined;
  if (webDist && existsSync(path.join(webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
      setHeaders: (res, filePath) => {
        // Arquivos com hash no nome nunca mudam: cache de 1 ano. O index.html, nunca em cache.
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.header('cache-control', 'public, max-age=31536000, immutable');
        } else {
          res.header('cache-control', 'no-cache');
        }
      },
    });
    // Rotas do SPA (ex.: /app/configuracoes) devolvem o index.html.
    app.setNotFoundHandler((req, reply) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.url.startsWith('/api/')) {
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Não encontrado.' } });
      }
      return reply.header('cache-control', 'no-cache').sendFile('index.html');
    });
  }

  return app;
}
