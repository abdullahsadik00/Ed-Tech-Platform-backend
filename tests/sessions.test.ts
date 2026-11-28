import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { spawnSync } from 'child_process';
import prisma from '../src/config/prisma';
import { api, auth, refreshCookie, resetDb, sessionCookies, setCookies, signUp } from './helpers';

beforeAll(resetDb);
afterEach(() => {
  delete process.env.LEGACY_BEARER_TOKEN;
});

const login = (email: string, headers: Record<string, string> = {}) =>
  api().post('/api/auth/login').set(headers).send({ email, password: 'correct-horse-42' });

describe('session cookies (SEC-03)', () => {
  it('login sets httpOnly cookies and no token in the body', async () => {
    const { email } = await signUp();
    const res = await login(email);
    expect(res.status).toBe(200);
    expect(res.body.data.token).toBeUndefined();

    const [access] = setCookies(res).filter((c) => c.startsWith('access_token='));
    const [refresh] = setCookies(res).filter((c) => c.startsWith('refresh_token='));
    expect(access).toMatch(/HttpOnly/);
    expect(access).toMatch(/SameSite=Lax/);
    expect(access).toMatch(/Path=\/api(;|$)/);
    expect(access).toMatch(/Max-Age=900/);
    expect(refresh).toMatch(/HttpOnly/);
    expect(refresh).toMatch(/SameSite=Strict/);
    expect(refresh).toMatch(/Path=\/api\/auth/);
  });

  it('stores only a hash of the refresh secret', async () => {
    const { refreshToken, id } = await signUp();
    const [, secret] = refreshToken.split('.');
    const session = await prisma.session.findFirstOrThrow({ where: { userId: id } });
    expect(session.refreshTokenHash).not.toContain(secret);
    expect(session.refreshTokenHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('GET /api/auth/me returns the signed-in user', async () => {
    const { token, email } = await signUp();
    const res = await api().get('/api/auth/me').set(auth(token));
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ email, role: 'STUDENT', isEmailVerified: false });
    expect((await api().get('/api/auth/me')).status).toBe(401);
  });
});

describe('token transport (SEC-06)', () => {
  it('ignores Bearer tokens unless LEGACY_BEARER_TOKEN=true', async () => {
    const { token } = await signUp();
    expect((await api().get('/api/enrollments/me').set({ Authorization: `Bearer ${token}` })).status).toBe(401);
    process.env.LEGACY_BEARER_TOKEN = 'true';
    expect((await api().get('/api/enrollments/me').set({ Authorization: `Bearer ${token}` })).status).toBe(200);
  });

  it('never accepts a raw Authorization header or a token in the body', async () => {
    process.env.LEGACY_BEARER_TOKEN = 'true';
    const { token } = await signUp();
    expect((await api().get('/api/enrollments/me').set({ Authorization: token })).status).toBe(401);
    expect((await api().post('/api/courses/1/enroll').send({ token })).status).toBe(401);
  });

  it('in legacy mode, login also returns a 24h token for old frontends', async () => {
    process.env.LEGACY_BEARER_TOKEN = 'true';
    const { email } = await signUp();
    const res = await login(email);
    const decoded = jwt.decode(res.body.data.token) as { exp: number; iat: number };
    expect(decoded.exp - decoded.iat).toBe(24 * 60 * 60);
    expect((await api().get('/api/enrollments/me').set({ Authorization: `Bearer ${res.body.data.token}` })).status).toBe(200);
  });

  it('rejects tokens signed with another algorithm or without a session (SEC-19)', async () => {
    const { id } = await signUp();
    const unsigned = jwt.sign({ userId: id, sid: 'x', typ: 'access' }, '', { algorithm: 'none' });
    const legacyShape = jwt.sign({ userId: id }, process.env.JWT_SECRET as string);
    const unknownSession = jwt.sign({ userId: id, sid: 'nope', typ: 'access' }, process.env.JWT_SECRET as string);
    for (const t of [unsigned, legacyShape, unknownSession]) {
      expect((await api().get('/api/enrollments/me').set(auth(t))).status).toBe(401);
    }
  });
});

describe('refresh rotation', () => {
  it('issues a new access token and rotates the refresh token', async () => {
    const { refreshToken } = await signUp();
    const res = await api().post('/api/auth/refresh').set(refreshCookie(refreshToken));
    expect(res.status).toBe(200);
    const next = sessionCookies(res);
    expect(next.access).not.toBe('');
    expect(next.refresh).not.toBe('');
    expect(next.refresh).not.toBe(refreshToken);
    expect((await api().get('/api/auth/me').set(auth(next.access))).status).toBe(200);
  });

  it('tolerates a concurrent refresh with the just-rotated token (grace window)', async () => {
    const { refreshToken } = await signUp();
    await api().post('/api/auth/refresh').set(refreshCookie(refreshToken));
    const again = await api().post('/api/auth/refresh').set(refreshCookie(refreshToken));
    expect(again.status).toBe(200);
    expect(sessionCookies(again).access).not.toBe('');
    expect(sessionCookies(again).refresh).toBe(''); // keeps the cookie set by the first response
  });

  it('revokes the session when an old refresh token is replayed after the grace window', async () => {
    const { refreshToken, id } = await signUp();
    const first = await api().post('/api/auth/refresh').set(refreshCookie(refreshToken));
    const current = sessionCookies(first);
    await prisma.session.updateMany({ where: { userId: id }, data: { rotatedAt: new Date(Date.now() - 60_000) } });

    const replay = await api().post('/api/auth/refresh').set(refreshCookie(refreshToken));
    expect(replay.status).toBe(401);
    // The legitimate device is signed out too: the stolen token's session is gone.
    expect((await api().post('/api/auth/refresh').set(refreshCookie(current.refresh))).status).toBe(401);
    expect((await api().get('/api/auth/me').set(auth(current.access))).status).toBe(401);
    const session = await prisma.session.findFirstOrThrow({ where: { userId: id } });
    expect(session.revokedReason).toBe('refresh_token_reuse');
  });

  it.each([['no cookie', ''], ['garbage', 'abc'], ['wrong secret', 'SESSION.wrong']])(
    'rejects %s with 401 and clears cookies',
    async (_label, value) => {
      const { refreshToken } = await signUp();
      const cookie = value.replace('SESSION', refreshToken.split('.')[0]);
      const res = await api().post('/api/auth/refresh').set(cookie ? refreshCookie(cookie) : {});
      expect(res.status).toBe(401);
      expect(setCookies(res).some((c) => c.startsWith('access_token=;'))).toBe(true);
    }
  );

  it('refuses to refresh for a banned user', async () => {
    const { refreshToken, id } = await signUp();
    await prisma.user.update({ where: { id }, data: { isBanned: true } });
    expect((await api().post('/api/auth/refresh').set(refreshCookie(refreshToken))).status).toBe(401);
  });
});

describe('logout', () => {
  it('revokes the session immediately: the access token stops working', async () => {
    const { token } = await signUp();
    const res = await api().post('/api/auth/logout').set(auth(token));
    expect(res.status).toBe(200);
    expect(setCookies(res).some((c) => c.startsWith('access_token=;'))).toBe(true);
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(401);
  });

  it('works with only the refresh cookie (e.g. after the access token expired)', async () => {
    const { token, refreshToken } = await signUp();
    expect((await api().post('/api/auth/logout').set(refreshCookie(refreshToken))).status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(401);
    expect((await api().post('/api/auth/refresh').set(refreshCookie(refreshToken))).status).toBe(401);
  });

  it('logout-all ends every device', async () => {
    const { email, token } = await signUp();
    const other = sessionCookies(await login(email));
    const res = await api().post('/api/auth/logout-all').set(auth(token));
    expect(res.body.data.revokedSessions).toBe(2);
    expect((await api().get('/api/auth/me').set(auth(other.access))).status).toBe(401);
  });
});

describe('CSRF origin check', () => {
  it('rejects state-changing requests from a foreign Origin', async () => {
    const { token } = await signUp();
    const res = await api().post('/api/auth/logout-all').set(auth(token)).set('Origin', 'https://evil.example');
    expect(res.status).toBe(403);
    expect((await api().get('/api/auth/me').set(auth(token))).status).toBe(200);
  });

  it('rejects cross-site requests without an Origin header', async () => {
    const { token } = await signUp();
    expect((await api().post('/api/auth/logout').set(auth(token)).set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
  });

  it('allows the configured frontend origin and safe methods from anywhere', async () => {
    const { email } = await signUp();
    expect((await login(email, { Origin: 'http://localhost:5173' })).status).toBe(200);
    expect((await api().get('/api/courses').set('Origin', 'https://evil.example')).status).toBe(200);
  });
});

describe('startup checks (SEC-19)', () => {
  it('refuses to start with a JWT_SECRET shorter than 32 characters', () => {
    const run = spawnSync('npx', ['ts-node', '--transpile-only', 'src/index.ts'], {
      env: { ...process.env, JWT_SECRET: 'too-short', VERCEL: '1' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/JWT_SECRET must be at least 32 characters/);
  });
});
