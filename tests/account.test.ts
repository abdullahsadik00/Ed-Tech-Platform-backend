import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import prisma from '../src/config/prisma';
import { setMailerForTests, testMailer } from '../src/lib/mailer';
import { setBreachCheckerForTests } from '../src/services/password.service';
import { api, auth, clientIp, resetDb, sessionCookies, signUp, CONSENT } from './helpers';

beforeAll(resetDb);
beforeEach(() => {
  testMailer.sent.length = 0;
});
afterEach(() => {
  setMailerForTests(undefined);
  setBreachCheckerForTests(undefined);
});

/** Pulls the token out of the most recent email to `to`, as a user would by clicking the link. */
function tokenFromEmail(to: string, path: string) {
  const mail = [...testMailer.sent].reverse().find((m) => m.to === to);
  const match = mail?.text.match(new RegExp(`${path}\\?token=([A-Za-z0-9_%-]+)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/** A POST from its own client address, so per-IP email limits don't throttle the suite. */
const post = (path: string) => api().post(path).set('X-Forwarded-For', clientIp());

const login = (email: string, password: string) =>
  post('/api/auth/login').set('X-Forwarded-For', clientIp()).send({ email, password });

describe('password policy', () => {
  it('requires at least 10 characters for new passwords', async () => {
    const res = await post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Short', lastName: 'Pass', email: 'short@test.dev', password: 'nine-char' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field: 'password' }));
  });

  it('rejects passwords longer than bcrypt can hash (72 bytes)', async () => {
    const res = await post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Long', lastName: 'Pass', email: 'long@test.dev', password: 'é'.repeat(40) });
    expect(res.status).toBe(400);
  });

  it('rejects passwords found in breach data', async () => {
    setBreachCheckerForTests(async (p) => p === 'password1234');
    const res = await post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Breach', lastName: 'Ed', email: 'breach@test.dev', password: 'password1234' });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].message).toMatch(/data breach/);
  });

  it('still lets existing users log in with older, shorter passwords', async () => {
    const legacy = await prisma.user.create({
      data: { firstName: 'Old', lastName: 'User', email: 'old@test.dev', password: await bcrypt.hash('abc123', 10) },
    });
    expect((await login(legacy.email, 'abc123')).status).toBe(200);
  });

  it('upgrades cost-10 hashes to cost 12 on the next login', async () => {
    const user = await prisma.user.create({
      data: { firstName: 'Up', lastName: 'Grade', email: 'upgrade@test.dev', password: await bcrypt.hash('legacy-password', 10) },
    });
    await login(user.email, 'legacy-password');
    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(bcrypt.getRounds(after.password)).toBe(12);
    expect((await login(user.email, 'legacy-password')).status).toBe(200);
  });
});

describe('forgot / reset password', () => {
  it('emails a single-use link, resets the password and signs out every device', async () => {
    const { email, token: oldSession } = await signUp();
    const res = await post('/api/auth/forgot-password').send({ email });
    expect(res.status).toBe(200);

    const token = tokenFromEmail(email, '/reset-password');
    expect(token).toBeTruthy();
    // Only a hash is stored.
    const stored = await prisma.user.findUniqueOrThrow({ where: { email } });
    expect(stored.resetPasswordToken).not.toBe(token);

    const reset = await post('/api/auth/reset-password').send({ token, password: 'brand-new-password-1' });
    expect(reset.status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(oldSession))).status).toBe(401);
    expect((await login(email, 'correct-horse-42')).status).toBe(401);
    expect((await login(email, 'brand-new-password-1')).status).toBe(200);

    // Single use.
    expect((await post('/api/auth/reset-password').send({ token, password: 'another-password-2' })).status).toBe(400);
  });

  it('gives the same response for unknown emails and sends nothing', async () => {
    const res = await post('/api/auth/forgot-password').send({ email: 'nobody-here@test.dev' });
    expect(res.status).toBe(200);
    expect(testMailer.sent).toHaveLength(0);
  });

  it('rejects expired links', async () => {
    const { email } = await signUp();
    await post('/api/auth/forgot-password').send({ email });
    const token = tokenFromEmail(email, '/reset-password');
    await prisma.user.update({ where: { email }, data: { resetPasswordExpires: new Date(Date.now() - 1000) } });
    expect((await post('/api/auth/reset-password').send({ token, password: 'brand-new-password-1' })).status).toBe(400);
  });

  it('a newer link invalidates an older one', async () => {
    const { email } = await signUp();
    await post('/api/auth/forgot-password').send({ email });
    const first = tokenFromEmail(email, '/reset-password');
    await post('/api/auth/forgot-password').send({ email });
    expect((await post('/api/auth/reset-password').send({ token: first, password: 'brand-new-password-1' })).status).toBe(400);
  });

  it('limits reset emails per address', async () => {
    const { email } = await signUp();
    for (let i = 0; i < 3; i++) await post('/api/auth/forgot-password').set('X-Forwarded-For', clientIp()).send({ email });
    expect((await post('/api/auth/forgot-password').set('X-Forwarded-For', clientIp()).send({ email })).status).toBe(429);
  });

  it('reports 503 instead of pretending to send when no email provider is configured', async () => {
    setMailerForTests(null);
    const { email } = await signUp();
    expect((await post('/api/auth/forgot-password').send({ email })).status).toBe(503);
  });
});

describe('change password', () => {
  it('requires the current password and keeps only this device signed in', async () => {
    const { email, token } = await signUp();
    const other = sessionCookies(await login(email, 'correct-horse-42'));

    const wrong = await post('/api/auth/password').set(auth(token))
      .send({ currentPassword: 'not-it', newPassword: 'changed-password-1' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.errors).toContainEqual(expect.objectContaining({ field: 'currentPassword' }));

    const ok = await post('/api/auth/password').set(auth(token))
      .send({ currentPassword: 'correct-horse-42', newPassword: 'changed-password-1' });
    expect(ok.status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(other.access))).status).toBe(401);
    expect((await login(email, 'changed-password-1')).status).toBe(200);
  });

  it('requires authentication', async () => {
    expect((await post('/api/auth/password').send({ currentPassword: 'x', newPassword: 'changed-password-1' })).status).toBe(401);
  });
});

describe('email verification', () => {
  it('signup sends a verification link that marks the email verified once', async () => {
    const { email, token: session } = await signUp();
    const token = tokenFromEmail(email, '/verify-email');
    expect(token).toBeTruthy();

    expect((await post('/api/auth/verify-email').send({ token })).status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(session))).body.data.user.isEmailVerified).toBe(true);
    expect((await post('/api/auth/verify-email').send({ token })).status).toBe(400);
  });

  it('can resend a link, and reports when already verified', async () => {
    const { email, token: session } = await signUp();
    testMailer.sent.length = 0;
    expect((await post('/api/auth/resend-verification').set(auth(session))).body.data).toEqual({ sent: true });
    const token = tokenFromEmail(email, '/verify-email');
    await post('/api/auth/verify-email').send({ token });
    expect((await post('/api/auth/resend-verification').set(auth(session))).body.data).toEqual({ alreadyVerified: true });
  });

  it('signup still succeeds when email is unavailable', async () => {
    setMailerForTests(null);
    const res = await post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'No', lastName: 'Mail', email: 'nomail@test.dev', password: 'correct-horse-42' });
    expect(res.status).toBe(201);
  });
});
