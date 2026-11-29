import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { MAX_PAGE_SIZE } from './course.controller';
import { listAuditLogs } from '../services/audit.service';

const querySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(50),
  action: z.string().regex(/^[a-z_]+\.[a-z_]+$/).optional(),
  actorId: z.coerce.number().int().positive().optional(),
  organizationId: z.coerce.number().int().positive().optional(),
});

/** GET /api/admin/audit-logs (platform ADMIN): every entry, filterable. */
export const adminAuditLogs = async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ success: true, data: await listAuditLogs(querySchema.parse(req.query)) });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/org/audit-logs (org owner/admin): only the current organisation's
 * entries. The org filter always comes from the verified tenant, never the query.
 */
export const orgAuditLogs = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const q = querySchema.parse(req.query);
    res.json({ success: true, data: await listAuditLogs({ ...q, organizationId: req.tenant!.organizationId }) });
  } catch (error) {
    next(error);
  }
};
