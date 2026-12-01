# API Reference — Ed-Tech Platform Backend

Base URL: `http://localhost:3000`

All responses follow one of two shapes:
- **Success:** `{ "success": true, "data": { ... } }`
- **Error:** `{ "hasError": true, "message": "...", "errors": [] }`

**Authentication is cookie-based.** Login and signup set two httpOnly cookies; send them with every request (`credentials: 'include'`). The browser frontend calls the API same-origin through its `/api` rewrite.

| Cookie | Lifetime | Attributes | Purpose |
|---|---|---|---|
| `access_token` | 15 min | HttpOnly, Secure (prod), SameSite=Lax, Path=/api | Authenticates requests; the session is checked on every request |
| `refresh_token` | 30 days | HttpOnly, Secure (prod), SameSite=Strict, Path=/api/auth | Single use; exchanged at `POST /api/auth/refresh` for new cookies |

`Authorization: Bearer` is accepted **only** while the server runs with `LEGACY_BEARER_TOKEN=true` (rollout window). Tokens in the request body or in a raw `Authorization` header are never accepted.

**CSRF:** state-changing requests (`POST/PUT/PATCH/DELETE`) whose `Origin` isn't in `CLIENT_URL`, or that carry `Sec-Fetch-Site: cross-site`, are rejected with `403`.

**Ids in paths** (`:id`, `:courseId`, `:sectionId`, `:subSectionId`) must be positive integers. Anything else returns `400` with `errors: [{ "field": "<param>", ... }]`.

**Media URLs** (`content`, `thumbnail`, `previewVideo`) must be absolute `https://` URLs. Other schemes (`http:`, `javascript:`, `data:` …) return `400`.

**Partial updates** (`PUT`) change only the fields sent. Omitted fields keep their stored values.

---

## Health

- `GET /api/health`: liveness. Always `200` while the process runs.
- `GET /api/ready`: readiness. Runs `SELECT 1`; `200 { status: 'ready', database: 'ok', latencyMs }`, or `503` with no internal details. Point uptime monitors and deploy checks here.

Every response carries `X-Request-Id`; quote it when reporting a problem.

---

## Authentication

### POST /api/auth/signup

Creates a **student** account, starts a session (sets cookies) and emails a verification link. Rate limit: 10 per hour per IP.

**Request body:**
```json
{ "firstName": "Aanya", "lastName": "Sharma", "email": "aanya@example.com", "password": "at-least-10-chars", "role": "STUDENT", "acceptTerms": true, "termsVersion": "2026-11-30" }
```

- `acceptTerms`: **required, must be `true`** (since 2026-11-30). Agreement to the terms and privacy policy, including parent or guardian consent for under-18s. The time and `termsVersion` (the version the page showed) are stored on the user.

- `password`: 10+ characters, at most 72 bytes, and not in known breaches (Have I Been Pwned, k-anonymity; skipped if that service is unreachable).
- `role`: optional, `STUDENT` (default) or `INSTRUCTOR`. **`INSTRUCTOR` does not grant the role.** It opens a pending instructor application for an admin to review. `ADMIN` is rejected.

**Response 201:**
```json
{
  "success": true,
  "data": {
    "user": { "id": 1, "email": "aanya@example.com", "firstName": "Aanya", "lastName": "Sharma", "role": "STUDENT", "isEmailVerified": false },
    "instructorApplication": { "status": "PENDING" }
  }
}
```
`instructorApplication` appears only when `role: "INSTRUCTOR"` was sent. With `LEGACY_BEARER_TOKEN=true`, `data.token` (24h) is also returned.

---

### POST /api/auth/login

Starts a session (sets cookies). Response body as for signup (`user`, plus `token` in legacy mode).

**Errors:**
- `401` for a wrong email or password.
- `403 "This account has been disabled"` when the password is correct but the account is banned or deactivated.
- `429` after 10 failed attempts per account or 30 per IP in 15 minutes. Successful logins don't count.

