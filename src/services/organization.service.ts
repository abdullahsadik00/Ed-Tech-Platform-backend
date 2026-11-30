import { OrgRole, OrganizationType, Prisma } from '@prisma/client';
import prisma, { DbTransaction } from '../config/prisma';
import { CustomError } from '../utils/CustomError';
import { TenantContext } from '../middlewares/tenant';

const MEMBER_USER_SELECT = { id: true, firstName: true, lastName: true, email: true } as const;

/** Platform admins create organisations and name an existing account as the first owner. */
export async function createOrganization(input: { name: string; slug: string; type: OrganizationType; ownerEmail: string }) {
  const owner = await prisma.user.findUnique({ where: { email: input.ownerEmail }, select: { id: true } });
  if (!owner) {
    throw new CustomError(400, 'Validation failed', [{ field: 'ownerEmail', message: 'No account with this email' }]);
  }
  try {
    return await prisma.organization.create({
      data: {
        name: input.name,
        slug: input.slug,
        type: input.type,
        memberships: { create: { userId: owner.id, role: 'ORG_OWNER' } },
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new CustomError(409, 'An organization with this slug already exists');
    }
    throw error;
  }
}

export async function listOrganizations(page: number, limit: number) {
  const [items, total] = await Promise.all([
    prisma.organization.findMany({
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: { _count: { select: { memberships: { where: { status: 'ACTIVE' } }, courses: true } } },
    }),
    prisma.organization.count(),
  ]);
  return { items, pagination: { total, pages: Math.ceil(total / limit), page, limit } };
}

/** The organisations a user is an active member of, for the org switcher. */
export const myOrganizations = (userId: number) =>
  prisma.membership.findMany({
    where: { userId, status: 'ACTIVE' },
    orderBy: { createdAt: 'asc' },
    select: { role: true, organization: { select: { id: true, name: true, slug: true, type: true } } },
  });

export const listMembers = (organizationId: number) =>
  prisma.membership.findMany({
    where: { organizationId, status: 'ACTIVE' },
    orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, role: true, createdAt: true, user: { select: MEMBER_USER_SELECT } },
  });

const PRIVILEGED: OrgRole[] = ['ORG_OWNER', 'ORG_ADMIN'];

/** Only owners grant or remove owner/admin roles; admins manage teachers and learners. */
export function assertMayAssign(actor: TenantContext, role: OrgRole) {
  if (PRIVILEGED.includes(role) && actor.role !== 'ORG_OWNER') {
    throw new CustomError(403, 'Only organization owners can assign owner or admin roles');
  }
}

/** Fails if the change would leave the organisation without an active owner. */
async function assertKeepsAnOwner(tx: DbTransaction, organizationId: number, membershipId: number) {
  const owners = await tx.membership.count({ where: { organizationId, role: 'ORG_OWNER', status: 'ACTIVE', id: { not: membershipId } } });
  if (owners === 0) throw new CustomError(409, 'An organization must keep at least one owner');
}

/** Adds an existing account to the organisation, or reactivates a revoked membership. */
export async function addMember(actor: TenantContext, email: string, role: OrgRole) {
  assertMayAssign(actor, role);
  const user = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (!user) throw new CustomError(400, 'Validation failed', [{ field: 'email', message: 'No account with this email' }]);

  const existing = await prisma.membership.findUnique({
    where: { userId_organizationId: { userId: user.id, organizationId: actor.organizationId } },
  });
  if (existing?.status === 'ACTIVE') throw new CustomError(409, 'This person is already a member');

  return prisma.membership.upsert({
    where: { userId_organizationId: { userId: user.id, organizationId: actor.organizationId } },
    create: { userId: user.id, organizationId: actor.organizationId, role },
    update: { role, status: 'ACTIVE', revokedAt: null },
    select: { id: true, role: true, user: { select: MEMBER_USER_SELECT } },
  });
}

/** Loads a membership of the actor's organisation; another org's id is "not found". */
async function membershipInOrg(tx: DbTransaction, actor: TenantContext, membershipId: number) {
  const membership = await tx.membership.findUnique({ where: { id: membershipId } });
  if (!membership || membership.organizationId !== actor.organizationId || membership.status !== 'ACTIVE') {
    throw new CustomError(404, 'Member not found');
  }
  return membership;
}

export function changeMemberRole(actor: TenantContext, membershipId: number, role: OrgRole) {
  return prisma.$transaction(async (tx) => {
    const membership = await membershipInOrg(tx, actor, membershipId);
    assertMayAssign(actor, membership.role); // changing an owner/admin needs an owner
    assertMayAssign(actor, role);
    if (membership.role === 'ORG_OWNER' && role !== 'ORG_OWNER') await assertKeepsAnOwner(tx, actor.organizationId, membershipId);
    const updated = await tx.membership.update({
      where: { id: membershipId },
      data: { role },
      select: { id: true, role: true, user: { select: MEMBER_USER_SELECT } },
    });
    return { ...updated, previousRole: membership.role };
  });
}

export function revokeMember(actor: TenantContext, membershipId: number) {
  return prisma.$transaction(async (tx) => {
    const membership = await membershipInOrg(tx, actor, membershipId);
    assertMayAssign(actor, membership.role);
    if (membership.role === 'ORG_OWNER') await assertKeepsAnOwner(tx, actor.organizationId, membershipId);
    await tx.membership.update({ where: { id: membershipId }, data: { status: 'REVOKED', revokedAt: new Date() } });
    return { id: membershipId, revoked: true, userId: membership.userId, role: membership.role };
  });
}
