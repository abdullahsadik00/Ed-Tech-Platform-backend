import crypto from 'crypto';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { hashPassword } from './password.service';
import { runAsAccountOwner } from '../lib/requestContext';

/**
 * A person's own data, across every organisation they belong to (SEC-17, right of
 * access). Every query filters by `userId`. Secrets are left out: password and token
 * hashes, refresh-token hashes and device push tokens.
 */
export function exportAccount(userId: number) {
  return runAsAccountOwner(async () => {
    const byUser = { where: { userId } };
    const [
      user, profile, memberships, enrollments, courseProgress, reviews, certificates, notes, bookmarks,
      notifications, discussions, discussionReplies, quizAttempts, submissions, supportTickets,
      instructorApplications, coursesTaught, invitationsSent, sessions, loginHistory, auditEvents,
    ] = await Promise.all([
      prisma.user.findUniqueOrThrow({
        where: { id: userId },
        select: {
          id: true, firstName: true, lastName: true, email: true, role: true, bio: true, avatar: true,
          isEmailVerified: true, preferredLanguage: true, timezone: true, lastLogin: true,
          termsAcceptedAt: true, termsVersion: true, createdAt: true, updatedAt: true,
        },
      }),
      prisma.profile.findUnique({ where: { userId } }),
      prisma.membership.findMany({
        ...byUser,
        select: { role: true, status: true, createdAt: true, revokedAt: true, organization: { select: { id: true, name: true, slug: true } } },
      }),
      prisma.enrollment.findMany({
        ...byUser,
        select: { courseId: true, status: true, enrolledAt: true, completedAt: true, organizationId: true, course: { select: { title: true } } },
      }),
      prisma.courseProgress.findMany({
        ...byUser,
        select: {
          courseId: true, progress: true, lastAccessed: true, completedAt: true, timeSpent: true,
          completedSubSections: { select: { subSectionId: true, completedAt: true } },
        },
      }),
      prisma.ratingAndReview.findMany({ ...byUser, select: { courseId: true, rating: true, review: true, createdAt: true } }),
      prisma.certificate.findMany({ ...byUser, select: { certificateId: true, courseId: true, issuedAt: true, certificateUrl: true } }),
      prisma.note.findMany({ ...byUser, select: { subSectionId: true, content: true, timestamp: true, createdAt: true } }),
      prisma.bookmark.findMany({ ...byUser, select: { note: true, createdAt: true } }),
      prisma.notification.findMany({ ...byUser, select: { type: true, title: true, message: true, isRead: true, createdAt: true } }),
      prisma.discussion.findMany({ ...byUser }),
      prisma.discussionReply.findMany({ ...byUser }),
      prisma.quizAttempt.findMany({ ...byUser }),
      prisma.assignmentSubmission.findMany({ ...byUser }),
      prisma.supportTicket.findMany({ ...byUser, select: { title: true, description: true, status: true, createdAt: true } }),
      prisma.instructorApplication.findMany({ ...byUser, select: { status: true, motivation: true, expertise: true, createdAt: true, reviewedAt: true } }),
      prisma.course.findMany({
        where: { instructorId: userId },
        select: { id: true, title: true, published: true, organizationId: true, createdAt: true },
      }),
      prisma.invitation.findMany({
        where: { invitedById: userId },
        select: { email: true, role: true, createdAt: true, acceptedAt: true, revokedAt: true, organization: { select: { name: true } } },
      }),
      prisma.session.findMany({
        ...byUser,
        select: { createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true, userAgent: true, ipAddress: true },
      }),
      prisma.loginHistory.findMany({ ...byUser, select: { loginAt: true, ipAddress: true, userAgent: true, hasError: true } }),
      prisma.auditLog.findMany({
        where: { actorId: userId },
        orderBy: { createdAt: 'desc' },
        select: { action: true, entityType: true, entityId: true, createdAt: true, ipAddress: true },
      }),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      format: 'EdTech account export v1',
      account: user,
      profile,
      organizations: memberships,
      learning: { enrollments, courseProgress, reviews, certificates, notes, bookmarks, quizAttempts, assignmentSubmissions: submissions },
      community: { discussions, discussionReplies },
      teaching: { instructorApplications, courses: coursesTaught },
      invitationsSent,
      notifications,
      supportTickets,
      security: { sessions, loginHistory, auditEvents },
    };
  });
}

/**
 * Deletes a person's account by anonymising it (SEC-17, right to erasure).
 *
 * The User row stays, so other people's records keep pointing at something valid:
 * courses they published, enrolments in organisations, audit log entries. Everything
 * that identifies the person, or is private to them, is removed or revoked in one
 * transaction. Refused while they are the only active owner of an organisation.
 */
export function deleteAccount(userId: number) {
  return runAsAccountOwner(async () => {
    const owned = await prisma.membership.findMany({
      where: { userId, role: 'ORG_OWNER', status: 'ACTIVE' },
      select: { organizationId: true, organization: { select: { name: true } } },
    });
    for (const m of owned) {
      const otherOwners = await prisma.membership.count({
        where: { organizationId: m.organizationId, role: 'ORG_OWNER', status: 'ACTIVE', userId: { not: userId } },
      });
      if (otherOwners === 0) {
        throw new CustomError(409, `You're the only owner of ${m.organization.name}. Make someone else an owner first.`);
      }
    }

    const { email } = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } });
    // An unusable password: a hash of random bytes nobody knows.
    const unusablePassword = await hashPassword(crypto.randomBytes(32).toString('hex'));
    const now = new Date();
    const byUser = { where: { userId } };

    await prisma.$transaction([
      prisma.session.deleteMany(byUser),
      prisma.loginHistory.deleteMany(byUser),
      prisma.deviceToken.deleteMany(byUser),
      prisma.notification.deleteMany(byUser),
      prisma.note.deleteMany(byUser),
      prisma.bookmark.deleteMany(byUser),
      prisma.certificate.deleteMany(byUser),
      prisma.profile.deleteMany(byUser),
      prisma.instructorApplication.deleteMany(byUser),
      prisma.membership.updateMany({ where: { userId, status: 'ACTIVE' }, data: { status: 'REVOKED', revokedAt: now } }),
      // Pending invitations addressed to them can no longer be accepted.
      prisma.invitation.updateMany({ where: { email, acceptedAt: null, revokedAt: null }, data: { revokedAt: now } }),
      prisma.user.update({
        where: { id: userId },
        data: {
          firstName: 'Deleted',
          lastName: 'user',
          // Unique and undeliverable (RFC 2606 .invalid), so the address can sign up again.
          email: `deleted-${userId}-${crypto.randomBytes(6).toString('hex')}@deleted.invalid`,
          password: unusablePassword,
          bio: null,
          avatar: null,
          isActive: false,
          isEmailVerified: false,
          lastLogin: null,
          lastActivityAt: null,
          token: null,
          resetPasswordToken: null,
          resetPasswordExpires: null,
          emailVerificationToken: null,
          emailVerificationExpires: null,
          deletedAt: now,
        },
      }),
    ]);
  });
}
