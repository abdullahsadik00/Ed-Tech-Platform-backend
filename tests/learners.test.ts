import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { api, auth, clientIp, createCourse, resetDb, signUp, validCourse } from './helpers';

// GET /api/courses/:courseId/learners: who is enrolled and which lessons they finished.

type U = Awaited<ReturnType<typeof signUp>>;
let teacher: U, otherTeacher: U, admin: U;
const as = (u: U, orgId?: number) => ({ ...auth(u.token), ...(orgId ? { 'X-Org-Id': String(orgId) } : {}), 'X-Forwarded-For': clientIp() });

async function enrolAndFinish(student: U, courseId: number, lessonIds: number[], orgId?: number) {
  expect((await api().post(`/api/courses/${courseId}/enroll`).set(as(student, orgId))).status).toBe(201);
  for (const id of lessonIds) {
    const res = await api().post(`/api/progress/${courseId}/subsections/${id}`).set(as(student, orgId));
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  }
}

beforeAll(async () => {
  await resetDb();
  [teacher, otherTeacher] = await Promise.all([signUp('INSTRUCTOR'), signUp('INSTRUCTOR')]);
  admin = await signUp();
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
});

describe('a marketplace course', () => {
  it('lists each learner with current progress and the lessons they finished', async () => {
    const { courseId, lessonIds } = await createCourse(teacher.token, { lessons: 4 });
    const [a, b, c] = await Promise.all([signUp(), signUp(), signUp()]);
    await enrolAndFinish(a, courseId, lessonIds); // all 4
    await enrolAndFinish(b, courseId, [lessonIds[0]]); // 1 of 4
    await enrolAndFinish(c, courseId, []); // none

    const res = await api().get(`/api/courses/${courseId}/learners`).set(as(teacher));
    expect(res.status).toBe(200);
    expect(res.body.data.lessons.map((l: { id: number }) => l.id)).toEqual(lessonIds);
    const rows = Object.fromEntries(res.body.data.learners.map((l: { userId: number }) => [l.userId, l]));
    expect(rows[a.id]).toMatchObject({ completedLessons: 4, totalLessons: 4, progress: 100 });
    expect(rows[b.id]).toMatchObject({ completedLessons: 1, progress: 25, completedLessonIds: [lessonIds[0]] });
    expect(rows[c.id]).toMatchObject({ completedLessons: 0, progress: 0, completedLessonIds: [] });
    expect(res.body.data.pagination).toMatchObject({ total: 3, page: 1 });
  });

  it('shows names but not emails to a marketplace instructor', async () => {
    const { courseId } = await createCourse(teacher.token, { lessons: 1 });
    const s = await signUp();
    await enrolAndFinish(s, courseId, []);
    const res = await api().get(`/api/courses/${courseId}/learners`).set(as(teacher));
    expect(res.body.data.learners[0]).toMatchObject({ name: 'Test User' });
    expect(res.body.data.learners[0]).not.toHaveProperty('email');
    expect(JSON.stringify(res.body)).not.toContain(s.email);
  });

  it('counts only lessons that still exist', async () => {
    const { courseId, lessonIds } = await createCourse(teacher.token, { lessons: 2 });
    const s = await signUp();
    await enrolAndFinish(s, courseId, lessonIds);
    expect((await api().delete(`/api/subsections/${lessonIds[1]}`).set(as(teacher))).status).toBe(200);
    const res = await api().get(`/api/courses/${courseId}/learners`).set(as(teacher));
    expect(res.body.data.learners[0]).toMatchObject({ completedLessons: 1, totalLessons: 1, progress: 100, completedLessonIds: [lessonIds[0]] });
  });

  it('is only for the people who manage the course', async () => {
    const { courseId } = await createCourse(teacher.token, { lessons: 1 });
    const student = await signUp();
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(otherTeacher))).status).toBe(403);
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(student))).status).toBe(403);
    expect((await api().get(`/api/courses/${courseId}/learners`)).status).toBe(401);
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(admin))).status).toBe(200);
  });

  it('paginates', async () => {
    const { courseId } = await createCourse(teacher.token, { lessons: 1 });
    const students = await Promise.all(Array.from({ length: 3 }, () => signUp()));
    for (const s of students) await enrolAndFinish(s, courseId, []);
    const page2 = await api().get(`/api/courses/${courseId}/learners?limit=2&page=2`).set(as(teacher));
    expect(page2.body.data.learners).toHaveLength(1);
    expect(page2.body.data.pagination).toMatchObject({ total: 3, page: 2, limit: 2, pages: 2 });
    expect((await api().get(`/api/courses/${courseId}/learners?limit=500`).set(as(teacher))).status).toBe(400);
  });
});

describe('an organisation course', () => {
  let orgA: number, orgB: number;
  let owner: U, orgTeacher: U, learner: U, outsiderOwner: U;
  let courseId: number;

  beforeAll(async () => {
    [owner, orgTeacher, learner, outsiderOwner] = await Promise.all([signUp(), signUp(), signUp(), signUp()]);
    const mk = async (slug: string, ownerEmail: string) =>
      (await api().post('/api/admin/organizations').set(auth(admin.token)).send({ name: slug, slug, ownerEmail })).body.data.id as number;
    orgA = await mk('learners-a', owner.email);
    orgB = await mk('learners-b', outsiderOwner.email);
    await prisma.membership.create({ data: { userId: orgTeacher.id, organizationId: orgA, role: 'TEACHER' } });
    await prisma.membership.create({ data: { userId: learner.id, organizationId: orgA, role: 'LEARNER' } });

    const c = await api().post('/api/courses').set(as(orgTeacher, orgA)).send(validCourse);
    courseId = c.body.data.id;
    const s = await api().post(`/api/courses/${courseId}/sections`).set(as(orgTeacher, orgA)).send({ title: 'Week 1', order: 0 });
    const l = await api().post(`/api/sections/${s.body.data.id}/subsections`).set(as(orgTeacher, orgA))
      .send({ title: 'Lesson', content: 'https://youtu.be/dQw4w9WgXcQ', duration: 5, order: 0 });
    await api().put(`/api/courses/${courseId}/publish`).set(as(orgTeacher, orgA));
    await enrolAndFinish(learner, courseId, [l.body.data.id], orgA);
  });

  it('the teacher and the org owner see learners with emails', async () => {
    for (const viewer of [orgTeacher, owner]) {
      const res = await api().get(`/api/courses/${courseId}/learners`).set(as(viewer, orgA));
      expect(res.status).toBe(200);
      expect(res.body.data.learners).toEqual([expect.objectContaining({ userId: learner.id, email: learner.email, progress: 100 })]);
    }
  });

  it('another organisation gets 404; without the org context the teacher is refused', async () => {
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(outsiderOwner, orgB))).status).toBe(404);
    // A platform student outside any organisation isn't an author at all (route guard).
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(orgTeacher))).status).toBe(403);
    // An instructor in the marketplace context doesn't find the org course.
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(otherTeacher))).status).toBe(404);
  });

  it('a learner of the organisation cannot see other learners', async () => {
    expect((await api().get(`/api/courses/${courseId}/learners`).set(as(learner, orgA))).status).toBe(403);
  });
});