Failed attempts on existing accounts are recorded in `LoginHistory` with a `failureReason`.

### GET /api/auth/me

The signed-in user (`{ user }`). `401` without a valid session. The SPA calls this on load.

### POST /api/auth/refresh

Exchanges the `refresh_token` cookie for new `access_token` and `refresh_token` cookies (rotation). Returns `{ user }`.

- Replaying an already-used refresh token after a 30-second grace window **revokes the session**, because it signals theft. Within the window (two tabs refreshing at once) a new access cookie is issued without rotating again.
- `401` (and cleared cookies) when the token is missing, invalid, expired or revoked.
- Rate limit: 30 per 15 minutes per session.

### POST /api/auth/logout

Revokes the current session and clears the cookies. Works with just the refresh cookie, e.g. after the access cookie expired.

### POST /api/auth/logout-all

Requires a session. Revokes every session of the user on all devices. Returns `{ revokedSessions }`.

### POST /api/auth/forgot-password

`{ "email": "..." }`. The same `200` response whether or not the account exists. Emails a single-use reset link (`<APP_URL>/reset-password?token=...`) valid for 30 minutes; a newer link invalidates older ones. `503` if no email provider is configured. Rate limit: 10 per hour per IP and 3 per hour per address.

### POST /api/auth/reset-password

`{ "token": "...", "password": "..." }`. Sets the new password (same policy as signup), signs out **every** session, and marks the email verified. `400` for an invalid, expired or used token.

### POST /api/auth/password

Requires a session. `{ "currentPassword": "...", "newPassword": "..." }`. `400` with `field: "currentPassword"` if it's wrong. On success, other sessions are signed out and the current one stays.

### POST /api/auth/verify-email

`{ "token": "..." }` from the verification email (valid 24 hours, single use). `400` if invalid or expired.

### POST /api/auth/resend-verification

Requires a session. Emails a new verification link, or returns `{ alreadyVerified: true }`. `503` if no email provider is configured.

---

## Your account (privacy)

The signed-in person's own account. There are no ids in the path; it's always "me".

### PATCH /api/account/profile

Updates any of `firstName`, `lastName` (2–50 characters), `bio` (up to 1000; `null` or `""` clears it) and `avatar` (an https URL; `null` or `""` clears it). Only the fields sent change. Any other field (for example `email` or `role`) is a 400. Returns `{ user }`, with the same shape as `/api/auth/me`.

### GET /api/account/export

Everything the platform holds about you, across every organisation you belong to, as a JSON download (`Content-Disposition: attachment`, `Cache-Control: no-store`). Covered:
- account, profile and organisations;
- enrolments, progress, reviews, certificates and notes;
- teaching applications and courses taught;
- invitations you sent;
- sessions, sign-in history and your own audit events.

Never included: password and token hashes, refresh-token hashes and device push tokens. Each export is written to the audit log. Rate limit: 5 per hour.

### POST /api/account/delete

```json
{ "password": "current password", "confirm": "DELETE" }
```

Deletes the account by **anonymising** it, in one transaction:
- **Removed:** sessions (everywhere), sign-in history, device tokens, notifications, notes, bookmarks, certificates, the profile and teaching applications.
- **Revoked:** organisation memberships, and pending invitations addressed to the person.
- **Anonymised:** the name becomes "Deleted user", the email becomes an undeliverable placeholder (so the address can sign up again), and the account is disabled.
- **Kept:** courses they published, enrolments and progress, so other people's records stay valid. Audit entries are kept for their retention period and hold ids only.

Clears the session cookies.

Errors:
- `400`: wrong password, or `confirm` isn't `DELETE`;
- `409`: you're the only active owner of an organisation (make someone else an owner first);
- `429`: after 5 failed attempts in 15 minutes.

### Retention

