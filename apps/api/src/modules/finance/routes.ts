import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { CATEGORIES, FINANCE_CATEGORIES, INCOME_CATEGORIES, todayIn, type Category, type FinanceSummary } from '@zelo/shared';
import { properties, serviceRecords } from '../../db/schema';
import { requirePermission } from '../../lib/access';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { ledger } from './service';

const params = z.object({ id: z.uuid() });
const query = z.object({ year: z.coerce.number().int().min(1900).max(2200).optional() });

/** Serviço ligado ao plano de manutenção = preventivo; o resto (reparos, avulsos) = corretivo. */
const isPreventive = sql<boolean>`${serviceRecords.planned}`;
const yearOf = sql<number>`extract(year from ${serviceRecords.performedOn})::int`;
const cents = (expr: SQL) => sql<number>`coalesce(sum(${expr}), 0)::bigint`.mapWith(Number);

/** Evita que planilhas interpretem um texto como fórmula (injeção de CSV). */
export function csvCell(value: string | number | null | undefined) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  // Um número negativo puro ("-3800,00") não é fórmula: fica como número, para a soma da coluna funcionar.
  if (/^[=+\-@\t\r]/.test(text) && !/^-\d+(,\d+)?$/.test(text)) text = `'${text}`;
  return /[";\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function brDate(iso: string) {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

export const financeRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  app.get('/properties/:id/finance', { schema: { params, querystring: query } }, async (req): Promise<{ finance: FinanceSummary }> => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'finance.view');
    const year = req.query.year ?? null;

    const base = and(eq(serviceRecords.propertyId, propertyId), isNull(serviceRecords.voidedAt));
    const scoped = year === null ? base : and(base, sql`${yearOf} = ${year}`);
    const withCost = and(scoped, sql`${serviceRecords.costCents} is not null`);

    const byYear = await db
      .select({
        year: yearOf,
        totalCents: cents(sql`${serviceRecords.costCents}`),
        preventiveCents: cents(sql`case when ${isPreventive} then ${serviceRecords.costCents} end`),
        correctiveCents: cents(sql`case when not ${isPreventive} then ${serviceRecords.costCents} end`),
        count: sql<number>`count(*)::int`,
      })
      .from(serviceRecords)
      .where(base)
      .groupBy(yearOf)
      .orderBy(asc(yearOf));

    const [totals] = await db
      .select({
        totalCents: cents(sql`${serviceRecords.costCents}`),
        preventiveCents: cents(sql`case when ${isPreventive} then ${serviceRecords.costCents} end`),
        correctiveCents: cents(sql`case when not ${isPreventive} then ${serviceRecords.costCents} end`),
        count: sql<number>`count(*)::int`,
        withoutCost: sql<number>`count(*) filter (where ${serviceRecords.costCents} is null)::int`,
      })
      .from(serviceRecords)
      .where(scoped);

    const byCategory = await db
      .select({
        category: serviceRecords.category,
        totalCents: cents(sql`${serviceRecords.costCents}`),
        count: sql<number>`count(*)::int`,
      })
      .from(serviceRecords)
      .where(withCost)
      .groupBy(serviceRecords.category)
      .orderBy(sql`2 desc`);

    // Serviços sem prestador formam um grupo à parte (nome null).
    const providerName = sql<string | null>`nullif(trim(${serviceRecords.providerName}), '')`;
    const byProvider = await db
      .select({
        providerName,
        totalCents: cents(sql`${serviceRecords.costCents}`),
        count: sql<number>`count(*)::int`,
      })
      .from(serviceRecords)
      .where(withCost)
      .groupBy(providerName)
      .orderBy(sql`2 desc`)
      .limit(9);

    let byMonth: FinanceSummary['byMonth'] = [];
    if (year !== null) {
      const monthOf = sql<number>`extract(month from ${serviceRecords.performedOn})::int`;
      const rows = await db
        .select({
          month: monthOf,
          preventiveCents: cents(sql`case when ${isPreventive} then ${serviceRecords.costCents} end`),
          correctiveCents: cents(sql`case when not ${isPreventive} then ${serviceRecords.costCents} end`),
        })
        .from(serviceRecords)
        .where(scoped)
        .groupBy(monthOf);
      byMonth = Array.from({ length: 12 }, (_, i) => {
        const row = rows.find((r) => r.month === i + 1);
        return { month: i + 1, preventiveCents: row?.preventiveCents ?? 0, correctiveCents: row?.correctiveCents ?? 0 };
      });
    }

    return {
      finance: {
        year,
        years: byYear.map((y) => y.year).reverse(),
        totalCents: totals!.totalCents,
        preventiveCents: totals!.preventiveCents,
        correctiveCents: totals!.correctiveCents,
        count: totals!.count,
        withoutCost: totals!.withoutCost,
        byYear,
        byMonth,
        byCategory: byCategory.map((c) => ({ ...c, category: (c.category in CATEGORIES ? c.category : 'other') as Category })),
        byProvider,
      },
    };
  });

  /** Todos os lançamentos do ano (ou de sempre), sem duplicar: serviços com valor e despesas. */
  app.get('/properties/:id/finance/entries', { schema: { params, querystring: query } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'finance.view');
    return { entries: await ledger(db, req.params.id, req.query.year ?? null, todayIn(user.timezone)) };
  });

  /** Planilha dos lançamentos (separador ";" e vírgula decimal, como o Excel em português espera). */
  app.get(
    '/properties/:id/finance/export.csv',
    { schema: { params, querystring: query }, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      await requirePermission(db, user.id, propertyId, 'finance.view');
      const year = req.query.year;
      const property = await db.query.properties.findFirst({ where: eq(properties.id, propertyId) });
      const entries = (await ledger(db, propertyId, year ?? null, todayIn(user.timezone), { unpriced: true })).reverse();

      const STATUS = { paid: 'Pago', pending: 'A pagar', overdue: 'Atrasado', received: 'Recebido' } as const;
      const LABELS: Record<string, string> = { ...FINANCE_CATEGORIES, ...INCOME_CATEGORIES };
      const header = ['Data', 'Descrição', 'Origem', 'Categoria', 'Área do serviço', 'Prestador', 'Valor (R$)', 'Situação', 'Tipo', 'Garantia até', 'Selo nº'];
      const lines = entries.map((e) =>
        [
          brDate(e.date),
          e.title,
          e.source === 'service' ? 'Serviço (histórico)' : e.source === 'income' ? (e.leaseId ? 'Aluguel recebido' : 'Recebimento') : e.renovationId ? 'Pagamento de reforma' : e.recurring ? 'Conta recorrente' : 'Despesa',
          LABELS[e.category],
          e.serviceCategory ? CATEGORIES[e.serviceCategory] : '',
          e.providerName,
          // Recebimento entra negativo: a soma da coluna é o custo líquido.
          e.cents === null ? '' : ((e.source === 'income' ? -e.cents : e.cents) / 100).toFixed(2).replace('.', ','),
          e.cents === null ? '' : STATUS[e.status],
          e.source === 'service' ? (e.planned ? 'Preventiva (plano)' : 'Corretiva / avulsa') : '',
          e.warrantyUntil ? brDate(e.warrantyUntil) : '',
          e.sealSeq ?? '',
        ]
          .map(csvCell)
          .join(';'),
      );
      // BOM no início: o Excel reconhece o UTF-8 e mostra os acentos certos.
      const csv = `\uFEFF${[header.join(';'), ...lines].join('\r\n')}\r\n`;
      const slug = (property?.name ?? 'imovel')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase()
        .slice(0, 40);
      const filename = `zelo-gastos-${slug || 'imovel'}${year ? `-${year}` : ''}.csv`;
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="${filename}"`)
        .header('cache-control', 'private, no-store')
        .send(csv);
    },
  );
};
