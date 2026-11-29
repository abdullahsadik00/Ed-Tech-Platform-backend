import { beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import prisma from '../src/config/prisma';
import { testMailer } from '../src/lib/mailer';
import { api, auth, clientIp, createCourse, resetDb, signUp, validCourse } from './helpers';

type U = Awaited<ReturnType<typeof signUp>>;
let admin: U, ownerA: U, ownerB: U, learner: U;
let orgA: number, orgB: number;

const as = (u: U, orgId?: number) => ({ ...auth(u.token), ...(orgId ? { 'X-Org-Id': String(orgId) } : {}), 'X-Forwarded-For': clientIp() });
const lastEntry = (action: string) => prisma.auditLog.findFirst({ where: { action }, orderBy: { id: 'desc' } });

beforeAll(async () => {
  await resetDb();
  [admin, ownerA, ownerB, learner] = await Promise.all(Array.from({ length: 4 }, () => signUp()));
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
  orgA = (await api().post('/api/admin/organizations').set(as(admin)).send({ name: 'Audit A', slug: 'audit-a', ownerEmail: ownerA.email })).body.data.id;
  orgB = (await api().post('/api/admin/organizations').set(as(admin)).send({ name: 'Audit B', slug: 'audit-b', ownerEmail: ownerB.email })).body.data.id;
});

describe('privileged actions are recorded', () => {
  it('organisation creation: actor, org, ip and metadata', async () => {
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'organization.created', organizationId: orgA } });
    expect(entry).toMatchObject({ actorId: admin.id, entityType: 'Organization', entityId: String(orgA) });
    expect(entry.ipAddress).toMatch(/^10\./);
    expect(entry.metadata).toMatchObject({ slug: 'audit-a' });
  });

  it('membership add, role change (from → to) and revoke', async () => {
    const added = await api().post('/api/org/members').set(as(ownerA, orgA)).send({ email: learner.email, role: 'LEARNER' });
    await api().patch(`/api/org/members/${added.body.data.id}`).set(as(ownerA, orgA)).send({ role: 'TEACHER' });
    await api().delete(`/api/org/members/${added.body.data.id}`).set(as(ownerA, orgA));

    expect(await lastEntry('membership.added')).toMatchObject({ actorId: ownerA.id, organizationId: orgA, metadata: { userId: learner.id, role: 'LEARNER' } });
    expect(await lastEntry('membership.role_changed')).toMatchObject({ metadata: { from: 'LEARNER', to: 'TEACHER' } });
    expect(await lastEntry('membership.revoked')).toMatchObject({ entityId: String(added.body.data.id), organizationId: orgA });
  });

  it('invitations: created, accepted; no token in the log', async () => {
    const invitee = await signUp();
    testMailer.sent.length = 0;
    await api().post('/api/org/invitations').set(as(ownerA, orgA)).send({ email: invitee.email, role: 'LEARNER' });
    const token = decodeURIComponent(testMailer.sent[0].text.match(/token=([A-Za-z0-9_%-]+)/)![1]);
    await api().post('/api/invitations/accept').set(as(invitee)).send({ token });

    expect(await lastEntry('invitation.created')).toMatchObject({ actorId: ownerA.id, organizationId: orgA });
    expect(await lastEntry('invitation.accepted')).toMatchObject({ actorId: invitee.id, organizationId: orgA });
    const all = JSON.stringify(await prisma.auditLog.findMany());
    expect(all).not.toContain(token);
  });

  it('instructor application review', async () => {
    const applicant = await signUp();
    const app = await api().post('/api/instructor-applications').set(as(applicant)).send({ motivation: 'I have taught for many years at a school.' });
    await api().post(`/api/admin/instructor-applications/${app.body.data.id}/approve`).set(as(admin));
    expect(await lastEntry('instructor_application.approved')).toMatchObject({ actorId: admin.id, metadata: { applicantId: applicant.id } });
  });

  it('course publish/unpublish and featuring', async () => {
    const instructor = await signUp('INSTRUCTOR');
    const { courseId } = await createCourse(instructor.token);
    expect(await lastEntry('course.published')).toMatchObject({ actorId: instructor.id, entityId: String(courseId), organizationId: null });
    await api().put(`/api/courses/${courseId}/publish`).set(as(instructor));
    expect(await lastEntry('course.unpublished')).toMatchObject({ entityId: String(courseId) });
    await api().put(`/api/courses/${courseId}`).set(as(admin)).send({ featured: true });
    expect(await lastEntry('course.featured_changed')).toMatchObject({ actorId: admin.id, metadata: { featured: true } });
  });

  it('password change and logout-all; no passwords in the log', async () => {
    const user = await signUp();
    await api().post('/api/auth/password').set(as(user)).send({ currentPassword: 'correct-horse-42', newPassword: 'another-long-pass-9' });
    expect(await lastEntry('auth.password_changed')).toMatchObject({ actorId: user.id, entityId: String(user.id) });
    const all = JSON.stringify(await prisma.auditLog.findMany());
    expect(all).not.toContain('another-long-pass-9');
    expect(all).not.toContain('correct-horse-42');
  });

  it('the admin:grant script records the role change', () => {
    return (async () => {
      const user = await signUp();
      spawnSync('npx', ['ts-node', '--transpile-only', 'scripts/grant-admin.ts', user.email], { env: process.env, timeout: 60_000 });
      expect(await lastEntry('user.role_granted')).toMatchObject({ actorId: null, entityId: String(user.id), metadata: { from: 'STUDENT', to: 'ADMIN' } });
    })();
  });
});

