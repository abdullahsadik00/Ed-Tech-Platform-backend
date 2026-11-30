import { Request, Response, NextFunction } from 'express';
import { CustomError } from '../utils/CustomError';

// Central tenant-scoping rules (SEC-20). Every course-related read and write goes
// through these, so there is one place that decides what a request can see.

/** The organisation the request acts in, or null for the public marketplace. */
export const tenantOrgId = (req: Request): number | null => req.tenant?.organizationId ?? null;

/** Prisma `where` fragment limiting courses (or enrollments) to the request's tenant. */
export const tenantWhere = (req: Request) => ({ organizationId: tenantOrgId(req) });

/**
 * A course outside the request's tenant is reported as not found. This covers
 * org courses seen from the marketplace, marketplace courses seen from an org,
 * and courses of another org.
 */
export function assertInTenant(course: { organizationId: number | null } | null, req: Request, what = 'Course') {
  if (!course || course.organizationId !== tenantOrgId(req)) throw new CustomError(404, `${what} not found`);
}

/** Org owners and admins manage every course in their organisation. */
export const isOrgManager = (req: Request) =>
  req.tenant?.role === 'ORG_OWNER' || req.tenant?.role === 'ORG_ADMIN';

/**
 * Who may create courses:
 * - in an organisation: its owners, admins and teachers;
 * - in the marketplace: approved instructors and platform admins.
 */
export function canAuthor(req: Request): boolean {
  if (req.tenant) return ['ORG_OWNER', 'ORG_ADMIN', 'TEACHER'].includes(req.tenant.role);
  return req.user?.role === 'INSTRUCTOR' || req.user?.role === 'ADMIN';
}

/**
 * Who may manage a given course (edit, publish, curriculum):
 * - its instructor;
 * - in an organisation, the org's owners and admins;
 * - in the marketplace, platform admins.
 * The course must already be in the request's tenant (assertInTenant).
 */
export function canManageCourse(req: Request, course: { instructorId: number; organizationId: number | null }) {
  if (course.instructorId === req.user?.id) return canAuthor(req);
  if (course.organizationId !== null) return isOrgManager(req);
  return req.user?.role === 'ADMIN';
}

/** Route guard replacing requireRole('INSTRUCTOR','ADMIN'), aware of the tenant. */
export const requireAuthor = (req: Request, _res: Response, next: NextFunction) =>
  canAuthor(req) ? next() : next(new CustomError(403, 'Insufficient permissions'));
