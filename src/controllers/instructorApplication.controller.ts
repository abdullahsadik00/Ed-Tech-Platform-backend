import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { MAX_PAGE_SIZE } from './course.controller';
import {
  latestApplication,
  listApplications,
  reviewApplication,
  submitApplication,
} from '../services/instructorApplication.service';
import { audit } from '../services/audit.service';

const applySchema = z.object({
  motivation: z.string().trim().min(20, 'Tell us a little more (at least 20 characters)').max(2000),
  expertise: z.string().trim().max(500).optional(),
});

/** POST /api/instructor-applications */
export const apply = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const application = await submitApplication(req.user!.id, applySchema.parse(req.body));
    res.status(201).json({ success: true, data: application });
  } catch (error) {
    next(error);
  }
};

/** GET /api/instructor-applications/me: the caller's most recent application, or null. */
export const myApplication = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await latestApplication(req.user!.id) });
  } catch (error) {
    next(error);
  }
};

const listSchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).default('PENDING'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(20),
});

/** GET /api/admin/instructor-applications */
export const adminList = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { status, page, limit } = listSchema.parse(req.query);
    res.json({ success: true, data: await listApplications(status, page, limit) });
  } catch (error) {
    next(error);
  }
};

const reviewSchema = z.object({ note: z.string().trim().max(1000).optional() });

const review = (decision: 'APPROVED' | 'REJECTED') =>
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { note } = reviewSchema.parse(req.body ?? {});
      const application = await reviewApplication(Number(req.params.id), req.user!.id, decision, note);
      await audit(req, {
        action: decision === 'APPROVED' ? 'instructor_application.approved' : 'instructor_application.rejected',
        entityType: 'InstructorApplication',
        entityId: application.id,
        organizationId: null,
        metadata: { applicantId: application.userId },
      });
      res.json({ success: true, data: application });
    } catch (error) {
      next(error);
    }
  };

/** POST /api/admin/instructor-applications/:id/approve */
export const adminApprove = review('APPROVED');
/** POST /api/admin/instructor-applications/:id/reject */
export const adminReject = review('REJECTED');
