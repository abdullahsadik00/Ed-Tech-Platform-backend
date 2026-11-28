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
