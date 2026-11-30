import prisma from '../config/prisma';
import { RETENTION } from '../config/legal';
import { logger } from '../lib/logger';

const DAY = 24 * 60 * 60 * 1000;

/**
 * Deletes records past their retention period (SEC-17; numbers in config/legal.ts,
 * stated in the privacy policy). Safe to run any time; each delete uses an index.
 */
export async function sweepExpiredData(now = new Date()) {
  const before = (days: number) => new Date(now.getTime() - days * DAY);
  const [loginHistory, auditLog, sessions, rateLimitBuckets] = await prisma.$transaction([
    prisma.loginHistory.deleteMany({ where: { loginAt: { lt: before(RETENTION.loginHistoryDays) } } }),
    // AuditLog rows can't be changed (a trigger blocks UPDATE), but old ones can be deleted.
    prisma.auditLog.deleteMany({ where: { createdAt: { lt: before(RETENTION.auditLogDays) } } }),
    prisma.session.deleteMany({
      where: {
        OR: [
          { expiresAt: { lt: before(RETENTION.endedSessionDays) } },
          { revokedAt: { lt: before(RETENTION.endedSessionDays) } },
        ],
      },
    }),
    prisma.rateLimitBucket.deleteMany({ where: { resetAt: { lt: before(1) } } }),
  ]);
  return { loginHistory: loginHistory.count, auditLog: auditLog.count, sessions: sessions.count, rateLimitBuckets: rateLimitBuckets.count };
}

const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;
let lastSweep = 0;

/**
 * Runs the sweep at most every six hours per API instance, in the background.
 * Called after sign-ins so retention holds without a separate scheduler; a cron job
 * can also run `npm run retention:sweep`.
 */
export function maybeSweepExpiredData() {
  const now = Date.now();
  if (now - lastSweep < SWEEP_INTERVAL_MS) return;
  lastSweep = now;
  sweepExpiredData()
    .then((counts) => logger.info({ counts }, 'retention sweep'))
    .catch((err) => logger.error({ err }, 'retention sweep failed'));
}

/** Tests only: lets the next call to maybeSweepExpiredData run. */
export const resetSweepClockForTests = () => {
  lastSweep = 0;
};
