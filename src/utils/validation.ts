import { z } from 'zod';

/**
 * An absolute https:// URL. Used for every user-supplied link that the frontend
 * renders as media (lesson content, thumbnails, preview videos).
 *
 * `z.string().url()` alone is not enough: it accepts `javascript:` and `data:` URLs,
 * which run script when placed in an iframe `src` (stored XSS, SEC-01).
 */
export const httpsUrl = z
  .string()
  .trim()
  .max(2048)
  .url()
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Must be an https:// URL');

/**
 * Keeps only the keys the client actually sent. Partial update schemas are built
 * from create schemas that carry `.default()`s, and Zod 4 applies those defaults
 * even inside `.partial()`. Without this, `PUT { title }` would silently reset
 * fields such as `language` or `isFree` to their defaults.
 */
export function onlyProvided<T extends Record<string, unknown>>(parsed: T, body: unknown): Partial<T> {
  const sent = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  return Object.fromEntries(
    Object.entries(parsed).filter(([key]) => Object.prototype.hasOwnProperty.call(sent, key))
  ) as Partial<T>;
}
