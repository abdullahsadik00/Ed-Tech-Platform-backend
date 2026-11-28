import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import prisma from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { isAccountUsable } from '../middlewares/auth';
import {
  ACCESS_COOKIE,
  ACCESS_TOKEN_TTL_SECONDS,
  LEGACY_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE,
  REFRESH_COOKIE_PATH,
  REFRESH_TOKEN_TTL_DAYS,
  cookieSecure,
  legacyBearerEnabled,
} from '../config/auth';
import {
  createSession,
  refreshSession,
  revokeAllSessions,
  revokeSession,
  sessionIdFromRefreshToken,
  signAccessToken,
} from '../services/session.service';

const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  isEmailVerified: true,
} as const;

const metaOf = (req: Request) => ({
  userAgent: req.headers['user-agent'] || undefined,
  ipAddress: req.ip ? String(req.ip) : undefined,
});

// ---------- cookies ----------

function setSessionCookies(res: Response, tokens: { accessToken: string; refreshToken?: string }) {
  const secure = cookieSecure();
  res.cookie(ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/api',
    maxAge: ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  if (tokens.refreshToken) {
    res.cookie(REFRESH_COOKIE, tokens.refreshToken, {
      httpOnly: true,
      secure,
      sameSite: 'strict',
      path: REFRESH_COOKIE_PATH,
      maxAge: REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
  }
}

function clearSessionCookies(res: Response) {
  const secure = cookieSecure();
  res.clearCookie(ACCESS_COOKIE, { httpOnly: true, secure, sameSite: 'lax', path: '/api' });
  res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure, sameSite: 'strict', path: REFRESH_COOKIE_PATH });
}

/**
 * Starts a session, sets the cookies, and builds the response body. During rollout
 * (LEGACY_BEARER_TOKEN=true) the body also carries a 24h token for frontends that
 * still use `Authorization: Bearer`.
 */
async function startSession(req: Request, res: Response, userId: number) {
  const session = await createSession(userId, metaOf(req));
  setSessionCookies(res, session);
  return legacyBearerEnabled()
    ? { token: signAccessToken(userId, session.sessionId, LEGACY_TOKEN_TTL_SECONDS) }
    : {};
}

// ---------- signup / login ----------

// bcrypt hash of a random string nobody knows, compared against when the email is unknown.
const DUMMY_PASSWORD_HASH = '$2a$10$kcAoDP/qDllxa4DYawGbzO/a4wWDrMOx1rtXxUZZBFEhL6ZOibJAm';

/** Failed logins for existing accounts go to LoginHistory for review (SEC-07). */
async function recordLoginFailure(req: Request, userId: number, reason: string) {
  await prisma.loginHistory.create({
    data: {
      userId,
      ipAddress: String(req.ip),
      userAgent: req.headers['user-agent'] || '',
      hasError: true,
      failureReason: reason,
    },
  });
}

const signupSchema = z.object({
  firstName: z.string().min(2),
  lastName: z.string().min(2),
  email: z.string().email(),
  password: z.string().min(6),
  // ADMIN is never self-assignable; admins are created out of band.
  role: z.enum(['STUDENT', 'INSTRUCTOR']).default('STUDENT'),
});

export const signUp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = signupSchema.parse(req.body);

    const existingUser = await prisma.user.findUnique({ where: { email: validatedData.email } });
    if (existingUser) {
      throw new CustomError(400, 'Email already registered');
    }

    const hashedPassword = await bcrypt.hash(validatedData.password, 10);
    const user = await prisma.user.create({
      data: { ...validatedData, password: hashedPassword },
      select: PUBLIC_USER_SELECT,
    });

    const extra = await startSession(req, res, user.id);
    res.status(201).json({ success: true, data: { user, ...extra } });
  } catch (error) {
    next(error);
  }
};

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
});

export const login = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = loginSchema.parse(req.body);

    const user = await prisma.user.findUnique({ where: { email: validatedData.email } });
    if (!user) {
      // Spend the same bcrypt time as a real check, so response timing doesn't
      // reveal which emails have accounts (SEC-08).
      await bcrypt.compare(validatedData.password, DUMMY_PASSWORD_HASH);
      throw new CustomError(401, 'Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(validatedData.password, user.password);
    if (!isPasswordValid) {
      await recordLoginFailure(req, user.id, 'invalid_password');
      throw new CustomError(401, 'Invalid email or password');
    }

    // Checked after the password so the response doesn't reveal which emails exist.
    if (!isAccountUsable(user)) {
      await recordLoginFailure(req, user.id, 'account_disabled');
      throw new CustomError(403, 'This account has been disabled');
    }

    await prisma.user.update({ where: { id: user.id }, data: { lastLogin: new Date() } });
    await prisma.loginHistory.create({
      data: {
        userId: user.id,
        ipAddress: String(req.ip),
        userAgent: req.headers['user-agent'] || '',
        hasError: false,
      },
    });

    const extra = await startSession(req, res, user.id);
    const { id, email, firstName, lastName, role, isEmailVerified } = user;
    res.status(200).json({
      success: true,
      data: { user: { id, email, firstName, lastName, role, isEmailVerified }, ...extra },
    });
  } catch (error) {
    next(error);
  }
};

// ---------- session endpoints ----------

/** GET /api/auth/me: the signed-in user. The SPA calls this on load, since JS can't read the cookies. */
export const me = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.user!.id }, select: PUBLIC_USER_SELECT });
    if (!user) throw new CustomError(401, 'Invalid or expired session');
    res.json({ success: true, data: { user } });
  } catch (error) {
    next(error);
  }
};

/** POST /api/auth/refresh: rotates the refresh cookie and issues a new access cookie. */
export const refresh = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await refreshSession(req.cookies?.[REFRESH_COOKIE], metaOf(req));
    if (!result.ok) {
      clearSessionCookies(res);
      throw new CustomError(401, 'Invalid or expired session');
    }
    setSessionCookies(res, result);
    const user = await prisma.user.findUnique({ where: { id: result.userId }, select: PUBLIC_USER_SELECT });
    res.json({ success: true, data: { user } });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/auth/logout: ends this device's session. It works without a valid
 * access token, using the refresh cookie, so an expired session can still be
 * logged out.
 */
export const logout = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const sessionId = req.sessionId ?? sessionIdFromRefreshToken(req.cookies?.[REFRESH_COOKIE]);
    if (sessionId) await revokeSession(sessionId, 'logout');
    clearSessionCookies(res);
    res.json({ success: true, data: { loggedOut: true } });
  } catch (error) {
    next(error);
  }
};

/** POST /api/auth/logout-all: ends every session of the signed-in user, on all devices. */
export const logoutAll = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const revoked = await revokeAllSessions(req.user!.id, 'logout_all');
    clearSessionCookies(res);
    res.json({ success: true, data: { revokedSessions: revoked } });
  } catch (error) {
    next(error);
  }
};
