# Project Status: Backend

**Last updated:** 2026-11-28 · **Assessed commit:** `4e28df2`
**System-wide status, scores and roadmap** live in the frontend repo: `PROJECT_STATUS.md`, `docs/ENTERPRISE_READINESS.md`, `docs/ENTERPRISE_ROADMAP.md` and `docs/audit/`. This file tracks backend-specific status only.

**Backend score:** 2.5 / 5 (confidence: high). **Security (system):** 1.0 / 5.

## Verified working
- Express 4.21 + Prisma 6.2 + PostgreSQL; Zod validation on all write bodies; uniform response envelope.
- Auth (signup/login, bcrypt, JWT), role guards, ownership checks on every authoring mutation.
- Courses, sections, lessons, publish, free enrollment, per-lesson progress.
- CI: `tsc --noEmit` + 22 Vitest/Supertest integration tests on Postgres 16. **22/22 passed** locally on 2026-11-28.

## Open backend issues (Critical / High)

| ID | Issue | Location |
|---|---|---|
| SEC-01 | Lesson `content` accepts any string (`javascript:` URLs), the source of the stored XSS | `src/controllers/subsection.controller.ts:15` |
| SEC-02 | `GET /api/courses/:id` returns all lesson content to anyone | `src/controllers/course.controller.ts:275` |
| SEC-04 | `isBanned` / `isActive` never enforced | `src/controllers/auth.controller.ts:77`, `src/middlewares/auth.ts:42` |
| SEC-05 | Instructor self-signup; instructors can set `featured` | `src/controllers/auth.controller.ts:14`, `course.controller.ts:18` |
| SEC-06 | Token accepted from body and raw header | `src/middlewares/auth.ts:28-31` |
| SEC-07 | In-memory global rate limit only; failed logins not recorded | `src/app.ts:33` |
| SEC-10 | 8 production advisories (critical `proxy-addr`; high express/body-parser, jws, path-to-regexp, zod) | `package-lock.json` |
| SEC-12 | `vercel-build` runs the demo seed in production | `package.json:12`, `prisma/seed.ts` |
| SEC-20 | No tenant model | `prisma/schema.prisma` |
| BUG-01 | No `orderBy` on sections/lessons | `src/controllers/course.controller.ts:275` |
| BUG-05 | Progress % stale after curriculum change; `completedAt` never set | `src/controllers/progress.controller.ts` |
| BUG-07 | Prisma P2002/P2025 and 413 surface as 500 | `src/middlewares/errorHandler.ts` |
| BUG-08 | Unvalidated query/path params → 500; unbounded `limit` | `src/controllers/course.controller.ts:112-162` |

## Change log
| Date | Change | By |
|---|---|---|
| 2026-11-28 | Read-only assessment; CLAUDE.md and this file added. No application code changed. | Claude Code |
