import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
};

export const users = pgTable(
  'users',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    name: text().notNull(),
    /** Sempre normalizado em minúsculas pela camada de validação. */
    email: text().notNull(),
    passwordHash: text().notNull(),
    emailVerifiedAt: timestamp({ withTimezone: true }),
    termsAcceptedAt: timestamp({ withTimezone: true }).notNull(),
    /** Fuso usado para decidir o que é "hoje" nos lembretes. */
    timezone: text().notNull().default('America/Sao_Paulo'),
    emailReminders: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [uniqueIndex('users_email_unique').on(t.email)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** SHA-256 do token do cookie. O token em si nunca é guardado. */
    tokenHash: text().notNull(),
    ip: text(),
    userAgent: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('sessions_token_hash_unique').on(t.tokenHash), index('sessions_user_id_idx').on(t.userId)],
);

export const authTokenPurpose = pgEnum('auth_token_purpose', ['verify_email', 'reset_password']);

export const authTokens = pgTable(
  'auth_tokens',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: authTokenPurpose().notNull(),
    tokenHash: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('auth_tokens_token_hash_unique').on(t.tokenHash), index('auth_tokens_user_id_idx').on(t.userId)],
);

/**
 * Trilha de auditoria de eventos sensíveis (login, troca de senha...).
 * Mantida mesmo após a exclusão da conta, sem vínculo com o usuário, para fins de segurança.
 */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid().references(() => users.id, { onDelete: 'set null' }),
    action: text().notNull(),
    /** Identificador auxiliar (ex.: e-mail tentado num login falho), para limitar tentativas. */
    subject: text(),
    ip: text(),
    userAgent: text(),
    metadata: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('audit_events_user_id_idx').on(t.userId),
    index('audit_events_action_subject_idx').on(t.action, t.subject, t.createdAt),
  ],
);

// ---------------------------------------------------------------------------
// Imóveis e plano de manutenção
// ---------------------------------------------------------------------------

export const propertyKind = pgEnum('property_kind', ['apartment', 'house']);
export const memberRole = pgEnum('member_role', ['owner', 'editor', 'viewer']);
export const intervalUnit = pgEnum('interval_unit', ['week', 'month', 'year']);
export const responsible = pgEnum('task_responsible', ['owner', 'professional']);

export const properties = pgTable('properties', {
  id: uuid().primaryKey().default(sql`gen_random_uuid()`),
  name: text().notNull(),
  kind: propertyKind().notNull(),
  city: text(),
  state: text(),
  builtYear: integer(),
  /** Data de entrega das chaves / habite-se: base das garantias e do plano inicial. */
  handoverDate: date({ mode: 'string' }),
  features: text().array().notNull().default(sql`'{}'::text[]`),
  createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
});

/**
 * Quem acessa cada imóvel e com que papel. Todo acesso a dados de um imóvel
 * passa por esta tabela: é a base do compartilhamento (Fase 4) e do isolamento entre contas.
 */
export const propertyMembers = pgTable(
  'property_members',
  {
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: memberRole().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.propertyId, t.userId] }), index('property_members_user_id_idx').on(t.userId)],
);

export const maintenanceTasks = pgTable(
  'maintenance_tasks',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    /** Chave do catálogo de origem; null para tarefas criadas pelo usuário. */
    templateKey: text(),
    title: text().notNull(),
    description: text(),
    category: text().notNull(),
    responsible: responsible().notNull().default('owner'),
    intervalValue: integer().notNull(),
    intervalUnit: intervalUnit().notNull(),
    nextDueDate: date({ mode: 'string' }).notNull(),
    lastDoneOn: date({ mode: 'string' }),
    active: boolean().notNull().default(true),
    ...timestamps,
  },
  (t) => [
    index('maintenance_tasks_property_id_idx').on(t.propertyId),
    index('maintenance_tasks_due_idx').on(t.nextDueDate).where(sql`${t.active}`),
    uniqueIndex('maintenance_tasks_property_template_unique')
      .on(t.propertyId, t.templateKey)
      .where(sql`${t.templateKey} is not null`),
  ],
);

export const taskCompletions = pgTable(
  'task_completions',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    taskId: uuid()
      .notNull()
      .references(() => maintenanceTasks.id, { onDelete: 'cascade' }),
    propertyId: uuid()
      .notNull()
      .references(() => properties.id, { onDelete: 'cascade' }),
    doneOn: date({ mode: 'string' }).notNull(),
    notes: text(),
    createdById: uuid().references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('task_completions_task_id_idx').on(t.taskId, t.doneOn)],
);

export const notificationKind = pgEnum('notification_kind', ['due_soon', 'overdue']);

/**
 * Avisos gerados pelo job diário. A chave única (usuário, tarefa, tipo, vencimento)
 * garante que ninguém recebe o mesmo aviso duas vezes, mesmo se o job rodar de novo.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid().primaryKey().default(sql`gen_random_uuid()`),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    taskId: uuid()
      .notNull()
      .references(() => maintenanceTasks.id, { onDelete: 'cascade' }),
    kind: notificationKind().notNull(),
    dueDate: date({ mode: 'string' }).notNull(),
    readAt: timestamp({ withTimezone: true }),
    emailedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('notifications_dedupe_unique').on(t.userId, t.taskId, t.kind, t.dueDate),
    index('notifications_user_idx').on(t.userId, t.createdAt),
  ],
);

export type User = typeof users.$inferSelect;
export type Property = typeof properties.$inferSelect;
export type MaintenanceTaskRow = typeof maintenanceTasks.$inferSelect;
export type Session = typeof sessions.$inferSelect;
