import { AsyncLocalStorage } from 'async_hooks';

/**
 * Per-request data-access context, carried across awaits with AsyncLocalStorage.
 * `organizationId` is the verified tenant (null = marketplace). It's set only by
 * the tenantContext middleware, from an ACTIVE membership.
 */
export type DbContext = { organizationId: number | null };

const storage = new AsyncLocalStorage<DbContext>();

/** Runs `fn` (and everything it awaits) with this tenant context. */
export const runWithDbContext = <T>(context: DbContext, fn: () => T): T => storage.run(context, fn);

/** The current request's context, or undefined outside a request (scripts, seed, tests). */
export const currentDbContext = (): DbContext | undefined => storage.getStore();
