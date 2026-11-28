import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { api, auth, createCourse, resetDb, signUp, validCourse } from './helpers';

let instructor: Awaited<ReturnType<typeof signUp>>;
let otherInstructor: Awaited<ReturnType<typeof signUp>>;
let student: Awaited<ReturnType<typeof signUp>>;

beforeAll(async () => {
  await resetDb();
  instructor = await signUp('INSTRUCTOR');
  otherInstructor = await signUp('INSTRUCTOR');
  student = await signUp('STUDENT');
});

async function newSection(courseId: number) {
  const res = await api().post(`/api/courses/${courseId}/sections`).set(auth(instructor.token)).send({ title: 'S', order: 1 });
  return res.body.data.id as number;
}

describe('SEC-01: media URLs must be https', () => {
  it.each([
    ['javascript:alert(document.domain)//youtube.com'],
    ['JaVaScRiPt:alert(1)'],
    ['data:text/html,<script>alert(1)</script>'],
    ['http://example.com/video.mp4'],
    ['not a url'],
    ['//youtube.com/watch?v=abc'],
  ])('rejects lesson content %s', async (content) => {
    const { courseId } = await createCourse(instructor.token, { lessons: 0, publish: false });
    const sectionId = await newSection(courseId);
    const res = await api()
      .post(`/api/sections/${sectionId}/subsections`)
      .set(auth(instructor.token))
      .send({ title: 'L', content, duration: 1, order: 1 });
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ field: 'content' }));
  });

  it('rejects an unsafe URL on lesson update too', async () => {
    const { lessonIds } = await createCourse(instructor.token, { lessons: 1, publish: false });
    const res = await api()
      .put(`/api/subsections/${lessonIds[0]}`)
      .set(auth(instructor.token))
      .send({ content: 'javascript:alert(1)' });
    expect(res.status).toBe(400);
  });

  it('accepts https lesson URLs', async () => {
    const { courseId } = await createCourse(instructor.token, { lessons: 0, publish: false });
    const sectionId = await newSection(courseId);
    const res = await api()
      .post(`/api/sections/${sectionId}/subsections`)
      .set(auth(instructor.token))
      .send({ title: 'L', content: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', duration: 1, order: 1 });
    expect(res.status).toBe(201);
  });

  it('rejects non-https course thumbnails and preview videos', async () => {
    const thumb = await api().post('/api/courses').set(auth(instructor.token)).send({ ...validCourse, thumbnail: 'javascript:alert(1)' });
    expect(thumb.status).toBe(400);
    const preview = await api().post('/api/courses').set(auth(instructor.token)).send({ ...validCourse, previewVideo: 'http://x.dev/v.mp4' });
    expect(preview.status).toBe(400);
  });
});

describe('SEC-02: lesson content only for entitled users', () => {
  let courseId: number;
  let paidLessonId: number;
  let freeLessonId: number;

  beforeAll(async () => {
    const course = await api().post('/api/courses').set(auth(instructor.token)).send({ ...validCourse, price: 0 });
    courseId = course.body.data.id;
    const sectionId = await newSection(courseId);
    const add = (title: string, isFree: boolean) =>
      api().post(`/api/sections/${sectionId}/subsections`).set(auth(instructor.token))
        .send({ title, content: `https://cdn.example.com/${title}.mp4`, duration: 1, order: 1, isFree });
    paidLessonId = (await add('premium', false)).body.data.id;
    freeLessonId = (await add('preview', true)).body.data.id;
    await api().put(`/api/courses/${courseId}/publish`).set(auth(instructor.token));
  });

  const lessonsOf = (body: { data: { sections: { subSections: { id: number; content: string | null; locked: boolean }[] }[] } }) =>
    Object.fromEntries(body.data.sections.flatMap((s) => s.subSections).map((l) => [l.id, l]));

  it('hides non-free lesson content from anonymous users but keeps the outline', async () => {
    const res = await api().get(`/api/courses/${courseId}`);
    expect(res.status).toBe(200);
    const lessons = lessonsOf(res.body);
    expect(lessons[paidLessonId]).toMatchObject({ title: 'premium', content: null, locked: true });
    expect(lessons[freeLessonId]).toMatchObject({ content: 'https://cdn.example.com/preview.mp4', locked: false });
  });

  it('hides it from signed-in users who are not enrolled, including other instructors', async () => {
    for (const token of [student.token, otherInstructor.token]) {
      const lessons = lessonsOf((await api().get(`/api/courses/${courseId}`).set(auth(token))).body);
      expect(lessons[paidLessonId].content).toBeNull();
    }
  });

  it('shows it to enrolled students', async () => {
    const learner = await signUp('STUDENT');
    await api().post(`/api/courses/${courseId}/enroll`).set(auth(learner.token));
    const lessons = lessonsOf((await api().get(`/api/courses/${courseId}`).set(auth(learner.token))).body);
    expect(lessons[paidLessonId]).toMatchObject({ content: 'https://cdn.example.com/premium.mp4', locked: false });
  });

  it('hides it again once the enrollment is no longer active', async () => {
    const learner = await signUp('STUDENT');
    await api().post(`/api/courses/${courseId}/enroll`).set(auth(learner.token));
    await prisma.enrollment.updateMany({ where: { userId: learner.id, courseId }, data: { status: 'REFUNDED' } });
    const lessons = lessonsOf((await api().get(`/api/courses/${courseId}`).set(auth(learner.token))).body);
    expect(lessons[paidLessonId].content).toBeNull();
  });

  it('shows it to the owning instructor', async () => {
    const lessons = lessonsOf((await api().get(`/api/courses/${courseId}`).set(auth(instructor.token))).body);
    expect(lessons[paidLessonId].content).toBe('https://cdn.example.com/premium.mp4');
  });

  it('treats every lesson in a free section as free', async () => {
    const c = await api().post('/api/courses').set(auth(instructor.token)).send(validCourse);
    const sec = await api().post(`/api/courses/${c.body.data.id}/sections`).set(auth(instructor.token)).send({ title: 'Free', order: 1, isFree: true });
    await api().post(`/api/sections/${sec.body.data.id}/subsections`).set(auth(instructor.token))
      .send({ title: 'L', content: 'https://cdn.example.com/l.mp4', duration: 1, order: 1 });
    await api().put(`/api/courses/${c.body.data.id}/publish`).set(auth(instructor.token));
    const res = await api().get(`/api/courses/${c.body.data.id}`);
    expect(res.body.data.sections[0].subSections[0].content).toBe('https://cdn.example.com/l.mp4');
  });
});

