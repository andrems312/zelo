import type { FastifyRequest } from 'fastify';
import { and, eq, isNotNull, lt, or } from 'drizzle-orm';
import { auditEvents } from '../db/schema';
import type { Db } from '../db/client';

export type AuditAction =
  | 'register'
  | 'login'
  | 'login_failed'
  | 'logout'
  | 'email_verified'
  | 'password_reset_requested'
  | 'password_reset'
  | 'password_changed'
  | 'session_revoked'
  | 'profile_updated'
  | 'account_deleted'
  | 'property_invite_sent'
  | 'property_invite_accepted'
  | 'property_member_removed'
  | 'property_left'
  | 'property_professional_connected'
  | 'property_transfer_started'
  | 'property_transferred'
  | 'property_transfer_canceled'
  | 'property_transfer_declined'
  | 'property_trashed'
  | 'property_restored'
  | 'property_data_confirmed'
  | 'property_purged'
  | 'property_invite_declined'
  | 'dossier_created'
  | 'dossier_revoked'
  | 'calendar_feed_created'
  | 'calendar_feed_revoked'
  | 'property_exported'
  | 'dossier_updated'
  | 'ai_consent_given'
  | 'ai_consent_revoked'
  | 'import_committed'
  | 'import_undone'
  | 'building_unit_linked'
  | 'building_unit_unlinked'
  | 'building_manager_changed'
  | 'organization_created'
  | 'organization_member_changed'
  | 'organization_member_removed'
  | 'organization_invite_accepted'
  | 'building_management_granted'
  | 'building_management_changed'
  | 'building_management_ended'
  | 'building_management_team_changed'
  | 'building_draft_created'
  | 'building_draft_updated'
  | 'building_draft_resent'
  | 'building_draft_canceled'
  | 'building_draft_declined'
  | 'building_draft_accepted';

export async function audit(
  db: Db,
  req: FastifyRequest,
  action: AuditAction,
  opts: { userId?: string | null; subject?: string; metadata?: Record<string, unknown> } = {},
) {
  await db.insert(auditEvents).values({
    action,
    userId: opts.userId ?? null,
    subject: opts.subject,
    metadata: opts.metadata,
    ip: req.ip,
    userAgent: req.headers['user-agent']?.slice(0, 500),
  });
}

/** Tentativas de login falhas só servem para o limite de tentativas: somem em 30 dias. */
export const FAILED_LOGIN_RETENTION_DAYS = 30;
/** IP e navegador ajudam a investigar incidentes recentes; depois disso, são apagados. */
export const AUDIT_NETWORK_RETENTION_DAYS = 180;

type Executor = Pick<Db, 'update' | 'delete'>;

/**
 * Na exclusão da conta (LGPD): a trilha continua existindo, mas sem nada que leve à
 * pessoa — sem IP, navegador ou e-mail. Chame antes de apagar o usuário.
 */
export async function anonymizeUserAudit(db: Executor, userId: string, email: string) {
  await db.delete(auditEvents).where(and(eq(auditEvents.action, 'login_failed'), eq(auditEvents.subject, email)));
  await db.update(auditEvents).set({ ip: null, userAgent: null }).where(eq(auditEvents.userId, userId));
}

/** Job diário: aplica os prazos de retenção da trilha de auditoria. */
export async function pruneAuditEvents(db: Db, now = new Date()) {
  const day = 24 * 60 * 60 * 1000;
  await db
    .delete(auditEvents)
    .where(
      and(
        eq(auditEvents.action, 'login_failed'),
        lt(auditEvents.createdAt, new Date(now.getTime() - FAILED_LOGIN_RETENTION_DAYS * day)),
      ),
    );
  await db
    .update(auditEvents)
    .set({ ip: null, userAgent: null })
    .where(
      and(
        lt(auditEvents.createdAt, new Date(now.getTime() - AUDIT_NETWORK_RETENTION_DAYS * day)),
        or(isNotNull(auditEvents.ip), isNotNull(auditEvents.userAgent)),
      ),
    );
}
