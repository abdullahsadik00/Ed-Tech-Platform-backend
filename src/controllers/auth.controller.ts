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
  breachedPasswordError,
  hashPassword,
  needsRehash,
  newPasswordSchema,
} from '../services/password.service';
import {
  emailConfigured,
  findUserByResetToken,
  sendEmailVerification,
  sendPasswordReset,
  verifyEmailToken,
} from '../services/account.service';
import {
  createSession,
  refreshSession,
  revokeAllSessions,
  revokeSession,
  sessionIdFromRefreshToken,
  signAccessToken,
} from '../services/session.service';
import { audit } from '../services/audit.service';
import { maybeSweepExpiredData } from '../services/retention.service';

export const PUBLIC_USER_SELECT = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  role: true,
  isEmailVerified: true,
  bio: true,
  avatar: true,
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

export function clearSessionCookies(res: Response) {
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
  password: newPasswordSchema,
  // Accounts are always created as STUDENT (SEC-05). `role: 'INSTRUCTOR'` is still
  // accepted, so older clients keep working, but it opens an application for an
  // admin to review instead of granting the role. ADMIN is never self-assignable.
  role: z.enum(['STUDENT', 'INSTRUCTOR']).default('STUDENT'),
  // Agreement to the terms and privacy policy (including parent/guardian consent for
  // under-18s), and which version of them was shown (SEC-17).
  acceptTerms: z.literal(true, { message: 'Please agree to the terms and privacy policy' }),
  termsVersion: z.string().trim().min(1).max(32),
});

export const signUp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const validatedData = signupSchema.parse(req.body);

    const existingUser = await prisma.user.findUnique({ where: { email: validatedData.email } });
    if (existingUser) {
      throw new CustomError(400, 'Email already registered');
    }

    const breached = await breachedPasswordError(validatedData.password);
    if (breached) throw new CustomError(400, 'Validation failed', [breached]);

    const { role: requestedRole, acceptTerms: _accepted, termsVersion, ...profile } = validatedData;
    const hashedPassword = await hashPassword(validatedData.password);
    const user = await prisma.user.create({
      data: {
        ...profile,
        password: hashedPassword,
        termsAcceptedAt: new Date(),
        termsVersion,
        role: 'STUDENT',
        ...(requestedRole === 'INSTRUCTOR' && {
          instructorApplications: { create: { motivation: 'Requested at sign-up.' } },
        }),
      },
      select: PUBLIC_USER_SELECT,
    });

    // Best effort: signing up never fails because email is down or not configured.
    await sendEmailVerification(user);

    const extra = await startSession(req, res, user.id);
    res.status(201).json({
      success: true,
      data: {
        user,
        ...extra,
        ...(requestedRole === 'INSTRUCTOR' && { instructorApplication: { status: 'PENDING' } }),
      },
    });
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

    // Upgrade hashes made with the old cost factor while we have the plain password.
    const upgradedHash = needsRehash(user.password) ? await hashPassword(validatedData.password) : undefined;
    await prisma.user.update({
      where: { id: user.id },
      data: { lastLogin: new Date(), ...(upgradedHash && { password: upgradedHash }) },
    });
    await prisma.loginHistory.create({
      data: {
        userId: user.id,
        ipAddress: String(req.ip),
        userAgent: req.headers['user-agent'] || '',
        hasError: false,
      },
    });

    maybeSweepExpiredData();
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
    await audit(req, { action: 'auth.logout_all', entityType: 'User', entityId: req.user!.id, organizationId: null, metadata: { revokedSessions: revoked } });
    res.json({ success: true, data: { revokedSessions: revoked } });
  } catch (error) {
    next(error);
  }
};

// ---------- password & email lifecycle (SEC-18) ----------

const emailSchema = z.object({ email: z.string().email() });

/**
 * POST /api/auth/forgot-password: always the same response, whether or not the
 * email has an account, so this can't be used to discover accounts.
 */
export const forgotPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email } = emailSchema.parse(req.body);
    if (!emailConfigured()) throw new CustomError(503, 'Password reset by email is not available right now');

    const user = await prisma.user.findUnique({ where: { email } });
    if (user && isAccountUsable(user)) await sendPasswordReset(user);

    res.json({
      success: true,
      data: { message: 'If an account exists for that email, a reset link is on its way.' },
    });
  } catch (error) {
    next(error);
  }
};

const resetSchema = z.object({ token: z.string().min(20).max(200), password: newPasswordSchema });

/**
 * POST /api/auth/reset-password: sets a new password from a reset link. It also
 * signs out every device and marks the email verified, since the link proved
 * the user controls it.
 */
export const resetPassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, password } = resetSchema.parse(req.body);
    const user = await findUserByResetToken(token);
    if (!user || !isAccountUsable(user)) throw new CustomError(400, 'This reset link is invalid or has expired');

    const breached = await breachedPasswordError(password);
    if (breached) throw new CustomError(400, 'Validation failed', [breached]);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: user.id },
        data: {
          password: await hashPassword(password),
          resetPasswordToken: null,
          resetPasswordExpires: null,
          isEmailVerified: true,
        },
      }),
      prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'password_reset' },
      }),
    ]);
    // No signed-in actor here: the reset link proved ownership of the account.
    await audit(null, { action: 'auth.password_reset', entityType: 'User', entityId: user.id, organizationId: null }, user.id);
    res.json({ success: true, data: { message: 'Your password has been reset. Please log in.' } });
  } catch (error) {
    next(error);
  }
};

const changeSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: newPasswordSchema });

/** POST /api/auth/password: change password while signed in. Other devices are signed out. */
export const changePassword = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { currentPassword, newPassword } = changeSchema.parse(req.body);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });

    if (!(await bcrypt.compare(currentPassword, user.password))) {
      throw new CustomError(400, 'Validation failed', [{ field: 'currentPassword', message: 'Current password is incorrect' }]);
    }
    const breached = await breachedPasswordError(newPassword, 'newPassword');
    if (breached) throw new CustomError(400, 'Validation failed', [breached]);

    await prisma.$transaction([
      prisma.user.update({ where: { id: user.id }, data: { password: await hashPassword(newPassword) } }),
      prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: req.sessionId ?? '' } },
        data: { revokedAt: new Date(), revokedReason: 'password_changed' },
      }),
    ]);
    await audit(req, { action: 'auth.password_changed', entityType: 'User', entityId: user.id, organizationId: null });
    res.json({ success: true, data: { message: 'Password updated. Other devices have been signed out.' } });
  } catch (error) {
    next(error);
  }
};

/** POST /api/auth/verify-email: confirms an email address from the link in the verification email. */
export const verifyEmail = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = z.object({ token: z.string().min(20).max(200) }).parse(req.body);
    if (!(await verifyEmailToken(token))) throw new CustomError(400, 'This verification link is invalid or has expired');
    res.json({ success: true, data: { verified: true } });
  } catch (error) {
    next(error);
  }
};

/** POST /api/auth/resend-verification: emails a new verification link to the signed-in user. */
export const resendVerification = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
    if (user.isEmailVerified) {
      res.json({ success: true, data: { alreadyVerified: true } });
      return;
    }
    if (!emailConfigured()) throw new CustomError(503, 'Email verification is not available right now');
    await sendEmailVerification(user);
    res.json({ success: true, data: { sent: true } });
  } catch (error) {
    next(error);
  }
};
