import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma, Level, EnrollmentStatus } from '@prisma/client';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { httpsUrl, onlyProvided } from '../utils/validation';
import { audit } from '../services/audit.service';
import { assertInTenant, canAuthor, canManageCourse, isOrgManager, tenantOrgId, tenantWhere } from '../services/tenant.service';

const courseSchema = z.object({
  title: z.string().min(3),
  description: z.string().min(10),
  shortDescription: z.string().optional(),
  thumbnail: httpsUrl,
  previewVideo: httpsUrl.optional(),
  price: z.number().min(0),
  currency: z.string().default('INR'),
  level: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT']),
  language: z.string().default('English'),
  duration: z.number().min(0),
  featured: z.boolean().default(false),
  isPrivate: z.boolean().default(false),
  allowGuestPreview: z.boolean().default(true),
  metaTitle: z.string().optional(),
  metaDescription: z.string().optional(),
  tags: z.array(z.number()).optional(),
  subjects: z.array(z.number()).optional(),
  prerequisites: z.array(z.string()).optional(),
  requirements: z.array(z.string()).optional(),
  learningOutcomes: z.array(z.string()).optional(),
});

export const MAX_PAGE_SIZE = 50;

// Enrollment statuses that grant access to a course's lesson content.
const ENTITLED_STATUSES: EnrollmentStatus[] = ['ACTIVE', 'COMPLETED'];

// Comma-separated list of positive integer ids, e.g. "1,4,7".
const idList = z
  .string()
  .regex(/^[1-9]\d{0,9}(,[1-9]\d{0,9})*$/, 'Must be a comma-separated list of ids')
  .transform((s) => s.split(',').map(Number));

const catalogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(10),
  level: z.enum(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT']).optional(),
  featured: z.enum(['true', 'false']).optional(),
  search: z.string().trim().max(100).optional(),
  tags: idList.optional(),
  subjects: idList.optional(),
});

/** Featuring is curation, so only admins can set it, not the course's own instructor (SEC-05). */
function assertMayFeature(req: Request) {
  if (req.body && typeof req.body === 'object' && 'featured' in req.body && req.user?.role !== 'ADMIN') {
    throw new CustomError(403, 'Only admins can feature courses');
  }
}

function generateSlug(title: string): string {
  const base = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return `${base}-${Date.now()}`;
}

export const createCourse = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    if (!canAuthor(req)) {
      throw new CustomError(403, 'Only instructors can create courses');
    }

    assertMayFeature(req);
    const validatedData = courseSchema.parse(req.body);

    const course = await prisma.course.create({
      data: {
        ...validatedData,
        slug: generateSlug(validatedData.title),
        instructor: { connect: { id: req.user!.id } },
        // Tenant comes only from the verified context, never from the body (CLAUDE.md §3).
        ...(tenantOrgId(req) !== null && { organization: { connect: { id: tenantOrgId(req)! } } }),
        tags: {
          create: validatedData.tags?.map((tagId) => ({
            tag: { connect: { id: tagId } },
          })),
        },
        subjects: {
          create: validatedData.subjects?.map((subjectId) => ({
            subject: { connect: { id: subjectId } },
          })),
        },
        prerequisites: {
          create: validatedData.prerequisites?.map((prerequisite) => ({
            title: prerequisite,
            description: prerequisite,
          })),
        },
        requirements: {
          create: validatedData.requirements?.map((requirement) => ({
            requirement,
          })),
        },
        learningOutcomes: {
          create: validatedData.learningOutcomes?.map((outcome) => ({
            title: outcome,
            description: outcome,
          })),
        },
      },
      include: {
        instructor: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
          },
        },
        tags: { include: { tag: true } },
        subjects: { include: { subject: true } },
      },
    });

    res.status(201).json({
      success: true,
      data: course,
    });
  } catch (error) {
    next(error);
  }
};

export const getCourses = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { page, limit, level, featured, search, tags, subjects } =
      catalogQuerySchema.parse(req.query);

    const where: Prisma.CourseWhereInput = {
      published: true,
      // Marketplace context lists marketplace courses only; an org lists its own.
      ...tenantWhere(req),
      ...(level && { level: level as Level }),
      ...(featured && { featured: featured === 'true' }),
      ...(search && {
        OR: [
          { title: { contains: search, mode: 'insensitive' as const } },
          { description: { contains: search, mode: 'insensitive' as const } },
        ],
      }),
      ...(tags && { tags: { some: { tagId: { in: tags } } } }),
      ...(subjects && { subjects: { some: { subjectId: { in: subjects } } } }),
    };

    const courses = await prisma.course.findMany({
      where,
      include: {
        instructor: {
          select: { id: true, firstName: true, lastName: true },
        },
        tags: { include: { tag: true } },
        subjects: { include: { subject: true } },
        _count: {
          select: { enrollments: true, reviews: true },
        },
      },
      skip: (Number(page) - 1) * Number(limit),
      take: Number(limit),
    });

    const total = await prisma.course.count({ where });

    res.json({
      success: true,
      data: {
        courses,
        pagination: {
          total,
          pages: Math.ceil(total / Number(limit)),
          page: Number(page),
          limit: Number(limit),
        },
      },
    });
  } catch (error) {
    next(error);
  }
};

