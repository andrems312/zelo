import { and, eq, isNotNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { addMonths, CALENDAR_FEED_MONTHS, todayIn, type CalendarFeed } from '@zelo/shared';
import { issues, users } from '../../db/schema';
import { audit } from '../../lib/audit';
import { generateToken, hashToken } from '../../lib/crypto';
import { errors } from '../../lib/errors';
import { buildIcs, type IcsEvent } from '../../lib/ics';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { activeTasksForUser, expandAgenda, openIssuesForUser } from '../agenda/routes';

/**
 * Agenda assinável: um link privado (.ics) que o Google Agenda, o Apple Calendário e o
 * Outlook buscam sozinhos, de tempos em tempos. Mostra as manutenções do plano (as
 * próximas e as projetadas) e as visitas marcadas das solicitações, dos imóveis que a
 * pessoa vê hoje. Só nomes de imóvel e de tarefa: nada de endereço, valor ou documento.
 *
 * O link é o segredo (256 bits). Guardamos só o hash; gerar outro invalida o anterior, e
 * desligar apaga o hash.
 */
export const calendarRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db, config } = app;
  const feedUrl = (token: string) => `${config.APP_URL}/api/public/calendar/${token}.ics`;

  await app.register(async (authed) => {
    authed.addHook('onRequest', requireAuth);

    authed.get('/account/calendar', async (req): Promise<{ calendar: CalendarFeed }> => {
      const { user } = currentAuth(req);
      const row = await db.query.users.findFirst({
        where: eq(users.id, user.id),
        columns: { calendarTokenHash: true, calendarTokenCreatedAt: true },
      });
      return {
        calendar: { enabled: !!row?.calendarTokenHash, createdAt: row?.calendarTokenCreatedAt?.toISOString() ?? null },
      };
    });

    authed.post(
      '/account/calendar',
      { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
      async (req): Promise<{ calendar: CalendarFeed }> => {
        const { user } = currentAuth(req);
        const token = generateToken();
        const now = new Date();
        await db
          .update(users)
          .set({ calendarTokenHash: hashToken(token), calendarTokenCreatedAt: now })
          .where(eq(users.id, user.id));
        await audit(db, req, 'calendar_feed_created', { userId: user.id });
        return { calendar: { enabled: true, createdAt: now.toISOString(), url: feedUrl(token) } };
      },
    );

    authed.delete('/account/calendar', async (req, reply) => {
      const { user } = currentAuth(req);
      await db.update(users).set({ calendarTokenHash: null, calendarTokenCreatedAt: null }).where(eq(users.id, user.id));
      await audit(db, req, 'calendar_feed_revoked', { userId: user.id });
      return reply.status(204).send();
    });
  });

  app.get(
    '/public/calendar/:token',
    {
      schema: { params: z.object({ token: z.string().max(80) }) },
      config: { rateLimit: { max: 60, timeWindow: '1 hour' } },
    },
    async (req, reply) => {
      const token = req.params.token.replace(/\.ics$/, '');
      const user = token
        ? await db.query.users.findFirst({
            where: eq(users.calendarTokenHash, hashToken(token)),
            columns: { id: true, timezone: true },
          })
        : undefined;
      if (!user) throw errors.notFound('Este link de agenda não vale mais. Gere um novo em Configurações, no Zelo.');

      const today = todayIn(user.timezone);
      const until = addMonths(today, CALENDAR_FEED_MONTHS);
      const tasks = expandAgenda(await activeTasksForUser(db, user.id), today, until);
      const visits = await openIssuesForUser(db, user.id, {
        where: and(isNotNull(issues.scheduledOn), lte(issues.scheduledOn, until)),
      });
      const events: IcsEvent[] = [
        ...tasks.map((t) => ({
          uid: `task-${t.taskId}-${t.dueDate}@zelo`,
          date: t.dueDate,
          summary: `${t.status === 'overdue' ? 'Atrasada: ' : ''}${t.title} · ${t.propertyName}`,
          description: t.projected
            ? 'Manutenção do plano (data prevista pela frequência). Marque como feita no Zelo.'
            : 'Manutenção do plano. Marque como feita no Zelo.',
          url: `${config.APP_URL}/app/imoveis/${t.propertyId}?aba=plano`,
        })),
        ...visits.map((i) => ({
          uid: `issue-${i.id}@zelo`,
          date: i.scheduledOn!,
          summary: `Visita: ${i.title} · ${i.propertyName}`,
          description: i.providerName ? `Com ${i.providerName}.` : 'Visita marcada numa solicitação.',
          url: `${config.APP_URL}/app/solicitacoes/${i.id}`,
        })),
      ];
      return reply
        .header('content-type', 'text/calendar; charset=utf-8')
        .header('cache-control', 'private, max-age=3600')
        .header('content-disposition', 'inline; filename="zelo.ics"')
        .header('x-robots-tag', 'noindex')
        .send(buildIcs({ name: 'Zelo · manutenções', events }));
    },
  );
};
