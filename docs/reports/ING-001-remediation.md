# ING-001 remediation report

| Item | Value |
|---|---|
| Task | ING-001: public GitHub repository import |
| Stage | Remediation of testing findings, then of the formal review findings (both approved 18 December 2026). Stopped before publication approval. |
| Branch | `feat/ing-001-public-repo-import`, uncommitted |
| Inputs | [ING-001-testing.md](ING-001-testing.md) findings T-01, F-01 to F-04; [ING-001-review.md](ING-001-review.md) findings A-1 to A-7, B-1 to B-7, C-1 to C-10 (section 8) |
| Runtime | Node 24.24.0, pnpm 12.26.0, patched Git 2.56.1 (`/opt/homebrew/bin/git`; `/usr/bin/git` 2.50.1 untouched) |

## 1. Summary

| Finding | Severity | Status | Fix |
|---|---|---|---|
| T-01 | High | **Resolved** | `.gitignore` rule anchored to `/imports/`; a guard test fails if any source, test or documentation file is ignored |
| F-01 | Low | **Resolved** | Unknown body fields, unknown or repeated query parameters and bodies on GET or DELETE return `400 invalid_request` in Fastify and in Next.js |
| F-02 | Low | **Resolved, with a documented residual risk** | Process-table guard stops orphaned Git before removal; non-Git processes block; quiet period; fail closed |
| F-03 | Medium | **Resolved** | `app.installation` id bound to a storage marker; destructive steps disabled when ownership is not verified; non-empty storage never claimed |
| F-04 | Low | **Resolved** | Final counters flushed before publication and after failure; received bytes taken from the pack files |
| F-05 | Info | Unchanged | Out of scope (predates ING-001) |

The owner approved the raw SQL data-layer deviation and the other documented implementation deviations, subject to formal review. Prisma stays the migration manager; the new migration is a Prisma-managed SQL migration.

**Docker-dependent checks.** The Docker daemon stopped during the third harness run. After the owner restarted it, the real-stack E2E, condition C and the upgrade-from-`main` check were completed (section 4b).

**Formal code review:** see [ING-001-review.md](ING-001-review.md). It found no Critical or High findings, but 8 Medium findings that affect publication readiness (A-1 to A-4, C-1 to C-4). Two claims in this report are corrected there:
- the process guard does **not** fail closed for non-ASCII storage paths (A-2);
- the marker does **not** tell apart a restored copy of the same database (A-1).

## 2. Changes

**T-01: publishable tree**

- `.gitignore`: `imports/` → `/imports/`. The rules `data/`, `recordings/`, `models/` and `.local/` were reviewed and left unanchored on purpose, because they protect local data in nested directories (for example `apps/.local/data`). They currently hide no source file.
- New `tests/publishable-tree.test.ts` runs `git check-ignore --no-index` over every file in the source, test, documentation and task directories (build output, `node_modules` and `.local` excluded) and expects none to be ignored.
  - Negative control: with `imports/` restored, the test failed and named exactly the 3 route handlers. The rule was then anchored again.
- `git status --ignored` lists no ignored source file. The 3 route handlers are untracked and present in the publishable file set.

**F-01: strict request fields**

- `apps/api/src/app.ts`: Ajv `removeAdditional: false`.
- `apps/api/src/request-security.ts`: routes without a querystring schema get an empty strict one; POST routes without a body schema get an empty strict one; bodies on methods other than POST, PUT and PATCH are refused.
- `apps/web/lib/backend-proxy.ts`: per-route query allowlists (`validateQuery`); unknown, repeated or overlong (> 200 characters) parameters and bodies on GET or DELETE are refused before any upstream call.

**F-02: orphaned Git processes**

- New `packages/ingestion/src/process-guard.ts`:
  - reads `ps -A -ww -o pid= -o pgid= -o command=` with a fixed environment; an unreadable or empty table means `unknown`;
  - a process references a directory only when its command line contains the absolute path at an argument or `=` boundary;
  - `stopGitProcesses` signals only Git executables (`git`, `git-*`) that name the directory, and members of process groups led by such a Git. It sends SIGTERM, waits 2 s, re-reads the table and sends SIGKILL only to processes that still match.
  - Non-Git processes are never signalled; they keep the directory busy.
