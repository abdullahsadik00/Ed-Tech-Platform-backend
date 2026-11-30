import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { api, auth, createCourse, resetDb, signUp, validCourse } from './helpers';

// Reordering a course's sections and a section's lessons (follow-up to BUG-11).

type U = Awaited<ReturnType<typeof signUp>>;
let instructor: U, otherInstructor: U, admin: U, teacherA: U, teacherB: U;
let orgA: number, orgB: number;

const asOrg = (u: U, orgId: number) => ({ ...auth(u.token), 'X-Org-Id': String(orgId) });

async function courseWithSections(token: string, n: number, headers: Record<string, string> = auth(token)) {
  const c = await api().post('/api/courses').set(headers).send(validCourse);
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = await api().post(`/api/courses/${c.body.data.id}/sections`).set(headers).send({ title: `S${i}`, order: i });
    ids.push(s.body.data.id);
  }
  return { courseId: c.body.data.id as number, sectionIds: ids };
}

beforeAll(async () => {
  await resetDb();
  [instructor, otherInstructor] = await Promise.all([signUp('INSTRUCTOR'), signUp('INSTRUCTOR')]);
  [admin, teacherA, teacherB] = await Promise.all([signUp(), signUp(), signUp()]);
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
  const mk = async (slug: string, ownerEmail: string) =>
    (await api().post('/api/admin/organizations').set(auth(admin.token)).send({ name: slug, slug, ownerEmail })).body.data.id as number;
  orgA = await mk('reorder-a', teacherA.email);
  orgB = await mk('reorder-b', teacherB.email);
});

describe('PUT /api/courses/:courseId/sections/order', () => {
  it('sets every section position in the given order', async () => {
    const { courseId, sectionIds: [a, b, c] } = await courseWithSections(instructor.token, 3);
    const res = await api().put(`/api/courses/${courseId}/sections/order`).set(auth(instructor.token)).send({ ids: [c, a, b] });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([{ id: c, order: 0 }, { id: a, order: 1 }, { id: b, order: 2 }]);

    // The course page and player see the new order.
    const course = await api().get(`/api/courses/${courseId}`).set(auth(instructor.token));
    expect(course.body.data.sections.map((s: { id: number }) => s.id)).toEqual([c, a, b]);
  });

  it('rejects lists that miss, repeat or add sections, and changes nothing', async () => {
    const { courseId, sectionIds: [a, b] } = await courseWithSections(instructor.token, 2);
    const { sectionIds: [foreign] } = await courseWithSections(instructor.token, 1);
    for (const ids of [[a], [a, a], [a, b, foreign], [b, foreign], []]) {
      const res = await api().put(`/api/courses/${courseId}/sections/order`).set(auth(instructor.token)).send({ ids });
      expect(res.status, JSON.stringify(ids)).toBe(400);
    }
    const rows = await prisma.section.findMany({ where: { courseId }, orderBy: { id: 'asc' } });
    expect(rows.map((s) => s.order)).toEqual([0, 1]);
  });

  it('only the course owner may reorder', async () => {
    const { courseId, sectionIds } = await courseWithSections(instructor.token, 2);
    const res = await api().put(`/api/courses/${courseId}/sections/order`).set(auth(otherInstructor.token)).send({ ids: [...sectionIds].reverse() });
    expect(res.status).toBe(403);
    expect((await api().put(`/api/courses/${courseId}/sections/order`).send({ ids: sectionIds })).status).toBe(401);
  });

  it('cannot reach another organisation’s course', async () => {
    const { courseId, sectionIds } = await courseWithSections(teacherA.token, 2, asOrg(teacherA, orgA));
    const res = await api().put(`/api/courses/${courseId}/sections/order`).set(asOrg(teacherB, orgB)).send({ ids: [...sectionIds].reverse() });
    expect(res.status).toBe(404);
    // And the org's own owner can.
    expect((await api().put(`/api/courses/${courseId}/sections/order`).set(asOrg(teacherA, orgA)).send({ ids: [...sectionIds].reverse() })).status).toBe(200);
  });
});

describe('PUT /api/sections/:sectionId/subsections/order', () => {
  it('sets every lesson position in the given order', async () => {
    const { sectionId, lessonIds: [l1, l2, l3] } = await createCourse(instructor.token, { lessons: 3, publish: false });
    const res = await api().put(`/api/sections/${sectionId}/subsections/order`).set(auth(instructor.token)).send({ ids: [l3, l1, l2] });
    expect(res.status).toBe(200);
    expect(res.body.data.map((l: { id: number }) => l.id)).toEqual([l3, l1, l2]);
  });

  it('rejects a lesson from another section', async () => {
    const one = await createCourse(instructor.token, { lessons: 2, publish: false });
    const two = await createCourse(instructor.token, { lessons: 1, publish: false });
    const res = await api().put(`/api/sections/${one.sectionId}/subsections/order`).set(auth(instructor.token))
      .send({ ids: [one.lessonIds[0], two.lessonIds[0]] });
    expect(res.status).toBe(400);
  });

  it('only the course owner may reorder, and other organisations get 404', async () => {
    const mine = await createCourse(instructor.token, { lessons: 2, publish: false });
    expect((await api().put(`/api/sections/${mine.sectionId}/subsections/order`).set(auth(otherInstructor.token))
      .send({ ids: [...mine.lessonIds].reverse() })).status).toBe(403);

    const { sectionIds: [orgSection] } = await courseWithSections(teacherA.token, 1, asOrg(teacherA, orgA));
    expect((await api().put(`/api/sections/${orgSection}/subsections/order`).set(asOrg(teacherB, orgB)).send({ ids: [1] })).status).toBe(404);
  });
});
