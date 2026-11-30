import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import prisma from '../config/prisma';
import {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_DAYS,
  ROTATION_GRACE_MS,
  jwtSecret,
} from '../config/auth';

/** The fields a request needs to know about the signed-in user. */
export type SessionUser = { id: number; role: string };

type AccessPayload = { userId: number; sid: string; typ: 'access' };

export type SessionMeta = { userAgent?: string; ipAddress?: string };

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const newSecret = () => crypto.randomBytes(32).toString('base64url');

/** Constant-time comparison of two hex digests. */
function sameHash(a: string, b: string | null): boolean {
  if (!b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export const isAccountUsable = (user: { isActive: boolean; isBanned: boolean }) =>
  user.isActive && !user.isBanned;

export function signAccessToken(userId: number, sessionId: string, ttlSeconds = ACCESS_TOKEN_TTL_SECONDS) {
  const payload: AccessPayload = { userId, sid: sessionId, typ: 'access' };
  return jwt.sign(payload, jwtSecret(), { algorithm: 'HS256', expiresIn: ttlSeconds });
}

function verifyAccessToken(token: string): AccessPayload | null {
  try {
    // Pin the algorithm so a token can't choose how it is verified (SEC-19).
    const payload = jwt.verify(token, jwtSecret(), { algorithms: ['HS256'] }) as Partial<AccessPayload>;
    if (payload.typ !== 'access' || typeof payload.userId !== 'number' || typeof payload.sid !== 'string') {
      return null;
    }
    return payload as AccessPayload;
  } catch {
    return null;
  }
}

/** Starts a session for a user who just proved who they are. */
export async function createSession(userId: number, meta: SessionMeta) {
  const secret = newSecret();
  const session = await prisma.session.create({
    data: {
      userId,
      refreshTokenHash: sha256(secret),
      userAgent: meta.userAgent?.slice(0, 500),
      ipAddress: meta.ipAddress,
      expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000),
    },
  });
  return {
    sessionId: session.id,
    refreshToken: `${session.id}.${secret}`,
    accessToken: signAccessToken(userId, session.id),
  };
}

/**
 * Resolves an access token to its user, or null if the token is invalid or expired,
 * the session was revoked or has expired, or the account is disabled. Every request
 * checks the session row, so logout and bans take effect immediately.
 */
export async function resolveAccessToken(token: string): Promise<{ user: SessionUser; sessionId: string } | null> {
  const payload = verifyAccessToken(token);
  if (!payload) return null;

  const session = await prisma.session.findUnique({
    where: { id: payload.sid },
    select: {
      revokedAt: true,
      expiresAt: true,
      userId: true,
      user: { select: { id: true, role: true, isActive: true, isBanned: true } },
    },
  });
  if (
    !session ||
    session.userId !== payload.userId ||
    session.revokedAt ||
    session.expiresAt <= new Date() ||
    !isAccountUsable(session.user)
  ) {
    return null;
  }
  return { user: { id: session.user.id, role: session.user.role }, sessionId: payload.sid };
}

export type RefreshResult =
  | { ok: true; userId: number; sessionId: string; accessToken: string; refreshToken?: string }
  | { ok: false; reason: 'invalid' | 'reused' };

/**
 * Exchanges a refresh token for a new access token and rotates the refresh token.
 * - Presenting the current token rotates it (single use).
 * - Presenting the previous token within ROTATION_GRACE_MS is a benign race
 *   (e.g. two tabs refreshing at once). It gets an access token, but the refresh
 *   cookie is not rotated again.
 * - Presenting the previous token after the grace window means it was replayed,
 *   so the session is revoked.
 */
export async function refreshSession(refreshToken: string | undefined, meta: SessionMeta): Promise<RefreshResult> {
  const [sessionId, secret] = (refreshToken ?? '').split('.');
  if (!sessionId || !secret) return { ok: false, reason: 'invalid' };

  const session = await prisma.session.findUnique({
    where: { id: sessionId },
    include: { user: { select: { isActive: true, isBanned: true } } },
  });
  if (!session || session.revokedAt || session.expiresAt <= new Date()) return { ok: false, reason: 'invalid' };
  if (!isAccountUsable(session.user)) {
    await revokeSession(session.id, 'account_disabled');
    return { ok: false, reason: 'invalid' };
  }

  const presented = sha256(secret);

  if (sameHash(presented, session.refreshTokenHash)) {
    const next = newSecret();
    // Conditional update: if a concurrent request already rotated this token, count is 0.
    const { count } = await prisma.session.updateMany({
      where: { id: session.id, refreshTokenHash: session.refreshTokenHash, revokedAt: null },
      data: {
        refreshTokenHash: sha256(next),
        previousTokenHash: session.refreshTokenHash,
        rotatedAt: new Date(),
        lastUsedAt: new Date(),
        userAgent: meta.userAgent?.slice(0, 500) ?? session.userAgent,
        ipAddress: meta.ipAddress ?? session.ipAddress,
      },
    });
    if (count === 1) {
      return {
        ok: true,
        userId: session.userId,
        sessionId: session.id,
        accessToken: signAccessToken(session.userId, session.id),
        refreshToken: `${session.id}.${next}`,
      };
    }
    // Lost the race to a concurrent refresh: same as presenting the previous token just now.
    return { ok: true, userId: session.userId, sessionId: session.id, accessToken: signAccessToken(session.userId, session.id) };
  }

  if (sameHash(presented, session.previousTokenHash)) {
    const withinGrace = session.rotatedAt && Date.now() - session.rotatedAt.getTime() <= ROTATION_GRACE_MS;
    if (withinGrace) {
      return { ok: true, userId: session.userId, sessionId: session.id, accessToken: signAccessToken(session.userId, session.id) };
    }
    await revokeSession(session.id, 'refresh_token_reuse');
    return { ok: false, reason: 'reused' };
  }

  return { ok: false, reason: 'invalid' };
}

/** Parses the session id out of a refresh token without trusting the secret. */
export const sessionIdFromRefreshToken = (refreshToken: string | undefined) =>
  (refreshToken ?? '').split('.')[0] || null;

export async function revokeSession(sessionId: string, reason: string) {
  await prisma.session.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
}

/** Revokes every active session of a user, optionally keeping one (e.g. the current device). */
export async function revokeAllSessions(userId: number, reason: string, exceptSessionId?: string) {
  const { count } = await prisma.session.updateMany({
    where: { userId, revokedAt: null, ...(exceptSessionId && { id: { not: exceptSessionId } }) },
    data: { revokedAt: new Date(), revokedReason: reason },
  });
  return count;
}