- PID-reuse handling: no PID is stored or carried between snapshots; every signal follows a fresh snapshot match. **Residual risk:** a PID could be recycled in the gap of a few milliseconds between a snapshot and its signal. The command-line check makes this harmful only if the new process is itself a Git process naming the same directory.
- `packages/ingestion/src/fs-utils.ts`: `newestModification` (lstat walk, no symlinks; unknown or more than 200,000 entries counts as busy).
- `packages/ingestion/src/maintenance.ts`: temporary clones (stop Git, then quiet), pruned snapshots (status), orphan storage and orphan staging snapshots (status, then quiet). Busy, unknown or recently modified directories are deferred and counted in `report.deferred`. Deletion refuses (and pg-boss retries) while any process names the repository storage.
- Quiet period: 15 s (`DEFAULT_QUIET_MS`).

**F-03: storage ownership**

- Migration `20261218130000_ing_001_storage_ownership`: `app.installation` (single row, random UUID). `ei_app` has `SELECT` only.
- `RepositoryStore.getInstallationId()`.
- New `packages/ingestion/src/storage-ownership.ts`: marker `repositories/.ownership.json` = `{"version":1,"installationId":…}`, read only as a regular file of at most 4 KiB (never through a symlink).
  - Claim only when `repositories` holds nothing but `git-home`, an empty `tmp` and leftover temporary marker files. Create-if-absent via temporary file (`wx`, `0600`, fsync) and `link()`, then re-read, so concurrent claims cannot both win.
  - Results: `verified`, `claimed`, or `unverified` with `database_unavailable`, `storage_not_empty`, `marker_mismatch` or `marker_invalid`.
- Enforcement:
  - imports: first step; failure is the new non-transient code `storage_unverified`, before any clone or write;
  - deletion: after the lease and running-import check, before any removal; raises `StorageOwnershipError` so pg-boss retries;
  - maintenance: database steps (reconcile, re-send) still run; every filesystem step is skipped and `report.storage` is `unverified:<reason>`.
- Worker: logs `storage_ownership` with its state (and reason) **after** the `ready` line. The INFRA-001 contract that `ready` is the first line is kept. The log carries no paths.
- Manual repair procedure: `SETUP.md` (Repository storage ownership).

**F-04: final counters**

- `import-job.ts`: `filesDiscovered = entries.length` after parsing; `receivedBytes = max(progress, total .pack bytes)`; `flushProgress()` waits for any in-flight heartbeat and writes the counters before publication and after failure clean-up.
- Unchanged imports keep 0/0, because nothing was cloned.

## 3. Regression coverage added

| Test | Finding |
|---|---|
| `tests/publishable-tree.test.ts` | T-01 |
| `tests/repository-api.test.ts`: unknown body fields on the 4 POST routes, unknown query parameters on 4 GET routes, DELETE with a body, store never called, valid requests still accepted | F-01 |
| `tests/web-repository-proxy.test.ts`: allowlist, repeated and overlong parameters, `?debug=1` → 400, DELETE with a body, files route `?sort=name` → 400, upstream never called | F-01 |
| `tests/ingestion-storage-guards.test.ts` (9): parsing, path boundaries, PID-recycling simulation, fail-closed table, real detached Git-named process stopped while `/usr/bin/tail` naming the same directory is left running and keeps it busy | F-02 |
| `tests/ingestion-maintenance.test.ts`: busy and unknown deferral (stop for temporary clones, status for others), quiet-period deferral then removal, deletion blocked by a busy process | F-02 |
| `tests/ingestion-storage-guards.test.ts`: claim, non-empty refusal (4 layouts, no marker written), mismatch, invalid, oversized and symlinked markers, no database identity, concurrent claims | F-03 |
| `tests/ingestion-maintenance.test.ts`: 4 unverified reasons → nothing removed on disk, database steps still run; deletion raises `StorageOwnershipError` | F-03 |
| `tests/ingestion-import-job.test.ts`: unverified storage fails with `storage_unverified` before any write | F-03 |
| `tests/ingestion-integration.test.ts`: `app.installation` has one row; `ei_app` can read it but `INSERT`, `UPDATE`, `DELETE` and `TRUNCATE` fail with 42501 | F-03 |
| `tests/ingestion-pipeline.test.ts`: harness storage claimed then verified, marker content; crash test with the orphaned Git still running at maintenance, stopped by the guard; orphan sweep deferred while fresh | F-02, F-03 |
| `tests/ingestion-import-job.test.ts`, `tests/ingestion-pipeline.test.ts`: `filesDiscovered` equals the tree entries and `receivedBytes` equals the pack bytes (> 0) | F-04 |

