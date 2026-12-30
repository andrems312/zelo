import { PassThrough } from 'node:stream';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { todayIn } from '@zelo/shared';
import { attachments, properties } from '../../db/schema';
import { audit } from '../../lib/audit';
import { requirePermission } from '../../lib/access';
import { z } from 'zod';
import { ZipWriter } from '../../lib/zip';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { readAll } from '../dossiers/routes';

const idParams = z.object({ id: z.uuid() });

/**
 * Exportação completa do imóvel (portabilidade, LGPD art. 18): um ZIP com os dados em JSON
 * e todos os arquivos. Os dados vêm das MESMAS rotas que o app usa, chamadas com a sessão
 * do próprio dono: o ZIP leva exatamente o que ele vê no Zelo, com as mesmas regras (os
 * gastos de um dono anterior continuam de fora, por exemplo). Os arquivos são os que
 * aparecem nessas respostas.
 */
const SECTIONS: [file: string, path: string, detail?: string][] = [
  ['imovel', ''],
  ['plano', '/tasks?includeInactive=true'],
  ['historico', '/records', '/api/records/'],
  ['equipamentos', '/equipment', '/api/equipment/'],
  ['ambientes', '/rooms'],
  ['documentos', '/documents'],
  ['garantias', '/warranties'],
  ['prestadores', '/providers'],
  ['solicitacoes', '/issues', '/api/issues/'],
  ['gastos-resumo', '/finance'],
  ['gastos-lancamentos', '/finance/entries'],
  ['gastos-despesas', '/expenses'],
  ['gastos-recorrentes', '/recurring-expenses'],
  ['seguros', '/insurance'],
  ['reformas', '/renovations', '/api/renovations/'],
  ['locacao', '/leases', '/api/leases/'],
  ['vistorias', '/inspections', '/api/inspections/'],
  ['titularidade', '/ownership'],
  ['pessoas', '/members'],
  ['dossies', '/dossiers'],
  // Edifício: as unidades (só rótulos). Unidade: o painel do edifício ligado, como a pessoa o vê.
  ['unidades', '/units'],
  ['edificio', '/building'],
  ['assembleias', '/meetings'],
  ['saude-do-edificio', '/health'],
  ['saude-do-edificio-historico', '/health/history'],
];

/** Objetos de arquivo (Attachment) em qualquer ponto de uma resposta. */
function collectFileIds(value: unknown, into: Set<string>) {
  if (Array.isArray(value)) for (const v of value) collectFileIds(v, into);
  else if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (typeof o.id === 'string' && typeof o.filename === 'string' && typeof o.sha256 === 'string') into.add(o.id);
    for (const v of Object.values(o)) collectFileIds(v, into);
  }
}

/** Itens da primeira lista da resposta ({ issues: [...] } → os ids). */
function listIds(body: unknown): string[] {
  if (!body || typeof body !== 'object') return [];
  const list = Object.values(body as Record<string, unknown>).find(Array.isArray) as { id?: unknown }[] | undefined;
  return (list ?? []).map((i) => i?.id).filter((id): id is string => typeof id === 'string');
}

const safeName = (name: string) =>
  name
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .slice(0, 120) || 'arquivo';

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 50) || 'imovel';

export const exportRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, storage } = app;
  app.addHook('onRequest', requireAuth);

  app.get(
    '/properties/:id/export',
    { schema: { params: idParams }, config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      await requirePermission(db, user.id, propertyId, 'property.export');
      const property = (await db.query.properties.findFirst({ where: eq(properties.id, propertyId) }))!;

      // Lê tudo antes de começar a responder: um erro aqui ainda vira uma resposta de erro normal.
      const headers = { cookie: req.headers.cookie ?? '' };
      const get = async (url: string) => {
        const res = await app.inject({ method: 'GET', url, headers });
        return res.statusCode === 200 ? (res.json() as unknown) : null;
      };
      const base = `/api/properties/${propertyId}`;
      const data: Record<string, unknown> = {};
      const fileIds = new Set<string>();
      for (const [file, path, detail] of SECTIONS) {
        const body = await get(`${base}${path}`);
        if (body == null) continue;
        data[file] = body;
        collectFileIds(body, fileIds);
        if (detail) {
          const details: unknown[] = [];
          for (const id of listIds(body)) {
            const d = await get(`${detail}${id}`);
            if (d != null) {
              details.push(d);
              collectFileIds(d, fileIds);
            }
          }
          data[`${file}-detalhes`] = details;
        }
      }
      const files = fileIds.size
        ? await db
            .select()
            .from(attachments)
            .where(and(eq(attachments.propertyId, propertyId), inArray(attachments.id, [...fileIds])))
        : [];

      await audit(db, req, 'property_exported', { userId: user.id, subject: propertyId, metadata: { files: files.length } });

      const today = todayIn(user.timezone);
      const out = new PassThrough();
      const zip = new ZipWriter(out);
      void (async () => {
        try {
          const index: { id: string; arquivo: string | null; nome: string; sha256: string }[] = [];
          const used = new Set<string>();
          for (const f of files) {
            const content = await readAll(storage, f.storageKey, Number.MAX_SAFE_INTEGER);
            let name = `arquivos/${f.sha256.slice(0, 8)}-${safeName(f.filename)}`;
            while (used.has(name)) name = name.replace(/^arquivos\//, 'arquivos/_');
            used.add(name);
            if (content) await zip.add(name, content, f.createdAt);
            index.push({ id: f.id, arquivo: content ? name : null, nome: f.filename, sha256: f.sha256 });
          }
          for (const [file, body] of Object.entries(data)) await zip.add(`dados/${file}.json`, JSON.stringify(body, null, 2));
          await zip.add('dados/arquivos.json', JSON.stringify(index, null, 2));
          await zip.add('LEIAME.txt', readme(property.name, today, files.length, index.filter((i) => !i.arquivo).length));
          await zip.finish();
        } catch (err) {
          req.log.error({ err }, 'Exportação do imóvel interrompida');
          out.destroy(err as Error);
        }
      })();

      return reply
        .header('content-type', 'application/zip')
        .header('content-disposition', `attachment; filename="zelo-${slug(property.name)}-${today}.zip"`)
        .header('cache-control', 'no-store')
        .send(out);
    },
  );
};

function readme(name: string, today: string, files: number, missing: number) {
  return [
    `Exportação do imóvel "${name}" no Zelo, em ${today.split('-').reverse().join('/')}.`,
    '',
    'O que tem aqui:',
    '- dados/: tudo o que aparece no Zelo, em JSON (plano, histórico com os selos, equipamentos,',
    '  ambientes, documentos, prestadores, solicitações, gastos, seguros, reformas, locação,',
    '  vistorias, titularidade, pessoas e dossiês). Os arquivos "-detalhes" trazem cada item completo.',
    `- arquivos/: os ${files} arquivos anexados (fotos, notas, laudos, comprovantes), com o nome original`,
    '  precedido do início do SHA-256. dados/arquivos.json liga cada arquivo ao id usado nos dados.',
    missing ? `- ${missing} arquivo(s) não foram encontrados no armazenamento e ficaram de fora (ver arquivos.json).` : '',
    '',
    'Valores em dinheiro estão em centavos (ex.: 142000 = R$ 1.420,00). Datas no formato AAAA-MM-DD.',
    'O SHA-256 de cada arquivo permite conferir que ele é o mesmo guardado no Zelo.',
    '',
  ]
    .filter((l, i, all) => l !== '' || all[i - 1] !== '')
    .join('\r\n');
}
