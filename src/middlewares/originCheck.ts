import { Request, Response, NextFunction } from 'express';
import { CustomError } from '../utils/CustomError';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie sessions, layered on SameSite cookies. A state-changing
 * request must come from an allowed origin:
 * - a browser `Origin` header that isn't on the allowlist is rejected;
 * - with no `Origin`, `Sec-Fetch-Site: cross-site` is rejected.
 * Non-browser clients (no Origin, no Sec-Fetch-Site) are allowed; they don't carry
 * a victim's cookies.
 */
export const originCheck = (allowedOrigins: string[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (SAFE_METHODS.has(req.method)) return next();

    const origin = req.get('origin');
    if (origin) {
      return allowedOrigins.includes(origin) ? next() : next(new CustomError(403, 'Origin not allowed'));
    }
    if (req.get('sec-fetch-site') === 'cross-site') {
      return next(new CustomError(403, 'Cross-site request rejected'));
    }
    next();
  };
