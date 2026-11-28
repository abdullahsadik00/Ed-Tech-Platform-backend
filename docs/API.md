# API Reference — Ed-Tech Platform Backend

Base URL: `http://localhost:3000`

All responses follow one of two shapes:
- **Success:** `{ "success": true, "data": { ... } }`
- **Error:** `{ "hasError": true, "message": "...", "errors": [] }`

Protected routes require: `Authorization: Bearer <jwt_token>`

**Ids in paths** (`:id`, `:courseId`, `:sectionId`, `:subSectionId`) must be positive integers. Anything else returns `400` with `errors: [{ "field": "<param>", ... }]`.

**Media URLs** (`content`, `thumbnail`, `previewVideo`) must be absolute `https://` URLs. Other schemes (`http:`, `javascript:`, `data:` …) return `400`.

**Partial updates** (`PUT`) change only the fields sent. Omitted fields keep their stored values.

---

## Authentication

### POST /api/auth/signup

Register a new user.

**Request body:**
```json
{
  "firstName": "Aanya",
  "lastName": "Sharma",
  "email": "aanya@example.com",
  "password": "securePassword123",
  "role": "STUDENT"
}
```

**Response 201:**
```json
{
  "success": true,
  "data": {
    "user": { "id": 1, "email": "aanya@example.com", "firstName": "Aanya", "role": "STUDENT" },
    "token": "<jwt>"
  }
}
```

---

### POST /api/auth/login

Login and receive a JWT.

**Request body:**
```json
{ "email": "aanya@example.com", "password": "securePassword123" }
```

**Response 200:**
```json
{
  "success": true,
  "data": {
    "user": { "id": 1, "email": "aanya@example.com", "firstName": "Aanya", "role": "STUDENT" },
    "token": "<jwt>"
  }
}
```

**Errors:** `401` for a wrong email or password. `403 "This account has been disabled"` when the password is correct but the account is banned or deactivated. A disabled account's existing tokens are also rejected with `401` on every protected route.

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
| 409 | Conflict | Duplicate enrollment (including concurrent attempts) or other unique-constraint conflict |
| 413 | Payload Too Large | Request body over 100 KB |
| 500 | Internal Server Error | Unexpected error — check server logs |
