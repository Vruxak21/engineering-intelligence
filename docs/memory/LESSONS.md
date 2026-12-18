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

## 14 December 2026 — UI-001 Phase 03.6 status normalization

Derive the UI's readiness from the backend's own policy (required = database, pgvector, queue, storage), not from every reported check. Treat any disagreement among HTTP status, aggregate status and required checks as `inconsistent_response`, and never as an all-clear. Drive every status surface from one presentation model, so the header, Overview and diagnostics cannot disagree.

## 14 December 2026 — UI-001 Phase 03.6 test isolation and evidence

- Wrapper tests that run `pnpm dev:*` read `../../.local/infra.env` relative to the package. Isolate them with a test-owned temporary workspace, and also strip database URLs from directly spawned children, which inherit the shell environment.
- React 19 retries a throwing render once synchronously, so a fault that throws only once recovers silently. Induced error-boundary probes need a fault that persists until it is explicitly cleared.
- Routine Playwright runs must not write into committed evidence directories. Redirect screenshots to `test-results/` and regenerate evidence only on purpose (`UI_001_EVIDENCE_DIR`).
- Apply contrast thresholds to the unrounded ratio. Rounding to two decimals first can turn 2.995:1 into a pass.

## 14 December 2026 — pnpm 12 lockfile policy verification

pnpm 12 checks the lockfile against `minimumReleaseAge` and `trustPolicy` before every script (`verifyDepsBeforeRun`), using registry metadata (about 3–4 s per invocation). With a lockfile that violates policy, scripts warn and continue, a frozen install fails, and tests that spawn nested `pnpm` commands can time out under parallel load. Do not relax the policy to make tests pass. Resolve the flagged entries, or record an explicit owner decision.

## 18 December 2026 — UI-001 final verification

- A build from prepared `node_modules` does not show that installation is reproducible. Only a frozen install in a fresh source-only copy does.
- A clean vulnerability audit does not override a trust-policy failure. For Prisma 7.10.x, the trusted alternative (7.9.1) was the one with High advisories.
- Measure package-manager overhead separately from application timing. A policy-failing lockfile made every `pnpm` script cost 3.5–5.7 s instead of 0.3 s, which hid a real test-isolation defect: `scripts/api.mjs` loads `.local/infra.env`, so `pnpm dev:api` tests depended on a developer's infrastructure configuration.
- Final acceptance requires complete final-revision suite runs. Partial, verification-disabled or earlier-revision runs do not count.
- Keep verification evidence that must outlive a session somewhere durable. The scratch area was cleared by the operating system between sessions, and a `cd` into it then failed silently, so a command ran in the repository instead.

## 18 December 2026 — UI-001 blocker resolution

- Before choosing between a trust exception and a vulnerable older release, diff the two releases' dependency manifests. Prisma 7.9.1 → 7.10.1 changed only `mysql2` and `deepmerge-ts`, so exact overrides to the versions upstream itself shipped gave a trusted, advisory-free tree without any exception.
- When a stale lockfile entry fails policy, pnpm verifies it before re-resolving. Remove only the affected entries and importer references in a disposable copy; a full re-resolution drifts unrelated transitive packages.
- Check what a downgrade loses in the upstream changelog against actual project usage (`$transaction`, shadow database guard, Studio) and record the residual exposure.
- `compose.yaml` pins `name: engineering-intelligence`; any isolated database in a copy must use an explicit `-p` project name or it reuses the owner's project and volumes.
- `pnpm test:integration` needs a prior `pnpm build`; the compiled-worker cases fail with "Worker exited before readiness" otherwise.
- Before pushing, check the active GitHub CLI account (`gh auth status`): git uses `gh auth git-credential`, and on this machine the active account may not be the repository owner. Switch only with owner approval and switch back afterwards.
