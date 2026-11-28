# CLAUDE.md — Enterprise EdTech Platform Engineering Standards

## Project Mission

This repository contains an existing EdTech platform serving individual learners, educational institutions, teachers, parents and corporate training customers.

Our objective is to evolve the existing product into a secure, scalable, maintainable, multi-tenant enterprise SaaS platform.

## 1. Understand Before Changing

- Inspect the existing implementation before modifying files.
- Identify the actual frontend and backend technology stack.
- Understand the current architecture and dependencies.
- Inspect database schemas and migrations.
- Trace frontend-to-backend integrations.
- Never assume that a feature is complete because its UI or API exists.
- Never replace an existing implementation without understanding its purpose.

## 2. Architecture Principles

- Prefer modular architecture and clear domain boundaries.
- Prefer a modular monolith unless microservices are technically justified.
- Maintain separation of business logic, infrastructure and presentation.
- Design for B2C and B2B use cases.
- Support multi-tenancy with strict data isolation.
- Keep integrations replaceable where practical.
- Avoid unnecessary dependencies.

## 3. Multi-Tenant Security

- Validate tenant context on the backend.
- Never trust tenant IDs supplied by the frontend without authorization.
- Enforce tenant ownership in data access.
- Prevent cross-tenant data exposure.
- Support multiple organizational memberships.
- Separate platform-level and organization-level permissions.
- Test tenant isolation explicitly.

## 4. Development Standards

- Follow existing framework conventions.
- Use strong typing where supported.
- Validate all external input.
- Implement centralized error handling.
- Avoid duplicated business logic.
- Use database transactions for critical multi-step operations.
- Maintain backward compatibility where practical.
- Document intentional breaking changes.

## 5. Security

- Never hardcode credentials, API keys or secrets.
- Never expose sensitive data in logs.
- Apply least-privilege access.
- Follow OWASP secure development practices.
- Protect student and parent data.
- Implement safe file upload and access controls.
- Review authentication, authorization and session security.

## 6. Frontend Standards

- Use a consistent design system.
- Maintain reusable components.
- Support responsive layouts.
- Include loading, empty, error and success states.
- Follow accessibility best practices.
- Avoid duplicated UI components.
- Ensure role-based navigation does not replace backend authorization.

## 7. Backend Standards

- Maintain consistent API contracts.
- Validate request and response data.
- Implement pagination for potentially large collections.
- Optimize database queries.
- Apply appropriate rate limits.
- Use background processing for long-running tasks.
- Maintain structured logs and audit trails.

## 8. Testing

- Write unit tests for business logic.
- Write integration tests for APIs and database operations.
- Write end-to-end tests for critical user journeys.
- Test permissions and tenant isolation.
- Test migrations and rollback procedures.
- Never claim a test passed without executing it.

## 9. GitHub Workflow

- Never work directly on production branches.
- Create a dedicated feature or fix branch.
- Keep changes small and reviewable.
- Never commit secrets.
- Run relevant tests before requesting a pull request.
- Document database and API changes.
- Do not merge without review and required checks.

## 10. Change Management

Before implementation:

1. Explain the existing behavior.
2. Identify the issue.
3. Explain the proposed solution.
4. Identify affected files and dependencies.
5. Identify risks and migration requirements.
6. Define acceptance criteria.

After implementation:

1. Summarize modifications.
2. List files changed.
3. Report tests executed and actual results.
4. Report outstanding issues.
5. Update documentation.
6. Update PROJECT_STATUS.md and the relevant roadmap.

## 11. Non-Negotiable Rules

- Do not unnecessarily rewrite working functionality.
- Do not remove features without explicit approval.
- Do not make unapproved production infrastructure changes.
- Do not perform destructive database operations without explicit approval.
- Do not weaken security to make tests pass.
- Do not introduce mock implementations as production functionality.
- Do not claim enterprise readiness without evidence.

Our priority is a secure, reliable and maintainable enterprise EdTech product.

## Repository notes

- This is one of two repositories: `Ed-Tech-Platform-frontend` (React + Vite SPA) and `Ed-Tech-Platform-backend` (Express + Prisma + PostgreSQL). Both carry this file.
- Current status and audit findings: `PROJECT_STATUS.md` (each repo) and `docs/audit/` (frontend repo).
