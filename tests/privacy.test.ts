import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { sweepExpiredData } from '../src/services/retention.service';
import { api, auth, clientIp, CONSENT, createCourse, resetDb, sessionCookies, signUp } from './helpers';

// Privacy baseline (SEC-17): consent at signup, profile edits, data export,
// account deletion by anonymisation, and retention.

type U = Awaited<ReturnType<typeof signUp>>;
let admin: U;
const PW = 'correct-horse-42';
const as = (u: U, orgId?: number) => ({ ...auth(u.token), ...(orgId ? { 'X-Org-Id': String(orgId) } : {}), 'X-Forwarded-For': clientIp() });

async function newOrg(slug: string, owner: U) {
  const res = await api().post('/api/admin/organizations').set(auth(admin.token)).send({ name: slug, slug, ownerEmail: owner.email });
  expect(res.status).toBe(201);
  return res.body.data.id as number;
}

beforeAll(async () => {
  await resetDb();
  admin = await signUp();
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
});

describe('consent at signup', () => {
  const body = { firstName: 'Con', lastName: 'Sent', password: PW };

  it('is required', async () => {
    const res = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp()).send({ ...body, email: 'noconsent@test.dev' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.errors)).toMatch(/acceptTerms/);
    const declined = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...body, email: 'declined@test.dev', acceptTerms: false, termsVersion: CONSENT.termsVersion });
    expect(declined.status).toBe(400);
  });

  it('is recorded with the time and the version agreed to', async () => {
    const res = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp()).send({ ...body, ...CONSENT, email: 'consent@test.dev' });
    expect(res.status).toBe(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'consent@test.dev' } });
    expect(user.termsVersion).toBe(CONSENT.termsVersion);
    expect(Date.now() - user.termsAcceptedAt!.getTime()).toBeLessThan(60_000);
  });
});

describe('PATCH /api/account/profile', () => {
  it('updates only the fields sent and returns the public user', async () => {
    const u = await signUp();
    const res = await api().patch('/api/account/profile').set(as(u)).send({ firstName: 'Renamed', bio: 'I teach maths.' });
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ firstName: 'Renamed', lastName: 'User', bio: 'I teach maths.' });
    expect(res.body.data.user).not.toHaveProperty('password');
  });

  it('accepts only https avatars, and clears them with an empty value', async () => {
    const u = await signUp();
    expect((await api().patch('/api/account/profile').set(as(u)).send({ avatar: 'javascript:alert(1)' })).status).toBe(400);
    expect((await api().patch('/api/account/profile').set(as(u)).send({ avatar: 'http://img.example.com/a.png' })).status).toBe(400);
    expect((await api().patch('/api/account/profile').set(as(u)).send({ avatar: 'https://img.example.com/a.png' })).body.data.user.avatar)
      .toBe('https://img.example.com/a.png');
    expect((await api().patch('/api/account/profile').set(as(u)).send({ avatar: '' })).body.data.user.avatar).toBeNull();
  });

  it('refuses other fields (email, role) and requires a session', async () => {
    const u = await signUp();
    expect((await api().patch('/api/account/profile').set(as(u)).send({ role: 'ADMIN' })).status).toBe(400);
    expect((await api().patch('/api/account/profile').set(as(u)).send({ email: 'x@test.dev' })).status).toBe(400);
    expect((await api().patch('/api/account/profile').send({ firstName: 'Anon' })).status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).role).toBe('STUDENT');
  });
});

