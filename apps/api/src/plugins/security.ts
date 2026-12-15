import fp from 'fastify-plugin';
import helmet from '@fastify/helmet';
import { CSRF_HEADER, CSRF_HEADER_VALUE } from '@zelo/shared';
import { errors } from '../lib/errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cabeçalhos de segurança e proteção contra CSRF.
 *
 * CSRF: toda requisição que altera dados precisa (1) vir de uma origem permitida, quando
 * o navegador informa a origem, e (2) trazer um cabeçalho customizado. Sites de terceiros
 * não conseguem enviar esse cabeçalho sem uma permissão CORS que esta API nunca concede.
 */
export const securityPlugin = fp(async (app) => {
  await app.register(helmet, {
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'img-src': ["'self'", 'data:', 'blob:'],
        'style-src': ["'self'", "'unsafe-inline'"],
        'font-src': ["'self'"],
        'connect-src': ["'self'"],
        'frame-ancestors': ["'none'"],
        'upgrade-insecure-requests': app.config.isProduction ? [] : null,
      },
    },
    strictTransportSecurity: app.config.isProduction,
    crossOriginEmbedderPolicy: false,
  });

  app.addHook('onRequest', async (req) => {
    if (SAFE_METHODS.has(req.method) || !req.url.startsWith('/api/')) return;

    const origin = req.headers.origin;
    if (origin && !app.config.allowedOrigins.includes(origin)) {
      throw errors.forbidden('Origem da requisição não permitida.');
    }
    if (req.headers[CSRF_HEADER] !== CSRF_HEADER_VALUE) {
      throw errors.forbidden('Requisição sem o cabeçalho de segurança esperado.');
    }
  });
});
