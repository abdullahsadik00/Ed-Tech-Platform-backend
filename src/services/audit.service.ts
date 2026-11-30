import { logger } from '../lib/logger';
import { Request } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../config/prisma';

/**
 * Append-only audit trail of privileged and security-relevant actions (SEC-13;
 * ISO 27001 A.8.15, SOC 2 CC7.2). Each entry records who did what, to which
 * entity, in which organisation, from where, and when.
 *
 * Writing an entry never fails the user's action: the action has already
 * happened, so a logging failure is reported to the server log instead.
 */

export type AuditAction =
  | 'auth.password_changed'
  | 'auth.password_reset'
  | 'auth.logout_all'
  | 'instructor_application.approved'
  | 'instructor_application.rejected'
  | 'organization.created'
  | 'membership.added'
  | 'membership.role_changed'
  | 'membership.revoked'
  | 'invitation.created'
  | 'invitation.revoked'
  | 'invitation.accepted'
  | 'course.published'
  | 'course.unpublished'
  | 'course.featured_changed'
  | 'user.role_granted'
  | 'account.exported'
  | 'account.deleted';

export type AuditEvent = {
  action: AuditAction;
  entityType: string;
  entityId?: string | number | null;
  /** Defaults to the request's tenant. */
  organizationId?: number | null;
  /** Never include secrets, tokens or passwords here. */
  metadata?: Prisma.InputJsonValue;
};

/** Records an event performed by the request's user (or by `actorId` when there's no request, e.g. a script). */
export async function audit(req: Request | null, event: AuditEvent, actorId?: number | null) {
  try {
    await prisma.auditLog.create({
      data: {
        action: event.action,
        entityType: event.entityType,
        entityId: event.entityId === undefined || event.entityId === null ? null : String(event.entityId),
        actorId: actorId ?? req?.user?.id ?? null,
        organizationId: event.organizationId !== undefined ? event.organizationId : req?.tenant?.organizationId ?? null,
        ipAddress: req?.ip ? String(req.ip) : null,
        userAgent: req?.headers['user-agent']?.slice(0, 500) ?? null,
        metadata: event.metadata,
      },
    });
  } catch (error) {
    logger.error({ action: event.action, err: (error as Error).message }, 'audit log write failed');
  }
}

export type AuditQuery = {
  page: number;
  limit: number;
  action?: string;
  actorId?: number;
  organizationId?: number;
};

export async function listAuditLogs(q: AuditQuery) {
  const where: Prisma.AuditLogWhereInput = {
    ...(q.action && { action: q.action }),
    ...(q.actorId && { actorId: q.actorId }),
    ...(q.organizationId && { organizationId: q.organizationId }),
  };
  const [items, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { id: 'desc' }, skip: (q.page - 1) * q.limit, take: q.limit }),
    prisma.auditLog.count({ where }),
  ]);
  return { items, pagination: { total, pages: Math.ceil(total / q.limit), page: q.page, limit: q.limit } };
}
