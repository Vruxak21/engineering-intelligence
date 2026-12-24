# ING-003 remediation of testing findings T3-01 to T3-14

**Date:** 22 December 2026.
**Branch:** `feat/ing-003-zip-local-import`, from `main` at `34b66c9`. Published on 24 December 2026; see section 11.
**Approval:** the owner approved remediation of the confirmed findings in [`ING-003-testing.md`](ING-003-testing.md) (22 December 2026):
- the priority findings T3-01 to T3-05;
- T3-06 to T3-11 and T3-13;
- the case-fold archive collisions;
- read-only published snapshots;
- T3-14, without weakening application timing;
- the `mysql2` override update (T3-12);
- converting the seven expected-failure tests and completing the outstanding coverage.

**Stopped before:** formal code review approval. Phase 07 has not started.
**Later stage:** the findings of the formal review were fixed on 24 December 2026; see section 10, whose results and matrix replace sections 6 and 9 where they differ.
**Review:** the formal review ([`ING-003-review.md`](ING-003-review.md)) found publication blockers. Two claims here hold only partly. The T3-06 refusal delivery holds for direct API clients, but early refusals through the web proxy are usually reported as `backend_unavailable` (UI-1). The T3-04 guard change dropped a check on the upload file-name header (API-1).
**Verdict:** every approved finding is remediated and has a regression test. Every acceptance criterion the testing report marked unmet now passes, with the exceptions and limitations listed in sections 3 and 8.

## 1. Summary

- **Fixed:**
  - archive retention after deletion and abandonment (T3-01);
  - an aggregate storage quota enforced by the API and the worker under one lock (T3-02);
  - upload idle and total timeouts (T3-03);
  - upload memory (T3-04);
  - worker-restart handover (T3-05);
  - T3-06 to T3-11 and T3-13;
  - case-fold collisions;
  - read-only snapshots;
  - T3-14;
  - `mysql2` 3.25.0 (T3-12).
- **T3-04 root cause:** most of the memory growth on the real stack came from a pre-existing ING-002 component. The credential guard (T2-05) recursively walked each upload's request stream, and the walk alone cost about 100 ms and over 100 MiB of heap per upload. It now searches only parsed request data. After the fix, a 1 GiB upload grows the built API's RSS by 0.5–7.3 MiB (limit 64 MiB).
- **T3-05 root cause:** pg-boss 12's `stop()` does not wait for running handlers. It fails them into a randomised retry, timed by the database clock, and the handler's own requeue raced the closing pool. The worker now stops fetching and waits for its handlers (bounded), and an interrupted import sends its own replacement job. In every run since, the new worker claimed the import within 0.2 s.
- **Expected-failure tests:** all seven `it.fails` tests are now ordinary passing tests; none remain. New integration coverage:
  - inspection cancellation;
  - a pattern change during inspection;
  - worker-side and concurrent quotas;
  - path-byte and depth limits at the limit and limit + 1;
  - stalled uploads.
- **Final results:** section 6.
- **Owner resources preserved:** section 7.

## 2. Findings and changes

