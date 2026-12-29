import type { FastifyRequest } from 'fastify';

/**
 * Esconde tokens e códigos que viajam na URL (links de convite, de redefinição de senha,
 * de verificação de dossiê) antes de qualquer coisa ir para os logs.
 */
export function redactUrl(url: string) {
  return url
    .replace(/([?&](?:token|code)=)[^&#]*/gi, '$1[oculto]')
    .replace(/(\/(?:verificar|public\/dossiers|public\/calendar)\/)[^/?#]+/gi, '$1[oculto]');
}

export const requestSerializer = (req: FastifyRequest) => ({
  method: req.method,
  url: redactUrl(req.url),
  remoteAddress: req.ip,
});
