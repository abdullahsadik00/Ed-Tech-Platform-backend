import { Request, Response, NextFunction } from 'express';
import { CustomError } from '../utils/CustomError';
import { ACCESS_COOKIE, legacyBearerEnabled } from '../config/auth';
import { resolveAccessToken, isAccountUsable } from '../services/session.service';

declare global {
  namespace Express {
    interface Request {
      user?: {
        id: number;
        role: string;
      };
      /** The session the request is authenticated with, when there is one. */
      sessionId?: string;
    }
  }
}

export { isAccountUsable };

/**
 * The only accepted token transports (SEC-06):
 * - the httpOnly `access_token` cookie, and
 * - `Authorization: Bearer`, during rollout only (LEGACY_BEARER_TOKEN=true).
 * Tokens in the request body or in a raw Authorization header are ignored.
 */
function tokenFrom(req: Request): string | undefined {
  const cookieToken = req.cookies?.[ACCESS_COOKIE];
  if (typeof cookieToken === 'string' && cookieToken) return cookieToken;
  const header = req.headers.authorization;
  if (legacyBearerEnabled() && header?.startsWith('Bearer ')) return header.slice(7);
  return undefined;
}

export const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const token = tokenFrom(req);
    if (!token) throw new CustomError(401, 'Authentication required');

    // Rejects bad signatures, expired tokens, revoked or expired sessions, and
    // disabled accounts (SEC-03, SEC-04).
    const resolved = await resolveAccessToken(token);
    if (!resolved) throw new CustomError(401, 'Invalid or expired session');

    req.user = resolved.user;
    req.sessionId = resolved.sessionId;
    next();
  } catch (error) {
    // Database or other infrastructure errors stay 5xx, so outages don't look
    // like authentication failures (TD-16).
    next(error);
  }
};

// Like authenticate, but never rejects: sets req.user when a valid session is
// present and otherwise continues anonymously. For public routes whose response
// depends on who is asking (e.g. drafts visible only to their instructor).
export const optionalAuthenticate = async (req: Request, _res: Response, next: NextFunction) => {
  try {
    const token = tokenFrom(req);
    if (token) {
      const resolved = await resolveAccessToken(token);
      if (resolved) {
        req.user = resolved.user;
        req.sessionId = resolved.sessionId;
      }
    }
    next();
  } catch (error) {
    next(error);
  }
};

export const requireRole = (...roles: string[]) =>
  (req: Request, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return next(new CustomError(403, 'Insufficient permissions'));
    }
    next();
  };
