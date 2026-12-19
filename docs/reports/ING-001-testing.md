# ING-001 formal testing report

**Status: testing complete. Not ready for publication: one High finding (T-01) blocks it. The fix is proposed and awaits owner approval.**

The automated acceptance criteria pass except where section 9 says otherwise. Formal code review (stage 4) has not started.

| Item | Value |
|---|---|
| Branch | `feat/ing-001-public-repo-import` from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3` |
| Working tree | Uncommitted; nothing staged, committed, pushed or merged |
| Date | 18 December 2026 |
| Host | macOS ARM64 (Darwin 25.6.0) |
| Tools | Node 24.24.0, pnpm 12.26.0, Docker Desktop |
| Git | Homebrew 2.56.1 at `/opt/homebrew/bin/git` (installed this stage with owner authorization). Apple Git 2.50.1 at `/usr/bin/git` was preserved. |

The owner's development database, volumes and container were not touched:
- `engineering-intelligence_ei_postgres_alpine_data`
- `engineering-intelligence_ei_postgres_data`
- `engineering-intelligence-postgres-1`

All database work used invocation-owned compose projects with explicit `-p` names, random loopback ports and generated credentials. Each was removed afterwards with `down -v --remove-orphans`. No destructive operation ran against any data or volume I did not create. Unrelated `simms-local_*` resources were not touched.

> **Update (18 December 2026):** T-01 and F-01 to F-04 were resolved in remediation. See [ING-001-remediation.md](ING-001-remediation.md) for the fixes, new evidence and the updated acceptance matrix. The findings below are kept as tested.

## 1. Summary

| Area | Result |
|---|---|
| Git security requirements against official sources | **Verified.** Patched-version list correct. Two statements in the documents were wrong and are corrected (section 2). |
| Migrations, privileges, Prisma coexistence | **Pass.** Additive from empty (×7) and from `main` (×1); least-privilege grants; no Prisma drift. |
| Full import lifecycle on isolated infrastructure: real PostgreSQL, pg-boss, patched Git | **Pass** ×4 consecutive (44/44 each), after one test-isolation failure that was fixed (T-02) |
| Exact tree metadata (I03) | **Pass.** Byte-exact equality with `git ls-tree -r -l -z` |
| Cancellation (I07) | **Pass.** Git exits 978–1,041 ms after the request; status `cancelled` within 1,044 ms |
| Retries through pg-boss (I08) | **Pass.** Transient failure requeued, redelivered after 36–60 s, succeeded on attempt 2 |
| Crash recovery (I10) | **Pass.** SIGKILL mid-clone, then reconciled, tmp swept, resumed and published. See F-02. |
| Atomic publication (I11) | **Pass.** About 10,000 concurrent reads per run; each saw one complete snapshot |
| Deletion (I12) | **Pass.** Blocked while a lease is held; storage and all rows removed after release |
| Real browser end-to-end (browser → Next.js → Fastify → PostgreSQL → pg-boss → worker → Git → GitHub) | **Pass** ×3 (one earlier test-locator failure, fixed) |
| Opt-in public GitHub import (I18) | **Pass** ×3. Unpatched Git is correctly refused. |
| Conditions A, B, C (fresh frozen-install copy) | **Pass**, each 371 passed and 1 skipped (opt-in), ×3 |
| Full regression | Unit ×12, UI, formal, Playwright, integration, build, typecheck, lint, format and setup: **pass** |
| Fresh frozen install (empty store and cache) | **Pass.** 467 downloaded, 0 reused, supply-chain policies pass, lockfile unchanged |
| Security scans | `pnpm audit`: 0. gitleaks: no new findings. Trivy: 0 vulnerabilities, 0 secrets, 4 misconfigurations in the INFRA-001 Dockerfile, which this task did not change. |
| **Blocking finding** | **T-01 (High).** `.gitignore`'s unanchored `imports/` rule hides 3 ING-001 route handlers from Git. A commit would ship a broken import status, cancel and history API. |

## 2. Git security requirements (official sources)

A web-fetch subagent checked these official sources:

- `Documentation/RelNotes/2.56.1.adoc` in `git/git` (also 2.50.2 and 2.51.3).
- GitHub advisory **GHSA-vp2w-7xxj-jvxr**.
- The git-scm.com release listing and the `git/git` tags page.

lore.kernel.org returned 403 and the CVE.org pages were empty, so neither was used.

**Confirmed:**

- Git 2.56.1 merges the fixes released in 2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1 and 2.55.1.
- The fixes cover CVE-2026-111760, CVE-2026-113408, CVE-2026-114466, CVE-2026-114467, CVE-2026-114469 and CVE-2026-105437.
- GHSA-vp2w-7xxj-jvxr (High, CVSS 8.3) lists exactly those versions as patched. No patched 2.49.x or older release is named.
- **The version gate in `packages/ingestion/src/git-version.ts` matches the official list.** No code change was needed.

**Corrected in the documents** (ADR 0006, `SECURITY.md`, `SETUP.md`, `.env.example`, the implementation report and `LESSONS.md`):

1. **Release date.** git-scm.com dates 2.56.1 to **2026-10-26**. 10 November 2026 is the GHSA publication date. The tags page shows the maintenance tags as 3 November 2026, which is inconsistent and is recorded as is.
2. **Scope of CVE-2026-111760.** The advisory says exploitation is **not limited to recursive clones**. A non-recursive path can replace the top-level `.git` with a gitfile; `git status` then executes code through `core.fsmonitor`. Omitting `--recurse-submodules` is not a sufficient workaround. The root cause is crafted trees whose combined pathname lengths overflow the cache-entry name-length field. The documents had called it recursive-clone-only.
3. **Wording of CVE-2026-113408.** Officially: a server advertising an unborn `HEAD` whose target contains path traversal (`refs/heads/../../../TARGET`) can make ref updates write to unintended files with the files backend. "During clone" is not in the official text.

**Defence in depth:**

- The design uses bare clones with no working tree and never runs `git status`.
- It sets `core.fsmonitor=false` and never recurses into submodules.
- These do not replace the gate. Both the live test and the real E2E show the gate refusing an unpatched Git (section 6).

**Installation:**

- `brew install git` with automatic update and cleanup disabled.
- `/opt/homebrew/bin/git` → `../Cellar/git/2.56.1/bin/git` reports `git version 2.56.1`.
- `/usr/bin/git` still reports `2.50.1 (Apple Git-155)`.
- Homebrew warned that the existing PATH order shadows its Git. PATH was not changed; tests pass `GIT_BINARY` or `TEST_GIT_BINARY` explicitly.

## 3. Migrations, database privileges and the raw SQL data layer

| Check | Command or method | Result |
|---|---|---|
| Deploy from empty | Integration harness ×5, condition C, debug database | All 3 migrations applied; exit 0 every time |
| Deploy from `main`'s state | Fresh copy, project `ei-upgrade-<id>`: `main`'s 2 migrations, insert an `infra.worker_heartbeats` row, then the ING-001 migration, then redeploy | Exit 0. Heartbeat row unchanged. All `infra`/`public` grants to `ei_*` roles identical before and after. Redeploy: "No pending migrations to apply". |
| Ownership | `pg_tables` | All 6 `app` tables are owned by `ei_migrate` |
| `ei_app` | `has_table_privilege` and `has_schema_privilege` | SELECT, INSERT, UPDATE and DELETE on every `app` table. No TRUNCATE, REFERENCES or TRIGGER. No CREATE on `app` or `public`. No access to `pgboss`. |
| `ei_queue` | Same | No USAGE on `app`; USAGE on `pgboss` only |
| Prisma coexistence | `prisma migrate status` | "3 migrations found", "Database schema is up to date!", exit 0. Prisma manages `infra, public` only. |
| Prisma drift | `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` | "No difference detected", exit 0. Prisma ignores `app`, as intended. |
| Shadow replay | `prisma migrate diff --from-migrations …` | **Not run.** The repository has no `migration_lock.toml`, which predates ING-001; Prisma refuses with "Could not determine the connector". |
| Runtime role | Pipeline suite and real E2E | All application queries ran as `ei_app`, including publication, leases, deletion and maintenance; no permission errors |

**Review of the raw SQL deviation (implementation report, deviation 1).**

- *Benefits shown by testing:*
  - Row locks and compare-and-set writes held under 4 concurrent readers and 2 queue workers.
  - The partial unique indexes and `bytea` path keys work as intended.
  - Publication is atomic (section 4).
  - Prisma neither sees nor manages the schema, so `migrate dev` cannot propose dropping it.
- *Costs:*
  - The `app` tables have no generated types. Hand-written row mapping in `packages/database/src/repositories.ts`, about 1,200 lines, carries the type safety.
  - Future schema changes must be written as raw SQL by hand.
  - The shadow-database replay check cannot run until a `migration_lock.toml` exists.
- *No defect found.* The owner should confirm the deviation at review.

## 4. Repository import pipeline on isolated infrastructure

`tests/ingestion-pipeline.test.ts` was **added this stage** and runs inside `pnpm test:integration` (section 10). It uses:
- the real `pg` store as `ei_app`;
- the real pg-boss queues as `ei_queue`;
- the same import and delete handlers the production worker registers;
- patched Git through `TEST_GIT_BINARY`, with the production version gate;
- storage under the harness-owned `EI_DATA_DIR`;
- local `file://` fixture remotes mapped through the existing test-only `remoteUrlFor` seam. The production worker has no such seam.