describe('reading the audit log', () => {
  it('platform admins can read and filter every entry', async () => {
    const res = await api().get('/api/admin/audit-logs?action=organization.created').set(as(admin));
    expect(res.status).toBe(200);
    expect(res.body.data.items.every((e: { action: string }) => e.action === 'organization.created')).toBe(true);
    expect(res.body.data.items.length).toBeGreaterThanOrEqual(2);
  });

  it('org owners see only their own organisation, even if they ask for another', async () => {
    await api().post('/api/org/members').set(as(ownerB, orgB)).send({ email: admin.email, role: 'LEARNER' });
    const res = await api().get(`/api/org/audit-logs?organizationId=${orgB}`).set(as(ownerA, orgA));
    expect(res.status).toBe(200);
    expect(res.body.data.items.length).toBeGreaterThan(0);
    expect(res.body.data.items.every((e: { organizationId: number }) => e.organizationId === orgA)).toBe(true);
  });

  it('is not available to learners or non-admins', async () => {
    const member = await signUp();
    await prisma.membership.create({ data: { userId: member.id, organizationId: orgA, role: 'LEARNER' } });
    expect((await api().get('/api/org/audit-logs').set(as(member, orgA))).status).toBe(403);
    expect((await api().get('/api/admin/audit-logs').set(as(ownerA))).status).toBe(403);
  });
});

describe('append-only', () => {
  it('entries cannot be modified', async () => {
    const entry = await prisma.auditLog.findFirstOrThrow();
    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'tampered.entry' } })).rejects.toThrow(/append-only/);
    expect((await prisma.auditLog.findUniqueOrThrow({ where: { id: entry.id } })).action).toBe(entry.action);
  });

  it('a failed audit write never fails the user’s action', async () => {
    const instructor = await signUp('INSTRUCTOR');
    await prisma.$executeRawUnsafe('ALTER TABLE "AuditLog" RENAME TO "AuditLog_off"');
    try {
      const res = await api().post('/api/courses').set(as(instructor)).send(validCourse);
      const id = res.body.data.id;
      await api().post(`/api/courses/${id}/sections`).set(as(instructor)).send({ title: 'S', order: 1 })
        .then((s) => api().post(`/api/sections/${s.body.data.id}/subsections`).set(as(instructor))
          .send({ title: 'L', content: 'https://youtu.be/dQw4w9WgXcQ', duration: 1, order: 1 }));
      expect((await api().put(`/api/courses/${id}/publish`).set(as(instructor))).status).toBe(200);
    } finally {
      await prisma.$executeRawUnsafe('ALTER TABLE "AuditLog_off" RENAME TO "AuditLog"');
    }
  });
});
