# ADR 0004 — BOOT-001 bootstrap runtime

Status: accepted.

## Context

The first implementation task establishes a local development foundation without introducing database, queue, authentication or AI infrastructure before it is measured and implemented.

## Decision

- Use a pnpm workspace with exactly three runnable applications: Next.js web, Fastify API and Node.js worker.
- Pin Node.js 24.23.0 through `.node-version` and pnpm 12.26.0 through `package.json`.
- Bind development web and API processes to `127.0.0.1`.
- Keep environment defaults in a repository-root `.env.example` and preserve shell-variable precedence.
- Use a minimal API development launcher for initial startup-failure propagation while retaining Node watch hot reload.
- Keep worker lifecycle supervision in the application process; do not add a package-manager supervisor solely to normalize signal status.
- Keep hosted GitHub Actions inactive until free-runner eligibility is confirmed. (Confirmed on 27 December 2026; replaced by ADR 0011.)
- Defer PostgreSQL, pgvector, Prisma, pg-boss, Docker, Ollama, ingestion and Phase 02 functionality.

## Consequences

The foundation is reproducible and local-first, but database-backed and cross-platform production behavior remain deferred. Future infrastructure decisions require separate approval and verification.
