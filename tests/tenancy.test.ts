import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { api, auth, createCourse, resetDb, signUp, validCourse } from './helpers';

// Cross-tenant isolation matrix (CLAUDE.md §3, §8).
// Two organisations (A, B) plus the public marketplace. Every check tries to
// cross a boundary and expects the answer for "doesn't exist".

type U = Awaited<ReturnType<typeof signUp>>;
let admin: U, ownerA: U, ownerB: U, teacherA: U, learnerA: U, learnerB: U, outsider: U, both: U, marketInstructor: U;
let orgA: number, orgB: number;
let courseA: number, lessonA: number, sectionA: number, courseB: number, courseM: number;

const org = (id: number) => ({ 'X-Org-Id': String(id) });
const as = (u: U, orgId?: number) => ({ ...auth(u.token), ...(orgId ? org(orgId) : {}) });

async function member(user: U, organizationId: number, role: 'ORG_OWNER' | 'ORG_ADMIN' | 'TEACHER' | 'LEARNER') {
  await prisma.membership.create({ data: { userId: user.id, organizationId, role } });
}

/** Creates and publishes a course with one lesson inside an organisation. */
async function orgCourse(author: U, organizationId: number) {
  const c = await api().post('/api/courses').set(as(author, organizationId)).send(validCourse);
  expect(c.status).toBe(201);
  const s = await api().post(`/api/courses/${c.body.data.id}/sections`).set(as(author, organizationId)).send({ title: 'S', order: 1 });
  const l = await api().post(`/api/sections/${s.body.data.id}/subsections`).set(as(author, organizationId))
    .send({ title: 'L', content: 'https://cdn.example.com/private.mp4', duration: 1, order: 1 });
  await api().put(`/api/courses/${c.body.data.id}/publish`).set(as(author, organizationId));
  return { courseId: c.body.data.id as number, sectionId: s.body.data.id as number, lessonId: l.body.data.id as number };
}

beforeAll(async () => {
  await resetDb();
  [admin, ownerA, ownerB, teacherA, learnerA, learnerB, outsider, both] = await Promise.all(
    Array.from({ length: 8 }, () => signUp())
  );
  marketInstructor = await signUp('INSTRUCTOR');
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });

  const a = await api().post('/api/admin/organizations').set(auth(admin.token))
    .send({ name: 'Alpha School', slug: 'alpha', type: 'SCHOOL', ownerEmail: ownerA.email });
  const b = await api().post('/api/admin/organizations').set(auth(admin.token))
    .send({ name: 'Beta Corp', slug: 'beta', type: 'COMPANY', ownerEmail: ownerB.email });
  orgA = a.body.data.id;
  orgB = b.body.data.id;
  await member(teacherA, orgA, 'TEACHER');
  await member(learnerA, orgA, 'LEARNER');
  await member(learnerB, orgB, 'LEARNER');
  await member(both, orgA, 'LEARNER');
  await member(both, orgB, 'LEARNER');

  ({ courseId: courseA, lessonId: lessonA, sectionId: sectionA } = await orgCourse(teacherA, orgA));
  ({ courseId: courseB } = await orgCourse(ownerB, orgB));
  ({ courseId: courseM } = await createCourse(marketInstructor.token));
});

