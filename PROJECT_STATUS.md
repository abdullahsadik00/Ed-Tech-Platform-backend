# Project Status: Backend

**Last updated:** 2026-11-28 (after Phase 0) · **Assessed commit:** `4e28df2` + Phase 0 branch
**System-wide status, scores and roadmap** live in the frontend repo: `PROJECT_STATUS.md`, `docs/ENTERPRISE_READINESS.md`, `docs/ENTERPRISE_ROADMAP.md` and `docs/audit/`. This file tracks backend-specific status only.

**Backend score:** 2.5 / 5 (confidence: high). **Security (system):** 1.0 → 2.0 / 5 once Phase 0 is merged.

## Phase 0 (on branch `claude/modest-galileo-v95hgu`, not yet merged)

| Commit | Change |
|---|---|
| `f369dcb` | Id and catalog-query validation (400s instead of 500s), `limit ≤ 50`, Prisma/body-parser errors mapped to 404/409/400/413, enrollment race → 409 |
| `1ffc159` | Banned and deactivated accounts blocked at login (403) and on every request (401) (SEC-04) |
| `d7cdaa8` | https-only media URLs (SEC-01); lesson content gated by entitlement with a `locked` flag (SEC-02); curriculum ordered (BUG-01); read-only `npm run report:unsafe-media` |
| `b094d09` | Demo seed on Vercel only when `DEMO_MODE=true` (SEC-12) |
| `591889d` | express 4.22.3, jws 3.2.3, zod 4.6; partial updates keep unsent fields; CI `npm audit --audit-level=high` |

**Tests executed 2026-11-28 (clean `npm ci`, Postgres 16):** `tsc` ✅ · audit gate ✅ · **64/64** integration tests ✅ (was 22). The new security tests fail on the pre-Phase-0 code (16 of 20), so they guard real regressions.

**API contract changes** (documented in `docs/API.md`):
- invalid ids or filters → 400
- `limit` > 50 → 400
- lesson `content`/`downloadUrl`/`transcript` may be `null`, with a new `locked` flag
- disabled-account login → 403
- malformed JSON → 400; oversize → 413

**Deploy note:** set `DEMO_MODE=true` on the public demo Vercel project if it should keep resetting demo data. Never set it where real users exist.

## Open backend issues (Critical / High)

| ID | Issue | Location |
|---|---|---|
| SEC-03 | Stateless 24h JWT; no refresh, revocation or logout endpoint | `src/controllers/auth.controller.ts` |
| SEC-05 | Instructor self-signup; instructors can set `featured` | `src/controllers/auth.controller.ts:14`, `course.controller.ts` |
| SEC-06 | Token accepted from body and raw header | `src/middlewares/auth.ts` |
| SEC-07 | In-memory global rate limit only; failed logins not recorded | `src/app.ts` |
| SEC-20 | No tenant model | `prisma/schema.prisma` |
| BUG-05 | Progress % stale after curriculum change; `completedAt` never set | `src/controllers/progress.controller.ts` |
| BUG-06 | Unpublishing locks enrolled learners out | `src/controllers/course.controller.ts` |

## Change log
| Date | Change | By |
|---|---|---|
| 2026-11-28 | Phase 0 backend fixes (5 commits); tests 22 → 64. | Claude Code |
| 2026-11-28 | Read-only assessment; CLAUDE.md and this file added. No application code changed. | Claude Code |