## 4. Test results (this stage)

All commands ran from the repository root with Node 24.24.0 on `PATH` and `NEXT_TELEMETRY_DISABLED=1` unless noted.

| Check | Command | Result |
|---|---|---|
| Typecheck | `pnpm typecheck` | exit 0 |
| Lint | `pnpm lint`; `npx eslint packages/ingestion/src` | exit 0; exit 0 |
| Format | `pnpm format:check` | exit 0 |
| Unit | `pnpm test` ×3 | exit 0 each: 391 passed, 1 skipped (opt-in `ingestion-live`) in 18 files |
| Guard suite | `npx vitest run tests/ingestion-storage-guards.test.ts` ×3 | 9/9 each |
| Build | `pnpm build` | exit 0 |
| UI | `pnpm test:ui` | 38/38 |
| Formal UI | `npx vitest run --config vitest.formal.config.ts` | 9/9 |
| Playwright | `pnpm test:e2e` | 19 passed, 1 skipped (opt-in real-stack spec) |
| Integration run 1 | `TEST_GIT_BINARY=/opt/homebrew/bin/git ING_MEASUREMENTS_FILE=… pnpm test:integration` | **exit 1**, 9 failed / 37 passed (see below) |
| Integration runs 2 and 3 | same | exit 0, **46/46** each (infrastructure 20, ingestion-integration 17, pipeline 9) |
| Integration run 4 | same | interrupted by the owner; the Docker daemon then stopped. The harness removed its own project, volume and network. No result. |
| Fresh frozen install | `pnpm install --frozen-lockfile` with an empty store and cache, in a copy of `git ls-files` plus untracked non-ignored files | exit 0 |
| Fresh copy: build, typecheck, lint, format, setup | `scratchpad/conditions-ab.sh` | exit 0 each; the build lists `/api/imports/[id]`, `/api/imports/[id]/cancel`, `/api/repositories/[id]/imports` |
| Fresh copy: condition A ×3, UI, formal, Playwright | same | A: 391 passed, 1 skipped each; UI 38; formal 9; Playwright 19 passed, 1 skipped |
| Fresh copy: condition B ×3 (unreachable database) | same | 391 passed, 1 skipped each |
| Audit | `pnpm audit` | No known vulnerabilities |
| Whitespace | `git diff --check` | exit 0 |
| Secrets | `gitleaks dir` over changed and new files (redacted report) | 1 finding: a false positive, the `main` commit SHA in `ING-001-testing.md` line 9 matching the `sourcegraph-access-token` pattern |

**Integration run 1 failures (fixed, then runs 2 and 3 passed):**

- 7 infrastructure tests: the worker printed `storage_ownership` before `ready`, breaking the INFRA-001 first-line contract. Fixed in the worker by logging ownership after `ready`; the test was not changed.
- The F-04 query in the pipeline test used a nonexistent column (`created_at`). Fixed to select the import by id.
- The pipeline orphan test expected immediate removal of a just-created directory; the new quiet period correctly deferred it. The test now asserts the deferral, then removal with `quietMs: 0`.

**Pipeline measurements (runs 2 and 3):** small import 2,039 / 2,035 ms; 4,011-file publish 2,414 / 2,426 ms; resumed large import after crash 11,896 / 11,864 ms; delete after lease release 20,977 / 20,975 ms. `orphanGitAliveAtMaintenance` was `true` in both runs, so the guard really stopped a live orphan before the temporary clone was removed (earlier runs had measured orphans surviving about 6.1 s).

## 4b. Verification after the Docker restart (18 December 2026)

