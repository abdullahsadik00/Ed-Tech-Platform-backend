import { beforeAll, describe, expect, it } from 'vitest';
import prisma from '../src/config/prisma';
import { runWithDbContext } from '../src/lib/requestContext';
import { resetDb } from './helpers';

// Second isolation layer: the Prisma tenant guard, tested directly. Each query
// below "forgets" the tenant filter, as a buggy controller would; the guard must
// still keep it inside the request's tenant.

let orgA: number, orgB: number, instructorId: number;
let courseA: number, courseB: number, courseM: number;

// Prisma queries are lazy: they run when awaited. Await inside the context, as
// request handlers do, or the guard never sees it.
const inOrg = <T>(organizationId: number | null, fn: () => Promise<T>) =>
  runWithDbContext({ organizationId }, async () => await fn());

async function course(organizationId: number | null, title: string) {
  const c = await prisma.course.create({
    data: {
      title, slug: `${title}-${Math.random()}`, description: 'x'.repeat(12), thumbnail: 'https://x.dev/t.jpg',
      price: 0, duration: 1, instructorId, published: true, ...(organizationId !== null && { organizationId }),
    },
  });
  return c.id;
}

beforeAll(async () => {
  await resetDb();
  const user = await prisma.user.create({ data: { firstName: 'G', lastName: 'Uard', email: 'guard@test.dev', password: 'x' } });
  instructorId = user.id;
  orgA = (await prisma.organization.create({ data: { name: 'A', slug: 'guard-a' } })).id;
  orgB = (await prisma.organization.create({ data: { name: 'B', slug: 'guard-b' } })).id;
  // Created outside any request context (operator/seed path): unscoped.
  courseA = await course(orgA, 'a');
  courseB = await course(orgB, 'b');
  courseM = await course(null, 'm');
});

describe('tenant guard: reads', () => {
  it('an unfiltered findMany only returns the current tenant', async () => {
    const ids = (rows: { id: number }[]) => rows.map((r) => r.id).sort();
    expect(ids(await inOrg(orgA, () => prisma.course.findMany()))).toEqual([courseA]);
    expect(ids(await inOrg(orgB, () => prisma.course.findMany()))).toEqual([courseB]);
    expect(ids(await inOrg(null, () => prisma.course.findMany()))).toEqual([courseM]);
  });

  it('findUnique of another tenant’s row behaves as missing', async () => {
    expect(await inOrg(orgA, () => prisma.course.findUnique({ where: { id: courseB } }))).toBeNull();
    expect(await inOrg(null, () => prisma.course.findUnique({ where: { id: courseA } }))).toBeNull();
    expect((await inOrg(orgA, () => prisma.course.findUnique({ where: { id: courseA } })))?.id).toBe(courseA);
  });

  it('counts are per tenant', async () => {
    expect(await inOrg(orgA, () => prisma.course.count())).toBe(1);
  });

  it('a caller cannot widen the scope by asking for another organizationId', async () => {
    const rows = await inOrg(orgA, () => prisma.course.findMany({ where: { organizationId: orgB } }));
    expect(rows).toEqual([]);
  });

  it('outside a request (seed, scripts) nothing is scoped', async () => {
    expect(await prisma.course.count()).toBe(3);
  });
});

describe('tenant guard: writes', () => {
  it('an unfiltered updateMany only touches the current tenant', async () => {
    await inOrg(orgA, () => prisma.course.updateMany({ data: { shortDescription: 'touched' } }));
    const b = await prisma.course.findUniqueOrThrow({ where: { id: courseB } });
    const a = await prisma.course.findUniqueOrThrow({ where: { id: courseA } });
    expect(a.shortDescription).toBe('touched');
    expect(b.shortDescription).toBeNull();
  });

  it('update/delete of another tenant’s row fails as not found', async () => {
    await expect(inOrg(orgA, () => prisma.course.update({ where: { id: courseB }, data: { title: 'hijack' } }))).rejects.toThrow();
    await expect(inOrg(orgA, () => prisma.course.delete({ where: { id: courseB } }))).rejects.toThrow();
    expect((await prisma.course.findUniqueOrThrow({ where: { id: courseB } })).title).toBe('b');
  });

  it('refuses to create a row in another tenant', async () => {
    const data = { title: 'x', slug: `x-${Math.random()}`, description: 'x'.repeat(12), thumbnail: 'https://x.dev/t.jpg', price: 0, duration: 1, instructorId };
    await expect(inOrg(orgA, () => prisma.course.create({ data: { ...data, organizationId: orgB } }))).rejects.toThrow(/Tenant guard/);
    await expect(inOrg(orgA, () => prisma.course.create({ data }))).rejects.toThrow(/Tenant guard/); // would become a marketplace row
    await expect(inOrg(null, () => prisma.course.create({ data: { ...data, organization: { connect: { id: orgA } } } }))).rejects.toThrow(/Tenant guard/);
    const ok = await inOrg(orgA, () => prisma.course.create({ data: { ...data, slug: `ok-${Math.random()}`, organizationId: orgA } }));
    expect(ok.organizationId).toBe(orgA);
  });

  it('enrollments are scoped the same way', async () => {
    await prisma.enrollment.create({ data: { userId: instructorId, courseId: courseB, price: 0, organizationId: orgB } });
    expect(await inOrg(orgA, () => prisma.enrollment.findMany())).toEqual([]);
    expect(await inOrg(orgA, () => prisma.enrollment.findUnique({ where: { userId_courseId: { userId: instructorId, courseId: courseB } } }))).toBeNull();
    await expect(inOrg(orgA, () => prisma.enrollment.create({ data: { userId: instructorId, courseId: courseA, price: 0, organizationId: orgB } }))).rejects.toThrow(/Tenant guard/);
  });
});