| Finding | Change | Main files | Tests |
|---|---|---|---|
| **T3-01** (High) orphaned archives | Deleting a repository lists its archive sources before the rows are removed, then deletes `uploads/<id>.zip` and its `.part`. Abandoning a source (`DELETE /sources/:id`) deletes its archive at once. The inspection heartbeat and completion require an unexpired source, so abandoning also stops a running inspection. The worker releases archives after every terminal import, deletion and inspection outcome. Maintenance also sweeps `<uuid>.zip(.part)` files older than 60 s that no live source owns (crash recovery) | `packages/ingestion/src/maintenance.ts`, `source-inspection.ts`; `packages/database/src/repositories.ts`, `import-sources.ts`; `apps/worker/src/repository-worker.ts`; `apps/api/src/source-routes.ts` | Pipeline C03 (deletion removes the fresh archive without maintenance), the abandon-mid-inspection test, the corpus `z02UploadsLeft: []`; API test "abandoning a source deletes its archive at once" |
| **T3-02** (Medium) quota | One advisory lock (`STORAGE_QUOTA_LOCK`) serializes the quota decisions. Usage is published snapshots' `stored_bytes` plus live archives. The upload's final check (`finishUpload`) and snapshot publication (`publishSnapshot`) both re-check under the lock. The worker caps clone, archive expansion and folder reads by the remaining quota (`storage_quota`). The API refuses archive, local, public GitHub and re-import requests when the quota is used up (507), not counting the archive being imported; private GitHub imports are checked only by the worker (corrected after the review, see `ING-003-review.md` API-5) | `packages/database/src/import-sources.ts`, `repositories.ts`; `packages/ingestion/src/import-job.ts`; `apps/api/src/source-routes.ts`, `repository-routes.ts`, `main.ts` | Pipeline C05: local quota + 1 refused (507), worker archive quota `failed storage_quota`, two concurrent imports with room for one: `["failed storage_quota", "succeeded"]` and usage ≤ quota; API and repository API 507 tests |
| **T3-03** (Medium) timeouts | `IMPORT_UPLOAD_IDLE_TIMEOUT_MS` (default 60 s, 5 s–10 min) and `IMPORT_UPLOAD_TOTAL_TIMEOUT_MS` (default 30 min, 60 s–6 h): `408 upload_timeout`, the partial file and row removed, the slot freed | `apps/api/src/upload-receiver.ts`; `packages/config/src/index.ts`; `.env.example`, `SETUP.md` | API idle and total tests; pipeline stalled upload (408 at 5.0 s, no leftovers, the next upload 201); real stack (408 at 10.0 s with a 10 s setting, 0 `receiving` rows) |
| **T3-04** (Medium) upload memory | Three changes. (1) The credential guard searches only strings, arrays and plain objects (parsed JSON and a plain copy of the query), never a request stream. (2) The body is paused while each chunk is hashed and written. (3) A young-generation collection every 8 MiB bounds chunk buffers (external memory otherwise collects only after about 64 MiB) | `apps/api/src/credential-guard.ts`, `upload-receiver.ts`, `gc.ts` | API tests (the guard never touches a stream's fields or getters; collection every 8 MiB over a socket); the ING-002 every-route guard test; real-stack measurements (section 5) |
| **T3-05** (Medium) worker restart | `stopWorkers` calls `offWork(name, { wait: true })` on the three queues, bounded at 2.5 s, before the queue closes. An `interrupted` import is requeued with `enqueued_at = NULL`, sent as a new job and marked enqueued (`import_handed_over`). If the send fails, maintenance resends imports with `worker_lost` and no `enqueued_at` | `packages/queue/src/repository-jobs.ts`; `apps/worker/src/repository-worker.ts`; `packages/database/src/repositories.ts`; `packages/ingestion/src/import-job.ts` | Pipeline C02: after `close()` the import is `queued`, `worker_lost`, enqueued; claimed by the new worker within 15 s (measured 174–185 ms); attempt 1; database clock skew recorded |
| **T3-06** refused uploads reset | A refusal (`refuse`) sends its reply with `connection: close`, then drains at most 8 MiB or 5 s before closing. A failure before the row exists removes the row synchronously | `apps/api/src/source-routes.ts`, `upload-receiver.ts` (`drainThenClose`) | API test: 415 delivered with no reset; real stack: bad signature gets 415 `archive_invalid` |
| **T3-07** repository patterns | An import request merges the repository's patterns with the source's (union, at most 100, otherwise `409 too_many_patterns`). The preview digest is not reused when the union differs | `packages/database/src/repositories.ts`, `apps/api/src/repository-routes.ts` | Pipeline C01: repository patterns give a new snapshot on a plain re-upload and exclude both modules as `user_excluded` |
| **T3-08** chunked uploads | `411 length_required` without `content-length` or with `transfer-encoding` | `apps/api/src/source-routes.ts` | API test; real stack 411 |
| **T3-09** and case-fold collisions | Names that differ only by letter case are rejected as `archive_ambiguous`. The owner's instruction to reject collisions replaces plan 5.5's `duplicate_path` (first one wins). The `case_collisions` warning was removed | `packages/ingestion/src/archive-reader.ts`; `apps/web/lib/repository-client.ts` | Archive unit test; corpus "case duplicates" rejected `archive_ambiguous`; plan 5.5 test |
| **T3-10** lying-size bomb | yauzl's "too many bytes" error is mapped to `archive_bomb` | `archive-reader.ts` | Archive unit test; pipeline Z03 `archive_bomb` (reader and import) |
| **T3-11** B-4 test | The test uses 1,000 rows so that its page exceeds 512 KiB with the S10 escaping. The bound under test is unchanged | `tests/ingestion-integration.test.ts` | Harness runs 2–4 |
| **T3-12** `mysql2` | Override `mysql2` 3.24.4 → 3.25.0. The lockfile changes only `mysql2` and the removed `named-placeholders`. pnpm policies are unchanged | `pnpm-workspace.yaml`, `pnpm-lock.yaml` | `pnpm audit`: no known vulnerabilities; trivy: 0 vulnerabilities; frozen install; Prisma generate, build and migrations |
| **T3-13** duplicate warning | `duplicate_of_repositories:N` when an archive's SHA-256 matches the current snapshot of N active repositories | `source-inspection.ts`, `import-sources.ts` (`duplicateRepositoryCount`), `repository-client.ts` | Source-import unit test; UI warning label test |
| **T3-14** hot-reload test | The test re-saves `main.ts` with new content every second inside its unchanged 5 s window (still measured from the first edit), so one missed FSEvents notification no longer fails it. The application's timing is unchanged | `tests/api-lifecycle.test.ts` | Stress result in section 6 |
| **Plan 5.7** read-only snapshots | After the size check and before publication, the staged snapshot is sealed: files 0400, directories 0500, links not followed. Deletion first restores owner write on real directories (`makeRemovable`). `SETUP.md` documents `chmod -R u+w` for manual removal | `packages/ingestion/src/fs-utils.ts`, `import-job.ts`; `packages/storage/src/index.ts`; `scripts/infra-integration.mjs`; `tests/helpers/remove-tree.ts` | Storage-guard test (sealed tree removable; an outside directory behind a link unaffected); every repository deletion in the pipeline and E2E |

## 3. Specification decisions recorded

- **Case-fold collisions:** rejected (`archive_ambiguous`) per the owner's remediation instruction, not excluded as plan 5.5's `duplicate_path`. Recorded in ADR 0009.
- **Path-byte limit:** over the limit the code is `too_many_files`, which ADR 0009 defines for path-length limits.
- **Quota pre-checks:** the GitHub batch and private-import routes rely on the worker's quota enforcement. Their API pre-check covers `POST /projects/:id/repositories` and re-imports only. The worker check and the locked publication check hold for every source.
- **The Next.js proxy:** its memory during a 1 GiB upload (+107 MiB) is measured but was not optimized. Z05's 64 MiB limit is for the API.

## 4. Converted expected-failure tests and new coverage

| Former `it.fails` | Now |
|---|---|
| C03 deletion removes archives | Passes: the fresh archive is gone before any maintenance pass |
| C05 local quota | Passes: 507 at quota + 1 |
| S9 refused upload gets its reply | Passes: 415 delivered |
| C01 repository patterns apply to the next import | Passes |
| Plan 5.5 case-fold | Passes: rejected `archive_ambiguous` |
| Z03 lying-size bomb code | Passes: `archive_bomb` |
| S9 stalled upload | Passes: 408 within the idle window, no leftovers, the next upload accepted |

New integration tests in `tests/ing003-pipeline.test.ts`:
- **Inspection cancellation:** an archive of 65,000 entries is abandoned while being inspected. Its file was gone within milliseconds, the source ended `expired`, and no preview was written.
- **Pattern change during inspection:** the inspection restarts with the new patterns.
- **C05 worker quota for an archive:** `failed storage_quota`, with no snapshot published.
- **C05 concurrent quota:** two imports compete under `IMPORT_CONCURRENCY=2`.
- **Path bytes:** 200 bytes is `ready`; 201 bytes is `rejected too_many_files`.
- **Depth:** 64 levels is included; 65 levels is `invalid_path`.
- **C02 restart:** asserts the handover state and a claim within 15 s, and records the database clock skew.

## 5. Resource measurements

**Real stack.** The built `dist` API, worker and Next.js run against an isolated Compose project, with a 1 GiB random archive.

| Measurement | Before remediation (testing) | After |
|---|---|---|
| API RSS growth, two direct 1 GiB uploads to the warm API | — (not measured) | **+5.3 and +0.5 MiB** |
| API RSS growth, browser upload of 1 GiB through Next.js | +129.8 and +119.6 MiB | **+19.4 MiB** |
| Next.js RSS growth, same window | +211 and +172 MiB | +107.3 MiB (not optimized; section 3) |
| Stalled upload, 10 s idle setting | not ended after 330 s | **408 at 10.0 s**; 0 `receiving` rows |
| Chunked, no length | 201 | **411** |
| Bad signature | socket reset | **415 delivered** |

**Diagnosis runs.** These used the same stack without the browser, with a memory log in the API (`process.memoryUsage()` every 50 ms) and a CPU profile.
- **Before the guard fix,** for four 1 GiB uploads:
  - RSS growth was +127, +61, +70 and +7 MiB;
  - heap use rose by 62 MiB within the first 100 ms of each upload, before data streamed;
  - the profile showed `holdsCredential` and the GitHub token regular expressions during uploads.
- **After the fix,** for the same four uploads, RSS growth was **+7.3, +1.0, +0.5 and +4.4 MiB**.
- **The in-process harness** (stub stores, the built `dist` app) gave +21 to +27 MiB per 1 GiB, with external memory flat at about 19 MiB.

**Worker restart (C02):** in the five focused pipeline runs of this stage (runs 1 and 2 during the fixes, runs 3–5 at the end), `close()` took 28–33 ms. Afterwards the import was `queued`, `worker_lost` and enqueued, with `import_handed_over` logged. The new worker claimed it 174–185 ms after starting, and it succeeded at attempt 1. The same test, with the same assertions, also passed in harness runs 2–4; their measurement files were overwritten by later suites, so their timings are not recorded. The database clock differed from the host by about −1.2 s; that difference no longer matters, because the handover job is sent for immediate start rather than scheduled as a pg-boss retry.

| Final pipeline run | `close()` | Claimed after | Clock skew | Cancel while reading | Stall stopped | Abandon mid-inspection |
|---|---|---|---|---|---|---|
| 3 | 31 ms | 185 ms | −1,215 ms | 414 ms | 5,020 ms (408) | file gone in 7 ms; `expired`, no preview |
| 4 | 33 ms | 180 ms | −1,218 ms | 206 ms | 5,018 ms (408) | 8 ms |
| 5 | 33 ms | 174 ms | −1,218 ms | 411 ms | 5,016 ms (408) | 6 ms |

Z01 in the same runs: upload and inspection 1.86–1.87 s, import 2.27–2.28 s, worker RSS growth 8.7–18.0 MiB. Z03 lying-size bomb: `archive_bomb`, worker RSS growth 1.1–4.4 MiB.

## 6. Commands and results

All commands ran with Node 24.24.0 and `TEST_GIT_BINARY=/opt/homebrew/bin/git`. Every database was an isolated Compose project, created with `-p` and removed with `down -v`.

| Command | Result |
|---|---|
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `git diff --check` | exit 0 |
| `pnpm build` | exit 0 (rebuilt after the guard fix) |
| `pnpm test` | exit 0: 721 passed, 5 skipped (opt-in live tests) |
| `pnpm test:ui` | 89/89 |
| `pnpm test:integration` (harness, own isolated stack each run) | run 1: 125/126 (the ING-001 killed-worker test, see below); runs 2, 3 and 4: **126/126** each (run 4 after the guard fix) |
| `vitest run --config vitest.integration.config.ts tests/ing003-pipeline.test.ts`, fresh isolated stack each | runs 3, 4 and 5: **41/41** each (332–340 s); stacks removed (`down` exit 0). Earlier runs during the fixes: run 1, 35/41, and run 2, 40/41, both from test expectations fixed in this stage (section 2) |
| Real-stack E2E (`tests/e2e/ing-003-real.spec.ts` driven by the scratch driver, `large`) | Playwright 1 passed; exit codes 0/0; no secret in logs or storage; 0 error events; local folder unchanged; Compose down 0 |
| Hot-reload stress (`tests/api-lifecycle.test.ts` looped alongside the unit suite) | **40/40 passed** while 11 unit-suite runs looped alongside (all exit 0); the testing stage saw 4 misses in 40 under the same load. The application's watch and restart timing is unchanged |
| Fresh frozen install (scratch copy, empty store) and conditions A/B/C ×3, UI, formal, Playwright | 460 files, without `.local` or `.env`. Install exit 0 (142 s), lockfile byte-identical. Build, format, lint, typecheck, setup and `pnpm audit` exit 0. Conditions A (no `.local`), B (unreachable `infra.env`) and C (own project `ei-final-<12 hex>`, `db:migrate:deploy`): **720 passed, 6 skipped ×3 each**. UI 89/89, formal 9/9, Playwright 21 passed with 3 opt-in skips. Project removed (exit 0) |
| `pnpm audit --audit-level low` | exit 0: "No known vulnerabilities found" |
| `pnpm install` (policy check) | "Lockfile passes supply-chain policies" |
| `gitleaks dir --redact` (95 changed and new files) | 1 hit: the known false positive on the variable name `ING003_E2E_SECRETS_FILE` in the spec's skip message |
| `gitleaks git --redact` | 34 hits, all `sourcegraph-access-token` on commit SHAs in published reports (unchanged from testing) |
| `trivy fs` (vuln, secret, misconfig, license) | 0 vulnerabilities, 0 secrets; the 4 known Dockerfile misconfigurations |
| `python3 scripts/check_setup.py` | "Foundation structure OK." |

**Harness run 1 failure (not reproduced).** In run 1, the ING-001 "recovers from a worker killed mid-clone" test counted four `requeued` events where it expected one. The imports left by the ING-001 file run in the same shared database. The test passed alone and in runs 2–4. Its assertion now prints the running imports and their outcomes, so another occurrence will explain itself. No timeout was changed.

## 7. Owner resources

- **The development database** was not used, migrated or connected to. The ING-003 migration was applied only to isolated databases.
- **Owner files and volumes:**
  - The access key is unchanged.
  - `.local/data`, `.local/infra.env`, `.local/test-data`, `.local/test.env` and `.env` are present and unchanged.
  - Both owner volumes are present.
- **Containers:** the owner's container `engineering-intelligence-postgres-1` and the `simms-local` containers were not touched.
- **Original project folders:** none were read or written.

Checked at the end of the stage:
- **Access key:** SHA-256 prefix `95d214da78e4abb2`, mtime `19 Dec 14:01`, the same as in testing.
- **Owner files:** all five are present, with mtimes from 8–19 December.
- **Volumes:** both are present.
- **Containers:** the owner's container is running, and its uptime predates this stage. The `simms-local` containers are as they were (exited 5 days ago).
- **Leftovers:** no isolated Compose project or `.local/test-data-*` directory remains.

## 8. Limitations

- **Platform:** macOS only (Darwin 25.6, Apple Silicon), Docker Desktop. The Linux descriptor-relative folder walk was not exercised.
- **The Next.js proxy's memory** during large uploads was not optimized (+107 MiB for 1 GiB).
- **Quota pre-checks:** the GitHub batch and private-import routes have no API pre-check; the worker enforces the quota for them (section 3).
- **Owners removing data directories by hand** now need `chmod -R u+w` first, because snapshots are read-only (`SETUP.md`).
- **The scaled in-process pipeline measurement** (`z05Scaled`) measures the whole test process, with runner, API and worker together. It is recorded, not judged against Z05.
- **Not exercised:** real multi-gigabyte folder imports, imports near the actual free-disk floor (simulated by configuration), and screen-reader testing.

## 9. Acceptance matrix (plan section 8), after remediation

Status values: **Passed**, **Partly met**, **Not met**, **Not verified**. A criterion counts as passed only with evidence from this stage or the testing stage.

| ID | Status | Evidence (this stage unless stated) |
|---|---|---|
| Z01 | **Passed** | Pipeline Z01 (runs 3–5: upload and inspection 1.86–1.87 s, import 2.27–2.28 s, worker RSS growth 8.7–18.0 MiB) |
| Z02 | **Passed** (48 of 48) | Runs 3–5: 48 constructions, 0 deviations (the case-fold duplicate rejected `archive_ambiguous`); no uploads left; no new temporary entries outside storage |
| Z03 | **Passed** | Lying-size bomb `archive_bomb` at reader and import; worker RSS growth 1.1–4.4 MiB (limit 128 MiB) |
| Z04 | **Passed** | Unchanged (testing stage); unit and corpus tests pass |
| Z05 | **Passed** (API) | API RSS +0.5 to +19.4 MiB per 1 GiB on the real stack. Pipeline runs 3–5: over-size 413, wrong type 415, no session 401, cross-origin and cross-site 403, foreign host 421; real stack: 411, 415 (bad signature) and 408 delivered. Aborted and stalled uploads leave no file. The Next.js proxy is not covered by the limit (+107 MiB) |
| Z06 | **Passed** | Sentinel scan 0 hits in 17 files (runs 3–5) and in the real-stack storage; archives with excluded secrets are deleted on repository deletion, abandonment and terminal states |
| Z07 | **Passed** | Unchanged; corpus passes |
| L01–L06 | **Passed** | Unchanged code paths; pipeline local-folder tests pass; folder unchanged in the real-stack E2E (L02's device case remains archive-only) |
| C01 | **Passed** | Repository patterns apply to the next archive import (T3-07) |
| C02 | **Passed** | Cancel while reading 206–414 ms (limit 5 s); inspection cancellation covered; restart handover in five focused pipeline runs and harness runs 2–4 (section 5) |
| C03 | **Passed** | Deletion removes rows, object stores and the repository's archives without maintenance |
| C04 | **Passed** | Unchanged |
| C05 | **Passed** | Runs 3–5: entries `too_many_files` and expanded `too_large` at limit + 1 (`ready` at the limit); path bytes `too_many_files`; depth `invalid_path`; quota at upload `507 storage_quota`, local `507`, worker `storage_quota`, concurrent `[failed storage_quota, succeeded]`; free disk `507 disk_space` (API) and `disk_space` (worker) |
| U01 | **Passed** | UI 89/89 (the warning label added); real-stack E2E passed, which asserts 0 axe violations (WCAG 2.2 AA) at the ZIP preview, the local preview and the archive detail page |
| U02 | **Passed** | GitHub suites pass; B-4 updated for the documented display escaping (T3-11) |
| R01 | **Passed** | All suites, build, typecheck, lint, format, audit and setup pass; pnpm policies unchanged |
| R02 | **Passed** | Fresh copy, isolated settings (`EI_COMPOSE_PROJECT=engineering-intelligence-devtest`, ports 55432/3210/3211, Ollama 11999, scratch `IMPORT_LOCAL_ROOTS`). `pnpm dev:up -d` exit 0 in 12 s: all 7 migrations, web 200, `/health` and `/ready` 200, `/projects` and `/local/roots` 401. Worker start-up: `storage_ownership: claimed`, `process_guard: ok`, local sources (Git disabled without a patched Git, as designed), first maintenance passes with `swept` reported, `ready`. `pnpm dev:down` exit 0 in 1 s; the worker logged `stopped` through the new shutdown path; no port left listening. The devtest project was removed with `down -v` |
| R03 | **Passed** | ADR 0009, `SETUP.md`, `DATA_API.md`, `SECURITY.md`, `ARCHITECTURE.md`, `.env.example` and memory updated; the implementation report's limitations annotated; gitleaks: false positive only |
| Plan 5.7 read-only snapshots | **Passed** | Sealed before publication |
| Plan 5.7 duplicate warning | **Passed** | T3-13 |
| Plan S9 timeouts and length | **Passed** | T3-03, T3-08 |

## 10. Remediation of the formal review findings (24 December 2026)

**Approval:** the owner approved the five blockers, the additional findings, three decisions and the verification below. Publication was approved afterwards, subject to the checks in section 10.7. Phase 07 has not started.
**Result:** every approved finding is fixed and has a regression test. A focused review of the corrections found nine further gaps; eight are fixed, and one unverified risk is in the backlog.

### 10.1 Changes

| Finding | Correction | Main files |
|---|---|---|
| **ZIP-1** (High) | Path length and depth are enforced while the archive is indexed; over-limit names become excluded rows and names over 32,768 bytes reject the archive. Collisions are found by sorting instead of comparing every parent. Indexing obeys cancellation and the timeout | `archive-reader.ts`, `source-import.ts` |
| **ZIP-2** | Every rule reads the raw decoded name; escaping is for display only. Classification equals `main` (22 fixed names, and 300,000 generated paths in the focused review), so `RULES_VERSION` stays 1; the differing behaviour was never published | `discovery.ts` |
| **ZIP-3, ZIP-7** | Truncation never splits a character; rejection details use the escaping helper | `discovery.ts`, `archive-reader.ts` |
| **ZIP-6** | A file and a folder whose names collide are rejected | `archive-reader.ts` |
| **LOC-1, LOC-8** | The selection and all its ancestors are compared with the protected folders; roots that are, contain or lie inside a home, protected or system root folder are ignored, with the reason logged | `local-source.ts` |
| **LOC-2, LOC-4, LOC-7** | The Git folder is held open and re-verified around inspection and clone; files are compared before and after reading; the root is verified each time it is opened on Linux | `local-source.ts`, `import-job.ts` |
| **LOC-3** | Rationale corrected in code comments, ADR 0009 and `SECURITY.md` | `git.ts`, `local-git.ts` |
| **DB-1, DB-2** | A rejected archive cannot be edited; the release claims the row before the file is deleted, so no edit can slip in between | `import-sources.ts`, `source-import.tsx` |
| **DB-3** | A shutdown requeues the import and sends its new job before cleaning up. Handler wait and queue stop fit the 4.5 s deadline | `import-job.ts`, `repository-worker.ts`, `repository-jobs.ts` |
| **API-1** | The file name is checked in the browser, the proxy and the API; the guard still never touches a request stream | `source-routes.ts`, `upload-proxy.ts` |
| **API-2** | One deadline for all hops; the Next.js server's 5-minute limit is raised to it. Observed with `next start` and `next dev`: 300 s becomes 1,920 s | `upload-deadline.ts`, `server-request-timeout.ts`, `instrumentation.ts` |
| **API-4** | Any failure after the row exists deletes the files and frees the slot | `source-routes.ts` |
| **UI-1** | The proxy uses `node:http` with `Expect: 100-continue` and returns an early answer even while the body is being sent | `upload-transport.ts`, `upload-continue.ts` |
| **UI-2 to UI-5** | Uploads are cancelled and unused sources abandoned when a panel closes; the import mode and unsaved patterns survive a new preview and polling | `source-import.tsx` |
| **ING-001 recovery test** | Asserts on the crashed import's own row. No timeout or product requirement changed | `tests/ingestion-pipeline.test.ts` |

### 10.2 Focused review of the corrections

Two fresh-context reviewers, read-only, one for ingestion and one for API, web, database and worker. They found every reported scenario fixed, and these further gaps:

| Severity | Gap | Outcome |
|---|---|---|
| Medium | Rest of ZIP-1: with a `**` exclusion pattern, matching was quadratic in depth. A 156 KB Git repository, 2,001 levels deep, blocked the worker for 14.6 s; GitHub imports use the same code | Fixed: one pass per pattern (100 such files now take 7 ms; 400,000 random comparisons with the old matcher, 0 differences), and classification gives other work a turn every 25 ms |
| Low | `/System/Volumes/Data` accepted as a root on macOS | Fixed |
| Low | Cancelling after the last byte left the archive for 24 hours | Fixed |
| Low | A client leaving before its body was read held the upload slot until the idle timeout | Fixed |
| Low | A failed import could abandon a newer archive on screen | Fixed: no other file is accepted meanwhile |
| Low | Uploads failed with an `https:` `API_ORIGIN` | Fixed |
| Low | A re-import archive rejected early showed the wrong error; a failed hand-over of an unclaimed job waited at least 5 minutes | Both fixed (the hand-over branch is tested through the worker's own import handler) |
| Unverified | iCloud online-only files may fail as `source_changed` | Backlog ING3-R-L11 |

The eight fixes were written after that review, so an independent reviewer checked them separately (section 10.7).

### 10.3 Verification on the final tree

Node 24.24.0, macOS arm64, isolated Compose projects only. The 93 changed code and configuration files had the same SHA-256 before the build and after the last test.

| Check | Result |
|---|---|
| Typecheck, lint, format, build, setup check, `git diff --check` | exit 0 |
| Unit | 796 passed, 5 skipped (opt-in live tests) |
| UI / formal / Playwright | 102 / 9 / 21 passed, 3 opt-in skipped |
| Integration harness | **131/131** |
| Real-stack E2E with a 1 GiB browser upload | Passed. New step: a 40 MiB file that is not a ZIP shows 415 in the browser, and the next upload is accepted |
| API memory per 1 GiB | +27.5 MiB (browser), +6.5 and +0.8 MiB (direct); limit 64 MiB |
| Next.js memory, same upload | +108 MiB (accepted, ING3-L-01) |
| Slow shutdown (DB-3), clean-up held for 8 s | Closed in 3.5 s; import `queued`, 0 attempts used, then succeeded at attempt 1 |
| Upload, proxy and cost suites repeated 12 times | 66/66 each time |
| Linux: arm64 container, Git 2.56.1 | 794 passed, 7 skipped, 0 failed (unit suites) |
| `pnpm audit`, trivy | 0 vulnerabilities, 0 secrets; the 4 known Dockerfile notes |
| gitleaks | Changed files: 1 known false positive. History: 34 known hits on commit ids |

**Do the tests detect the defects?** On the code before this stage, 48 tests failed (38 unit, 10 UI); one of the 38 was an older test that only timed out behind the quadratic code. Undoing the fixes from 10.2 in a scratch copy made exactly the seven tests written for them fail.

**Failures on the way, all in tests or tools:**
- The new DB-3 test waited for a phase that a fast import never records. It now waits for the copy itself, as do the two C02 tests that used the same wait.
- The first harness run was 130/131: the rewritten ING-001 test expected an error code that stale recovery does not set.
- The first E2E run stopped because a scratch helper was missing, so no database started.

### 10.4 Acceptance matrix changes

| ID | Status | Evidence |
|---|---|---|
| Z05 | **Passed** | Refusals reach the browser (E2E); API memory as above |
| L01 | **Passed** | Protected folders, everything inside them, and swapped folders are refused. The swap-and-restore window in ADR 0009 remains |
| L06 | **Passed** | Same-size rewrites during a read are detected |
| C02 | **Passed** | Fast and slow shutdown cost no attempt |
| U02 | **Passed** | Classification equals `main` |
| R03 | **Passed** | Documents corrected |
| Plan 5.4 limits | **Passed** | Enforced while indexing |
| ING-002 T2-05 | **Passed** | File name guarded |

### 10.5 Limitations

- **Linux:** unit suites only, on arm64 with overlayfs. The full stack, x86-64, btrfs and ZFS were not run.
- **Accepted by the owner:** Next.js upload memory and the missing quota pre-check for private GitHub imports.
- **Closing or reloading the page** leaves a previewed archive on disk until it expires (24 hours).
- **Not run:** an upload longer than 5 minutes (the raised limit was observed instead), a screen reader, `dev:up`/`dev:down` again (their scripts did not change), and a fresh frozen install on macOS (one succeeded on Linux; the lockfile has not changed since).
- **All other non-blocking findings** are in `tasks/BACKLOG.md` with severity, rationale and acceptance criteria.

### 10.6 Owner resources

The development database was not used or migrated. The access key (SHA-256 prefix `95d214da78e4abb2`, unchanged date), both volumes, the owner's PostgreSQL container and the `.local` and `.env` files are as they were. Docker Desktop was not running and was started for this work, which also started the owner's container through its own restart policy. All isolated projects and the Linux container were removed.

### 10.7 Final checks before publication (24 December 2026)

The owner approved publication subject to an independent review of the eight fixes, direct coverage of the worker's shutdown branch and final checks, and accepted the documented limitations and backlog.

- **Independent review of the eight fixes:** all correct, no blocker. Evidence includes 14.85 million comparisons of the old and new matcher (0 differences), 19 macOS roots, a real TLS round trip of 50 MiB, and 300 concurrent uploads without a wrongly discarded archive. Undoing each of fixes 2 to 8 made its own test fail.
- **New findings, none blocking:** a shorter variant of the lost-answer case (ING3-R-U11) and an unhelpful message for an untrusted `https:` certificate (ING3-R-A4), both in the backlog. A third, one path of 64 KB or more against costly patterns, cannot occur: paths over 4,096 bytes are classified `invalid_path` without running the patterns (checked with 4,097 bytes and 1 MiB).
- **Shutdown branch:** `tests/worker-handover.test.ts` starts the real worker with a fake queue and delivers a job after the shutdown began. The import is passed on unclaimed, and a failed hand-over fails the job so that pg-boss retries it. Swallowing the failure, or removing the branch, makes the test fail.
- **Acceptance criteria and blockers:** every criterion in sections 9 and 10.4 is passed; all five publication blockers are fixed.
- **Incident, repaired:** the reviewer's scratch copy shared the checkout's `node_modules` through links, and `pnpm` relinked 491 packages into it. Sources and lockfile were unaffected. The dependencies were reinstalled with `pnpm install --frozen-lockfile`, and the checks below ran afterwards.
- **Checks after that:** typecheck, lint, format, build, setup check and `git diff --check` exit 0; unit 799 passed, 5 skipped; UI 102; formal 9. No production code changed after section 10.3, so its integration, E2E, Playwright and Linux results stand.

## 11. Publication (24 December 2026)

| Item | Value |
|---|---|
| Branch | `feat/ing-003-zip-local-import` |
| Implementation commit | `5c97ccc` |
| Pull request | [#13](https://github.com/Vruxak21/engineering-intelligence/pull/13), squash-merged with `--match-head-commit` |
| Merge commit | `c636788`; its tree is identical to the implementation commit's |
| Protections | `main` unprotected; squash merge allowed; no hosted workflow active |
| Secret scan of the staged diff | 1 known false positive (`ING003_E2E_SECRETS_FILE`) |
| Fresh remote clone (head `5c97ccc`) | Frozen install from an empty store, build, typecheck, lint, format, setup and audit pass; unit 799 passed, 5 skipped; UI 102; formal 9; Playwright 21 passed, 3 skipped; integration 131/131; tree clean |
| Synchronization | Local `main` fast-forwarded to `origin/main` at `c636788` |

The migration was not applied to the development database; that is the owner's action.