export const updateCourse = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    const course = await prisma.course.findUnique({ where: { id } });
    assertInTenant(course, req);
    if (!canManageCourse(req, course!)) {
      throw new CustomError(403, 'You do not own this course');
    }

    assertMayFeature(req);
    const updateSchema = courseSchema.partial().omit({ tags: true, subjects: true, prerequisites: true, requirements: true, learningOutcomes: true });
    const data = onlyProvided(updateSchema.parse(req.body), req.body);
    const updated = await prisma.course.update({ where: { id }, data });
    if ('featured' in data && data.featured !== course!.featured) {
      await audit(req, { action: 'course.featured_changed', entityType: 'Course', entityId: id, metadata: { featured: updated.featured } });
    }

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

export const publishCourse = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    const course = await prisma.course.findUnique({
      where: { id },
      include: { sections: { include: { subSections: true } } },
    });
    assertInTenant(course, req);
    if (!course || !canManageCourse(req, course)) {
      throw new CustomError(403, 'You do not own this course');
    }

    const hasContent = course.sections.some((s) => s.subSections.length > 0);
    if (!hasContent) {
      throw new CustomError(400, 'Course must have at least one section with one lesson before publishing');
    }

    const updated = await prisma.course.update({
      where: { id },
      data: {
        published: !course.published,
        publishedAt: !course.published ? new Date() : course.publishedAt,
      },
    });

    await audit(req, { action: updated.published ? 'course.published' : 'course.unpublished', entityType: 'Course', entityId: id });
    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

export const getInstructorCourses = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    // Org owners and admins see every course of their organisation; everyone else
    // sees their own courses in the current tenant.
    const courses = await prisma.course.findMany({
      where: { ...tenantWhere(req), ...(!isOrgManager(req) && { instructorId: req.user!.id }) },
      include: {
        _count: { select: { enrollments: true, sections: true } },
      },
      orderBy: { createdAt: 'desc' },
    });

    res.json({ success: true, data: courses });
  } catch (error) {
    next(error);
  }
};

export const getCourseById = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const { id } = req.params;

    const course = await prisma.course.findUnique({
      where: { id: Number(id) },
      include: {
        instructor: {
          select: { id: true, firstName: true, lastName: true, bio: true },
        },
        // Curriculum order is `order`, with creation order (id) breaking ties (BUG-01).
        sections: {
          orderBy: [{ order: 'asc' }, { id: 'asc' }],
          include: { subSections: { orderBy: [{ order: 'asc' }, { id: 'asc' }] } },
        },
        tags: { include: { tag: true } },
        subjects: { include: { subject: true } },
        prerequisites: true,
        requirements: true,
        learningOutcomes: true,
        reviews: {
          include: {
            user: {
              select: { id: true, firstName: true, lastName: true, avatar: true },
            },
          },
        },
        _count: {
          select: { enrollments: true, reviews: true },
        },
      },
    });

    // Drafts are visible only to their instructor and admins; everyone else
    // gets the same 404 as a missing course.
    // Another tenant's course is indistinguishable from a missing one.
    assertInTenant(course, req);
    const isOwnerOrAdmin = !!req.user && canManageCourse(req, course!);
    if (!course || (!course.published && !isOwnerOrAdmin)) {
      throw new CustomError(404, 'Course not found');
    }

    // Lesson media is only for people entitled to it (SEC-02). Everyone else
    // gets the curriculum outline, plus media for lessons marked free.
    let entitled = isOwnerOrAdmin;
    if (!entitled && req.user) {
      const enrollment = await prisma.enrollment.findUnique({
        where: { userId_courseId: { userId: req.user.id, courseId: course.id } },
        select: { status: true },
      });
      entitled = !!enrollment && ENTITLED_STATUSES.includes(enrollment.status);
    }

    res.json({
      success: true,
      data: {
        ...course,
        sections: course.sections.map((section) => ({
          ...section,
          subSections: section.subSections.map((lesson) => {
            const locked = !entitled && !lesson.isFree && !section.isFree;
            return locked
              ? { ...lesson, content: null, downloadUrl: null, transcript: null, locked }
              : { ...lesson, locked };
          }),
        })),
      },
    });
  } catch (error) {
    next(error);
  }
};
