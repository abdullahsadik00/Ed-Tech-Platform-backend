import { logger } from '../lib/logger';
import crypto from 'crypto';
import { OrgRole } from '@prisma/client';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { TenantContext } from '../middlewares/tenant';
import { appUrl, getMailer } from '../lib/mailer';
import { assertMayAssign } from './organization.service';

export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const sha256 = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const normalise = (email: string) => email.trim().toLowerCase();

const PUBLIC_FIELDS = { id: true, email: true, role: true, expiresAt: true, createdAt: true } as const;

/**
 * Emails a single-use invitation to join the actor's organisation. Inviting the
 * same address again replaces the earlier invitation (resend). Same role rules as
 * adding a member directly.
 */
export async function inviteMember(actor: TenantContext, inviterId: number, rawEmail: string, role: OrgRole) {
  assertMayAssign(actor, role);
  const mailer = getMailer();
  if (!mailer) throw new CustomError(503, 'Email invitations are not available right now');

  const email = normalise(rawEmail);
  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { memberships: { where: { organizationId: actor.organizationId, status: 'ACTIVE' }, select: { id: true } } },
  });
  if (existing?.memberships.length) throw new CustomError(409, 'This person is already a member');

  const token = crypto.randomBytes(32).toString('base64url');
  const [, invitation, organization] = await prisma.$transaction([
    prisma.invitation.updateMany({
      where: { organizationId: actor.organizationId, email, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
    prisma.invitation.create({
      data: {
        organizationId: actor.organizationId,
        email,
        role,
        tokenHash: sha256(token),
        invitedById: inviterId,
        expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
      },
      select: PUBLIC_FIELDS,
    }),
    prisma.organization.findUniqueOrThrow({ where: { id: actor.organizationId }, select: { name: true } }),
  ]);

  const link = `${appUrl()}/invite?token=${encodeURIComponent(token)}`;
  try {
    await mailer.send({
      to: email,
      subject: `You're invited to join ${organization.name} on EdTech`,
      text: `You've been invited to join ${organization.name} on EdTech.\n\nAccept the invitation (valid for 7 days):\n\n${link}\n\nSign in or create an account with this email address (${email}) to accept.`,
    });
  } catch (error) {
    // Never log the message: it contains the token.
    logger.error({ err: (error as Error).message }, 'invitation email failed');
    throw new CustomError(502, 'The invitation was created but the email could not be sent. Please try again.');
  }
  return invitation;
}

export const listPendingInvitations = (organizationId: number) =>
  prisma.invitation.findMany({
    where: { organizationId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'desc' },
    select: { ...PUBLIC_FIELDS, invitedBy: { select: { firstName: true, lastName: true } } },
  });

export async function revokeInvitation(actor: TenantContext, id: number) {
  const { count } = await prisma.invitation.updateMany({
    where: { id, organizationId: actor.organizationId, acceptedAt: null, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (count === 0) throw new CustomError(404, 'Invitation not found');
  return { id, revoked: true };
}

async function usableInvitation(token: string) {
  const invitation = await prisma.invitation.findUnique({
    where: { tokenHash: sha256(token) },
    include: { organization: { select: { id: true, name: true, type: true } } },
  });
  if (!invitation || invitation.acceptedAt || invitation.revokedAt || invitation.expiresAt <= new Date()) {
    throw new CustomError(404, 'This invitation is invalid or has expired');
  }
  return invitation;
}

/** What the invite page shows before the visitor signs in (the token holder is the invitee). */
export async function previewInvitation(token: string) {
  const inv = await usableInvitation(token);
  return { organization: { name: inv.organization.name, type: inv.organization.type }, role: inv.role, email: inv.email, expiresAt: inv.expiresAt };
}

/** Accepts an invitation for the signed-in account, which must own the invited email. */
export async function acceptInvitation(userId: number, token: string) {
  const inv = await usableInvitation(token);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
  if (normalise(user.email) !== inv.email) {
    throw new CustomError(403, 'This invitation was sent to a different email address');
  }
  return prisma.$transaction(async (tx) => {
    // Conditional update: a token can be used once, even by concurrent requests.
    const { count } = await tx.invitation.updateMany({
      where: { id: inv.id, acceptedAt: null, revokedAt: null },
      data: { acceptedAt: new Date() },
    });
    if (count === 0) throw new CustomError(404, 'This invitation is invalid or has expired');
    const membership = await tx.membership.upsert({
      where: { userId_organizationId: { userId, organizationId: inv.organizationId } },
      create: { userId, organizationId: inv.organizationId, role: inv.role },
      update: { role: inv.role, status: 'ACTIVE', revokedAt: null },
      select: { role: true },
    });
    return { organization: { id: inv.organization.id, name: inv.organization.name }, role: membership.role };
  });
}