| Check | Procedure | Result |
|---|---|---|
| Condition C ×3 | `scratchpad/conditions-c.sh` in the re-synced fresh copy: invocation-owned project `ei-final-<id>`, `pnpm db:migrate:deploy` (4 migrations from empty), `pnpm test` ×3, `down -v` | All exit 0; 391 passed and 1 skipped each; the project was removed |
| Upgrade from `main` | `scratchpad/upgrade.sh`: invocation-owned project `ei-upgrade-<id>`; deploy `main`'s 2 migrations; insert a heartbeat as `ei_app`; restore both ING-001 migrations; deploy; deploy again | 2 migrations applied, then the 2 ING-001 migrations, then "No pending migrations". All 4 rows finished and none rolled back. The heartbeat row is unchanged, and `ei_app` DML on it still works. `app.installation` has 1 row, and `ei_app` has SELECT only (no INSERT, UPDATE or DELETE). `ei_app` has no CREATE on `app`. All 7 `app` tables exist. The project was removed. |
| Real-stack E2E ×3 | Isolated project `engineering-intelligence-test-<id>`, migrated; built API and worker started with `env -i` and `EI_DATA_DIR` in the scratchpad; `GIT_BINARY=/opt/homebrew/bin/git`; `ING_E2E_REAL=1 ING_E2E_API_PORT=<port> npx playwright test tests/e2e/ing-001-real.spec.ts` | 3/3 passed (15.8 s, 11.1 s, 13.0 s). The worker logged `ready`, then `storage_ownership` `claimed` (marker `0600`). It was restarted before runs 2 and 3 and then logged `verified`. Maintenance logged `storage: verified`, `deferred: 0`. The API and worker logs contained no database password and no data-directory or user path. The processes were stopped by PID, the project was taken down with `down -v`, and the data directory was deleted. |
| Development volumes | `docker volume ls` compared with the list taken before testing | Unchanged |

## 5. Data preservation

- No test used `.local/data`, `apps/.local/data`, `.local/infra.env`, `.local/test-data` or `.local/test.env`. Every harness used its own compose project `engineering-intelligence-test-<id>` and `EI_DATA_DIR=.local/test-data-<id>`, both removed on exit.
- The development volumes `engineering-intelligence_ei_postgres_alpine_data` and `engineering-intelligence_ei_postgres_data` were listed before testing and not touched. The volume list after the interrupted run could not be compared because the Docker daemon had stopped.
- No migration was reset or rewritten; the new migration is additive.
- When the development worker next starts on the owner's existing data directory, it will **not** claim it if any repository data is present: it reports `storage_not_empty`, and imports and cleanup stay disabled until the owner writes the marker as described in `SETUP.md`. An empty or new data directory is claimed automatically.

## 6. Pending

Nothing is pending. Every approved review finding is resolved and verified (section 8). Publication awaits owner approval.

## 7. Acceptance matrix (I01–I21)

