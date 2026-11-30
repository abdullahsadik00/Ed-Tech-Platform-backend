import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import prisma from '../src/config/prisma';
import { api, auth, clientIp, resetDb, sessionCookies, signUp, validCourse, CONSENT } from './helpers';

let admin: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
  await resetDb();
  admin = await signUp();
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
});

const MOTIVATION = 'I have taught web development at a bootcamp for five years.';
const apply = (token: string, body: object = { motivation: MOTIVATION }) =>
  api().post('/api/instructor-applications').set(auth(token)).send(body);

describe('signup never grants instructor (SEC-05)', () => {
  it('role INSTRUCTOR at signup creates a student with a pending application', async () => {
    const res = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Would', lastName: 'Teach', email: 'wouldteach@test.dev', password: 'correct-horse-42', role: 'INSTRUCTOR' });
    expect(res.status).toBe(201);
    expect(res.body.data.user.role).toBe('STUDENT');
    expect(res.body.data.instructorApplication).toEqual({ status: 'PENDING' });

    const token = sessionCookies(res).access;
    expect((await api().post('/api/courses').set(auth(token)).send(validCourse)).status).toBe(403);
    expect((await api().get('/api/instructor-applications/me').set(auth(token))).body.data.status).toBe('PENDING');
  });

  it('ADMIN can never be requested at signup', async () => {
    const res = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Evil', lastName: 'Admin', email: 'eviladmin@test.dev', password: 'correct-horse-42', role: 'ADMIN' });
    expect(res.status).toBe(400);
  });
});

describe('applying to teach', () => {
  it('validates the motivation', async () => {
    const student = await signUp();
    const res = await apply(student.token, { motivation: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field: 'motivation' }));
  });

  it('allows one pending application at a time', async () => {
    const student = await signUp();
    expect((await apply(student.token)).status).toBe(201);
    expect((await apply(student.token)).status).toBe(409);
  });

  it('instructors and admins do not need to apply', async () => {
    const instructor = await signUp('INSTRUCTOR');
    expect((await apply(instructor.token)).status).toBe(409);
    expect((await apply(admin.token)).status).toBe(409);
  });

  it('requires authentication', async () => {
    expect((await api().post('/api/instructor-applications').send({ motivation: MOTIVATION })).status).toBe(401);
  });

  it('returns null when the user has never applied', async () => {
    const student = await signUp();
    expect((await api().get('/api/instructor-applications/me').set(auth(student.token))).body.data).toBeNull();
  });
});

describe('admin review', () => {
  it('is admin-only', async () => {
    const student = await signUp();
    const instructor = await signUp('INSTRUCTOR');
    for (const token of [student.token, instructor.token]) {
      expect((await api().get('/api/admin/instructor-applications').set(auth(token))).status).toBe(403);
      expect((await api().post('/api/admin/instructor-applications/1/approve').set(auth(token))).status).toBe(403);
    }
    expect((await api().get('/api/admin/instructor-applications')).status).toBe(401);
  });

  it('lists pending applications with applicant details', async () => {
    const student = await signUp();
    await apply(student.token);
    const res = await api().get('/api/admin/instructor-applications?status=PENDING&limit=50').set(auth(admin.token));
    expect(res.status).toBe(200);
    const mine = res.body.data.items.find((a: { userId: number }) => a.userId === student.id);
    expect(mine).toMatchObject({ status: 'PENDING', motivation: MOTIVATION, user: { email: student.email, isEmailVerified: false } });
    expect(mine.user).not.toHaveProperty('password');
    expect(res.body.data.pagination).toMatchObject({ page: 1, limit: 50 });
  });

  it('approval promotes the student, who can then create courses immediately', async () => {
    const student = await signUp();
    const { body } = await apply(student.token);
    expect((await api().post('/api/courses').set(auth(student.token)).send(validCourse)).status).toBe(403);

    const res = await api().post(`/api/admin/instructor-applications/${body.data.id}/approve`).set(auth(admin.token)).send({ note: 'Welcome!' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'APPROVED', reviewedById: admin.id, reviewNote: 'Welcome!' });

    // Role is read from the database per request, so no new login is needed.
    expect((await api().post('/api/courses').set(auth(student.token)).send(validCourse)).status).toBe(201);
  });

  it('rejection keeps the user a student, and they may apply again', async () => {
    const student = await signUp();
    const { body } = await apply(student.token);
    const res = await api().post(`/api/admin/instructor-applications/${body.data.id}/reject`).set(auth(admin.token)).send({ note: 'Add a sample lesson' });
    expect(res.body.data.status).toBe('REJECTED');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).role).toBe('STUDENT');
    expect((await apply(student.token)).status).toBe(201);
  });

  it('an application can only be decided once, even by two admins at the same time', async () => {
    const student = await signUp();
    const { body } = await apply(student.token);
    const path = (d: string) => `/api/admin/instructor-applications/${body.data.id}/${d}`;
    const [a, b] = await Promise.all([
      api().post(path('approve')).set(auth(admin.token)),
      api().post(path('reject')).set(auth(admin.token)),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });

  it('404 for an unknown application, 400 for a bad id', async () => {
    expect((await api().post('/api/admin/instructor-applications/99999/approve').set(auth(admin.token))).status).toBe(404);
    expect((await api().post('/api/admin/instructor-applications/abc/approve').set(auth(admin.token))).status).toBe(400);
  });
});

describe('featuring is admin-only', () => {
  it('instructors cannot feature their own course, on create or update', async () => {
    const instructor = await signUp('INSTRUCTOR');
    const create = await api().post('/api/courses').set(auth(instructor.token)).send({ ...validCourse, featured: true });
    expect(create.status).toBe(403);

    const course = await api().post('/api/courses').set(auth(instructor.token)).send(validCourse);
    expect(course.body.data.featured).toBe(false);
    const update = await api().put(`/api/courses/${course.body.data.id}`).set(auth(instructor.token)).send({ featured: true });
    expect(update.status).toBe(403);
  });

  it('admins can feature a course', async () => {
    const instructor = await signUp('INSTRUCTOR');
    const course = await api().post('/api/courses').set(auth(instructor.token)).send(validCourse);
    const res = await api().put(`/api/courses/${course.body.data.id}`).set(auth(admin.token)).send({ featured: true });
    expect(res.status).toBe(200);
    expect(res.body.data.featured).toBe(true);
  });
});

describe('admin:grant script', () => {
  it('promotes an existing account and refuses unknown emails', async () => {
    const user = await signUp();
    const run = (email: string) =>
      spawnSync('npx', ['ts-node', '--transpile-only', 'scripts/grant-admin.ts', email], { env: process.env, encoding: 'utf8', timeout: 60_000 });

    const ok = run(user.email);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toMatch(/STUDENT -> ADMIN/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe('ADMIN');

    expect(run('nobody-at-all@test.dev').status).toBe(1);
  });
});