**Command:** `TEST_GIT_BINARY=/opt/homebrew/bin/git ING_MEASUREMENTS_FILE=<scratch>/measure-N.json pnpm test:integration`, after `pnpm build`.

| Run | Exit | Tests | Wall time |
|---|---|---|---|
| 1 (before T-02 fix) | 1 | 41 passed, **3 failed** | 224 s |
| 2 (after T-02 fix) | 0 | 44/44 | 154 s |
| 3 | 0 | 44/44 | 172 s |
| 4 | 0 | 44/44 | 155 s |
| 5 | 0 | 44/44 | 149 s |

The 44 tests are: `infrastructure` 20, `ingestion-integration` 16 (race safety, grants, integrity) and `ingestion-pipeline` 8. Each run removed its compose project, volume, env file and data directory.

**Measurements (runs 3–5):**

| Measurement | Run 3 | Run 4 | Run 5 |
|---|---|---|---|
| Small fixture import (11 entries: non-UTF-8 path, gitlink, symlink, executable, binary, `.env`), queue to `succeeded` | 2,158 ms | 2,149 ms | 2,185 ms |
| Re-import of 4,011 files, queue to `succeeded` (with 4 concurrent readers) | 2,424 ms | 2,371 ms | 2,379 ms |
| Concurrent reads during publication | 9,990 | 10,415 | 10,664 |
| Retry: requeued, then redelivered by pg-boss | 50,352 ms | 38,556 ms | 36,408 ms |
| Cancel: request to Git process exit | **978 ms** | **983 ms** | **1,041 ms** |
| Cancel: request to status `cancelled` | 980 ms | 986 ms | 1,044 ms |
| Git survival after the worker was SIGKILLed (F-02) | 6,102 ms | 6,111 ms | 6,221 ms |
| Resume after crash: 192 MiB random-blob fixture, enqueue to `succeeded` | 11,374 ms | 11,369 ms | 12,203 ms |
| Deletion: request to rows and storage gone (lease held about 4 s, then pg-boss retry) | 29,837 ms | 25,783 ms | 18,957 ms |
| Large fixture build (12 × 16 MiB random blobs) | 3,497 ms | 3,485 ms | 4,047 ms |

