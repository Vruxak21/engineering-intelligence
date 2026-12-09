# ADR 0005 — INFRA-001 local infrastructure and database foundation

Status: accepted.

## Context

Phase 02 requires a local-first PostgreSQL 17, pgvector, Prisma, pg-boss, local storage, and optional Ollama infrastructure foundation without introducing paid cloud dependencies, hosted services, or Phase 03 product logic. Initial upstream Debian container images carried remediable and unfixed Critical/High package CVEs.

## Decision

- Run PostgreSQL `17.12` + `pgvector` `v1.0.0` in Docker Compose from a reproducible multi-stage Alpine `3.25.0` build (`infrastructure/postgres/Dockerfile`) using digest-pinned `postgres:17-alpine` and `golang:1.27.5-alpine3.25` plus commit-pinned `pgvector` (`v1.0.0`) and `tianon/gosu` (`1.20`).
- Use a distinct Alpine development volume (`ei_postgres_alpine_data`) in `compose.yaml` so existing Debian glibc volumes (`ei_postgres_data`) are never mounted directly into `musl` and remain preserved for rollback.
- Separate PostgreSQL roles into `ei_init` (bootstrap), `ei_migrate` (`app`/`infra` owner), `ei_app` (DML only via forward migration and default privileges), and `ei_queue` (`pgboss` schema owner without database `CREATE`).
- Use Prisma 7 (`@prisma/adapter-pg`, ESM client), `pg-boss` with `INFRA_SMOKE_RETRY_POLICY` (`retryLimit: 2`), contained `LocalStorage` (`O_NOFOLLOW`, `0700` instance-owned temporary directories), and loopback-only optional Ollama integration.
- Enforce bounded shutdown (`4500 ms` worker deadline, `5000 ms` API deadline) and `3000 ms` single-flight API readiness probes while preserving independent `GET /health`.
- Isolate `pnpm test:integration` using an exclusive lock file, unique Compose project, dynamic loopback port, unique databases, and owned volumes.
- Update `.node-version` to `24.24.0` for the 9 December 2026 Node.js security fixes while keeping `>=24 <25` and `pnpm@12.26.0`.

## Consequences

The local infrastructure foundation achieves 0 Critical/High/Medium/Low container vulnerabilities (with 1 documented Windows-only `UNKNOWN` advisory `CVE-2026-39824`), preserves BOOT-001 compatibility, and isolates integration tests from development state. Rebuilding `infrastructure/postgres/Dockerfile` requires rescanning with Trivy; Linux/AMD64 host execution and full cluster disaster recovery remain deferred.
