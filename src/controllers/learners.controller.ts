import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { assertInTenant, canManageCourse } from '../services/tenant.service';

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/**
 * GET /api/courses/:courseId/learners
 *
 * For the people who manage a course (its teacher, or the organisation's owners and
 * admins): every enrolled learner, how far they've got, and which lessons they've
 * finished. Progress is computed from the finished lessons, so it's always current.
 *
 * Emails are included only for organisation courses, whose managers can already see
 * their members' emails. A marketplace instructor sees names only.
 */
export const getCourseLearners = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const courseId = Number(req.params.courseId);
    const { page, limit } = querySchema.parse(req.query);

    const course = await prisma.course.findUnique({
      where: { id: courseId },
      select: {
        id: true,
        title: true,
        instructorId: true,
        organizationId: true,
        sections: {
          orderBy: [{ order: 'asc' }, { id: 'asc' }],
          select: {
            title: true,
            subSections: { orderBy: [{ order: 'asc' }, { id: 'asc' }], select: { id: true, title: true } },
          },
        },
      },
    });
    assertInTenant(course, req);
    if (!canManageCourse(req, course!)) throw new CustomError(403, 'You do not manage this course');

    const lessons = course!.sections.flatMap((s) => s.subSections.map((l) => ({ id: l.id, title: l.title, section: s.title })));
    const lessonIds = new Set(lessons.map((l) => l.id));

    const where = { courseId };
    const [enrollments, total] = await Promise.all([
      prisma.enrollment.findMany({
        where,
        orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: { status: true, enrolledAt: true, user: { select: { id: true, firstName: true, lastName: true, email: true } } },
      }),
      prisma.enrollment.count({ where }),
    ]);

    const progress = await prisma.courseProgress.findMany({
      where: { courseId, userId: { in: enrollments.map((e) => e.user.id) } },
      select: { userId: true, lastAccessed: true, completedSubSections: { select: { subSectionId: true } } },
    });
    const byUser = new Map(progress.map((p) => [p.userId, p]));
    const showEmail = course!.organizationId !== null;

    const learners = enrollments.map(({ user, status, enrolledAt }) => {
      const p = byUser.get(user.id);
      // Only lessons that still exist count (a deleted lesson's ticks don't).
      const completedLessonIds = (p?.completedSubSections ?? []).map((c) => c.subSectionId).filter((id) => lessonIds.has(id));
      return {
        userId: user.id,
        name: `${user.firstName} ${user.lastName}`,
        ...(showEmail && { email: user.email }),
        status,
        enrolledAt,
        lastActivity: p?.lastAccessed ?? null,
        completedLessons: completedLessonIds.length,
        totalLessons: lessons.length,
        progress: lessons.length ? Math.round((completedLessonIds.length / lessons.length) * 100) : 0,
        completedLessonIds,
      };
    });

    res.json({
      success: true,
      data: {
        course: { id: course!.id, title: course!.title },
        lessons,
        learners,
        pagination: { total, page, limit, pages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    next(error);
  }
};