| ID | Status | Evidence |
|---|---|---|
| I01 | **PASS** | Unchanged URL suite, unit ×3 |
| I02 | **PASS** | All three ING-001 migrations deploy from empty in every harness run, condition C and the real-stack E2E. Upgrade from `main` was verified with the default role names and with a custom application role (section 8.4). `app.installation` is read-only, and later tables get default privileges. |
| I03 | **PASS** | Byte-exact tree equality in integration runs 2 to 7 |
| I04 | **PASS** | Unchanged |
| I05 | **PASS** | Unchanged |
| I06 | **PASS** (F-04 resolved) | Final `files_discovered` equals the tree entries and `received_bytes` > 0 on the real pipeline |
| I07 | **PASS** | Cancellation in integration runs 2 to 7; Git exit 982–1,008 ms |
| I08 | **PASS** | Retry in integration runs 2 to 7 |
| I09 | **PASS** | Unit suite |
| I10 | **PASS** (F-02, A-2, A-7 resolved) | SIGKILL mid-clone: the orphaned Git was alive at maintenance in every integration run, stopped by the guard, its temporary clone removed, and the resumed import succeeded. Non-ASCII storage paths are matched only after a probe proves `ps` shows them verbatim (real probe test); otherwise `unknown`. Deleting a repository also removes its own leftover clones. |
| I11 | **PASS** | About 10,100–10,700 complete reads per run over byte-bounded pages, each exactly one snapshot (integration runs 2 to 7) |
| I12 | **PASS** (F-03, A-1, A-3 resolved) | Deletion after lease release on the real pipeline. Version 2 marker; a copy or restore detected by OID or cluster id; unreferenced storage never deleted; nothing removed after an ambiguous publication; missing snapshot storage rebuilt. |
| I13 | **PASS** | Unchanged suites |
| I14 | **PASS** (F-01 resolved) | Unknown fields rejected with 400 at both layers |
| I15 | **PASS** | Proxy suite, Playwright |
| I16 | **PASS; owner visual approval recorded** (C-1 to C-3, C-5 to C-10 resolved; section 8.6) | 14 UI regression tests, each confirmed to fail without its fix; fresh-copy Playwright 19 passed; real-stack E2E ×3 passed again after the corrections (section 8.4) |
| I17 | **PASS (automated)** (C-4, C-9 resolved) | axe passes. A polite live region announces phase and terminal changes, including a failed re-import of a ready repository, but not the first load. Manual assistive-technology testing remains out of scope. |
| I18 | **PASS** (previous stage) | Not re-run: the opt-in live test makes a network clone |
| I19 | **PASS** | Re-run after the corrections in the fresh frozen copy: build, typecheck, lint, format, setup check, A ×3, B ×3, C ×3 (each 414 passed + 1 opt-in skip), UI 52, formal 9, Playwright 19 (+1 opt-in skip) |
| I20 | **PASS, pending owner acceptance** | All 8 Medium findings and every approved Low finding are resolved. The fresh-context review of the corrections found 1 High and 9 Low/Info items; all are fixed except the deferred Info items in the backlog. No known Critical, High or Medium finding remains. Audit clean; gitleaks only the documented false positive. |
| I21 | **PASS** | This report, [ING-001-review.md](ING-001-review.md) section 6, `SETUP.md`, `SECURITY.md`, `DATA_API.md`, `TESTING.md`, `ARCHITECTURE.md`, ADR 0006, `.env.example`, backlog and memory updated |

## 8. Review remediation (approved 18 December 2026)

The owner approved remediation of the 8 Medium findings (A-1 to A-4, C-1 to C-4), of the Low findings A-5, A-7, B-1 to B-5 and C-5 to C-10, and of B-6 and B-7. Unrelated Info and cosmetic findings were deferred to the backlog. Existing security policies, development data and the zero-cost requirement were preserved.

### 8.1 Corrections