**Verified per test:**

- **I03 exact metadata.** For every entry, stored `path_bytes` (hex), mode, object type, object id and size equal `git ls-tree -r -l -z --full-tree` on the source. This holds for 11 entries and again for 4,011 after re-import. Other checks:
  - Snapshot commit equals the fixture commit; default branch is recorded.
  - Exclusion reasons are correct for `.env`, gitlink and symlink. Exactly one non-UTF-8 path, which is excluded.
- **Storage.** The published snapshot is bare (`rev-parse --is-bare-repository` = `true`) with no working-tree files. Every directory and file has no group or other permission bits. `repositories/tmp` is empty afterwards.
- **Correction 1 evidence.** The excluded `.env` blob is still present in the bare clone (`cat-file -t` = `blob`). The residual exposure is real and documented.
- **Unchanged re-import.** Status `succeeded` with `unchanged = true`; same snapshot; still exactly one snapshot row.
- **I11 and Q8.**
  - Every concurrent read returned the old or the new snapshot id, with a file count equal to that snapshot's declared count; both were observed.
  - A cursor from the superseded snapshot returns `snapshot_changed`.
  - A leased superseded snapshot stays `superseded` and on disk. After the lease is released, maintenance prunes it: row and directory gone, current snapshot intact.
- **I08.** A missing remote fails as `internal` (transient) and the import is requeued on attempt 1. The handler throws, and pg-boss redelivers with backoff. Attempt 2 succeeds; the outcome sequence is exactly `["requeued", "succeeded"]`.
- **I07.**
  - Git was confirmed running (`pgrep -f <importId>`) before the cancel.
  - The process group was gone within 1,041 ms in every run, against a 5,000 ms requirement.
  - `repositories/tmp` was empty afterwards and no snapshot row was created.
