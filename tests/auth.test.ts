import { beforeAll, describe, expect, it } from 'vitest';
import { api, auth, resetDb, sessionCookies, signUp, CONSENT } from './helpers';

beforeAll(resetDb);

describe('POST /api/auth/signup', () => {
  it('creates a student by default and starts a cookie session', async () => {
    const res = await api()
      .post('/api/auth/signup')
      .send({ ...CONSENT, firstName: 'Ada', lastName: 'Lovelace', email: 'ada@test.dev', password: 'correct-horse-42' });

    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({ email: 'ada@test.dev', role: 'STUDENT' });
    expect(res.body.data.user).not.toHaveProperty('password');
    expect(sessionCookies(res).access).toEqual(expect.any(String));
    expect(sessionCookies(res).access).not.toBe('');
  });

  it('refuses to let anyone sign up as ADMIN', async () => {
    const res = await api()
      .post('/api/auth/signup')
      .send({ ...CONSENT, firstName: 'Eve', lastName: 'Mallory', email: 'eve@test.dev', password: 'correct-horse-42', role: 'ADMIN' });

    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field: 'role' }));
  });

  it('returns field-level validation errors as 400', async () => {
    const res = await api()
      .post('/api/auth/signup')
      .send({ ...CONSENT, firstName: 'A', lastName: 'B', email: 'not-an-email', password: '123' });

    expect(res.status).toBe(400);
    const fields = res.body.errors.map((e: { field: string }) => e.field);
    expect(fields).toEqual(expect.arrayContaining(['firstName', 'email', 'password']));
  });

  it('rejects a duplicate email', async () => {
    const res = await api()
      .post('/api/auth/signup')
      .send({ ...CONSENT, firstName: 'Ada', lastName: 'Again', email: 'ada@test.dev', password: 'correct-horse-42' });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already registered/i);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with the right password', async () => {
    const res = await api().post('/api/auth/login').send({ email: 'ada@test.dev', password: 'correct-horse-42' });
    expect(res.status).toBe(200);
    expect(sessionCookies(res).access).not.toBe('');
  });

  it('gives the same 401 for a wrong password and an unknown email', async () => {
    const wrong = await api().post('/api/auth/login').send({ email: 'ada@test.dev', password: 'nope-nope' });
    const unknown = await api().post('/api/auth/login').send({ email: 'ghost@test.dev', password: 'correct-horse-42' });

    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });
});

describe('authentication middleware', () => {
  it('rejects protected routes without a token', async () => {
    const res = await api().get('/api/enrollments/me');
    expect(res.status).toBe(401);
  });

  it('rejects a forged token', async () => {
    const res = await api().get('/api/enrollments/me').set(auth('not.a.real.token'));
    expect(res.status).toBe(401);
  });

  it('accepts a valid token', async () => {
    const { token } = await signUp();
    const res = await api().get('/api/enrollments/me').set(auth(token));
    expect(res.status).toBe(200);
  });
});
