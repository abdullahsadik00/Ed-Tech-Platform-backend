// Session and token settings (SEC-03). Env flags are read at call time so tests
// and deploys can change them without code changes.

/** Access tokens are short-lived; the refresh cookie renews them. */
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
/** Legacy Bearer tokens (rollout only) keep the old 24h lifetime. */
export const LEGACY_TOKEN_TTL_SECONDS = 24 * 60 * 60;
export const REFRESH_TOKEN_TTL_DAYS = 30;
/** A refresh racing another refresh from the same device within this window is not treated as token theft. */
export const ROTATION_GRACE_MS = 30_000;

export const ACCESS_COOKIE = 'access_token';
export const REFRESH_COOKIE = 'refresh_token';
/** The refresh cookie is only ever sent to the auth endpoints. */
export const REFRESH_COOKIE_PATH = '/api/auth';

export const MIN_JWT_SECRET_LENGTH = 32;

export const jwtSecret = () => process.env.JWT_SECRET as string;

/**
 * While true, login/signup also return a 24h token in the JSON body and the API accepts
 * `Authorization: Bearer`, so a frontend still on the old localStorage flow keeps working
 * during rollout. Turn it off once the cookie-based frontend is deployed.
 */
export const legacyBearerEnabled = () => process.env.LEGACY_BEARER_TOKEN === 'true';

/** Secure cookies everywhere except local http development (override with COOKIE_SECURE). */
export const cookieSecure = () =>
  process.env.COOKIE_SECURE ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production';
