import { Request, Response, NextFunction } from 'express';
import { OrgRole } from '@prisma/client';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { ACCESS_COOKIE, legacyBearerEnabled } from '../config/auth';
import { resolveAccessToken } from '../services/session.service';
import { parseId } from './validate';
import { runWithDbContext } from '../lib/requestContext';

export const TENANT_HEADER = 'x-org-id';

export type TenantContext = { organizationId: number; role: OrgRole };

declare global {
  namespace Express {
    interface Request {
      /**
       * The verified organisation this request acts in, or null for the public
       * marketplace. Only ever set by tenantContext below, from an ACTIVE
       * membership of the signed-in user. Never taken from the body or params.
       */
      tenant?: TenantContext | null;
    }
  }
}

function accessToken(req: Request): string | undefined {
  const cookie = req.cookies?.[ACCESS_COOKIE];
  if (typeof cookie === 'string' && cookie) return cookie;
  const header = req.headers.authorization;
  if (legacyBearerEnabled() && header?.startsWith('Bearer ')) return header.slice(7);
  return undefined;
}

/**
 * Resolves the tenant for every request (CLAUDE.md §3):
 * - no X-Org-Id header: marketplace context (req.tenant = null);
 * - malformed header: 400;
 * - header without a valid session: 401, so the client refreshes or signs in;
 * - session without an ACTIVE membership in that organisation: 404, the same
 *   answer as for an organisation that doesn't exist.
 * Platform admins get no implicit access: tenant data needs a membership.
 */
export const tenantContext = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const raw = req.get(TENANT_HEADER);
    if (raw === undefined || raw === '') {
      req.tenant = null;
      // Marketplace context: the database guard limits tenant-owned models to marketplace rows.
      return runWithDbContext({ organizationId: null }, () => next());
    }
    const organizationId = parseId(raw);
    if (organizationId === null) {
      throw new CustomError(400, 'Validation failed', [{ field: TENANT_HEADER, message: 'Must be a positive integer id' }]);
    }

    const token = accessToken(req);
    const session = token ? await resolveAccessToken(token) : null;
    if (!session) throw new CustomError(401, 'Authentication required');

    const membership = await prisma.membership.findUnique({
      where: { userId_organizationId: { userId: session.user.id, organizationId } },
      select: { role: true, status: true },
    });
    if (!membership || membership.status !== 'ACTIVE') throw new CustomError(404, 'Organization not found');

    req.tenant = { organizationId, role: membership.role };
    // The rest of the request runs with the verified tenant, enforced by the database guard.
    runWithDbContext({ organizationId }, () => next());
  } catch (error) {
    next(error);
  }
};

/** For endpoints that only make sense inside an organisation. */
export const requireTenant = (req: Request, _res: Response, next: NextFunction) =>
  req.tenant ? next() : next(new CustomError(400, `This endpoint requires the ${TENANT_HEADER} header`));

/** Requires one of the given roles in the current organisation. */
export const requireOrgRole = (...roles: OrgRole[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!req.tenant) return next(new CustomError(400, `This endpoint requires the ${TENANT_HEADER} header`));
    if (!roles.includes(req.tenant.role)) return next(new CustomError(403, 'Insufficient permissions'));
    next();
  };