- **I10.**
  - A separate Node process (`tests/helpers/import-child.ts`) claimed the import and was SIGKILLed while cloning.
  - The import stayed `running` (attempt 1) with exactly one tmp directory, for that import.
  - After the 3 s stale threshold, maintenance requeued it and removed the tmp directory.
  - It was re-sent through pg-boss and succeeded on attempt 2; tmp was empty afterwards.
- **I12.**
  - With a lease held, `requestDelete` is accepted. The repository disappears from reads, but the delete job is blocked, and rows and storage remain after 4 s.
  - After release, the pg-boss retry deletes storage, then rows: imports 0, snapshots 0.
- **Orphan sweep.**
  - An unreferenced UUID-named directory is removed.
  - `not-a-uuid`, `git-home` and every referenced storage directory are kept.

**Real failures found by this suite:** T-02 (test isolation; section 8). No product defect was found here.

## 5. Real end-to-end browser test

`tests/e2e/ing-001-real.spec.ts` was **added this stage**. It is opt-in and skipped unless `ING_E2E_REAL=1` and `ING_E2E_API_PORT` are set.

**Stack under test:**
- Chromium → production Next.js (`scripts/web.mjs start`) → the built Fastify API (`apps/api/dist/main.js`) → PostgreSQL → pg-boss → the built worker (`apps/worker/dist/main.js`) → Git 2.56.1 → github.com (`octocat/Hello-World`).

**Environment:**
- The API and worker ran under `env -i` with explicit variables only, against an invocation-owned database (`engineering-intelligence-test-8e6f15a0372b`), with an absolute `EI_DATA_DIR` inside that invocation's data directory.
- Nothing came from `.env` or `.local/infra.env`.
- `IMPORT_GITHUB_METADATA` was left at its default (enabled; anonymous REST metadata, approved in Q1).

**Flow:** create project; import by URL; wait for **Ready**; open details; README row present; re-import, then "No changes since last snapshot" in the history; forged cross-site POST sent directly to the API returns 403; delete with typed confirmation; list empty; the browser made **no request** outside the local web origin.

| Run | Result | Import to Ready | Unchanged re-import |
|---|---|---|---|
| 1 | **Fail** (test locator; see below) | n/a | n/a |
| 2 | Pass, 7.6 s | not recorded (list reporter) | not recorded |
| 3 | Pass, 7.5 s | 4,416 ms | 2,418 ms |
| 4 | Pass, 7.4 s | 4,408 ms | 2,428 ms |

