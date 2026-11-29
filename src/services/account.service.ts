import { logger } from '../lib/logger';
import crypto from 'crypto';
import prisma from '../config/prisma';
import { appUrl, getMailer } from '../lib/mailer';

export const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

/** True when outbound email is available (always in dev and test; in production only with a provider). */
export const emailConfigured = () => getMailer() !== null;

async function deliver(to: string, subject: string, text: string) {
  const mailer = getMailer();
  if (!mailer) return false;
  try {
    await mailer.send({ to, subject, text });
    return true;
  } catch (error) {
    // Never log the message body: it contains a single-use token.
    logger.error({ err: (error as Error).message }, 'email delivery failed');
    return false;
  }
}

/**
 * Issues a single-use password-reset link valid for 30 minutes and emails it.
 * Only the hash is stored, and issuing a new link invalidates the previous one.
 */
export async function sendPasswordReset(user: { id: number; email: string; firstName: string }) {
  const token = newToken();
  await prisma.user.update({
    where: { id: user.id },
    data: { resetPasswordToken: sha256(token), resetPasswordExpires: new Date(Date.now() + RESET_TOKEN_TTL_MS) },
  });
  const link = `${appUrl()}/reset-password?token=${encodeURIComponent(token)}`;
  return deliver(
    user.email,
    'Reset your EdTech password',
    `Hi ${user.firstName},\n\nUse this link to choose a new password. It expires in 30 minutes and works once:\n\n${link}\n\nIf you didn't ask for this, you can ignore this email; your password hasn't changed.`
  );
}

/** Finds the user a reset token belongs to, if it's valid and unexpired. */
export async function findUserByResetToken(token: string) {
  return prisma.user.findFirst({
    where: { resetPasswordToken: sha256(token), resetPasswordExpires: { gt: new Date() } },
  });
}

/** Issues an email-verification link valid for 24 hours and emails it. */
export async function sendEmailVerification(user: { id: number; email: string; firstName: string }) {
  const token = newToken();
  await prisma.user.update({
    where: { id: user.id },
    data: { emailVerificationToken: sha256(token), emailVerificationExpires: new Date(Date.now() + VERIFY_TOKEN_TTL_MS) },
  });
  const link = `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`;
  return deliver(
    user.email,
    'Confirm your EdTech email address',
    `Hi ${user.firstName},\n\nPlease confirm your email address. The link expires in 24 hours:\n\n${link}`
  );
}

/** Marks the email verified if the token is valid. Returns whether it was. */
export async function verifyEmailToken(token: string) {
  const { count } = await prisma.user.updateMany({
    where: { emailVerificationToken: sha256(token), emailVerificationExpires: { gt: new Date() } },
    data: { isEmailVerified: true, emailVerificationToken: null, emailVerificationExpires: null },
  });
  return count === 1;
}
