import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import prisma from '../config/prisma';
import { Request as Req } from 'express';
import { CustomError } from '../utils/CustomError';
import { assertInTenant, canManageCourse } from '../services/tenant.service';
import { httpsUrl, onlyProvided } from '../utils/validation';
import { assertSameIds, reorderSchema } from '../services/curriculum.service';

const subSectionSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  // Must match the Prisma ContentType enum (schema.prisma) or the DB write
  // throws. v1 editor only offers VIDEO + DOCUMENT; the rest are accepted for
  // forward-compatibility with the schema.
  type: z
    .enum(['VIDEO', 'DOCUMENT', 'AUDIO', 'PRESENTATION', 'INTERACTIVE'])
    .default('VIDEO'),
  // Video/document URL rendered by the player; https only (SEC-01).
  content: httpsUrl,
  duration: z.number().int().min(0),
  order: z.number().int().min(0),
  isFree: z.boolean().default(false),
});

const updateSubSectionSchema = subSectionSchema.partial();

/** The section's course must be in the request's tenant, and the caller must be allowed to manage it. */
async function assertCanManageSection(sectionId: number, req: Req) {
  const section = await prisma.section.findUnique({
    where: { id: sectionId },
    include: { course: { select: { instructorId: true, organizationId: true } } },
  });
  if (!section) throw new CustomError(404, 'Section not found');
  assertInTenant(section.course, req, 'Section');
  if (!canManageCourse(req, section.course)) {
    throw new CustomError(403, 'You do not own this course');
  }
  return section;
}

export const createSubSection = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const sectionId = Number(req.params.sectionId);
    await assertCanManageSection(sectionId, req);

    const data = subSectionSchema.parse(req.body);
    const subSection = await prisma.subSection.create({
      data: { ...data, sectionId },
    });

    res.status(201).json({ success: true, data: subSection });
  } catch (error) {
    next(error);
  }
};

export const updateSubSection = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    const subSection = await prisma.subSection.findUnique({ where: { id } });
    if (!subSection) throw new CustomError(404, 'SubSection not found');

    await assertCanManageSection(subSection.sectionId, req);

    const data = onlyProvided(updateSubSectionSchema.parse(req.body), req.body);
    const updated = await prisma.subSection.update({ where: { id }, data });

    res.json({ success: true, data: updated });
  } catch (error) {
    next(error);
  }
};

export const deleteSubSection = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = Number(req.params.id);
    const subSection = await prisma.subSection.findUnique({ where: { id } });
    if (!subSection) throw new CustomError(404, 'SubSection not found');

    await assertCanManageSection(subSection.sectionId, req);

    // Clean up progress references before deleting. SubSectionProgress rows
    // cascade automatically; the legacy CourseProgress.subSectionId pointer
    // must be nulled to avoid a FK violation.
    await prisma.$transaction([
      prisma.courseProgress.updateMany({
        where: { subSectionId: id },
        data: { subSectionId: null },
      }),
      prisma.subSection.delete({ where: { id } }),
    ]);

    res.json({ success: true, data: { id } });
  } catch (error) {
    next(error);
  }
};

/**
 * PUT /api/sections/:sectionId/subsections/order  { ids: number[] }
 * Sets every lesson's position in the section in one transaction.
 */
export const reorderSubSections = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sectionId = Number(req.params.sectionId);
    await assertCanManageSection(sectionId, req);
    const { ids } = reorderSchema.parse(req.body);

    const lessons = await prisma.$transaction(async (tx) => {
      const current = await tx.subSection.findMany({ where: { sectionId }, select: { id: true } });
      assertSameIds(ids, current.map((l) => l.id), 'lesson of the section');
      for (const [order, id] of ids.entries()) {
        await tx.subSection.update({ where: { id }, data: { order } });
      }
      return tx.subSection.findMany({ where: { sectionId }, orderBy: { order: 'asc' }, select: { id: true, order: true } });
    });

    res.json({ success: true, data: lessons });
  } catch (error) {
    next(error);
  }
};