describe('SEC-04: disabled and banned accounts', () => {
  it.each([
    ['banned', { isBanned: true }],
    ['deactivated', { isActive: false }],
  ])('a %s user cannot log in and their existing token stops working', async (_label, flags) => {
    const user = await signUp('STUDENT');
    expect((await api().get('/api/enrollments/me').set(auth(user.token))).status).toBe(200);

    await prisma.user.update({ where: { id: user.id }, data: flags });

    const login = await api().post('/api/auth/login').send({ email: user.email, password: 'correct-horse-42' });
    expect(login.status).toBe(403);
    expect(login.body.data).toBeUndefined();
    expect((await api().get('/api/enrollments/me').set(auth(user.token))).status).toBe(401);
  });

  it('a banned user with a wrong password gets the normal 401 (no account probing)', async () => {
    const user = await signUp('STUDENT');
    await prisma.user.update({ where: { id: user.id }, data: { isBanned: true } });
    const login = await api().post('/api/auth/login').send({ email: user.email, password: 'wrong-password' });
    expect(login.status).toBe(401);
  });

  it('a banned instructor no longer sees their own drafts', async () => {
    const owner = await signUp('INSTRUCTOR');
    const { courseId } = await createCourse(owner.token, { publish: false });
    await prisma.user.update({ where: { id: owner.id }, data: { isBanned: true } });
    expect((await api().get(`/api/courses/${courseId}`).set(auth(owner.token))).status).toBe(404);
  });
});

describe('BUG-01: curriculum order', () => {
  it('returns sections and lessons by order, then creation order', async () => {
    const c = await api().post('/api/courses').set(auth(instructor.token)).send(validCourse);
    const id = c.body.data.id;
    const mk = (title: string, order: number) =>
      api().post(`/api/courses/${id}/sections`).set(auth(instructor.token)).send({ title, order });
    const b = await mk('B', 2);
    await mk('A1', 1);
    await mk('A2', 1);
    for (const [title, order] of [['b3', 3], ['b1', 1], ['b2', 2]] as const) {
      await api().post(`/api/sections/${b.body.data.id}/subsections`).set(auth(instructor.token))
        .send({ title, content: 'https://youtu.be/dQw4w9WgXcQ', duration: 1, order });
    }
    // Reverse the physical row order so an unsorted query would come back wrong.
    await prisma.section.update({ where: { id: b.body.data.id }, data: { description: 'touched' } });

    const res = await api().get(`/api/courses/${id}`).set(auth(instructor.token));
    expect(res.body.data.sections.map((s: { title: string }) => s.title)).toEqual(['A1', 'A2', 'B']);
    expect(res.body.data.sections[2].subSections.map((l: { title: string }) => l.title)).toEqual(['b1', 'b2', 'b3']);
  });
});
