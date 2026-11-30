import { Prisma } from '@prisma/client';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';

const APPLICANT_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  role: true,
  isEmailVerified: true,
  createdAt: true,
} as const;

/** Opens an application for a student. Instructors and admins don't need one. */
export async function submitApplication(userId: number, input: { motivation: string; expertise?: string }) {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { role: true } });
  if (user.role !== 'STUDENT') throw new CustomError(409, 'You can already create courses');
  try {
    return await prisma.instructorApplication.create({
      data: { userId, motivation: input.motivation, expertise: input.expertise },
    });
  } catch (error) {
    // Partial unique index: one PENDING application per user.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new CustomError(409, 'You already have an application under review');
    }
    throw error;
  }
}

export const latestApplication = (userId: number) =>
  prisma.instructorApplication.findFirst({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, status: true, motivation: true, expertise: true, reviewNote: true, reviewedAt: true, createdAt: true },
  });

export async function listApplications(status: 'PENDING' | 'APPROVED' | 'REJECTED', page: number, limit: number) {
  const where = { status };
  const [items, total] = await Promise.all([
    prisma.instructorApplication.findMany({
      where,
      orderBy: { createdAt: 'asc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        user: { select: APPLICANT_SELECT },
        reviewedBy: { select: { id: true, firstName: true, lastName: true } },
      },
    }),
    prisma.instructorApplication.count({ where }),
  ]);
  return { items, pagination: { total, pages: Math.ceil(total / limit), page, limit } };
}

/**
 * Approves or rejects a PENDING application. Approval promotes the applicant to
 * INSTRUCTOR in the same transaction. The conditional update makes two admins
 * reviewing at once safe: only one decision wins.
 */
export async function reviewApplication(
  applicationId: number,
  reviewerId: number,
  decision: 'APPROVED' | 'REJECTED',
  note?: string
) {
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.instructorApplication.updateMany({
      where: { id: applicationId, status: 'PENDING' },
      data: { status: decision, reviewedById: reviewerId, reviewedAt: new Date(), reviewNote: note },
    });
    if (count === 0) {
      const exists = await tx.instructorApplication.findUnique({ where: { id: applicationId }, select: { id: true } });
      throw exists
        ? new CustomError(409, 'This application has already been reviewed')
        : new CustomError(404, 'Application not found');
    }
    const application = await tx.instructorApplication.findUniqueOrThrow({ where: { id: applicationId } });
    if (decision === 'APPROVED') {
      // Only promote students; never downgrade an admin who applied.
      await tx.user.updateMany({ where: { id: application.userId, role: 'STUDENT' }, data: { role: 'INSTRUCTOR' } });
    }
    return application;
  });
}
