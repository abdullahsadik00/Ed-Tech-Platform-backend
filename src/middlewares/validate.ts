import { Router, Request, Response, NextFunction } from 'express';
import { CustomError } from '../utils/CustomError';

// Postgres INT is 32-bit; anything larger cannot be a valid id.
const MAX_INT_ID = 2_147_483_647;

/** Parses a positive integer id, or returns null if the value is not one. */
export function parseId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const n = Number(value);
  return n <= MAX_INT_ID ? n : null;
}

/**
 * Rejects non-numeric, zero, negative or out-of-range id route parameters with a 400
 * before any controller runs. Without this, `Number('abc')` reaches Prisma as NaN and
 * surfaces as a 500.
 */
export function validateIdParams(router: Router, ...names: string[]) {
  for (const name of names) {
    router.param(name, (_req: Request, _res: Response, next: NextFunction, value: string) => {
      if (parseId(value) === null) {
        return next(
          new CustomError(400, 'Validation failed', [
            { field: name, message: 'Must be a positive integer id' },
          ])
        );
      }
      next();
    });
  }
}
