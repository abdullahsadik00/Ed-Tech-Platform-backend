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

/**
 * Runs `fn` with no tenant context, so the database guard adds no organisation
 * filter. ONLY for a signed-in person acting on their own account across every
 * organisation they belong to (data export, account deletion), where every query
 * inside filters by that person's own user id. Never use it with ids from the request.
 */
export const runAsAccountOwner = <T>(fn: () => T): T => storage.exit(fn);