`npm run retention:sweep` deletes:
- sign-in history older than 90 days;
- audit entries older than 365 days;
- sessions that expired or were revoked more than 30 days ago;
- stale rate-limit buckets.

The API also runs the sweep in the background after a sign-in, at most every 6 hours per instance, so no scheduler is required. The numbers are in `src/config/legal.ts` and in the privacy policy.

---

## Instructor applications

Accounts start as students. Teaching requires an approved application.

### POST /api/instructor-applications

Requires a session (student). `{ "motivation": "20–2000 chars", "expertise": "optional, ≤500 chars" }` → `201`.
- `409` if the user already has a pending application.
- `409` if the user is already an instructor or admin.

### GET /api/instructor-applications/me

The caller's most recent application (`status`, `reviewNote`, `reviewedAt`, …) or `null`.

### GET /api/admin/instructor-applications  *(ADMIN)*

Query: `status` (`PENDING` default \| `APPROVED` \| `REJECTED`), `page`, `limit` (≤ 50). Returns `{ items, pagination }`. Each item includes the applicant (`email`, `isEmailVerified`, …) and the reviewer.

### POST /api/admin/instructor-applications/:id/approve | /reject  *(ADMIN)*

Optional `{ "note": "..." }`. Approval promotes the applicant to `INSTRUCTOR` straight away (no re-login needed).
- `409` if the application was already decided (concurrent decisions: one wins).
- `404` if the application doesn't exist.

The first admin is created out of band: `npm run admin:grant -- <email>`.

---

## Organisations (multi-tenancy)

Every request runs in a **tenant context**:
- **No `X-Org-Id` header:** the public **marketplace** (courses with no organisation).
- **`X-Org-Id: <id>`:** that **organisation**, but only if the signed-in user has an **active membership**.
  - Malformed header: `400`.
  - No session: `401`.
  - Not a member, or no such org: `404 "Organization not found"`. The two are indistinguishable.
  - Platform admins get no implicit access.

Tenant scoping applies to courses, curriculum, enrollments and progress:
- A course outside the current tenant answers `404`, exactly like a missing one.
- New courses take the tenant from the header. An `organizationId` in the body is ignored.
- The catalog, `/api/courses/mine` and `/api/enrollments/me` list only the current tenant's data.

**Defence in depth.** Isolation is enforced twice:
1. **Service layer:** central scoping helpers (`src/services/tenant.service.ts`).
2. **Database client:** a Prisma extension (`src/config/tenantGuard.ts`) adds the tenant condition to every query on `Course`, `Enrollment`, `Section`, `SubSection`, `CourseProgress` and `SubSectionProgress` during a request, and rejects creates outside the tenant.

Each layer alone passes the full isolation matrix.

Postgres row-level security was evaluated and not adopted for now: Neon's transaction pooler forces a per-query transaction under Prisma (double round trips), which doesn't compose with interactive or batch transactions.

**Roles.** `User.role` is the *platform* role. Organisation roles live on memberships:

| Org role | Can |
|---|---|
| `ORG_OWNER` | Everything below, and grant or remove owner/admin. The last owner can't be removed or demoted. |
| `ORG_ADMIN` | Manage every org course; add, update or remove teachers and learners |
| `TEACHER` | Create courses in the org and manage their own |
| `LEARNER` | Browse and enrol in the org's courses |

### GET /api/organizations/mine
The signed-in user's active memberships: `[{ role, organization: { id, name, slug, type } }]`. Used by the org switcher.

### GET /api/org/members · POST /api/org/members · PATCH /api/org/members/:id · DELETE /api/org/members/:id
Requires `X-Org-Id`, plus `ORG_OWNER` or `ORG_ADMIN`.
- **Add:** `POST { email, role }` adds an existing account, or reactivates a revoked membership. `409` if they're already a member.
- **Change role:** `PATCH { role }`.
- **Remove:** `DELETE` revokes the membership. Access ends on the member's next request.