describe('tenant context is verified on the server', () => {
  it('rejects a malformed X-Org-Id', async () => {
    expect((await api().get('/api/courses').set({ 'X-Org-Id': 'abc' })).status).toBe(400);
  });

  it('requires a session for any org request (401, so clients refresh)', async () => {
    expect((await api().get('/api/courses').set(org(orgA))).status).toBe(401);
  });

  it('answers 404 for an org the user is not in, the same as for one that does not exist', async () => {
    const notMember = await api().get('/api/courses').set(as(outsider, orgA));
    const missing = await api().get('/api/courses').set(as(outsider, 999999));
    expect(notMember.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(notMember.body.message).toBe(missing.body.message);
  });

  it('gives platform admins no implicit access to organisation data', async () => {
    expect((await api().get('/api/courses').set(as(admin, orgA))).status).toBe(404);
    expect((await api().get(`/api/courses/${courseA}`).set(as(admin))).status).toBe(404);
  });
});

describe('catalog and course detail', () => {
  const ids = (res: { body: { data: { courses: { id: number }[] } } }) => res.body.data.courses.map((c) => c.id);

  it('the marketplace lists only marketplace courses', async () => {
    const res = await api().get('/api/courses?limit=50');
    expect(ids(res)).toContain(courseM);
    expect(ids(res)).not.toContain(courseA);
    expect(ids(res)).not.toContain(courseB);
  });

  it('an organisation lists only its own courses', async () => {
    const res = await api().get('/api/courses?limit=50').set(as(learnerA, orgA));
    expect(ids(res)).toEqual([courseA]);
  });

  it.each([
    ['anonymous, marketplace', () => ({})],
    ['outsider, marketplace', () => as(outsider)],
    ['member of A without the A header', () => as(learnerA)],
    ['member of B in B context', () => as(learnerB, orgB)],
  ])('an org-A course is not found for %s', async (_label, headers) => {
    expect((await api().get(`/api/courses/${courseA}`).set(headers())).status).toBe(404);
  });

  it('a marketplace course is not found from inside an organisation', async () => {
    expect((await api().get(`/api/courses/${courseM}`).set(as(learnerA, orgA))).status).toBe(404);
  });

  it('members see their org course, with media withheld until they enrol', async () => {
    const res = await api().get(`/api/courses/${courseA}`).set(as(learnerA, orgA));
    expect(res.status).toBe(200);
    expect(res.body.data.sections[0].subSections[0]).toMatchObject({ content: null, locked: true });
  });

  it('users in several organisations see each org only in its own context', async () => {
    expect(ids(await api().get('/api/courses?limit=50').set(as(both, orgA)))).toEqual([courseA]);
    expect(ids(await api().get('/api/courses?limit=50').set(as(both, orgB)))).toEqual([courseB]);
    expect((await api().get(`/api/courses/${courseB}`).set(as(both, orgA))).status).toBe(404);
  });
});

describe('authoring inside an organisation', () => {
  it('org teachers can author even though their platform role is student', async () => {
    const res = await api().post('/api/courses').set(as(teacherA, orgA)).send(validCourse);
    expect(res.status).toBe(201);
    expect(res.body.data.organizationId).toBe(orgA);
    // ...but not in the marketplace
    expect((await api().post('/api/courses').set(as(teacherA)).send(validCourse)).status).toBe(403);
  });

  it('ignores an organizationId supplied in the body', async () => {
    const res = await api().post('/api/courses').set(as(teacherA, orgA)).send({ ...validCourse, organizationId: orgB });
    expect(res.status).toBe(201);
    expect(res.body.data.organizationId).toBe(orgA);
    const viaMarket = await api().post('/api/courses').set(as(marketInstructor)).send({ ...validCourse, organizationId: orgA });
    expect(viaMarket.body.data.organizationId).toBeNull();
  });

  it('org learners cannot author', async () => {
    expect((await api().post('/api/courses').set(as(learnerA, orgA)).send(validCourse)).status).toBe(403);
  });

  it('org owners can manage any course in their org; learners cannot', async () => {
    expect((await api().put(`/api/courses/${courseA}`).set(as(ownerA, orgA)).send({ title: 'Renamed by owner' })).status).toBe(200);
    expect((await api().put(`/api/courses/${courseA}`).set(as(learnerA, orgA)).send({ title: 'nope' })).status).toBe(403);
  });

  it.each([
    ['owner of B in B context', () => as(ownerB, orgB)],
    ['owner of B claiming A', () => as(ownerB, orgA)],
    ['marketplace instructor', () => as(marketInstructor)],
    ['platform admin', () => as(admin)],
  ])('%s cannot touch an org-A course or its curriculum', async (_label, headers) => {
    const h = headers();
    const status = (r: { status: number }) => r.status;
    expect(status(await api().put(`/api/courses/${courseA}`).set(h).send({ title: 'x' }))).toBe(404);
    expect(status(await api().put(`/api/courses/${courseA}/publish`).set(h))).toBe(404);
    expect(status(await api().post(`/api/courses/${courseA}/sections`).set(h).send({ title: 'x', order: 9 }))).toBe(404);
    expect(status(await api().put(`/api/sections/${sectionA}`).set(h).send({ title: 'x' }))).toBe(404);
    expect(status(await api().delete(`/api/subsections/${lessonA}`).set(h))).toBe(404);
  });

  it('/api/courses/mine is per tenant; org managers see the whole org', async () => {
    const mine = await api().get('/api/courses/mine').set(as(teacherA, orgA));
    expect(mine.body.data.every((c: { organizationId: number }) => c.organizationId === orgA)).toBe(true);
    const owner = await api().get('/api/courses/mine').set(as(ownerA, orgA));
    expect(owner.body.data.map((c: { id: number }) => c.id)).toContain(courseA);
    const market = await api().get('/api/courses/mine').set(as(marketInstructor));
    expect(market.body.data.map((c: { id: number }) => c.id)).not.toContain(courseA);
  });
});

describe('enrollment and progress', () => {
  it('members enrol in their org course from inside the org; the enrollment is tagged with the org', async () => {
    expect((await api().post(`/api/courses/${courseA}/enroll`).set(as(learnerA))).status).toBe(404);
    const res = await api().post(`/api/courses/${courseA}/enroll`).set(as(learnerA, orgA));
    expect(res.status).toBe(201);
    expect(res.body.data.organizationId).toBe(orgA);
    const lessons = (await api().get(`/api/courses/${courseA}`).set(as(learnerA, orgA))).body.data.sections[0].subSections;
    expect(lessons[0].content).toBe('https://cdn.example.com/private.mp4');
  });

  it('non-members cannot enrol, check enrollment or record progress', async () => {
    expect((await api().post(`/api/courses/${courseA}/enroll`).set(as(learnerB, orgB))).status).toBe(404);
    expect((await api().get(`/api/courses/${courseA}/enrollment`).set(as(learnerB, orgB))).status).toBe(404);
    expect((await api().post(`/api/progress/${courseA}/subsections/${lessonA}`).set(as(learnerB, orgB))).status).toBe(404);
  });

  it('progress on an org course needs the org context', async () => {
    expect((await api().post(`/api/progress/${courseA}/subsections/${lessonA}`).set(as(learnerA))).status).toBe(404);
    expect((await api().post(`/api/progress/${courseA}/subsections/${lessonA}`).set(as(learnerA, orgA))).status).toBe(200);
    expect((await api().get(`/api/progress/${courseA}`).set(as(learnerA))).status).toBe(404);
  });

  it('"my enrollments" is per tenant', async () => {
    await api().post(`/api/courses/${courseM}/enroll`).set(as(learnerA));
    const market = (await api().get('/api/enrollments/me').set(as(learnerA))).body.data.map((e: { courseId: number }) => e.courseId);
    const inOrg = (await api().get('/api/enrollments/me').set(as(learnerA, orgA))).body.data.map((e: { courseId: number }) => e.courseId);
    expect(market).toEqual([courseM]);
    expect(inOrg).toEqual([courseA]);
  });
});

describe('membership management', () => {
  it('lists my organisations for the switcher', async () => {
    const res = await api().get('/api/organizations/mine').set(as(both));
    expect(res.body.data.map((m: { organization: { slug: string } }) => m.organization.slug).sort()).toEqual(['alpha', 'beta']);
  });

  it('only owners and admins manage members', async () => {
    expect((await api().get('/api/org/members').set(as(learnerA, orgA))).status).toBe(403);
    expect((await api().get('/api/org/members').set(as(ownerA, orgA))).status).toBe(200);
    expect((await api().get('/api/org/members').set(as(ownerA))).status).toBe(400); // needs X-Org-Id
  });

  it('admins add teachers and learners but cannot grant admin or owner', async () => {
    const orgAdmin = await signUp();
    await member(orgAdmin, orgA, 'ORG_ADMIN');
    const recruit = await signUp();
    expect((await api().post('/api/org/members').set(as(orgAdmin, orgA)).send({ email: recruit.email, role: 'TEACHER' })).status).toBe(201);
    const other = await signUp();
    expect((await api().post('/api/org/members').set(as(orgAdmin, orgA)).send({ email: other.email, role: 'ORG_ADMIN' })).status).toBe(403);
  });

  it('cannot manage another organisation’s memberships by id', async () => {
    const bMembership = await prisma.membership.findFirstOrThrow({ where: { organizationId: orgB, userId: learnerB.id } });
    expect((await api().patch(`/api/org/members/${bMembership.id}`).set(as(ownerA, orgA)).send({ role: 'TEACHER' })).status).toBe(404);
    expect((await api().delete(`/api/org/members/${bMembership.id}`).set(as(ownerA, orgA))).status).toBe(404);
  });

  it('keeps at least one owner', async () => {
    const own = await prisma.membership.findFirstOrThrow({ where: { organizationId: orgA, userId: ownerA.id } });
    expect((await api().delete(`/api/org/members/${own.id}`).set(as(ownerA, orgA))).status).toBe(409);
    expect((await api().patch(`/api/org/members/${own.id}`).set(as(ownerA, orgA)).send({ role: 'LEARNER' })).status).toBe(409);
  });

  it('revoking a member removes their access immediately', async () => {
    const leaver = await signUp();
    const added = await api().post('/api/org/members').set(as(ownerA, orgA)).send({ email: leaver.email, role: 'LEARNER' });
    expect((await api().get('/api/courses').set(as(leaver, orgA))).status).toBe(200);
    expect((await api().delete(`/api/org/members/${added.body.data.id}`).set(as(ownerA, orgA))).status).toBe(200);
    expect((await api().get('/api/courses').set(as(leaver, orgA))).status).toBe(404);
  });
});

describe('organisation administration', () => {
  it('only platform admins create organisations; slugs are unique', async () => {
    const body = { name: 'Gamma', slug: 'gamma', ownerEmail: outsider.email };
    expect((await api().post('/api/admin/organizations').set(as(ownerA)).send(body)).status).toBe(403);
    expect((await api().post('/api/admin/organizations').set(as(admin)).send(body)).status).toBe(201);
    expect((await api().post('/api/admin/organizations').set(as(admin)).send(body)).status).toBe(409);
  });

  it('an organisation with courses cannot be deleted in a way that would publish them', async () => {
    await expect(prisma.organization.delete({ where: { id: orgA } })).rejects.toThrow();
    const course = await prisma.course.findUniqueOrThrow({ where: { id: courseA } });
    expect(course.organizationId).toBe(orgA);
  });
});
