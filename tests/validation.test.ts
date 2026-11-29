import { beforeAll, describe, expect, it } from 'vitest';
import { api, auth, createCourse, resetDb, signUp } from './helpers';

let instructor: Awaited<ReturnType<typeof signUp>>;
let student: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
  await resetDb();
  instructor = await signUp('INSTRUCTOR');
  student = await signUp('STUDENT');
});

describe('route id validation', () => {
  it.each([
    ['/api/courses/abc'],
    ['/api/courses/0'],
    ['/api/courses/-1'],
    ['/api/courses/1.5'],
    ['/api/courses/99999999999'],
  ])('GET %s is a 400, not a 500', async (path) => {
    const res = await api().get(path);
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field: 'id' }));
  });

  it('validates every id parameter on nested routes', async () => {
    const res = await api().post('/api/progress/abc/subsections/1').set(auth(student.token));
    expect(res.status).toBe(400);

    const res2 = await api().post('/api/progress/1/subsections/xyz').set(auth(student.token));
    expect(res2.status).toBe(400);

    const res3 = await api().put('/api/sections/nope').set(auth(instructor.token)).send({ title: 'x' });
    expect(res3.status).toBe(400);
  });

  it('still serves the /mine route that sits next to /:id', async () => {
    const res = await api().get('/api/courses/mine').set(auth(instructor.token));
    expect(res.status).toBe(200);
  });

  it('returns 404 for a well-formed id that does not exist', async () => {
    expect((await api().get('/api/courses/424242')).status).toBe(404);
  });
});

describe('catalog query validation', () => {
  it.each([
    ['page=abc', 'page'],
    ['page=0', 'page'],
    ['limit=0', 'limit'],
    ['level=FOO', 'level'],
    ['tags=a,b', 'tags'],
    ['featured=yes', 'featured'],
  ])('?%s is a 400 naming the field', async (qs, field) => {
    const res = await api().get(`/api/courses?${qs}`);
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field }));
  });

  it('caps the page size at 50', async () => {
    const res = await api().get('/api/courses?limit=100000');
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field: 'limit' }));
  });

  it('accepts valid filters', async () => {
    const res = await api().get('/api/courses?page=1&limit=50&level=BEGINNER&featured=false&tags=1,2&search=intro');
    expect(res.status).toBe(200);
    expect(res.body.data.pagination).toMatchObject({ page: 1, limit: 50 });
  });
});

describe('request body errors', () => {
  it('malformed JSON is a 400', async () => {
    const res = await api().post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Malformed JSON body');
  });

  it('an oversized body is a 413', async () => {
    const res = await api()
      .post('/api/auth/login')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ email: 'a'.repeat(200 * 1024) }));
    expect(res.status).toBe(413);
  });
});

describe('concurrent enrollment', () => {
  it('returns 409 (not 500) when two enroll requests race', async () => {
    const { courseId } = await createCourse(instructor.token);
    const racer = await signUp('STUDENT');
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        api().post(`/api/courses/${courseId}/enroll`).set(auth(racer.token))
      )
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(4);
  });
});

describe('global rate limit', () => {
  it('answers 429 in the standard JSON error envelope', async () => {
    const ip = '192.0.2.77';
    let last = await api().get('/api/health').set('X-Forwarded-For', ip);
    for (let i = 0; i < 200 && last.status !== 429; i++) {
      last = await api().get('/api/health').set('X-Forwarded-For', ip);
    }
    expect(last.status).toBe(429);
    expect(last.body).toMatchObject({ hasError: true, message: expect.stringMatching(/Too many requests/) });
  });
});