Only owners can assign or change owner/admin roles (`403` otherwise). A membership id from another org answers `404`.

### Invitations

People without an account can be invited by email.
- **Tokens:** single use, valid for 7 days. Only a SHA-256 of the token is stored.
- **Who can accept:** only the account with the invited email address.
- **Role rules:** the same as `POST /api/org/members`.

| Endpoint | Who | Notes |
|---|---|---|
| `POST /api/org/invitations { email, role }` | org owner/admin | Emails `<APP_URL>/invite?token=…`. Re-inviting replaces the earlier invitation. `409` if already a member; `503` if no email provider. |
| `GET /api/org/invitations` | org owner/admin | Pending invitations (never tokens) |
| `DELETE /api/org/invitations/:id` | org owner/admin | Revoke. Another org's id answers `404`. |
| `GET /api/invitations/preview?token=` | anyone with the link | `{ organization: { name, type }, role, email, expiresAt }`, for the invite page |
| `POST /api/invitations/accept { token }` | signed in | `403` if the account's email differs from the invitation; `404` for used, revoked or expired links. Creates or reactivates the membership with the invited role. |

### GET /api/admin/organizations · POST /api/admin/organizations  *(platform ADMIN)*
`POST { name, slug, type, ownerEmail }` creates an organisation with an existing account as `ORG_OWNER`.
- `type`: `SCHOOL` \| `UNIVERSITY` \| `COMPANY` \| `TRAINING_PROVIDER` \| `OTHER`.
- `slug` must be unique (`409` if taken).

`GET` lists organisations with member and course counts.

---

## Audit log

An append-only record of privileged and security-relevant actions (who, what, which entity, which org, IP, user agent, when). Recorded actions:
- **Organisations:** org created.
- **Members:** added, role changed (from → to), revoked.
- **Invitations:** created, revoked, accepted.
- **Instructor applications:** approved or rejected.
- **Courses:** published or unpublished, featuring changed.
- **Accounts:** password changed or reset, logout on all devices.
- **Operator scripts:** `admin:grant` role grants.

Entries never contain passwords or tokens. A database trigger rejects updates. A failed audit write is reported to the server log and never fails the user's action.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /api/admin/audit-logs?action=&actorId=&organizationId=&page=&limit=` | platform ADMIN | Every entry, newest first, `limit` ≤ 50 |
| `GET /api/org/audit-logs?action=&actorId=&page=&limit=` | org owner/admin | The current organisation only, whatever `organizationId` is passed |

---

## Courses

### GET /api/courses

List all published courses. Public endpoint.

**Query params:**
| Param | Type | Description |
|-------|------|-------------|
| page | integer ≥ 1 | Page number (default: 1) |
| limit | integer 1–50 | Results per page (default: 10, **max 50**) |
| level | string | `BEGINNER` \| `INTERMEDIATE` \| `ADVANCED` \| `EXPERT` |
| search | string ≤ 100 chars | Case-insensitive match on title + description |
| featured | `true` \| `false` | Filter featured courses |
| tags, subjects | comma-separated ids | e.g. `tags=1,4` |

Invalid values return `400` with the offending field in `errors[]`.

**Response 200:**
```json
{
  "success": true,
  "data": {
    "courses": [
      {
        "id": 1, "title": "React Fundamentals", "slug": "react-fundamentals-1719100000000",
        "price": "0", "level": "BEGINNER", "published": true,
        "instructor": { "id": 2, "firstName": "Ravi", "lastName": "Kumar" },
        "_count": { "enrollments": 45, "reviews": 12 }
      }
    ],
    "pagination": { "total": 45, "pages": 5, "page": 1, "limit": 10 }
  }
}
```

---

### GET /api/courses/mine

Instructor's own courses (all statuses including drafts). Requires `INSTRUCTOR` or `ADMIN` role.

---

### GET /api/courses/:id

Single course detail with sections, lessons and reviews. Public endpoint; send the bearer token to get entitled content.

