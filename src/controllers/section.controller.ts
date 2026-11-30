import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import prisma from '../config/prisma';
import { Request as Req } from 'express';
import { CustomError } from '../utils/CustomError';
import { assertInTenant, canManageCourse } from '../services/tenant.service';
import { onlyProvided } from '../utils/validation';
import { assertSameIds, reorderSchema } from '../services/curriculum.service';

const sectionSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  order: z.number().int().min(0),
  isFree: z.boolean().default(false),
  duration: z.number().int().min(0).default(0),
});

const updateSectionSchema = sectionSchema.partial();

/** The course must be in the request's tenant, and the caller must be allowed to manage it. */
async function assertCanManageCourse(courseId: number, req: Req) {
  const course = await prisma.course.findUnique({ where: { id: courseId } });
  assertInTenant(course, req);
  if (!canManageCourse(req, course!)) {
    throw new CustomError(403, 'You do not own this course');
  }
  return course!;
}

export const createSection = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const courseId = Number(req.params.courseId);
    await assertCanManageCourse(courseId, req);

    const data = sectionSchema.parse(req.body);

    const section = await prisma.section.create({
      data: { ...data, courseId },
      include: { subSections: true },
    });

    res.status(201).json({ success: true, data: section });
  } catch (error) {
    next(error);
  }
};

export const updateSection = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    const section = await prisma.section.findUnique({ where: { id } });
    if (!section) throw new CustomError(404, 'Section not found');

    await assertCanManageCourse(section.courseId, req);

    const data = onlyProvided(updateSectionSchema.parse(req.body), req.body);
    const updated = await prisma.section.update({ where: { id }, data });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

export const deleteSection = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    const section = await prisma.section.findUnique({ where: { id } });
    if (!section) throw new CustomError(404, 'Section not found');

    await assertCanManageCourse(section.courseId, req);

    const subSectionIds = (
      await prisma.subSection.findMany({
        where: { sectionId: id },
        select: { id: true },
      })
    ).map((s) => s.id);

    // Clean up progress references before deleting subsections.
    // SubSectionProgress rows cascade on subsection delete; the legacy
    // CourseProgress.subSectionId pointer and the section-level M2M must be
    // cleared explicitly to avoid FK violations.
    await prisma.$transaction([
      prisma.courseProgress.updateMany({
        where: { subSectionId: { in: subSectionIds } },
        data: { subSectionId: null },
      }),
      prisma.subSection.deleteMany({ where: { sectionId: id } }),
      prisma.section.delete({ where: { id } }),
    ]);

    res.json({ success: true, data: { id } });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/courses/:courseId/sections/order  { ids: number[] }
 * Sets every section's position in one transaction, so the curriculum is never
 * left half-reordered. The id check runs inside the transaction too, so a section
 * added or removed concurrently makes the request fail rather than mis-order.
 */
export const reorderSections = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const courseId = Number(req.params.courseId);
    await assertCanManageCourse(courseId, req);
    const { ids } = reorderSchema.parse(req.body);

    const sections = await prisma.$transaction(async (tx) => {
      const current = await tx.section.findMany({ where: { courseId }, select: { id: true } });
      assertSameIds(ids, current.map((s) => s.id), 'section of the course');
      for (const [order, id] of ids.entries()) {
        await tx.section.update({ where: { id }, data: { order } });
      }
      return tx.section.findMany({ where: { courseId }, orderBy: { order: 'asc' }, select: { id: true, order: true } });
    });

    res.json({ success: true, data: sections });
  } catch (error) {
    next(error);
  }
};
