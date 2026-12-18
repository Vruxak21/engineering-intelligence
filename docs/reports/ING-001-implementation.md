# ING-001 implementation report

**Phase:** 04, public GitHub repository import.
**Stage:** implementation is complete in the working tree. **Formal testing has not started and needs owner approval.**
**Date:** 18 December 2026.

## 1. Baseline and scope

**Repository state:**

- Branch `feat/ing-001-public-repo-import`, created from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`.
- All work is uncommitted. Nothing is staged, committed or pushed.

**Scope:** the [approved plan](ING-001-plan.md), with these owner decisions:

| Decision | Outcome |
|---|---|
| Q1 | Optional anonymous REST metadata |
| Q2 | Depth 1 |
| Q3 | Configurable limits |
| Q4 | Explicit projects |
| Q5 | `.gitattributes` exclusions deferred to IDX-001 |
| Q6 | Explicit trusted proxy only |
| Q7 | Git version verified against advisories |
| Q8 | Prune only without references or readers |

**Required corrections:** all four were implemented with regression tests (section 3).

The architecture decision is recorded in [ADR 0006](../decisions/0006-repository-import.md).

## 2. What was built

| Area | Files |
|---|---|
| Ingestion package (new) | `packages/ingestion/src/` (see below) |
| Data layer | Migration `packages/database/prisma/migrations/20261218120000_ing_001_repository_import/migration.sql`; race-safe store `packages/database/src/repositories.ts`; `createRepositoryPool` in `packages/database/src/index.ts` |
| Storage | `packages/storage/src/index.ts`: contained `resolveDirectory`, `ensureDirectory`, `reserveDirectory`, `promoteDirectory`, `removeDirectoryTree`, `listSubdirectories` |
| Queue | `packages/queue/src/repository-jobs.ts`: `repository.import` and `repository.delete`, with backoff and a singleton key for deletion |
| Configuration | `packages/config/src/index.ts` (`importEnv`); `.env.example` |
| API | `apps/api/src/request-security.ts` (global hook), `apps/api/src/repository-routes.ts`, wiring in `app.ts` and `main.ts` |
| Worker | `apps/worker/src/repository-worker.ts` (handlers, maintenance every 60 s, shutdown interrupt), wiring in `main.ts` |
| Web | Proxy guard `apps/web/lib/backend-proxy.ts`; 8 route handlers under `apps/web/app/api/{projects,repositories,imports}`; client `apps/web/lib/repository-client.ts`; pages `/repositories` and `/repositories/[id]`; components in `apps/web/components/repositories/`; `ui/dialog.tsx` |
| Web updates | Repositories in the primary navigation (nested routes stay active); Overview empty state links to import; settings text |
| Documentation | ADR 0006; `ARCHITECTURE`, `DATA_API`, `SECURITY`, `TESTING`, `SETUP` |

**Ingestion package modules:**

- `github-url.ts`: URL parser.
- `git-version.ts`: version gate.
- `git.ts`: isolated runner.
- `discovery.ts`: tree parsing and the 11 outcomes.
- `progress.ts`, `errors.ts`, `fs-utils.ts`, `github-metadata.ts`.
- `import-job.ts`: the import job.
- `maintenance.ts`: deletion and maintenance.

The only new dependencies are workspace links. The `pnpm-lock.yaml` diff adds `@local/ingestion` and `@local/storage` links only. No external package, service or paid dependency was added, and the pnpm policies are unchanged.

## 3. Required corrections

| Correction | Implementation | Regression coverage |
|---|---|---|
| **Bare clones keep sensitive blobs** | After cloning, `restrictToOwner` sets directories to `0700` and strips group and other bits from files. Storage paths come only from UUIDs. No route serves blob content. Deletion and pruning remove the directories. Documented in ADR 0006, `SECURITY.md` and `SETUP.md`. | `ingestion-import-job` checks every path in a published clone for `mode & 0o077 = 0`, and asserts that the excluded `.env` blob is still present in the clone (the residual exposure is documented, not hidden) |
| **Request security at both boundaries** | Fastify global `onRequest` hook (loopback Host, no `Origin`, no cross-site fetch metadata, JSON-only POST, 16 KiB body, `no-store`). Next.js `guardRequest` on every repository route (loopback Host, same-origin `Origin` or `Sec-Fetch-Site`, JSON-only, bounded bodies, guard before identifier validation, redirects refused, bounded upstream, no header forwarding). | `repository-api.test.ts` (32 tests), `web-repository-proxy.test.ts` (25), `e2e/ing-001.spec.ts` (forged requests at both layers) |
| **Race-safe job lifecycle** | See below | `ingestion-integration.test.ts` (real PostgreSQL, not yet run), `ingestion-import-job.test.ts` and `ingestion-maintenance.test.ts` |
| **Non-UTF-8 paths and gitlinks** | Raw-byte `path_bytes` with a SHA-256 key. Strict UTF-8 decoding; invalid bytes become `\xNN` and backslashes are doubled in every display path. Non-UTF-8 paths are always excluded. Gitlinks are `commit` entries with no size, never included and never sent to `cat-file`. Database check constraints enforce all of this. | Fixture with raw `0xff 0xfe` bytes, a look-alike path containing the literal text `\xff`, and a gitlink to a missing commit; UI test; integration test of stored bytes and constraint rejections |

**Race-safety implementation:**

- Claims are compare-and-set from `queued`, and need an active repository.
- Every worker write is conditional on `worker_id` and status.
- Partial unique indexes: one active import and one published snapshot per repository.
- The publish transaction locks the repository row and then the import row, the same order deletion uses, and re-checks ownership, cancellation and lifecycle.
- A pending cancellation wins over finish and requeue.
- Deletion is blocked by a fresh running import or an unexpired lease.
- Crash recovery comes from the maintenance pass: stale reconciliation, re-sending, orphan staging, temporary and storage sweeps, and grace-and-lease pruning.
- Shutdown requeues imports without using an attempt.

The new tests found and fixed two defects during implementation:

- **Display collision.** A valid path containing the literal text `\xff` displayed the same as a path with a raw `0xff` byte. Storage keys were always distinct. The fix doubles backslashes in every display path, and the tests now assert that the two displays differ.
- **Received bytes always 0.** In the clone-progress parser, a lazy `.*?` let the optional byte-count group match empty, so received bytes were never recorded. Byte counts are now parsed with a separate pattern, covered by `tests/ingestion-discovery.test.ts`.

## 4. Deviations from the plan (for owner review)

1. **Data layer.** The `app` schema is a raw SQL migration with a `pg` store instead of Prisma models, and Prisma `schemas` is unchanged. The race-safety design needs row locks, partial unique indexes, `bytea` keys and deferrable composite foreign keys. The rationale is in ADR 0006.
2. **Storage layout.** Clones are stored as `repositories/<storage_id>/<snapshot_id>.git` rather than `<commit_sha>.git`. A re-import of the same commit under new rules would otherwise collide.
3. **`snapshot_files` key.** The table uses (`snapshot_id`, `ordinal`) plus a unique `path_sha256`, not (`snapshot_id`, `path`). This is the lossless path correction.
4. **Repository status.** Display status is derived from `lifecycle`, the current snapshot and the latest import, not stored in a column. This avoids a second source of truth.
5. **Repository creation response.** `POST /projects/:id/repositories` returns `201 {repositoryId, importId}`, not `202 {repository, import}`.
6. **Unknown body fields.** Fastify's default validator strips undeclared properties instead of rejecting them. The tests assert that they never reach the store.
7. **Temporary-clone sweep.** It removes temporary clones whose import has no fresh heartbeat, instead of applying a fixed 1-hour age.
8. **Job tracking.** `boss_job_id` was not added. An `enqueued_at` column drives re-sending instead.
9. **End-to-end test.** The browser test runs real Next.js and a real Fastify app against an in-memory store, not a `file://` fixture remote. The real Git pipeline is covered by the ingestion fixture tests and the PostgreSQL integration suite.
10. **Host check scope.** The Next.js loopback Host check applies to the repository API routes. Page HTML and the existing `/api/system/status` route are unchanged. Pages carry no repository data; everything comes through guarded routes.