describe('GET /api/account/export', () => {
  it('returns your own data from every organisation, without secrets or other people’s data', async () => {
    const [me, other, ownerA, ownerB] = await Promise.all([signUp(), signUp(), signUp(), signUp()]);
    const [orgA, orgB] = [await newOrg('export-a', ownerA), await newOrg('export-b', ownerB)];
    for (const org of [orgA, orgB]) {
      await prisma.membership.create({ data: { userId: me.id, organizationId: org, role: 'LEARNER' } });
      await prisma.membership.create({ data: { userId: other.id, organizationId: org, role: 'LEARNER' } });
    }
    const instructor = await signUp('INSTRUCTOR');
    const { courseId } = await createCourse(instructor.token);
    await api().post(`/api/courses/${courseId}/enroll`).set(as(me));
    await api().post(`/api/courses/${courseId}/enroll`).set(as(other));

    // Asked from inside org A: the export still covers org B and the marketplace.
    const res = await api().get('/api/account/export').set(as(me, orgA));
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="edtech-account-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.account).toMatchObject({ id: me.id, email: me.email, termsVersion: CONSENT.termsVersion });
    expect(res.body.organizations.map((m: { organization: { slug: string } }) => m.organization.slug).sort()).toEqual(['export-a', 'export-b']);
    expect(res.body.learning.enrollments).toHaveLength(1);
    expect(res.body.security.sessions.length).toBeGreaterThan(0);

    const text = JSON.stringify(res.body);
    expect(text).not.toContain(other.email);
    for (const secret of ['password', 'refreshTokenHash', 'previousTokenHash', 'tokenHash', 'resetPasswordToken', 'emailVerificationToken']) {
      expect(text).not.toContain(`"${secret}"`);
    }
  });

  it('is recorded in the audit log and limited to a few per hour', async () => {
    const u = await signUp();
    for (let i = 0; i < 5; i++) expect((await api().get('/api/account/export').set(as(u))).status).toBe(200);
    expect((await api().get('/api/account/export').set(as(u))).status).toBe(429);
    expect(await prisma.auditLog.count({ where: { actorId: u.id, action: 'account.exported' } })).toBe(5);
    expect((await api().get('/api/account/export')).status).toBe(401);
  });
});

describe('POST /api/account/delete', () => {
  it('needs the password and the word DELETE', async () => {
    const u = await signUp();
    expect((await api().post('/api/account/delete').set(as(u)).send({ password: 'wrong-password-1', confirm: 'DELETE' })).status).toBe(400);
    expect((await api().post('/api/account/delete').set(as(u)).send({ password: PW, confirm: 'delete' })).status).toBe(400);
    expect((await api().post('/api/account/delete').send({ password: PW, confirm: 'DELETE' })).status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).deletedAt).toBeNull();
  });

  it('removes personal data, keeps other people’s records, and signs the person out everywhere', async () => {
    const [me, owner] = await Promise.all([signUp('INSTRUCTOR'), signUp()]);
    const org = await newOrg('delete-org', owner);
    await prisma.membership.create({ data: { userId: me.id, organizationId: org, role: 'TEACHER' } });
    await api().patch('/api/account/profile').set(as(me)).send({ bio: 'Private bio', avatar: 'https://img.example.com/me.png' });
    await api().post('/api/instructor-applications').set(as(me)).send({ motivation: 'A very personal reason to teach here.' });
    await prisma.loginHistory.create({ data: { userId: me.id, ipAddress: '10.1.1.1', userAgent: 'test' } });
    const { courseId } = await createCourse(me.token); // a published course with learners keeps working
    const learner = await signUp();
    await api().post(`/api/courses/${courseId}/enroll`).set(as(learner));
    // A pending invitation addressed to them.
    await prisma.invitation.create({ data: { email: me.email.toLowerCase(), organizationId: org, tokenHash: 'h'.repeat(64), expiresAt: new Date(Date.now() + 86_400_000) } });

    const res = await api().post('/api/account/delete').set(as(me)).send({ password: PW, confirm: 'DELETE' });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.headers['set-cookie'])).toMatch(/access_token=;/);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: me.id } });
    expect(user).toMatchObject({ firstName: 'Deleted', lastName: 'user', bio: null, avatar: null, isActive: false });
    expect(user.email).toMatch(/^deleted-\d+-[0-9a-f]{12}@deleted\.invalid$/);
    expect(user.deletedAt).not.toBeNull();
    expect(await prisma.session.count({ where: { userId: me.id } })).toBe(0);
    expect(await prisma.loginHistory.count({ where: { userId: me.id } })).toBe(0);
    expect(await prisma.instructorApplication.count({ where: { userId: me.id } })).toBe(0);
    expect(await prisma.membership.findFirstOrThrow({ where: { userId: me.id } })).toMatchObject({ status: 'REVOKED' });
    expect((await prisma.invitation.findFirstOrThrow({ where: { email: me.email.toLowerCase() } })).revokedAt).not.toBeNull();

    // Their old session no longer works, and they can't sign in.
    expect((await api().get('/api/auth/me').set(auth(me.token))).status).toBe(401);
    expect((await api().post('/api/auth/login').set('X-Forwarded-For', clientIp()).send({ email: me.email, password: PW })).status).toBe(401);

    // Other people's records still work: the course and the learner's enrolment.
    const course = await api().get(`/api/courses/${courseId}`).set(as(learner));
    expect(course.status).toBe(200);
    expect(course.body.data.instructor).toMatchObject({ firstName: 'Deleted', lastName: 'user' });
    expect(await prisma.enrollment.count({ where: { userId: learner.id, courseId } })).toBe(1);

    // The deletion is in the audit log, by id only.
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'account.deleted', entityId: String(me.id) } });
    expect(JSON.stringify(entry)).not.toContain(me.email);

    // The address is free to sign up again.
    const again = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Back', lastName: 'Again', email: me.email, password: PW });
    expect(again.status).toBe(201);
  });

  it('is refused for the only owner of an organisation, and allowed once there is another owner', async () => {
    const owner = await signUp();
    const org = await newOrg('sole-owner', owner);
    const res = await api().post('/api/account/delete').set(as(owner)).send({ password: PW, confirm: 'DELETE' });
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/only owner of sole-owner/);

    const coOwner = await signUp();
    await prisma.membership.create({ data: { userId: coOwner.id, organizationId: org, role: 'ORG_OWNER' } });
    expect((await api().post('/api/account/delete').set(as(owner)).send({ password: PW, confirm: 'DELETE' })).status).toBe(200);
  });

  it('limits wrong-password attempts', async () => {
    const u = await signUp();
    for (let i = 0; i < 5; i++) await api().post('/api/account/delete').set(as(u)).send({ password: `wrong-${i}-password`, confirm: 'DELETE' });
    expect((await api().post('/api/account/delete').set(as(u)).send({ password: PW, confirm: 'DELETE' })).status).toBe(429);
  });
});