- Sections and lessons are ordered by `order`, then creation order.
- **Lesson content is gated.** `content`, `downloadUrl` and `transcript` are returned only to the course's instructor, admins, and users with an `ACTIVE` or `COMPLETED` enrollment, or for lessons whose lesson or section has `isFree: true`. For everyone else these fields are `null` and the lesson has `"locked": true`. Every lesson carries `locked`.
- Drafts return `404` except to their instructor and admins.

**Response 200:**
```json
{
  "success": true,
  "data": {
    "id": 1, "title": "React Fundamentals", "description": "...",
    "sections": [
      {
        "id": 1, "title": "Introduction", "order": 1,
        "subSections": [
          { "id": 1, "title": "What is React?", "duration": 5, "order": 1,
            "type": "VIDEO", "isFree": false, "content": null, "locked": true }
        ]
      }
    ],
    "instructor": { "firstName": "Ravi", "bio": "..." },
    "_count": { "enrollments": 45 }
  }
}
```

---

### POST /api/courses

Create a new course. Requires `INSTRUCTOR` or `ADMIN` role.

**Request body:**
```json
{
  "title": "React Fundamentals",
  "description": "A comprehensive introduction to React 18",
  "shortDescription": "Learn React from scratch",
  "thumbnail": "https://example.com/thumbnail.jpg",
  "price": 0,
  "level": "BEGINNER",
  "language": "English",
  "duration": 120
}
```

Course starts as DRAFT (`published: false`). Slug is auto-generated from title + timestamp.

---

### PUT /api/courses/:id

Update course details. Requires ownership (instructorId must match req.user.id) or ADMIN.

`featured` can only be set by admins, on create or update; others get `403 "Only admins can feature courses"`.

---

### PUT /api/courses/:id/publish

Toggle course published status. Sets `published = true` and `publishedAt = now()`. Course must have at least one section with one subsection.

**Response 200:**
```json
{ "success": true, "data": { "id": 1, "published": true, "publishedAt": "2026-06-23T..." } }
```

---

### POST /api/courses/:courseId/enroll

Enroll the authenticated user in a course.

- Free courses (price = 0) enroll immediately.
- Paid courses: returns 402 in Phase 1 ("Payment required — coming soon").
- Duplicate enrollment returns 409.

**Response 201:**
```json
{
  "success": true,
  "data": { "id": 5, "courseId": 1, "userId": 3, "status": "ACTIVE", "enrolledAt": "..." }
}
```

---

### GET /api/courses/:courseId/enrollment

Check if the authenticated user is enrolled in a course.

**Response 200:**
```json
{ "success": true, "data": { "enrolled": true, "enrollment": { "id": 5, "status": "ACTIVE" } } }
```

---

## Sections

### GET /api/courses/:courseId/learners

For the people who manage a course: its teacher, or the organisation's owners and admins. Platform admins can also see marketplace courses. Lists the enrolled learners, how far each has got, and which lessons they finished. Query: `page` (default 1) and `limit` (1–100, default 50).

```json
{
  "success": true,
  "data": {
    "course": { "id": 12, "title": "Class 10 Maths: Batch A" },
    "lessons": [{ "id": 40, "title": "Linear equations", "section": "Week 1: Algebra" }],
    "learners": [{
      "userId": 7, "name": "Diya Nair", "email": "diya@example.com", "status": "ACTIVE",
      "enrolledAt": "…", "lastActivity": "…",
      "completedLessons": 5, "totalLessons": 6, "progress": 83, "completedLessonIds": [40, 41, 42, 43, 44]
    }],
    "pagination": { "total": 12, "page": 1, "limit": 50, "pages": 1 }
  }
}
```

- **Progress** is computed from finished lessons that still exist, so it's always current.
- **`email`** is included only for organisation courses, whose managers already see their members' emails. A marketplace instructor sees names only.
- **Errors:** `403` if you don't manage the course; `404` if the course isn't in the current organisation.