- **Run 1 failure.** `getByLabel("Project")` matched 4 elements: the project select, the "Repositories in project" section, the "New project" dialog and its input. This was a test defect. The locator is now exact and the test first asserts that the dialog has closed. The trace confirms `POST /api/projects` returned 201.
- **After the runs:**
  - The worker logged 6 `import_attempt: succeeded` and 3 `repository_deletion: deleted`.
  - No `octocat` repository rows remained, and no storage directory lacked a database row (apart from `git-home`, `tmp` and the pipeline test's deliberate `not-a-uuid`).
  - API and worker logs contained no URLs, credentials or tokens: 0 matches for `github.com|octocat|password|postgresql://|token`.
- **Manual probes against the same real API:**
  - Foreign `Origin` → 403.
  - Form-encoded POST → 415.
  - Foreign `Host` → 421.
  - 17 KiB body → 413.
  - Unknown fields, including a client-supplied `id` → **201 with the fields silently dropped** (finding F-01).
- **Not covered by the real E2E:** the Cancel button. A real-stack cancel needs a slow GitHub clone. Cancellation is covered at the worker level (section 4) and the UI cancel path by the in-memory Playwright spec.
- Afterwards the API and worker were stopped by PID with SIGTERM (worker logged `stopped: ok`), and the debug database was removed.

## 6. Opt-in public GitHub import (I18)

| Command | Exit | Result |
|---|---|---|
| `ING_LIVE_GITHUB=1 GIT_BINARY=/opt/homebrew/bin/git npx vitest run tests/ingestion-live.test.ts`, run 1 | 0 | 1 passed, 2.68 s |
| Same, run 2 | 0 | 1 passed, 2.50 s |
| Same, run 3 | 0 | 1 passed, 1.87 s |
| Negative control: `GIT_BINARY=/usr/bin/git` (2.50.1) | 1 (expected) | Import refused: `{ outcome: "failed", code: "git_unsupported" }` |

## 7. Regression, fresh frozen installation and conditions A, B, C

**Working tree:**

| Command | Exit | Result | Time |
|---|---|---|---|
| `pnpm typecheck` | 0 | pass (twice) | 5 s |
| `pnpm lint` | 0 | pass (twice) | 1 s |
| `pnpm format:check` | 1, then 0 | First run flagged the new `ing-001-real.spec.ts`. After Prettier, all files pass. | 1 s |
| `python3 scripts/check_setup.py` | 0 | pass | <1 s |
| `git diff --check` | 0 | clean | <1 s |
| `pnpm build` | 0 | pass. In the working tree all 8 new route handlers built (the fresh copy is different; see T-01). | 2 s incremental |
| `pnpm test` ×3 | 0 | 371 passed, 1 skipped (opt-in live), each | 7.5–8 s |
| `pnpm test:ui` | 0 | 38/38 | 0.9 s |
| `npx vitest run --config vitest.formal.config.ts` | 0 | 9/9 | 0.2 s |
| `pnpm test:e2e`, run 1 | 1 | 15 passed, **4 failed**, 1 skipped | 38 s |
| `pnpm test:e2e`, runs 2 and 3 (after test updates) | 0 | 19 passed, 1 skipped (opt-in real spec) | 37 s each |

**Playwright run 1 failures** were caused by test expectations, not product regressions:

- `ing-001.spec.ts`: the same non-exact `getByLabel("Project")` locator as above. This was the spec's first run ever, since it was not run during implementation.
- Three UI-001 contrast specs (`ui-001-formal.spec.ts` contrast, `ui-001-remediation.spec.ts` F-004 and F-005). ING-001 intentionally changed:
  - the overview's primary action, from "Inspect system status" to "Import a repository" (`/repositories`); the status link became an outline button;
  - the planned-capabilities list, from 8 to 7 entries, because Repositories is now real navigation.

  The specs measured `a[href="/status"].bg-primary` and expected 8 planned labels. Changes made:
  - The selectors now target the new primary action, so the primary-button contrast is still measured.
  - The expected count now comes from `PLANNED_CAPABILITIES.length`, so every planned label is still measured.
  - No threshold, theme, state or axe check was relaxed.

**Fresh frozen installation:**

- A source-only copy of the working tree: `git ls-files` plus untracked, non-ignored files, 334 paths. No `node_modules`, `.env`, `.local`, `.next`, build output or generated client.
- `pnpm install --frozen-lockfile --store-dir <empty> --cache-dir <empty>` exited 0 in 137 s (pnpm "Done in 2m 8.9s").
- `467 downloaded, 0 reused`. "Lockfile passes supply-chain policies". Only `@prisma/engines@7.9.1` was built. Postinstall generated the Prisma 7.9.1 client.
- `pnpm-lock.yaml` SHA-256 is unchanged.
- pnpm warned about slow registry downloads (network only).

**In the fresh copy:**

| Check | Exit | Result |
|---|---|---|
| build, typecheck, lint, format, setup | 0 | pass. **The build lacked 3 route handlers; see T-01.** |
| Condition A ×3 (no `.local`) | 0 | 371 passed, 1 skipped, each (7–10 s) |
| `pnpm test:ui` / formal | 0 | 38/38 / 9/9 |
| `pnpm test:e2e` | **1** | 18 passed, **1 failed**, 1 skipped. The in-memory ING-001 flow could not open the repository details because `GET /api/repositories/:id/imports` returned **404 from Next.js**: the route file was missing (T-01). |
| Condition B ×3 (synthetic `.local/infra.env`, all four URLs at `127.0.0.1:1`) | 0 | 371 passed, 1 skipped, each |
| Condition C ×3 (project `ei-final-<random>`, random loopback port, generated credentials, `pnpm db:migrate:deploy` applied all 3 migrations) | 0 | 371 passed, 1 skipped, each. `down -v --remove-orphans` exit 0. |
| Supplemental: the 3 hidden route files added to the copy (simulating the proposed T-01 fix), then rebuild and `pnpm test:e2e` ×2 | 0 | All 3 routes built. 19 passed, 1 skipped, both runs. |

**Intermittent unit failure from implementation.** Across 12 consecutive full unit runs this stage (3 in the working tree, 9 under conditions A, B and C) there was no failure. The earlier unidentified failure was not reproduced; its cause remains unknown.

## 8. Findings

| ID | Severity | Finding | Evidence | Status |
|---|---|---|---|---|
| **T-01** | **High** (publication blocker) | The `.gitignore` rule `imports/`, unanchored and present since before ING-001, ignores `apps/web/app/api/imports/[id]/route.ts`, `apps/web/app/api/imports/[id]/cancel/route.ts` and `apps/web/app/api/repositories/[id]/imports/route.ts`. A commit of this branch would omit them. The UI would then lose import status, cancellation and history. The details page would fail with a 404, as reproduced in the fresh copy. | `git check-ignore -v` names `.gitignore:15:imports/` for all 3. `git status --ignored` lists them as `!!`. They are the only non-build source files ignored. Fresh-copy build and Playwright evidence in section 7. | **Open. The fix awaits approval.** Proposed: anchor the rule as `/imports/`, matching its documented purpose (root-level import data), then re-verify with a fresh copy. Anchoring `/data/`, `/recordings/` and `/models/` the same way is worth considering. |
| T-02 | Medium (test infrastructure; fixed) | The integration config ran test files in parallel against one isolated database. The worker processes started by `tests/infrastructure.test.ts` now also register the repository queues, so they consumed the pipeline suite's jobs without the fixture mapping. This caused run 1's failures. | Run 1 outcomes were interleaved with deliveries this suite never made. The 4,011-file import failed after 17.9 s, then failures cascaded: a lease was never released and tmp directories were left. | **Fixed this stage:** `fileParallelism: false` in `vitest.integration.config.ts`; 4 consecutive passes since. Whether that worker attempted network access during run 1 cannot be determined: its Git came from PATH, where `/usr/bin/git` 2.50.1 comes first and fails the version check before any network call. |
| F-01 | Low (contract deviation 6) | Fastify's default Ajv option `removeAdditional: true` makes `additionalProperties: false` **strip** unknown body fields rather than reject them. A client-supplied `id` is ignored and a server id is generated. | Real API: `POST /projects {name, isAdmin, id}` → 201 with a server-generated id. Unit test asserts stripping. | Open for owner decision. There is no mass-assignment path, because handlers read only declared fields. If rejection is wanted, set Fastify `ajv.customOptions.removeAdditional = false` and update the tests to expect 400. |
| F-02 | Low | Git runs in a detached process group. When the worker is SIGKILLed, the Git clone continues for about 6.1–6.2 s, writing into its tmp directory, until it exits by itself. | Pipeline measurements: `orphanGitSurvivedMs` 6,102 / 6,111 / 6,221; never alive after 60 s. | Open. With the default `IMPORT_STALE_MS` of 60 s, maintenance cannot sweep the directory while Git is alive, so there is no data race at the defaults. Option: record child PIDs and kill stale process groups during maintenance. |
| F-03 | Medium (risk carried from the implementation report) | **Orphan-storage deletion.** Maintenance removes every UUID-named directory under `EI_DATA_DIR/repositories` with no matching row in *its* database. It runs at worker start and every 60 s. A worker started against an empty or different database with the same `EI_DATA_DIR` would delete every clone on its first pass. | Pipeline orphan test (an unknown UUID directory is removed within one pass). Design review of `maintenance.ts` step 7. | Open; it needs an owner decision. Clones can be re-imported from GitHub, but the other database's snapshot rows would point at missing storage. Tests cannot reach the owner's data: every harness and condition used its own data directory, and none used `.local/data`. Proposed hardening: write a data-directory ownership marker bound to a database identity (for example an `app.installation` row), and skip the sweep on mismatch or when the marker is missing. |
| F-04 | Low (UX) | Progress counters are only written by the 1 s heartbeat. A fast import finishes with `filesDiscovered = 0` and `receivedBytes = 0` on its import record. The snapshot counts are correct. | Debug-database runs: a 1,501-file import reported `filesDiscovered: 0`. | Open. Option: write final counters in `finishImport` or `publishSnapshot`. |
| F-05 | Info | 4 Trivy misconfigurations in `infrastructure/postgres/Dockerfile`: DS-0002 (no `USER`; the image entrypoint drops privileges through `gosu`), 2 × DS-0013 (`cd` in `RUN`) and DS-0026 (no `HEALTHCHECK`; compose defines one). | `trivy fs` exit 1 | These predate ING-001 (INFRA-001); the file is unchanged. Not in scope. |

## 9. Acceptance status (I01–I21)

| ID | Status | Evidence |
|---|---|---|
| I01 | **PASS** | URL table: 16 accepted, 60 rejected (unit suite ×12) |
| I02 | **PASS** | Deploy from empty (×7) and from `main` (×1); heartbeat data and grants unaffected; least privilege (section 3) |
| I03 | **PASS** | Byte-exact `ls-tree` equality for 11 and 4,011 entries, ×4 |
| I04 | **PASS** | Bare clone, no working-tree files, hostile-config fixtures (unit); `rev-parse --is-bare-repository` |
| I05 | **PASS** | Unit and fixture tables; reasons verified on real PostgreSQL rows |
| I06 | **PASS with a limitation** | Reaches 100 on success; monotonic by `GREATEST`. The ≤ 1 update per second is a 1 s timer by construction, not measured separately. See F-04. |
| I07 | **PASS** | Git exit 978–1,041 ms (requirement ≤ 5,000 ms); tmp removed; status `cancelled`; no snapshot |
| I08 | **PASS** | pg-boss redelivery with backoff; attempt 2 succeeds; permanent codes do not retry (unit) |
| I09 | **PASS** | Fixture tests with reduced limits (unit suite) |
| I10 | **PASS** | SIGKILL mid-clone, then reconcile, tmp sweep, resume, success (×4). See F-02. |
| I11 | **PASS** | About 10,000 concurrent reads per run, never mixed or partial; stale cursor rejected |
| I12 | **PASS** | Lease blocks; then storage and all rows removed; idempotent deletion covered in the maintenance unit suite |
| I13 | **PASS** | API tests, PostgreSQL race suite, Playwright duplicate flow |
| I14 | **PASS** | API tests; real-API probes; log scan clean |
| I15 | **PASS** | Proxy tests; forged-request Playwright checks; client bundle scan 0 (implementation) |
| I16 | **PASS with a limitation; blocked for publication by T-01** | Real-stack browser import, progress, re-import, file list and delete ×3, plus the in-memory UI flow. Not covered on the real stack: Cancel button and fixture-remote seam (the real GitHub remote was used instead). The import routes are missing from a committed tree until T-01 is fixed. |
| I17 | **PASS (automated)** | axe 0 violations on the new pages and states (Playwright); component tests. Manual assistive-technology testing remains out of scope (UI-001 accepted limitation). |
| I18 | **PASS** | Live test ×3; unpatched Git refused |
| I19 | **PASS with T-01 caveat** | All suites, conditions A, B and C ×3, fresh frozen install, audit, build, typecheck, lint, format and setup pass. The fresh-copy Playwright passes only once the 3 ignored files are included. |
| I20 | **Pending stage 4** | Open: **T-01 (High)**, F-03 (Medium), F-01, F-02 and F-04 (Low). Secret scans show only documented false positives. |
| I21 | **PASS for this stage** | Advisory corrections, this report, `TESTING.md` and memory updated |

## 10. Changes made during this testing stage

No production source code changed in this stage. Changes:

- **Documents:** Git advisory corrections (section 2), `docs/technical/TESTING.md`, this report, and memory and task files.
- **New tests:**
  - `tests/ingestion-pipeline.test.ts` (8 integration tests);
  - `tests/helpers/import-child.ts` (crash-test child process);
  - `tests/e2e/ing-001-real.spec.ts` (opt-in real-stack E2E).
- **Harness:**
  - `vitest.integration.config.ts`: includes the pipeline suite and sets `fileParallelism: false` (T-02);
  - `scripts/infra-integration.mjs`: runs the pipeline suite;
  - `vitest.config.ts`: excludes it from the unit run.
- **Test maintenance for intended ING-001 UI changes:**
  - `tests/e2e/ing-001.spec.ts`: exact locator and a dialog-closed assertion;
  - `tests/e2e/ui-001-formal.spec.ts` and `tests/e2e/ui-001-remediation.spec.ts`: primary-action selector and the planned-label count from the navigation source (section 7).
- **Not changed:** no test was weakened, skipped or loosened, and no security policy, threshold or pnpm policy was relaxed.

## 11. Security scans

| Command | Exit | Result |
|---|---|---|
| `pnpm audit --audit-level low` | 0 | No known vulnerabilities |
| `gitleaks git --redact` | 1 | 26 findings: the same 13 known `sourcegraph-access-token` false positives (commit IDs in UI-001 reports), counted once each in `a2d319e` and `f291e6d`. No new findings. |
| `gitleaks dir --redact` on a copy of all 82 changed and new paths | 0 | No leaks found |
| `trivy fs --scanners vuln,secret,misconfig` (excluding `node_modules`, `.local`, `.next`, `test-results`) | 1 | `pnpm-lock.yaml`: 0 vulnerabilities. Secrets: 0. Misconfigurations: 4 in the INFRA-001 Dockerfile (F-05). |

## 12. Outstanding before publication

1. **T-01:** owner approval to anchor the `.gitignore` rule, then a fresh-copy rebuild and Playwright to confirm.
2. Owner decisions on F-01 (strip or reject unknown fields) and F-03 (data-directory ownership marker), and acknowledgement of F-02 and F-04.
3. Owner confirmation of the implementation deviations, chiefly the raw SQL data layer (section 3).
4. Formal code review (stage 4), which has not started.
5. Publication under `docs/technical/GIT_WORKFLOW.md` only after approval. Nothing has been committed, pushed or merged.
