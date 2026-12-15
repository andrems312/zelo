import type { FastifyRequest } from 'fastify';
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
  | 'property_transfer_started'
  | 'property_transferred'
  | 'dossier_created'
  | 'dossier_revoked';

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
