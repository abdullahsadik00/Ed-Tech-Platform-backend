import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import { z } from 'zod';

/** Work factor for new hashes. Existing cost-10 hashes are upgraded on next login. */
export const BCRYPT_COST = 12;
export const MIN_PASSWORD_LENGTH = 10;
/** bcrypt ignores everything after 72 bytes, so longer passwords would be silently truncated. */
const MAX_PASSWORD_BYTES = 72;

/** Policy for new passwords (signup, reset, change). Logins accept any stored password. */
export const newPasswordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `Must be at least ${MIN_PASSWORD_LENGTH} characters`)
  .refine((p) => Buffer.byteLength(p, 'utf8') <= MAX_PASSWORD_BYTES, `Must be at most ${MAX_PASSWORD_BYTES} bytes`);

export const hashPassword = (password: string) => bcrypt.hash(password, BCRYPT_COST);

export const needsRehash = (hash: string) => {
  try {
    return bcrypt.getRounds(hash) < BCRYPT_COST;
  } catch {
    return false;
  }
};

export type BreachChecker = (password: string) => Promise<boolean>;

/**
 * Have I Been Pwned "range" API (k-anonymity): only the first 5 hex characters of
 * the SHA-1 leave the server. Fails open: if the service is slow or down, the
 * password is accepted, so an outage there never blocks signups.
 */
export const hibpChecker: BreachChecker = async (password) => {
  const sha1 = crypto.createHash('sha1').update(password).digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true' },
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return false;
    const body = await res.text();
    return body.split('\n').some((line) => {
      const [hashSuffix, count] = line.trim().split(':');
      return hashSuffix === suffix && Number(count) > 0;
    });
  } catch {
    return false;
  }
};

let checkerOverride: BreachChecker | undefined;

/** Test hook: replace the breach checker (undefined restores the default). */
export function setBreachCheckerForTests(checker: BreachChecker | undefined) {
  checkerOverride = checker;
}

function activeChecker(): BreachChecker | null {
  if (checkerOverride) return checkerOverride;
  // Off in tests (no network) and when explicitly disabled.
  if (process.env.NODE_ENV === 'test' || process.env.PASSWORD_BREACH_CHECK === 'false') return null;
  return hibpChecker;
}

/** Field error to return when a new password appears in known breaches, or null if acceptable. */
export async function breachedPasswordError(password: string, field = 'password') {
  const checker = activeChecker();
  if (!checker || !(await checker(password))) return null;
  return {
    field,
    message: 'This password has appeared in a data breach. Please choose a different one.',
  };
}
