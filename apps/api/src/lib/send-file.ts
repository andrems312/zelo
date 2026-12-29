import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AttachmentRow } from '../db/schema';
import type { Storage } from './storage';

/**
 * Envia um anexo com os cabeçalhos de segurança de sempre: conteúdo imutável (o id muda a cada
 * envio), sem farejar tipo e sem rodar nada no navegador além da imagem ou do leitor de PDF.
 */
export function sendAttachment(
  req: FastifyRequest,
  reply: FastifyReply,
  storage: Storage,
  item: Pick<AttachmentRow, 'sha256' | 'filename' | 'mimeType' | 'sizeBytes' | 'storageKey'>,
  download: boolean,
) {
  const etag = `"${item.sha256}"`;
  reply
    .header('etag', etag)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .header('x-content-type-options', 'nosniff');
  if (req.headers['if-none-match'] === etag) return reply.status(304).send();

  const ascii = item.filename.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/"/g, '') || 'arquivo';
  reply
    .type(item.mimeType)
    .header('content-length', item.sizeBytes)
    .header(
      'content-disposition',
      `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(item.filename)}`,
    )
    .header(
      'content-security-policy',
      item.mimeType === 'application/pdf'
        ? "default-src 'none'; object-src 'self'"
        : "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    );
  return reply.send(storage.get(item.storageKey));
}