describe('retention', () => {
  it('deletes sign-in history after 90 days, audit entries after 365, and ended sessions after 30', async () => {
    const u = await signUp();
    const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
    await prisma.loginHistory.createMany({
      data: [
        { userId: u.id, ipAddress: '10.0.0.1', userAgent: 'old', loginAt: daysAgo(91) },
        { userId: u.id, ipAddress: '10.0.0.2', userAgent: 'recent', loginAt: daysAgo(89) },
      ],
    });
    await prisma.auditLog.createMany({
      data: [
        { action: 'retention.old', entityType: 'Test', createdAt: daysAgo(366) },
        { action: 'retention.recent', entityType: 'Test', createdAt: daysAgo(364) },
      ],
    });
    await prisma.session.create({ data: { userId: u.id, refreshTokenHash: 'x', expiresAt: daysAgo(31) } });
    const live = sessionCookies(await api().post('/api/auth/login').set('X-Forwarded-For', clientIp()).send({ email: u.email, password: PW })).access;

    // Signing in may already have started the background sweep; either way the
    // outcome below must hold after an explicit sweep.
    await sweepExpiredData();
    expect(await prisma.loginHistory.findMany({ where: { userId: u.id }, select: { userAgent: true } }))
      .toEqual(expect.not.arrayContaining([{ userAgent: 'old' }]));
    expect(await prisma.loginHistory.count({ where: { userId: u.id, userAgent: 'recent' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'retention.old' } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'retention.recent' } })).toBe(1);
    expect(await prisma.session.count({ where: { userId: u.id, refreshTokenHash: 'x' } })).toBe(0);
    // Live sessions are untouched.
    expect((await api().get('/api/auth/me').set(auth(live))).status).toBe(200);
  });
});
