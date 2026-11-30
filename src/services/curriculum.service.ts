import { z } from 'zod';
import { CustomError } from '../utils/CustomError';

/** Body of a reorder request: every child id, in the new order. */
export const reorderSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1).max(500),
});

/**
 * A reorder must list each current child exactly once: no missing, extra,
 * duplicated or foreign ids (a foreign id could belong to another course or tenant).
 */
export function assertSameIds(ids: number[], current: number[], what: string) {
  const known = new Set(current);
  const ok = ids.length === current.length && new Set(ids).size === ids.length && ids.every((id) => known.has(id));
  if (!ok) throw new CustomError(400, `ids must list every ${what} exactly once`);
}
