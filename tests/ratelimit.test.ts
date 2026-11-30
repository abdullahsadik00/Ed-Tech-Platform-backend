import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { AUTH_LIMITS } from '../src/middlewares/rateLimit';
import { api, clientIp, refreshCookie, resetDb, signUp, CONSENT } from './helpers';

beforeAll(resetDb);

const login = (email: string, password: string, ip = clientIp()) =>
  api().post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password });

describe('login throttling (SEC-07)', () => {
  it('locks an account after repeated failures, even across many IPs (credential stuffing)', async () => {
    const { email } = await signUp();
    for (let i = 0; i < AUTH_LIMITS.loginPerEmail.limit; i++) {
      expect((await login(email, 'wrong-password')).status).toBe(401);
    }
    // Next attempt from yet another IP, even with the right password, is throttled.
    const blocked = await login(email, 'correct-horse-42');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ hasError: true, message: expect.stringMatching(/Too many attempts/) });
    expect(blocked.headers['ratelimit']).toBeDefined();
  });

  it('treats email casing as the same account', async () => {
    const { email } = await signUp();
    for (let i = 0; i < AUTH_LIMITS.loginPerEmail.limit; i++) {
      await login(i % 2 ? email.toUpperCase() : email, 'wrong-password');
    }
    expect((await login(email, 'correct-horse-42')).status).toBe(429);
  });

  it('throttles one IP spraying many accounts', async () => {
    const ip = '203.0.113.7';
    for (let i = 0; i < AUTH_LIMITS.loginPerIp.limit; i++) {
      await login(`nobody${i}@test.dev`, 'wrong-password', ip);
    }
    expect((await login('another@test.dev', 'wrong-password', ip)).status).toBe(429);
    // A different client is unaffected.
    expect((await login('another@test.dev', 'wrong-password')).status).toBe(401);
  });

  it('does not count successful logins', async () => {
    const { email } = await signUp();
    for (let i = 0; i < AUTH_LIMITS.loginPerEmail.limit + 2; i++) {
      expect((await login(email, 'correct-horse-42')).status).toBe(200);
    }
  });

  it('keeps counters in the shared database, not in process memory', async () => {
    const { email } = await signUp();
    await login(email, 'wrong-password');
    const bucket = await prisma.rateLimitBucket.findUnique({ where: { key: `login-email:email:${email}` } });
    expect(bucket?.hits).toBe(1);
  });
});

describe('signup and refresh throttling', () => {
  it('limits sign-ups per IP', async () => {
    const ip = '198.51.100.9';
    for (let i = 0; i < AUTH_LIMITS.signupPerIp.limit; i++) {
      const res = await api().post('/api/auth/signup').set('X-Forwarded-For', ip)
        .send({ ...CONSENT, firstName: 'Rate', lastName: 'Limit', email: `rl${i}@test.dev`, password: 'correct-horse-42' });
      expect(res.status).toBe(201);
    }
    const blocked = await api().post('/api/auth/signup').set('X-Forwarded-For', ip)
      .send({ ...CONSENT, firstName: 'Rate', lastName: 'Limit', email: 'rl-extra@test.dev', password: 'correct-horse-42' });
    expect(blocked.status).toBe(429);
  });

  it('limits refreshes per session', async () => {
    const { refreshToken } = await signUp();
    for (let i = 0; i < AUTH_LIMITS.refreshPerSession.limit; i++) {
      await api().post('/api/auth/refresh').set(refreshCookie(refreshToken));
    }
    expect((await api().post('/api/auth/refresh').set(refreshCookie(refreshToken))).status).toBe(429);
  });
});

describe('failed-login audit trail', () => {
  it('records wrong passwords and disabled-account attempts with a reason', async () => {
    const { email, id } = await signUp();
    await login(email, 'wrong-password');
    await prisma.user.update({ where: { id }, data: { isBanned: true } });
    await login(email, 'correct-horse-42');

    const rows = await prisma.loginHistory.findMany({ where: { userId: id, hasError: true }, orderBy: { id: 'asc' } });
    expect(rows.map((r) => r.failureReason)).toEqual(['invalid_password', 'account_disabled']);
    expect(rows[0].ipAddress).toMatch(/^10\./);
  });
});