| ID | Change | Main files |
|---|---|---|
| A-1 | Marker version 2: installation id, database OID and cluster system identifier, all of which must match. A version 1 marker reports `marker_outdated` and is never rewritten automatically. Maintenance counts unknown storage, unknown snapshots and temporary clones of unknown imports as `unreferenced` and never deletes them. | `storage-ownership.ts`, `maintenance.ts`, `repositories.ts` (`getStorageIdentity`, `existingImportIds`), worker |
| A-2 | `ps` runs in a UTF-8 locale. Printable ASCII without a backslash is matched directly; any other character set is matched only after a probe process (`node -e` with a timer, killed and awaited) shows those characters verbatim, and only successful probes are cached. Control characters, or a failed probe, give `unknown`. Startup logs `process_guard`. | `process-guard.ts`, worker |
| A-3 | An ambiguous publication result removes nothing (FR-3). The unchanged short-circuit requires the snapshot's bare repository; otherwise it rebuilds and logs `snapshot_storage_missing`. | `import-job.ts` |
| A-4 | `ls-tree` parsed incrementally (`TreeParser`); blobs classified while streaming, keeping only the result; cumulative `IMPORT_MAX_TREE_PATH_BYTES` (default 64 MiB, maximum 512 MiB); `IMPORT_MAX_TREE_ENTRIES` maximum lowered to 1,000,000; display-prefix decoding (FR-1). | `discovery.ts`, `git.ts`, `import-job.ts`, `config` |
| A-5 | Free space is checked every 2 s during the clone and once after it (`disk_space`). | `git.ts`, `import-job.ts` |
| A-6 | Cleanup paths are assigned only after the directory exists. | `import-job.ts` |
| A-7 | No process-group signal once the leader has exited or been reaped; the misleading post-close signal was removed. | `git.ts` |
| B-1 | Per-claim fencing token `<worker id>:<16 hex>`. | `import-job.ts`, worker |
| B-2 | New migration `20261218140000_ing_001_app_role_grants`: application-role grants for any configured role name. Earlier migrations are not edited. | migration |
| B-3 | Cursor ordinal bounded to 2,147,483,647 (`400 invalid_cursor`). | `repositories.ts` |
| B-4 | Pages capped at 512 KiB of file data (at least one file); clients follow `nextCursor`. | `repositories.ts` |
| B-5 | `409 project_repositories_deleting`. | `repositories.ts`, `repository-routes.ts` |
| B-6 | Metadata, staging-snapshot and file-row writes fenced in SQL by the token and the running status. A refused write ends the attempt as `cancelled` or `lost`. | `repositories.ts`, `import-job.ts` |
| B-7 | The lease takes share locks, repository row first (FR-5). | `repositories.ts` |
| C-1 | Request sequencing and abort signals, plus a selected-project check, so callbacks from a previous project cannot load (FR-6). | `repositories-view.tsx` |
| C-2 | One abort controller per file table; late pages ignored. | `repository-detail.tsx` |
| C-3 | "Live updates paused" warning, shown for polls only (FR-8); a 404 shows "Repository deleted" and stops polling; back-off 2–32 s. | `repository-detail.tsx`, `live-updates.tsx` |
| C-4 | A polite live region announces phase and terminal changes, not the first load. A failed or cancelled re-import of a ready repository is announced as such (FR-7). | `live-updates.tsx`, both views |
| C-5 | `snapshot_changed` reloads the repository and restarts the file list, even when the snapshot id is unchanged (FR-9). | `repository-detail.tsx` |
| C-6 | Refresh after every action, including failed ones. | `repository-detail.tsx` |
| C-7 | Polling continues while a repository is being deleted. | `repository-detail.tsx` |
| C-8 | `key={selectedId}` on the import form. | `repositories-view.tsx` |
| C-9 | `aria-invalid` and `aria-describedby` on the delete-confirmation input. | `repository-detail.tsx` |
| C-10 | One request at a time (chained timeouts), aborted on stop, paused while the tab is hidden, immediate poll when it is shown. | `live-updates.tsx` |

### 8.2 Fresh-context review of the corrections

Three read-only reviewers were given the original findings and the current code, without the author's conclusions. The author checked every new finding against the code. FR-1 was reproduced by measurement.

| ID | Severity | Finding | Resolution |
|---|---|---|---|
| FR-1 | **High** | Escaping a non-UTF-8 path appended one string node per byte, and the full display text was kept per entry until finalization. **Measured:** 8 MiB of invalid paths retained 448 MiB of heap (256 MiB with one bad byte per 4 KiB path). | **Fixed.** Parts joined once; non-UTF-8 paths decoded only up to the display length; discovery keeps only the display prefix and the language. Retained heap is now 4.3 MiB in all three cases. Regression test in a child process with explicit GC (threshold 16 MiB; the version without the fix fails it). |
| FR-2 | Low | A-1 made the temporary clone of a crashed import permanent once its repository was deleted (rows cascade, so the import id becomes unknown). | **Fixed.** Repository deletion removes its own imports' clones first, under the process and quiet-period guards, and retries while one is busy or recent. |
| FR-3 | Low | After a socket failure during `COMMIT`, a state re-read can still see `staging` before the commit is visible. | **Fixed.** Nothing is removed after a publication error; the orphan-staging sweep handles a snapshot that stays `staging`. |
| FR-4 | Low | After a `cat-file` protocol error, output kept being buffered and Git was not stopped. | **Fixed.** Git is aborted at once and nothing more is buffered (test with a commit SHA). |
| FR-5 | Low | The B-7 lease locked the snapshot before the repository, the opposite order to publication and deletion (deadlock risk). | **Fixed.** Repository row first, then the snapshot. |
| FR-6 | Low | An import submitted in project A that finished after a switch to B could load A's list under B. | **Fixed** (test). |
| FR-7 | Low | A failed re-import of a ready repository was announced as "Ready." | **Fixed** (test). |
| FR-8 | Low | "Retrying automatically" was shown after a failed action when nothing was polling. | **Fixed** (test). |
| FR-9 | Low | The file list could stay on "Reloading…" if the snapshot id did not change. | **Fixed** (test). |
| FR-10 | Low | The grants migration selected roles by any (inherited or `PUBLIC`) `USAGE` on `app`. | **Fixed.** Login roles with a direct grant only, excluding superusers, the owner and the owner's members. The migration is new in this stage and was applied only to isolated test databases. |
| FR-11 | Info | The detail page could keep state if reused for another id. | **Fixed:** `key` on the page. |
| — | Info | Probe failures not cached; tab switching skips back-off; spinner after a failed first load; non-locking B-6 fence window; A-5 overshoot; A-7 helper wait; memory at the maximum limits. | Deferred to `tasks/BACKLOG.md` (ING-R-*). |
| — | Info | Every existing data directory now reports `marker_outdated` until the marker is rewritten, and so does a restore into a new database or cluster. | Documented in `SETUP.md` and ADR 0006 (deliberately fail-closed). |

