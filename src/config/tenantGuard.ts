import { Prisma, PrismaClient } from '@prisma/client';
import { currentDbContext } from '../lib/requestContext';

/**
 * Second tenant-isolation layer (SEC-20), inside the database client.
 *
 * During a request, every operation on a tenant-owned model is limited to the
 * request's verified tenant, whatever the calling code wrote:
 * - Course and Enrollment carry organizationId directly;
 * - Section, SubSection, CourseProgress and SubSectionProgress belong to a course,
 *   and are scoped through that relation;
 * - reads, updates and deletes get the tenant condition ANDed into `where`, so a
 *   row from another tenant behaves as missing;
 * - creates must land in the request's tenant (checked against the parent course
 *   for child rows), or they throw.
 *
 * Outside a request (seed, scripts, tests) nothing is added; those are trusted
 * operator contexts. Nested relation reads (`include`) aren't intercepted; the
 * service-layer checks (assertInTenant) cover those, so both layers must fail for
 * data to leak.
 *
 * Prisma queries are lazy: the guard applies where a query is awaited, so await
 * queries inside the request, as handlers do.
 *
 * Why not Postgres RLS here: with Neon's transaction pooler the tenant variable must
 * be set inside a transaction per query. Under Prisma that wraps every query in its
 * own transaction (double round trips) and doesn't compose with interactive or batch
 * transactions. See docs/API.md, "Organisations".
 */

type Org = number | null;

/** How each guarded model reaches the tenant: the `where` fragment that scopes it. */
const SCOPE: Record<string, (org: Org) => Record<string, unknown>> = {
  Course: (org) => ({ organizationId: org }),
  Enrollment: (org) => ({ organizationId: org }),
  Section: (org) => ({ course: { is: { organizationId: org } } }),
  SubSection: (org) => ({ section: { is: { course: { is: { organizationId: org } } } } }),
  CourseProgress: (org) => ({ course: { is: { organizationId: org } } }),
  SubSectionProgress: (org) => ({ courseProgress: { is: { course: { is: { organizationId: org } } } } }),
};

export const TENANT_MODELS = new Set(Object.keys(SCOPE));

const WHERE_OPERATIONS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
  'count', 'aggregate', 'groupBy', 'update', 'updateMany', 'delete', 'deleteMany', 'upsert',
]);
const CREATE_OPERATIONS = new Set(['create', 'createMany', 'createManyAndReturn']);

export class TenantGuardError extends Error {
  constructor(message: string) {
    super(`Tenant guard: ${message}`);
    this.name = 'TenantGuardError';
  }
}

type Row = Record<string, unknown>;
const idOf = (row: Row, scalar: string, relation: string): number | undefined => {
  if (typeof row[scalar] === 'number') return row[scalar] as number;
  const connect = (row[relation] as { connect?: { id?: number } } | undefined)?.connect;
  return connect?.id;
};

/** Resolves the organisation a new row would belong to, using the unguarded base client. */
async function targetOrg(base: PrismaClient, model: string, row: Row): Promise<Org | undefined> {
  switch (model) {
    case 'Course':
    case 'Enrollment': {
      const connect = (row.organization as { connect?: { id?: number } } | undefined)?.connect?.id;
      if (connect !== undefined) return connect;
      return 'organizationId' in row ? ((row.organizationId as Org) ?? null) : null;
    }
    case 'Section':
    case 'CourseProgress': {
      const courseId = idOf(row, 'courseId', 'course');
      if (courseId === undefined) return undefined;
      return (await base.course.findUnique({ where: { id: courseId }, select: { organizationId: true } }))?.organizationId;
    }
    case 'SubSection': {
      const sectionId = idOf(row, 'sectionId', 'section');
      if (sectionId === undefined) return undefined;
      const section = await base.section.findUnique({ where: { id: sectionId }, select: { course: { select: { organizationId: true } } } });
      return section?.course.organizationId;
    }
    case 'SubSectionProgress': {
      const courseProgressId = idOf(row, 'courseProgressId', 'courseProgress');
      if (courseProgressId === undefined) return undefined;
      const cp = await base.courseProgress.findUnique({ where: { id: courseProgressId }, select: { course: { select: { organizationId: true } } } });
      return cp?.course.organizationId;
    }
  }
  return undefined;
}

async function assertCreateInTenant(base: PrismaClient, model: string, data: unknown, org: Org) {
  const rows = (Array.isArray(data) ? data : [data]) as Row[];
  for (const row of rows) {
    const target = await targetOrg(base, model, row ?? {});
    if (target !== org) {
      throw new TenantGuardError(`refusing to create ${model} outside the current tenant (${org ?? 'marketplace'})`);
    }
  }
}

/** ANDs the tenant condition into `where`, keeping the caller's conditions and unique fields. */
function scopedWhere(model: string, where: Row | undefined, org: Org) {
  const w = where ?? {};
  const existing = w.AND === undefined ? [] : Array.isArray(w.AND) ? w.AND : [w.AND];
  return { ...w, AND: [...existing, SCOPE[model](org)] };
}

export const tenantGuard = Prisma.defineExtension((client) => {
  const base = client as unknown as PrismaClient;
  return client.$extends({
    name: 'tenant-guard',
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const context = currentDbContext();
          if (!context || !TENANT_MODELS.has(model)) return query(args);

          const org = context.organizationId;
          const a = { ...(args as Row) };

          if (CREATE_OPERATIONS.has(operation)) {
            await assertCreateInTenant(base, model, a.data, org);
            return query(a);
          }
          if (WHERE_OPERATIONS.has(operation)) {
            if (operation === 'upsert') await assertCreateInTenant(base, model, a.create, org);
            a.where = scopedWhere(model, a.where as Row | undefined, org);
            return query(a);
          }
          // Any operation added to Prisma later is refused rather than run unscoped.
          throw new TenantGuardError(`operation ${operation} on ${model} is not tenant-aware`);
        },
      },
    },
  });
});
