import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { setMailerForTests, testMailer } from '../src/lib/mailer';
import { api, auth, clientIp, resetDb, sessionCookies, signUp, CONSENT } from './helpers';

type U = Awaited<ReturnType<typeof signUp>>;
let admin: U, owner: U, orgAdmin: U, learner: U, otherOwner: U;
let org: number, otherOrg: number;

const as = (u: U, orgId?: number) => ({ ...auth(u.token), ...(orgId ? { 'X-Org-Id': String(orgId) } : {}), 'X-Forwarded-For': clientIp() });

/** The token from the last invitation emailed to `to`, as the invitee would click it. */
function inviteToken(to: string) {
  const mail = [...testMailer.sent].reverse().find((m) => m.to === to.toLowerCase());
  const match = mail?.text.match(/\/invite\?token=([A-Za-z0-9_%-]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

beforeAll(async () => {
  await resetDb();
  [admin, owner, orgAdmin, learner, otherOwner] = await Promise.all(Array.from({ length: 5 }, () => signUp()));
  await prisma.user.update({ where: { id: admin.id }, data: { role: 'ADMIN' } });
  const mk = async (slug: string, ownerEmail: string) =>
    (await api().post('/api/admin/organizations').set(auth(admin.token)).send({ name: slug, slug, ownerEmail })).body.data.id as number;
  org = await mk('invite-org', owner.email);
  otherOrg = await mk('other-org', otherOwner.email);
  await prisma.membership.create({ data: { userId: orgAdmin.id, organizationId: org, role: 'ORG_ADMIN' } });
  await prisma.membership.create({ data: { userId: learner.id, organizationId: org, role: 'LEARNER' } });
});
beforeEach(() => {
  testMailer.sent.length = 0;
});
afterEach(() => setMailerForTests(undefined));

describe('sending invitations', () => {
  it('owners invite by email; only a hash of the token is stored', async () => {
    const res = await api().post('/api/org/invitations').set(as(owner, org)).send({ email: 'New.Person@Example.com', role: 'TEACHER' });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ email: 'new.person@example.com', role: 'TEACHER' });
    expect(res.body.data).not.toHaveProperty('tokenHash');
    const token = inviteToken('new.person@example.com');
    expect(token).toBeTruthy();
    const stored = await prisma.invitation.findFirstOrThrow({ where: { email: 'new.person@example.com' } });
    expect(stored.tokenHash).not.toBe(token);
  });

  it('follows the member role rules: admins can’t invite admins or owners; learners can’t invite', async () => {
    expect((await api().post('/api/org/invitations').set(as(orgAdmin, org)).send({ email: 'x1@example.com', role: 'ORG_ADMIN' })).status).toBe(403);
    expect((await api().post('/api/org/invitations').set(as(orgAdmin, org)).send({ email: 'x2@example.com', role: 'LEARNER' })).status).toBe(201);
    expect((await api().post('/api/org/invitations').set(as(learner, org)).send({ email: 'x3@example.com' })).status).toBe(403);
  });

  it('refuses to invite an existing member', async () => {
    expect((await api().post('/api/org/invitations').set(as(owner, org)).send({ email: learner.email })).status).toBe(409);
  });

  it('re-inviting replaces the earlier invitation', async () => {
    await api().post('/api/org/invitations').set(as(owner, org)).send({ email: 'again@example.com' });
    const first = inviteToken('again@example.com');
    await api().post('/api/org/invitations').set(as(owner, org)).send({ email: 'again@example.com' });
    expect((await api().get(`/api/invitations/preview?token=${first}`)).status).toBe(404);
  });

  it('lists pending invitations without tokens, and revokes them', async () => {
    await api().post('/api/org/invitations').set(as(owner, org)).send({ email: 'pending@example.com' });
    const token = inviteToken('pending@example.com');
    const list = await api().get('/api/org/invitations').set(as(owner, org));
    const item = list.body.data.find((i: { email: string }) => i.email === 'pending@example.com');
    expect(item).toBeDefined();
    expect(JSON.stringify(list.body)).not.toContain('tokenHash');
    expect((await api().delete(`/api/org/invitations/${item.id}`).set(as(owner, org))).status).toBe(200);
    expect((await api().get(`/api/invitations/preview?token=${token}`)).status).toBe(404);
  });

  it('cannot revoke another organisation’s invitation', async () => {
    await api().post('/api/org/invitations').set(as(otherOwner, otherOrg)).send({ email: 'theirs@example.com' });
    const theirs = await prisma.invitation.findFirstOrThrow({ where: { email: 'theirs@example.com' } });
    expect((await api().delete(`/api/org/invitations/${theirs.id}`).set(as(owner, org))).status).toBe(404);
  });

  it('reports 503 when no email provider is configured', async () => {
    setMailerForTests(null);
    expect((await api().post('/api/org/invitations').set(as(owner, org)).send({ email: 'nomail@example.com' })).status).toBe(503);
  });
});

describe('accepting invitations', () => {
  async function invite(email: string, role = 'LEARNER') {
    await api().post('/api/org/invitations').set(as(owner, org)).send({ email, role });
    return inviteToken(email)!;
  }

  it('the preview shows the org and role without signing in', async () => {
    const token = await invite('preview@example.com', 'TEACHER');
    const res = await api().get(`/api/invitations/preview?token=${token}`);
    expect(res.body.data).toMatchObject({ organization: { name: 'invite-org' }, role: 'TEACHER', email: 'preview@example.com' });
  });

  it('a new person signs up with the invited email and joins with the invited role', async () => {
    const token = await invite('joiner@example.com', 'TEACHER');
    const signup = await api().post('/api/auth/signup').set('X-Forwarded-For', clientIp())
      .send({ ...CONSENT, firstName: 'Jo', lastName: 'Iner', email: 'joiner@example.com', password: 'correct-horse-42' });
    const session = sessionCookies(signup).access;
    const res = await api().post('/api/invitations/accept').set({ ...auth(session), 'X-Forwarded-For': clientIp() }).send({ token });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ organization: { name: 'invite-org' }, role: 'TEACHER' });
    // Now a member: the org context works.
    expect((await api().get('/api/courses').set({ ...auth(session), 'X-Org-Id': String(org) })).status).toBe(200);
  });

  it('only the invited email can accept', async () => {
    const token = await invite('intended@example.com');
    const res = await api().post('/api/invitations/accept').set(as(learner)).send({ token });
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/different email/);
  });

  it('is single use, and expired or garbage tokens are rejected', async () => {
    const intended = await signUp();
    const token = await invite(intended.email);
    expect((await api().post('/api/invitations/accept').set(as(intended)).send({ token })).status).toBe(200);
    expect((await api().post('/api/invitations/accept').set(as(intended)).send({ token })).status).toBe(404);

    const late = await signUp();
    const lateToken = await invite(late.email);
    await prisma.invitation.updateMany({ where: { email: late.email.toLowerCase() }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await api().post('/api/invitations/accept').set(as(late)).send({ token: lateToken })).status).toBe(404);
    expect((await api().post('/api/invitations/accept').set(as(late)).send({ token: 'x'.repeat(43) })).status).toBe(404);
  });

  it('accepting requires being signed in', async () => {
    const token = await invite('anon@example.com');
    expect((await api().post('/api/invitations/accept').send({ token })).status).toBe(401);
  });

  it('reactivates a previously revoked member with the invited role', async () => {
    const back = await signUp();
    const m = await prisma.membership.create({ data: { userId: back.id, organizationId: org, role: 'LEARNER', status: 'REVOKED' } });
    const token = await invite(back.email, 'TEACHER');
    await api().post('/api/invitations/accept').set(as(back)).send({ token });
    expect(await prisma.membership.findUniqueOrThrow({ where: { id: m.id } })).toMatchObject({ status: 'ACTIVE', role: 'TEACHER' });
  });
});

describe('invitation rate limits', () => {
  it('a whole class on one network can open and accept invitations', async () => {
    const ip = '198.51.100.40';
    for (let i = 0; i < 25; i++) {
      const res = await api().get('/api/invitations/preview?token=' + 'y'.repeat(43)).set('X-Forwarded-For', ip);
      expect(res.status).toBe(404); // not 429: invitation links have their own, larger budget
    }
  });
});