---

### POST /api/courses/:courseId/sections

Add a section to a course. Requires ownership.

**Request body:**
```json
{ "title": "Getting Started", "description": "Introduction section", "order": 1, "isFree": false }
```

---

### PUT /api/sections/:id

Update section title, description, order, isPublished, isFree.

---

### DELETE /api/sections/:id

Delete section and cascade-delete all its subsections.

---

### PUT /api/courses/:courseId/sections/order

Reorder all of a course's sections in one transaction. Course owner, or an org owner or admin for org courses.

**Request body:** every section id of the course, exactly once, in the new order.
```json
{ "ids": [12, 10, 11] }
```

**Response:** `{ "success": true, "data": [{ "id": 12, "order": 0 }, { "id": 10, "order": 1 }, { "id": 11, "order": 2 }] }`

**Errors:** `400` if an id is missing, repeated or belongs to another course (nothing is changed); `403` not your course; `404` course not found in the current organisation.

---

### POST /api/sections/:sectionId/subsections

Add a video lesson to a section.

**Request body:**
```json
{
  "title": "What is React?",
  "description": "Overview of the React library and component model",
  "type": "VIDEO",
  "content": "https://www.youtube.com/embed/SqcY0GlETPk",
  "duration": 8,
  "order": 1,
  "isFree": true
}
```

**`type` values:** `VIDEO` | `DOCUMENT` | `AUDIO` | `PRESENTATION` | `INTERACTIVE` (the v1 course editor offers `VIDEO` and `DOCUMENT`).

---

### PUT /api/subsections/:id

Update subsection fields.

---

### DELETE /api/subsections/:id

Delete subsection.

---

### PUT /api/sections/:sectionId/subsections/order

Reorder all lessons of a section in one transaction. Same body, response and errors as the section reorder above, with lesson ids.

---

## Enrollments

### GET /api/enrollments/me

Get all active enrollments for the authenticated user with course info and progress percentage.

**Response 200:**
```json
{
  "success": true,
  "data": [
    {
      "id": 5,
      "course": { "id": 1, "title": "React Fundamentals", "thumbnail": "...", "level": "BEGINNER" },
      "progress": 35.5,
      "enrolledAt": "2026-06-01T..."
    }
  ]
}
```

---

## Progress

### GET /api/progress/:courseId

Get progress for the authenticated user in a specific course.

**Response 200:**
```json
{
  "success": true,
  "data": {
    "progress": 35.5,
    "completedSubSectionIds": [1, 2, 5],
    "lastAccessed": "2026-06-23T...",
    "timeSpent": 45
  }
}
```

---

### POST /api/progress/:courseId/subsections/:subSectionId

Mark a subsection as complete and recalculate overall progress.

Progress formula: `(completedSubSections / totalSubSections) * 100`

**Response 200:**
```json
{
  "success": true,
  "data": {
    "progress": 42.8,
    "completedSubSectionIds": [1, 2, 5, 6]
  }
}
```

---

## Error Reference

| Status | Code | Meaning |
|--------|------|---------|
| 400 | Bad Request | Validation failed (`errors[]` has field details), or malformed JSON body |
| 401 | Unauthorized | Missing or invalid JWT token |
| 402 | Payment Required | Course requires payment (Phase 1) |
| 403 | Forbidden | Valid JWT but insufficient role or not the owner; or login to a disabled account |
| 404 | Not Found | Resource does not exist |
| 429 | Too Many Requests | Rate limit hit (auth endpoints); see `RateLimit` headers |
| 503 | Service Unavailable | Email-dependent feature with no email provider configured |
| 409 | Conflict | Duplicate enrollment (including concurrent attempts) or other unique-constraint conflict |
| 413 | Payload Too Large | Request body over 100 KB |
| 500 | Internal Server Error | Unexpected error — check server logs |
