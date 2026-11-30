import { Request } from 'express';
import rateLimit, { Options, Store, IncrementResponse } from 'express-rate-limit';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';

/**
 * express-rate-limit store backed by Postgres, shared by every API instance (SEC-07).
 * Each hit is one atomic upsert. A bucket whose window has passed starts again at 1.
 */
export class PostgresStore implements Store {
  windowMs = 60_000;
  prefix: string;
  localKeys = false;

  constructor(prefix: string) {
    this.prefix = prefix;
  }

  init(options: Options) {
    this.windowMs = options.windowMs;
  }

  private key(key: string) {
    return `${this.prefix}:${key}`;
  }

  async increment(key: string): Promise<IncrementResponse> {
    const now = new Date();
    const resetAt = new Date(now.getTime() + this.windowMs);
    const [row] = await prisma.$queryRaw<{ hits: number; resetAt: Date }[]>`
      INSERT INTO "RateLimitBucket" ("key", "hits", "resetAt")
      VALUES (${this.key(key)}, 1, ${resetAt})
      ON CONFLICT ("key") DO UPDATE SET
        "hits"    = CASE WHEN "RateLimitBucket"."resetAt" <= ${now} THEN 1 ELSE "RateLimitBucket"."hits" + 1 END,
        "resetAt" = CASE WHEN "RateLimitBucket"."resetAt" <= ${now} THEN EXCLUDED."resetAt" ELSE "RateLimitBucket"."resetAt" END
      RETURNING "hits", "resetAt"`;

    // Occasionally sweep long-expired buckets so the table stays small.
    if (Math.random() < 0.01) {
      prisma.rateLimitBucket
        .deleteMany({ where: { resetAt: { lt: new Date(now.getTime() - 24 * 60 * 60 * 1000) } } })
        .catch(() => undefined);
    }
    return { totalHits: Number(row.hits), resetTime: row.resetAt };
  }

  async decrement(key: string) {
    await prisma.rateLimitBucket.updateMany({
      where: { key: this.key(key), hits: { gt: 0 } },
      data: { hits: { decrement: 1 } },
    });
  }

  async resetKey(key: string) {
    await prisma.rateLimitBucket.deleteMany({ where: { key: this.key(key) } });
  }
}

const tooMany = (message: string) => (_req: Request, _res: unknown, next: (err: unknown) => void) =>
  next(new CustomError(429, message));

/** Normalised email from the request body, so per-account limits can't be dodged by casing. */
const emailKey = (req: Request) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  return email ? `email:${email}` : `ip:${req.ip}`;
};

type LimiterSpec = {
  name: string;
  windowMs: number;
  limit: number;
  key: (req: Request) => string;
  /** Count only failed requests (status >= 400), so normal use never trips the limit. */
  failuresOnly?: boolean;
  message?: string;
};

function makeLimiter(spec: LimiterSpec) {
  return rateLimit({
    windowMs: spec.windowMs,
    limit: spec.limit,
    store: new PostgresStore(spec.name),
    keyGenerator: spec.key,
    skipSuccessfulRequests: spec.failuresOnly ?? false,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: tooMany(spec.message ?? 'Too many attempts. Please wait a few minutes and try again.'),
  });
}

const MINUTE = 60_000;

/** Per-endpoint limits. Exported so tests and docs use the same numbers. */
export const AUTH_LIMITS = {
  loginPerIp: { windowMs: 15 * MINUTE, limit: 30 },
  loginPerEmail: { windowMs: 15 * MINUTE, limit: 10 },
  signupPerIp: { windowMs: 60 * MINUTE, limit: 10 },
  refreshPerSession: { windowMs: 15 * MINUTE, limit: 30 },
  passwordEmailPerIp: { windowMs: 60 * MINUTE, limit: 10 },
  passwordEmailPerEmail: { windowMs: 60 * MINUTE, limit: 3 },
  invitationTokenPerIp: { windowMs: 15 * MINUTE, limit: 120 },
  accountExportPerUser: { windowMs: 60 * MINUTE, limit: 5 },
  accountDeletePerUser: { windowMs: 15 * MINUTE, limit: 5 },
} as const;

// Failed logins are limited per IP (spraying) and per account (credential stuffing
// from many IPs). Successful logins don't count.
export const loginLimiters = [
  makeLimiter({ name: 'login-ip', ...AUTH_LIMITS.loginPerIp, key: (req) => `ip:${req.ip}`, failuresOnly: true }),
  makeLimiter({ name: 'login-email', ...AUTH_LIMITS.loginPerEmail, key: emailKey, failuresOnly: true }),
];

export const signupLimiter = makeLimiter({
  name: 'signup-ip',
  ...AUTH_LIMITS.signupPerIp,
  key: (req) => `ip:${req.ip}`,
  message: 'Too many sign-ups from this network. Please try again later.',
});

// Keyed by session rather than IP, so many users behind one school or office NAT
// don't share a budget.
export const refreshLimiter = makeLimiter({
  name: 'refresh',
  ...AUTH_LIMITS.refreshPerSession,
  key: (req) => {
    const sessionId = String(req.cookies?.refresh_token ?? '').split('.')[0];
    return sessionId ? `session:${sessionId}` : `ip:${req.ip}`;
  },
});

// For endpoints that send email (password reset, verification): per IP and per address.
export const passwordEmailLimiters = [
  makeLimiter({ name: 'pwemail-ip', ...AUTH_LIMITS.passwordEmailPerIp, key: (req) => `ip:${req.ip}` }),
  makeLimiter({ name: 'pwemail-email', ...AUTH_LIMITS.passwordEmailPerEmail, key: emailKey }),
];

// Opening and accepting invitations. Tokens are 256-bit, so guessing isn't a
// concern; this only stops floods. It's generous because a whole class or team
// may accept invitations from one school or office network.
export const invitationTokenLimiter = makeLimiter({
  name: 'invite-token-ip',
  ...AUTH_LIMITS.invitationTokenPerIp,
  key: (req) => `ip:${req.ip}`,
});

// Data export assembles everything a person has; a few per hour is plenty.
export const accountExportLimiter = makeLimiter({
  name: 'account-export',
  ...AUTH_LIMITS.accountExportPerUser,
  key: (req) => `user:${req.user?.id ?? req.ip}`,
  message: 'You can download your data a few times an hour. Please try again later.',
});

// Deleting the account needs the password; failed attempts are limited like logins.
export const accountDeleteLimiter = makeLimiter({
  name: 'account-delete',
  ...AUTH_LIMITS.accountDeletePerUser,
  key: (req) => `user:${req.user?.id ?? req.ip}`,
  failuresOnly: true,
});