## 5. Q7 Git version finding

> **Corrected during formal testing** against official upstream sources; see `docs/reports/ING-001-testing.md` section 2. The original downstream-sourced text dated the release 10 November 2026 and described CVE-2026-111760 as recursive-clone-only; both were wrong.

Git 2.56.1 (released 2026-10-26 per git-scm.com; the GitHub advisories were published 2026-11-10) fixed six vulnerabilities, including:

- **CVE-2026-113408:** a server advertising an unborn `HEAD` whose target contains path traversal (for example `refs/heads/../../../TARGET`) can make ref updates write to unintended files with the files backend.
- **CVE-2026-111760 (GHSA-vp2w-7xxj-jvxr, High, CVSS 8.3):** crafted trees whose combined path lengths overflow the cache-entry name-length field. The advisory states that exploitation is **not** limited to recursive clones: a non-recursive clone can replace the top-level `.git` with a gitfile, after which `git status` executes code through `core.fsmonitor`. Omitting `--recurse-submodules` is not a sufficient workaround.

Patched maintenance releases are 2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1 and 2.55.1 (confirmed by the official 2.56.1 release notes and the GHSA patched-versions list). No patched 2.49.x or older release is named. The gate accepts only these releases or later.

At implementation time this host ran only `/usr/bin/git` 2.50.1 (Apple Git-155), which is unpatched. During formal testing, Homebrew Git 2.56.1 was installed at `/opt/homebrew/bin/git` with owner authorization; `/usr/bin/git` was preserved.

