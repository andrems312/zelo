import { and, asc, desc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import {
  PROPERTY_IDENTITY_KEYS,
  PROPERTY_TRASH_DAYS,
  propertyInput,
  taskInput,
  todayIn,
  trashPropertyInput,
  updatePropertyInput,
  type TrashedProperty,
} from '@zelo/shared';
import { maintenanceTasks, notifications, properties, propertyInvites, propertyMembers } from '../../db/schema';
import { requirePermission } from '../../lib/access';
import { audit } from '../../lib/audit';
import { verifyPassword } from '../../lib/crypto';
import { AppError, errors } from '../../lib/errors';
import { queryBoolean } from '../../lib/sanitize';
import { currentAuth, requireAuth } from '../../plugins/auth';
import { addCatalogTasks, getPropertySummary, listPropertiesForUser, syncFeatureTasks, toTask } from './service';

const idParams = z.object({ id: z.uuid() });

export const propertyRoutes: FastifyPluginAsyncZod = async (app) => {
  const { db } = app;
  app.addHook('onRequest', requireAuth);

  app.get('/', async (req) => {
    const { user } = currentAuth(req);
    return { properties: await listPropertiesForUser(db, user.id, todayIn(user.timezone)) };
  });

  /** Cria o imóvel, o vínculo de proprietário e o plano de manutenção, tudo numa transação. */
  app.post('/', { schema: { body: propertyInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    const today = todayIn(user.timezone);
    const input = req.body;

    const count = await db.$count(propertyMembers, eq(propertyMembers.userId, user.id));
    if (count >= 50) throw errors.forbidden('Limite de 50 imóveis por conta atingido.');

    const property = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(properties)
        .values({
          name: input.name,
          kind: input.kind,
          city: input.city ?? null,
          state: input.state ?? null,
          builtYear: input.builtYear ?? null,
          handoverDate: input.handoverDate ?? null,
          features: [...new Set(input.features)],
          ...Object.fromEntries(PROPERTY_IDENTITY_KEYS.map((k) => [k, input[k] ?? null])),
          createdById: user.id,
        })
        .returning();
      await tx.insert(propertyMembers).values({ propertyId: created!.id, userId: user.id, role: 'owner' });
      await addCatalogTasks(tx, created!, today);
      return created!;
    });

    const summary = await getPropertySummary(db, user.id, property.id, today);
    return reply.status(201).send({ property: summary });
  });

  app.get('/:id', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'property.view', { history: true });
    return { property: await getPropertySummary(db, user.id, req.params.id, todayIn(user.timezone)) };
  });

  app.patch('/:id', { schema: { params: idParams, body: updatePropertyInput } }, async (req) => {
    const { user } = currentAuth(req);
    const today = todayIn(user.timezone);
    await requirePermission(db, user.id, req.params.id, 'property.edit');
    const input = req.body;
    if (input.kind !== undefined) {
      const [current] = await db.select({ kind: properties.kind }).from(properties).where(eq(properties.id, req.params.id));
      // Edifício e unidade têm catálogos, papéis e regras diferentes: não se troca um pelo outro.
      if (current && (current.kind === 'building') !== (input.kind === 'building')) {
        throw new AppError('VALIDATION_ERROR', 'Um edifício não vira unidade, nem o contrário. Cadastre um imóvel novo.', {
          kind: 'Não dá para mudar entre edifício e unidade.',
        });
      }
    }

    await db.transaction(async (tx) => {
      const [before] = await tx
        .select({ features: properties.features })
        .from(properties)
        .where(eq(properties.id, req.params.id))
        .for('update');
      const [updated] = await tx
        .update(properties)
        .set({
          ...(input.name !== undefined && { name: input.name }),
          ...(input.kind !== undefined && { kind: input.kind }),
          ...(input.city !== undefined && { city: input.city }),
          ...(input.state !== undefined && { state: input.state }),
          ...(input.builtYear !== undefined && { builtYear: input.builtYear }),
          ...(input.handoverDate !== undefined && { handoverDate: input.handoverDate }),
          ...(input.features !== undefined && { features: [...new Set(input.features)] }),
          ...Object.fromEntries(PROPERTY_IDENTITY_KEYS.filter((k) => input[k] !== undefined).map((k) => [k, input[k]])),
        })
        .where(eq(properties.id, req.params.id))
        .returning();
      if (input.features !== undefined) await syncFeatureTasks(tx, updated!, today, before?.features ?? []);
    });

    return { property: await getPropertySummary(db, user.id, req.params.id, today) };
  });

  /**
   * O proprietário confirma que identificação, características e ambientes estão certos. Entra
   * no passaporte (vale um ano) e no dossiê, com a data. Só o dono: é a palavra dele.
   */
  app.post('/:id/confirm-data', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'dossiers.manage');
    await db
      .update(properties)
      // Conferir não é alterar: updatedAt fica como estava (ele marca mudanças na identificação).
      .set({ dataConfirmedAt: new Date(), dataConfirmedById: user.id, updatedAt: sql`${properties.updatedAt}` })
      .where(eq(properties.id, req.params.id));
    await audit(db, req, 'property_data_confirmed', { userId: user.id, subject: req.params.id });
    return { property: await getPropertySummary(db, user.id, req.params.id, todayIn(user.timezone)) };
  });

  // -------------------------------------------------------------------------
  // Lixeira: o imóvel some para todos e pode ser restaurado por PROPERTY_TRASH_DAYS dias.
  // A exclusão definitiva (conteúdo e arquivos) fica para uma tarefa agendada.
  // -------------------------------------------------------------------------

  app.post(
    '/:id/trash',
    {
      schema: { params: idParams, body: trashPropertyInput },
      config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
    },
    async (req, reply) => {
      const { user } = currentAuth(req);
      const propertyId = req.params.id;
      await requirePermission(db, user.id, propertyId, 'property.delete');
      if (!(await verifyPassword(user.passwordHash, req.body.password))) {
        throw new AppError('VALIDATION_ERROR', 'Senha incorreta.', { password: 'Senha incorreta.' });
      }
      const now = new Date();
      const purgeAfter = new Date(now.getTime() + PROPERTY_TRASH_DAYS * 86_400_000);
      const open = and(isNull(propertyInvites.acceptedAt), isNull(propertyInvites.revokedAt), isNull(propertyInvites.declinedAt));
      const members = await db.transaction(async (tx) => {
        // Trava o imóvel: a mesma trava do aceite de convites e transferências.
        const [property] = await tx.select().from(properties).where(eq(properties.id, propertyId)).for('update');
        if (!property || property.deletedAt) throw errors.notFound('Imóvel não encontrado.');
        const transfer = await tx.$count(
          propertyInvites,
          and(eq(propertyInvites.propertyId, propertyId), eq(propertyInvites.kind, 'transfer'), open, gt(propertyInvites.expiresAt, now)),
        );
        if (transfer > 0) {
          throw new AppError('CONFLICT', 'Há uma transferência em andamento. Cancele a transferência antes de excluir o imóvel.');
        }
        await tx.update(properties).set({ deletedAt: now, deletedById: user.id, purgeAfter }).where(eq(properties.id, propertyId));
        // Convites ainda abertos deixam de valer; os vínculos ficam, para a restauração.
        await tx
          .update(propertyInvites)
          .set({ revokedAt: now })
          .where(and(eq(propertyInvites.propertyId, propertyId), open));
        // Os avisos do imóvel somem para todos (os lembretes voltam com a restauração).
        await tx.delete(notifications).where(eq(notifications.propertyId, propertyId));
        return tx.$count(propertyMembers, eq(propertyMembers.propertyId, propertyId));
      });
      await audit(db, req, 'property_trashed', {
        userId: user.id,
        metadata: { propertyId, purgeAfter: purgeAfter.toISOString(), members },
      });
      return reply.status(204).send();
    },
  );

  /** Imóveis na lixeira de que a pessoa é proprietária. */
  app.get('/trash', async (req): Promise<{ properties: TrashedProperty[] }> => {
    const { user } = currentAuth(req);
    const rows = await db
      .select({
        property: properties,
        memberCount: sql<number>`(select count(*) from ${propertyMembers} pm where pm.property_id = ${properties.id} and pm.role <> 'owner')`.mapWith(
          Number,
        ),
      })
      .from(propertyMembers)
      .innerJoin(properties, eq(properties.id, propertyMembers.propertyId))
      .where(
        and(
          eq(propertyMembers.userId, user.id),
          eq(propertyMembers.role, 'owner'),
          isNotNull(properties.deletedAt),
          // Vencido, aguardando a exclusão definitiva: já não dá para restaurar.
          gt(properties.purgeAfter, sql`now()`),
        ),
      )
      .orderBy(desc(properties.deletedAt));
    return {
      properties: rows.map(({ property: p, memberCount }) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        city: p.city,
        state: p.state,
        deletedAt: p.deletedAt!.toISOString(),
        purgeAfter: p.purgeAfter!.toISOString(),
        memberCount,
      })),
    };
  });

  app.post('/:id/restore', { schema: { params: idParams } }, async (req) => {
    const { user } = currentAuth(req);
    const propertyId = req.params.id;
    await requirePermission(db, user.id, propertyId, 'property.delete', { trashed: true });
    await db.transaction(async (tx) => {
      const [restored] = await tx
        .update(properties)
        .set({ deletedAt: null, deletedById: null, purgeAfter: null })
        .where(and(eq(properties.id, propertyId), isNotNull(properties.deletedAt), gt(properties.purgeAfter, sql`now()`)))
        .returning({ id: properties.id });
      if (!restored) {
        const [p] = await tx.select({ deletedAt: properties.deletedAt }).from(properties).where(eq(properties.id, propertyId));
        if (p && !p.deletedAt) throw new AppError('CONFLICT', 'Este imóvel não está na lixeira.');
        throw new AppError('CONFLICT', 'O prazo para restaurar este imóvel terminou.');
      }
      // Todo imóvel ativo tem exatamente um proprietário; se não, nada é restaurado.
      const owners = await tx.$count(
        propertyMembers,
        and(eq(propertyMembers.propertyId, propertyId), eq(propertyMembers.role, 'owner')),
      );
      if (owners !== 1) {
        throw new AppError('CONFLICT', 'Não foi possível restaurar: o imóvel precisa ter um único proprietário.');
      }
    });
    await audit(db, req, 'property_restored', { userId: user.id, metadata: { propertyId } });
    return { property: await getPropertySummary(db, user.id, propertyId, todayIn(user.timezone)) };
  });

  app.get(
    '/:id/tasks',
    { schema: { params: idParams, querystring: z.object({ includeInactive: queryBoolean }) } },
    async (req) => {
      const { user } = currentAuth(req);
      await requirePermission(db, user.id, req.params.id, 'plan.view');
      const rows = await db
        .select()
        .from(maintenanceTasks)
        .where(
          and(
            eq(maintenanceTasks.propertyId, req.params.id),
            req.query.includeInactive ? undefined : eq(maintenanceTasks.active, true),
          ),
        )
        .orderBy(asc(maintenanceTasks.nextDueDate), asc(maintenanceTasks.title));
      const today = todayIn(user.timezone);
      return { tasks: rows.map((r) => toTask(r, today)) };
    },
  );

  /** Tarefa personalizada, fora do catálogo. */
  app.post('/:id/tasks', { schema: { params: idParams, body: taskInput } }, async (req, reply) => {
    const { user } = currentAuth(req);
    await requirePermission(db, user.id, req.params.id, 'plan.edit');
    const count = await db.$count(maintenanceTasks, eq(maintenanceTasks.propertyId, req.params.id));
    if (count >= 300) throw errors.forbidden('Limite de 300 tarefas por imóvel atingido.');
    const [row] = await db
      .insert(maintenanceTasks)
      .values({ ...req.body, description: req.body.description ?? null, propertyId: req.params.id })
      .returning();
    return reply.status(201).send({ task: toTask(row!, todayIn(user.timezone)) });
  });
};
