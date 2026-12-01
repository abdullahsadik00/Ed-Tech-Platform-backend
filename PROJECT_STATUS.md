# Project Status: Backend

**Last updated:** 2026-11-30 · Phase 0, Phase 1 and Phase 2 multi-tenancy merged to `main` (BE #1, #2). E2E in CI merged (#4). **On branch:** `feature/privacy-baseline` (SEC-17).
**System-wide status, scores and roadmap** live in the frontend repo: `PROJECT_STATUS.md`, `docs/ENTERPRISE_READINESS.md`, `docs/ENTERPRISE_ROADMAP.md` and `docs/audit/`. This file tracks backend-specific status only.

**Backend score:** 3.0 / 5 after Phase 1 (confidence: high). **Security (system):** 2.0, capped by SEC-20 (tenancy); all other audit Highs are closed.

## Phase 0 (on branch `feature/enterprise-hardening`, not yet merged)

| Commit | Change |
|---|---|
| `ef53aad` | Id and catalog-query validation (400s instead of 500s), `limit ≤ 50`, Prisma/body-parser errors mapped to 404/409/400/413, enrollment race → 409 |
| `ec110d6` | Banned and deactivated accounts blocked at login (403) and on every request (401) (SEC-04) |
| `5280b92` | https-only media URLs (SEC-01); lesson content gated by entitlement with a `locked` flag (SEC-02); curriculum ordered (BUG-01); read-only `npm run report:unsafe-media` |
| `e818c71` | Demo seed on Vercel only when `DEMO_MODE=true` (SEC-12) |
| `9adecfa` | express 4.22.3, jws 3.2.3, zod 4.6; partial updates keep unsent fields; CI `npm audit --audit-level=high` |

**Tests executed 2026-11-28 (clean `npm ci`, Postgres 16):** `tsc` ✅ · audit gate ✅ · **64/64** integration tests ✅ (was 22). The new security tests fail on the pre-Phase-0 code (16 of 20), so they guard real regressions.

**API contract changes** (documented in `docs/API.md`):
- invalid ids or filters → 400
- `limit` > 50 → 400
- lesson `content`/`downloadUrl`/`transcript` may be `null`, with a new `locked` flag
- disabled-account login → 403
- malformed JSON → 400; oversize → 413

**Deploy note:** set `DEMO_MODE=true` on the public demo Vercel project if it should keep resetting demo data. Never set it where real users exist.

## Phase 1 (on branch, not yet merged)

| Commit | Change |
|---|---|
| `e8aece1` | httpOnly cookie sessions (`Session` table), refresh rotation with replay detection, `/auth/me`, `/refresh`, `/logout`, `/logout-all`, CSRF Origin check, HS256 pinned, `JWT_SECRET` ≥ 32, legacy Bearer behind `LEGACY_BEARER_TOKEN` |
| `e661ba8` | Postgres-backed rate limits (login per account and IP, signup, refresh); failed-login audit; timing-safe unknown email |
| `00fa193` | Forgot/reset/change password, email verification, password policy and breach check, bcrypt 12 with upgrade; Resend mailer |
| `77a5303`, `19603a9` | Instructor applications with admin review; signup always STUDENT; featuring admin-only; `npm run admin:grant` |

**Tests executed 2026-11-28 (clean `npm ci`, Postgres 16):** `tsc` ✅ · audit gate ✅ · **125/125** ✅.

**Breaking API change:** login/signup no longer return `token`, unless `LEGACY_BEARER_TOKEN=true`. Clients must send cookies (`credentials: 'include'`). Full details in `docs/API.md`; the rollout order is in the frontend repo's `PROJECT_STATUS.md`.

**New env vars:**
- `JWT_SECRET`: must be ≥ 32 characters, or the server won't start.
- `APP_URL`: frontend URL for links in emails.
- `RESEND_API_KEY`, `EMAIL_FROM`: the email provider.
- `LEGACY_BEARER_TOKEN`: rollout window only.
- `COOKIE_SECURE`, `TRUST_PROXY`, `PASSWORD_BREACH_CHECK`: optional overrides.

See `.env.example`.

**Migrations (all additive):**
- `auth_sessions`
- `rate_limit_buckets`
- `email_verification_expiry`
- `instructor_applications`: includes a hand-written partial unique index; see the note in `schema.prisma`.

## Phase 2, step 1: tenancy foundation (branch `feature/multi-tenancy`, stacked on `feature/enterprise-hardening`)

| Commit | Change |
|---|---|
| `9c49708` | `Organization`, `Membership` (org roles), nullable `organizationId` on Course and Enrollment (`RESTRICT` on delete); verified `X-Org-Id` tenant context; tenant-scoped courses, curriculum, enrollment and progress |
| `7095f89` | Org management endpoints; 34-case cross-tenant isolation matrix |
| `dbb47f3` | Global rate limit answers in the JSON envelope |

**Tests executed 2026-11-29:**
- **Integration:** **160/160**, including the isolation matrix. Mutation check: removing tenant filters fails 4 (listing) and 13 (single course) tests.
- **Browser e2e** through the prod-like stack: tenancy **14/14**, Phase 1 regression **18/18**.

**Migration:** `multi_tenancy`, additive. Existing rows stay `organizationId = null`, which is the marketplace, so behaviour is unchanged.

**Structured logging (done):** pino/pino-http JSON logs.
- One line per request: request id, method, path, status, latency, user and org.
- `X-Request-Id` is returned on every response, and a safe upstream id is reused.
- Cookies, `Authorization`, `Set-Cookie`, password and token fields are redacted. Query strings are never logged.
- Unexpected errors are logged with the request id.
- Tests: `tests/logging.test.ts` (4).

**Audit log (done, SEC-13):**
- Append-only `AuditLog`, with a trigger blocking updates and no foreign keys, so it survives deletions.
- Records org, membership, invitation, instructor-review, course publish/feature, password and logout-all events, and `admin:grant`.
- Admin and org-scoped read endpoints.
- Tests: `tests/audit.test.ts` (12).

**Email invitations (done, backend):**
- Single-use hashed tokens, valid 7 days; only the invited email can accept; same role rules as adding members; resend and revoke.
- New `Invitation` model (additive migration).
- Tests: `tests/invitations.test.ts` (13).
- The frontend invite page is still to come.

**Second isolation layer (done):** the Prisma tenant guard (`src/config/tenantGuard.ts`) with per-request `AsyncLocalStorage` context. It scopes Course, Enrollment, Section, SubSection, CourseProgress and SubSectionProgress, and refuses creates outside the tenant. Tests: `tests/tenantGuard.test.ts` (9).

Mutation check:
- Service-layer filters disabled: the isolation matrix still passes **34/34** on the guard alone.
- Both layers disabled: it fails.

Postgres RLS was evaluated and deferred, because the transaction pooler forces a per-query transaction under Prisma. See `docs/API.md`.

**Not yet done:**
- Guardian links
- Seat licences, cohorts and org reports



| ID | Issue | Location |
|---|---|---|
| SEC-20 | No tenant model (High for B2B) | `prisma/schema.prisma` |
| SEC-13 | Audit log: done on `feature/multi-tenancy` (append-only, admin and org views) | — |
| BUG-05 | Progress % stale after curriculum change; `completedAt` never set | `src/controllers/progress.controller.ts` |
| BUG-06 | Unpublishing locks enrolled learners out | `src/controllers/course.controller.ts` |
| — | Signup reveals whether an email is registered (kept for UX; rate limited) | `src/controllers/auth.controller.ts` |

## Change log
| Date | Change | By |
|---|---|---|
| 2026-12-01 | `feature/coaching-pitch-kit` (from the office-hours memo): `GET /api/courses/:courseId/learners`, so course managers see who finished which lesson (emails only for org courses). `npm run demo:centre` seeds the "Sharma Classes" demo. Tests 220 → 228. | Claude Code |
| 2026-11-30 | `feature/privacy-baseline` (SEC-17). Additive migration: `User.termsAcceptedAt/termsVersion/deletedAt` and retention indexes. Signup requires and records consent. New endpoints `PATCH /api/account/profile`, `GET /api/account/export` and `POST /api/account/delete` (anonymising, password-confirmed, last-owner guard). Retention sweep (90-day sign-ins, 365-day audit, 30-day ended sessions) runs as a script and in the background. Tests 208 → 220; export cross-tenant behaviour mutation-checked. **Breaking:** signup without `acceptTerms` is now a 400, so deploy the frontend first. | Claude Code |
| 2026-11-30 | `feature/e2e-ci`: CI also runs the frontend's Playwright suite against this backend; CodeQL, Dependabot, least-privilege token, push CI limited to `main`, `SECURITY.md`. No API or schema change. | Claude Code |
| 2026-11-30 | Merged #1 and #2 to `main`. `feature/curriculum-reorder`: `PUT /api/courses/:courseId/sections/order` and `PUT /api/sections/:sectionId/subsections/order`, one transaction each, owner and tenant checked. Tests 201 → 208. | Claude Code |
| 2026-11-28 | Phase 1 identity hardening (5 commits); tests 64 → 125. | Claude Code |
| 2026-11-28 | Phase 0 backend fixes (5 commits); tests 22 → 64. | Claude Code |
| 2026-11-28 | Read-only assessment; CLAUDE.md and this file added. No application code changed. | Claude Code |