The reviewers confirmed B-3, B-4, B-5, C-2, C-6 to C-10, A-5 to A-7 and the A-1 to A-3 cores as resolved, with no fail-open path in A-2.

### 8.3 Regression tests added

- **Unit** (414 + 1 opt-in skip, from 391):
  - `TreeParser` across arbitrary chunk boundaries, the path-byte limit, runaway and unterminated records, and paths copied out of their chunk;
  - the heap bound, display-prefix decoding, and language for long paths;
  - marker version 2 (copy, restore and other installation; version 1 outdated; malformed digits);
  - the probe (cached, control characters, a real non-ASCII directory with no probe left behind);
  - unreferenced storage kept;
  - deletion removing its own clones;
  - an ambiguous publish (committed, unreadable state, still `staging`);
  - missing snapshot storage rebuilt;
  - path-byte and in-clone disk limits;
  - per-claim tokens and a refused write ending as cancelled;
  - the `cat-file` protocol error;
  - `project_repositories_deleting`.
- **UI** (52, from 38): 14 tests for C-1 to C-10 and FR-6 to FR-9. Each was run against code with its fix removed and failed.
- **Integration** (51, from 46):
  - fenced writes refused for a stale worker;
  - out-of-range cursor;
  - byte-bounded pages;
  - project deletion while repositories are being deleted;
  - the lease waiting on and then refused by a deletion;
  - storage identity;
  - known imports;
  - readers following `nextCursor`.

### 8.4 Verification (all after the final code change unless noted)

| Check | Command | Result |
|---|---|---|
| Typecheck, lint, format | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `npx prettier --check packages`, `tsc` for the tools and web-test configs | Exit 0. Two ING-001 package files were reformatted; the change was layout only. |
| Unit ×3 | `pnpm test` | 414 passed, 1 opt-in skip, on each run |
| UI | `pnpm test:ui` | 52 passed |
| Integration | `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test:integration` | Runs 2 to 4 and 5 to 7 all passed 51/51; runs 5 to 7 followed the last code change. Run 1 found two failures: the pipeline readers assumed one page held every file (invalid after B-4) and a cascade from it. The test was fixed to follow `nextCursor`. Measured per run: publish of 4,011 files 2.4 s, cancel to Git exit 982–1,008 ms, at most 2 pages per read. The mid-read `snapshot_changed` restart did not occur in these runs (`restartedReads` 0); stale cursors are asserted separately. |
| Upgrade from `main` | `scratchpad/upgrade.sh` with `ei_app` and with `revfolio_custom_app` | Both: `main`'s 2 migrations, then the 3 ING-001 migrations applied, a re-run has nothing pending, and the heartbeat row is preserved. Application role: DML on every `app` table (0 missing), `SELECT` only on `app.installation`, no `CREATE`, default privileges on a later table. Queue role: no `app` usage. Storage identity readable by the application role. |
| Real-stack E2E ×3 | Isolated compose project `ei-e2e-<hex>`; built API and worker under `env -i`; `ING_E2E_REAL=1 … playwright test tests/e2e/ing-001-real.spec.ts` | 3/3 passed. Worker startup logged `ready`, then storage ownership `claimed`, then the process guard `ok`; maintenance then logged `verified` with 0 unreferenced. The marker had version 2 with all three values. Logs had no credentials, URLs or repository names. API and worker stopped by PID; project removed. A first attempt did not start the services because of a path error in the start script; its 3 skipped runs are not counted. |
| Fresh frozen copy | `scratchpad/conditions-ab.sh`, `conditions-c.sh` | Build, typecheck, lint, format and setup check exit 0. A ×3, B ×3 and C ×3: 414 passed + 1 skip each. UI 52, formal 9, Playwright 19 passed + 1 opt-in skip. |
| Security | `pnpm audit --audit-level low`; `gitleaks dir --redact` over a copy of the 98 changed and new paths; `git diff --check`; trailing-space check of new files | No known vulnerabilities. One finding: the documented false positive (`main` SHA in `ING-001-testing.md` line 9). Whitespace clean. |

