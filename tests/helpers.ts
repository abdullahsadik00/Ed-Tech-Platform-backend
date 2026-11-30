import request from 'supertest';
import app from '../src/app';
import prisma from '../src/config/prisma';

export const api = () => request(app);

// Empty every application table between test files (keeps migration history).
export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public' AND tablename <> '_prisma_migrations'`;
  if (tables.length === 0) return;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

let counter = 0;

let ipCounter = 0;
/** A distinct client IP (via X-Forwarded-For; the app trusts one proxy hop). */
export const clientIp = () => {
  ipCounter += 1;
  return `10.${(ipCounter >> 16) & 255}.${(ipCounter >> 8) & 255}.${ipCounter & 255}`;
};

/** Agreement to the terms, as every signup must send (SEC-17). */
export const CONSENT = { acceptTerms: true, termsVersion: '2026-11-30' } as const;

export async function signUp(role: 'STUDENT' | 'INSTRUCTOR' = 'STUDENT') {
  counter += 1;
  const email = `${role.toLowerCase()}${counter}@test.dev`;
  // Each helper user signs up from its own client address, as distinct real users
  // would, so the per-IP signup limit applies without throttling the whole suite.
  const res = await api()
    .post('/api/auth/signup')
    .set('X-Forwarded-For', clientIp())
    .send({ firstName: 'Test', lastName: 'User', email, password: 'correct-horse-42', role, ...CONSENT });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  const { access, refresh } = sessionCookies(res);
  const id = res.body.data.user.id as number;
  // Signup always creates a student (SEC-05). Instructors normally come from an
  // approved application; tests set the role directly to get the same end state.
  if (role === 'INSTRUCTOR') await prisma.user.update({ where: { id }, data: { role: 'INSTRUCTOR' } });
  return { email, token: access, refreshToken: refresh, id };
}

type CookieResponse = { headers: Record<string, string | string[] | undefined> };

/** Raw Set-Cookie headers of a response. */
export function setCookies(res: CookieResponse): string[] {
  const header = res.headers['set-cookie'];
  return Array.isArray(header) ? header : header ? [header] : [];
}

/** Values of the access and refresh cookies set by a response ('' when absent or cleared). */
export function sessionCookies(res: CookieResponse) {
  const value = (name: string) => {
    const cookie = setCookies(res).find((c) => c.startsWith(`${name}=`));
    return cookie ? decodeURIComponent(cookie.split(';')[0].slice(name.length + 1)) : '';
  };
  return { access: value('access_token'), refresh: value('refresh_token') };
}

/** Authenticates a request the way the browser does: with the httpOnly access cookie. */
export const auth = (accessToken: string) => ({ Cookie: `access_token=${accessToken}` });

/** Sends the refresh cookie, as the browser does on /api/auth/* requests. */
export const refreshCookie = (refreshToken: string) => ({ Cookie: `refresh_token=${refreshToken}` });

export const validCourse = {
  title: 'Intro to Testing',
  description: 'Learn how to write integration tests for an API.',
  thumbnail: 'https://example.com/thumb.jpg',
  price: 0,
  level: 'BEGINNER',
  duration: 30,
};

// Creates a free course with one section and `lessons` lessons, published unless told otherwise.
export async function createCourse(instructorToken: string, opts: { lessons?: number; publish?: boolean; price?: number } = {}) {
  const { lessons = 2, publish = true, price = 0 } = opts;
  const course = await api().post('/api/courses').set(auth(instructorToken)).send({ ...validCourse, price });
  if (course.status !== 201) throw new Error(`create course failed: ${course.status} ${JSON.stringify(course.body)}`);
  const courseId = course.body.data.id as number;

  const section = await api()
    .post(`/api/courses/${courseId}/sections`)
    .set(auth(instructorToken))
    .send({ title: 'Section 1', order: 1 });
  const sectionId = section.body.data.id as number;

  const lessonIds: number[] = [];
  for (let i = 1; i <= lessons; i++) {
    const lesson = await api()
      .post(`/api/sections/${sectionId}/subsections`)
      .set(auth(instructorToken))
      .send({ title: `Lesson ${i}`, content: 'https://youtu.be/dQw4w9WgXcQ', duration: 5, order: i });
    lessonIds.push(lesson.body.data.id);
  }

  if (publish) {
    await api().put(`/api/courses/${courseId}/publish`).set(auth(instructorToken));
  }
  return { courseId, sectionId, lessonIds };
}