Sources:

- https://thehackernews.com/2026/11/git-patches-flaw-that-lets-malicious.html
- https://tejapunna.in/blog/git-2-56-1-security-release-six-vulnerabilities
- https://computingforgeeks.com/git-cve-2026-111760/
- https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.1
- https://github.com/Homebrew/homebrew-core/pull/324730
- https://github.com/flatcar/security-triage/issues/618
- https://securityonline.info/git-security-vulnerabilities-cve-2026-111760-patched/

These were downstream sources. The official sources used to verify (and correct) this section during formal testing are listed in `docs/reports/ING-001-testing.md` section 2.

## 6. Essential checks during implementation

These are development checks, not the formal testing stage. They ran on macOS ARM64 with Node 24.24.0 and pnpm 12.26.0.

| Command | Result |
|---|---|
| `pnpm typecheck` (Prisma generate, tools and web-test configurations, all apps) | exit 0 |
| `pnpm lint` | exit 0 |
| `npx eslint packages/ingestion/src …` (packages are outside the root lint glob) | exit 0 |
| `pnpm format:check` | exit 0 after formatting `apps/api/src/main.ts`, which had changed on disk after an earlier pass |
| `git diff --check`; whitespace and secret grep of untracked files | clean |
| `pnpm build` (Next.js plus API and worker `tsc`) | exit 0; all 8 new route handlers and both pages built |
| Client bundle scan: `grep -rlE "API_ORIGIN\|API_PORT\|127\.0\.0\.1:3001\|resolveApiOrigin\|backend-proxy\|guardRequest" apps/web/.next/static` | 0 files |
| `python3 scripts/check_setup.py` | Foundation structure OK |
| `pnpm test` (final tree) | 2 consecutive runs: 15 files passed and 1 skipped; **371 passed**, 1 skipped (the opt-in live test); exit 0. 252 of these are new ING-001 tests. Earlier in the stage, one full run had **1 failed test that I could not identify** because its output was not kept; the 7 other full runs passed. Known intermittent candidate: `tests/api-lifecycle.test.ts` (UI-001 notes). Formal testing must rerun and record this. |
| `pnpm test:ui` | 38/38 (31 existing, 1 updated for the navigation change, 7 new), exit 0 |

**Not run:**

- `pnpm test:integration`, which includes the new `tests/ingestion-integration.test.ts`. The **migration has not yet been applied to any PostgreSQL database**, so the SQL, grants and race tests are unverified (I02, I10–I13).
- `pnpm test:e2e`, which includes `tests/e2e/ing-001.spec.ts`. Playwright's loading of the workspace's `.ts`-suffixed package imports is also unverified.
- The formal suite, conditions A, B and C, fresh frozen-install verification and `pnpm audit`.
- The opt-in live GitHub test (I18). It is blocked by the unpatched host Git.

The owner's development database and volumes were not touched. No migration was applied.

## 7. Acceptance status

| ID | Status |
|---|---|
| I01 | Implemented; unit table (16 accepted, 60 rejected) passes |
| I02 | Implemented; **not verified** (integration not run) |
| I03 | Fixture import verified for snapshot, SHA and classification. The exact `ls-tree` equality assertion is partial (count, ordinals and paths). |
| I04 | Bare clone with no index; environment isolation tests pass |
| I05 | All 11 outcomes asserted |
| I06 | Heartbeat about 1 s; progress is monotonic in the store (`GREATEST`); parser tests in `tests/ingestion-discovery.test.ts` pass |
| I07 | Cancellation via fake store and real Git passes; the ≤ 5 s process-exit timing is not yet measured |
| I08, I09 | Pass (unit and fixture) |
| I10–I13 | Implemented; database-level tests written, **not run** |
| I14, I15 | Pass (API, proxy and bundle scan) |
| I16, I17 | Component tests pass; Playwright spec written, **not run** |
| I18 | **Blocked** by unpatched host Git |
| I19 | Typecheck, lint, format, build, setup, unit and UI pass; the full regression set is pending formal testing |
| I20 | Pending review |
| I21 | Done (ADR 0006 and the documents above; memory updated) |

## 8. Known risks and limitations (for review)

- **Orphan-storage sweep.** Maintenance deletes UUID-named storage directories that have no matching row. A worker pointed at a different or empty database with the same `EI_DATA_DIR` would remove existing clones. This is mitigated only by configuration. Possible hardening: a marker file binding the data directory to a database identity.
- **Clone size overshoot.** Clone size is polled every 2 s, so a fast transfer can exceed the limit briefly before it is stopped.
- **Leases.** Snapshot leases have no reader yet. IDX-001 readers must acquire them.
- **Display truncation.** Display paths are truncated at 1,024 characters, so two very long paths can share a display form. Keys and bytes stay distinct.
- **Host coverage.** Only macOS ARM64 has been exercised.