Not re-run: the opt-in live GitHub test (I18), unchanged and covered by the real-stack E2E, which clones the same repository.

### 8.5 Data preservation

- Every database check used its own compose project with an explicit `-p` (`engineering-intelligence-test-*`, `ei-upgrade-*`, `ei-e2e-*`, `ei-final-*`), and every project was removed with `down -v`. No containers from these projects remain.
- The real-stack E2E ran Prisma directly under `env -i` with only the isolated URL, so the owner's `.local/infra.env` was never read.
- The owner's volumes, container, `.local` files and `simms-local_*` resources were not touched.
- No migration was reset or rewritten.
- **Owner action after publication:** the existing development data directory has a version 1 marker, or none. The worker will report `marker_outdated` (or `storage_not_empty`), and imports and cleanup stay disabled until the marker is rewritten with the procedure in `SETUP.md`.

### 8.6 Owner visual approval (publication stage)

- 16 screenshots of the new pages were captured from the production build: 11 from the real stack and 5 with labelled synthetic API data. They are stored in [docs/design/reviews/ING-001/](../design/reviews/ING-001/README.md).
- Before capture, three visual defects found during the author's inspection were fixed:
  - "1 files" now reads "1 file" (`formatFileCount`, with a unit test);
  - the Project label now sits above its dropdown;
  - the "Live updates paused" text no longer ends in ".).".
- The UI suite is now 53 tests.
- **The owner approved the visuals on 18 December 2026**, recorded in the session; no agent approval was substituted.
- Known item outside ING-001: the UI-001 shell truncates the breadcrumb at 375 px (backlog ING-R-UI2).

## 9. Publication record (19 December 2026)

| Item | Value |
|---|---|
| Branch | `feat/ing-001-public-repo-import` (from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`) |
| Implementation commit | `d3e002aa026b2eb50d3af0415235c5ba01e1a0be` (115 paths) |
| Staged checks | `git diff --cached --check` clean; `gitleaks git --staged`: 1 known false positive (a commit ID in `ING-001-testing.md`) |
| Pull request | [#6](https://github.com/Vruxak21/engineering-intelligence/pull/6), squash-merged by the repository owner account |
| Merge commit | `2c8cb45d208fcaecdbef3b15bf767a2c29cdac08`; tree identical to the implementation commit |
| `main` synchronization | local `main` = `origin/main` = `2c8cb45` |
| Fresh remote clone | clone of the pushed branch, HEAD verified; cache-free `pnpm install --frozen-lockfile`; build, typecheck, lint, format, setup, audit (no known vulnerabilities) exit 0; unit 414 passed + 1 skipped ×3; UI 53/53; formal 9/9; Playwright 19/19; integration 51/51 (patched Git 2.56.1, isolated compose project); tree clean afterwards. The first integration attempt was interrupted by a session end before any results and was rerun. Results posted on the PR. |
| Branch protection and CI | none on `main`; hosted CI inactive by policy (`quality.yml.disabled`) |
| Authentication | per-command token for the repository owner account; the global active GitHub CLI account was not changed |
| Owner data | development volumes, container and `.local` data untouched; no migration applied to the development database |
