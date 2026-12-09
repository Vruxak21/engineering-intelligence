# Verified lessons
## 8 December 2026 — BOOT-001 API development fail-fast

Node `--watch` can keep its outer command alive after the watched child reports initial startup failure. A minimal launcher must forward startup failure events and terminate the watcher; successful startup should retain Node watch hot reload.

## 8 December 2026 — BOOT-001 worker signal semantics

Distinguish direct worker process exit from pnpm process-group signal status. Direct source and compiled workers should clean up and exit zero; pnpm itself may report a signal status during intentional process-group termination.

## 8 December 2026 — BOOT-001 local favicon

For Next App Router, serve both framework icon metadata and an explicit local legacy `/favicon.ico` fallback. Verify the actual HTTP route and browser behavior rather than adding metadata only.

## 8 December 2026 — BOOT-001 publication reconciliation

Reconcile SETUP-001 and INFRA-001 in the task ledger without marking BOOT-001 complete before merge and synchronization. Preserve historical reports and record actual immutable implementation and merge identifiers only after they exist.

## 8 December 2026 — BOOT-001 published verification

A fresh clone of the published task revision passed 30 tests, frozen installation, quality checks and all builds. Final task closure is evidence-based: preserve the implementation commit, pull request and merge commit, and synchronize local and remote main before marking the task complete.

## 8 December 2026 — INFRA-001 PostgreSQL role initialization

Prisma migrations require the migration role to have database `CONNECT`, `TEMP` and `CREATE` privileges plus schema ownership. With `createSchema: false` in pg-boss and `CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION :"queue_user"` in init SQL, `ei_queue` requires only database `CONNECT` and `TEMP` plus `pgboss` schema ownership rather than database `CREATE`. Forward migrations referencing default role names must guard `pg_roles` existence so custom-role deployments succeed.

## 9 December 2026 — INFRA-001 Trixie-to-Alpine cutover & container hardening

Rebuilding `tianon/gosu` `1.20` with Go `1.27.5` on `postgres:17-alpine` eliminates OS and Go-toolchain Critical/High/Medium/Low Trivy findings while preserving `pgvector` `1.0.0`. Because Debian Trixie (`glibc 2.41`) and Alpine (`musl`) differ in collation metadata, switching must use a distinct volume (`ei_postgres_alpine_data`) and filtered logical backup/restore rather than mounting the legacy glibc volume (`ei_postgres_data`) directly.

## 9 December 2026 — INFRA-001 published verification

A fresh remote clone of `9e01307df146bd6ef096a5d0e2c271bae5623368` passed frozen install, Prisma generation, typecheck, lint, formatting, 48 unit/behavioral tests, builds, setup check, 9 formal tests, 5 lifecycle scenarios, and 20 isolated integration tests under Node `24.24.0` and `pnpm@12.26.0`. PR #3 squash-merged into `main` at `9e9a6a089ac5423d42d515f9be479106aa124775`.
