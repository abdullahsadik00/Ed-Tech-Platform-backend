/**
 * Privacy policy / terms version the frontend shows (src/config/legal.ts there).
 * Signup records the version a person agreed to.
 */
export const CURRENT_TERMS_VERSION = '2026-11-30';

/** How long records are kept (SEC-17). The privacy policy states the same numbers. */
export const RETENTION = {
  loginHistoryDays: 90,
  auditLogDays: 365,
  /** Revoked or expired sessions are kept this long for investigating incidents. */
  endedSessionDays: 30,
} as const;
