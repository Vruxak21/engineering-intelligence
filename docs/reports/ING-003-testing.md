# ING-003 formal testing: ZIP and local project import

**Date:** 21–22 December 2026.
**Branch:** `feat/ing-003-zip-local-import`, from `main` at `34b66c9`. The branch is uncommitted, and nothing has been committed, pushed or merged.
**Approval:** formal testing of ING-003 (owner message of 22 December 2026, with a continuation message the same day).
**Stopped before:** formal code review approval. No product code was changed in this stage. Phase 07 has not started.
**Remediation:** the findings below were remediated and retested on 22 December 2026; see [`ING-003-remediation.md`](ING-003-remediation.md) for the changes and the acceptance matrix after remediation.
**Verdict:** **not ready for review sign-off or publication.** Most criteria pass. Six acceptance criteria are not met and three are partly met (section 2), and the findings in section 10 include one High and four Medium.

## 1. Summary

- **What passes.**
  - Archive validation:
    - 48 hostile constructions, all rejected or excluded;
    - 10,000 fuzzed mutants with no hang, crash or untyped error;
    - bombs stopped with bounded memory.
  - Local-folder isolation (L01–L06):
    - roots enforced, and links never followed;
    - special files, hard links and unreadable files excluded;
    - hostile `.git` configurations run nothing;
    - the source folder's hash is unchanged after preview, import, re-import and deletion.
  - Content hashing and duplicate detection.
  - The migration upgrade and least-privilege grants.
  - The real-stack browser E2E, with 0 axe violations.
  - Fresh frozen install, conditions A/B/C ×3, UI, formal and Playwright suites.
  - Isolated `dev:up`/`dev:down`.
- **What does not pass.**
  - **T3-01 (High):** deleting an archive repository leaves its uploaded archives on disk indefinitely, including excluded secrets (C03, Q8).
  - **T3-02 (Medium):** the storage quota is only checked when an upload starts. Archive expansion, local imports and GitHub imports can exceed it (C05).
  - **T3-03 (Medium):** uploads have no idle or total timeout. A stalled upload held the single upload slot for 330 s on the built API, until the client gave up (S9).
  - **T3-04 (Medium):** a 1 GiB upload through the real stack grew API memory by 120–130 MiB (Z05 limit: 64 MiB).
  - **T3-05 (Medium, intermittent, root cause open):** a worker restart in the middle of an import sometimes leaves the import queued, with its pg-boss retry not claimed by the new worker for about 10 minutes (C02); see section 9.2.
  - **R01:**
    - the existing B-4 integration test now fails deterministically (T3-11);
    - `pnpm audit` fails on a High `mysql2` advisory, which also fails `main` (T3-12).
  - Lower-severity deviations from the approved plan: T3-06 to T3-10 and T3-13.
- **The documented deviations, assessed (section 3):**
  - **Quota:** fails C05, not only for local imports as documented.
  - **Snapshot permissions:** fails the plan 5.7 requirement. The objects are 0400; directories, `HEAD` and `config` are not read-only.
  - **Chunked uploads:** the implementation report's claim that they are refused is wrong at the API (T3-08).
- **Intermittent failures (section 9):**
  - The hot-reload lifecycle failure is a missed file-watch event, not a slow restart. It also happens on `main`.
  - The worker-restart failure is intermittent. It reproduced on a stack shared between repetitions and in one full-suite run, but passed in 5 of 5 clean repetitions. Its root cause is not established (section 9.2).
  - No timeouts were raised to hide either failure.
- **Owner resources preserved.**
  - The access key: SHA-256 prefix `95d214da78e4abb2`, mtime `19 Dec 14:01`, unchanged.
  - `.local/data`, `.local/infra.env`, `.local/test-data`, `.local/test.env` and `.env` are present and unchanged.
  - Both owner volumes are present.
  - The owner's container `engineering-intelligence-postgres-1` was never touched. It restarted on its own restart policy when Docker Desktop was started at the beginning of this stage.
  - `simms-local` containers were not touched.
  - The development database was not used or migrated, and no original project folder was read or written.
  - Every database was an isolated Compose project with an explicit `-p`, removed with `down -v`.

## 2. Acceptance matrix (plan section 8)

Status values: **Passed**, **Partly met** (the criterion holds except where stated), **Not met**, **Not verified**.

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| Z01 | 1,000-file archive imports; counts and every SHA-256 match the manifest | **Passed** | Pipeline Z01: 1,000 entries, 900 included, SHAs equal the manifest, `tree_sha` and ref verified, no commit objects (only 900 blobs and 11 trees). Upload and inspection 1.9–2.0 s, import 2.3 s, worker RSS growth 5.7 MiB (4.1) |
| Z02 | ≥ 40 hostile constructions rejected or excluded with the expected code; nothing created outside storage | **Not met** (47 of 48) | 48 constructions (4.2). The case-fold duplicate (`Read.md` and `read.md`) imports both files with a warning; plan 5.5 and 5.7 require `duplicate_path` (T3-09). No new files appeared in `EI_DATA_DIR` or `/tmp` outside storage; no sentinel ran |
| Z03 | 10 GiB-expanding bomb stopped with `archive_bomb` within 2× the cap; RSS growth ≤ 128 MiB | **Not met** (code only) | Lying-size bomb (10.4 MB archive): the reader yielded exactly the declared 524,288 bytes, then stopped. Worker RSS growth 8.1 MiB. The code is `archive_invalid`, not `archive_bomb` (T3-10). The honest 3.5 GiB ratio bomb and the overlapping-entry bomb give `archive_bomb` |
| Z04 | Overlapping entries and local/central mismatch rejected | **Passed** | Unit tests (`ing003-archive.test.ts`) and the integration corpus: overlap gives `archive_bomb`; name and method mismatches give `archive_invalid` |
| Z05 | 1 GiB upload: API RSS growth ≤ 64 MiB; bad requests refused with 413/400/415/401/403; aborted upload leaves no file | **Not met** | Real stack, 1 GiB upload through the web proxy: API RSS +129.8 MiB and +119.6 MiB (two runs), Next.js +211 MiB and +172 MiB (T3-04). The in-process 256 MiB measurement grew 26–47 MiB. Over-length 413, wrong type 415, no session 401, cross-origin and cross-site 403, foreign host 421. A lying length gets a closed socket, not 400; a bad signature gets a reset, not 415 (T3-06). Aborted and lying uploads leave no `.part` file |
| Z06 | Sensitive and excluded content absent from the object store | **Passed** for snapshot stores | Sentinel scan: 0 hits in 18 files across stores (pipeline), and 0 in the E2E snapshot stores. **Caveat:** temporary archives keep secrets while live, and indefinitely after a deletion race (T3-01) |
| Z07 | ZIP with `.git` (hooks, hostile config) imports source-only; `.git` entries `vcs_metadata`; nothing runs | **Passed** | `.git/config`, `.git/hooks/post-checkout`, `sub/.GIT/config`, `sub/git~1/config` → `vcs_metadata`; `sub/.git\u200c/config` → `invalid_path` (still excluded). No marker ran |
| L01 | Outside roots, `..`, escaping link, root containing `EI_DATA_DIR`: refused or pruned | **Passed** | All 404. The root's preview prunes `revfolio-data` as `outside_root` |
| L02 | FIFO, socket, device, hard link, unreadable, symlink loop recorded; import within 30 s | **Passed** (device not testable) | Links and loops `symlink`; hard link, FIFO and socket `special_file`; chmod-000 file and folder `unreadable`; import 2.1–2.3 s. Creating a device node needs root, so it was not tested in folders (the archive device entry was) |
| L03 | Source folder unchanged (content hash and file list) after preview, import, re-import, deletion | **Passed** | Tree hash (path, mode, size, mtime, link count, content) equal before and after, in the pipeline (Git-backed, including `.git`) and in every real-stack E2E run |
| L04 | Git-backed import records the real HEAD and branch; hostile config runs nothing and alternates are refused | **Passed** | Pipeline L04 (real commit of the chosen branch), and the hostile fixture (fsmonitor, hooks, packObjectsHook, sshCommand, outside alternates) refused, 0 markers. Without a patched Git (`GIT_BINARY` unset under `dev:up`), the start-up probe disables Git-backed mode (`disabled:probe_git_unsupported`) as designed |
| L05 | Files-only of a folder with `.git`: `history = none`, no commit; no commit shown without `.git` | **Passed** | Pipeline and E2E (`snapshots: none:published`); the UI test shows an archive repository without commit ids |
| L06 | A file modified during the read fails with `source_changed`, then succeeds on retry | **Passed** | Succeeded on attempt 2; `requeued` logged |
| C01 | Identical archive or unchanged folder → unchanged; any content or pattern change → new snapshot | **Partly met** | Identical (even renamed) archive and unchanged folder: unchanged, no new snapshot. Content and pattern changes give a new snapshot that supersedes the old. A repository-level pattern change is not applied to a later archive re-import whose upload carries no patterns, although the API says `appliesFrom: next_import` (T3-07); the UI copies the patterns, so UI flows are correct |
| C02 | Cancel during inspection and reading within 5 s; restart requeues without an attempt; maintenance removes expired uploads only | **Not met** (intermittent) | Cancel while reading: 207–208 ms. Restart: passes in some runs, fails in others (T3-05, section 9.2). Expiry removes expired uploads and leaves unknown files. Cancelling an inspection was not exercised at integration level (Not verified) |
| C03 | Deleting archive and local repositories removes rows, object stores and uploads; source folder untouched | **Not met** | Rows and object stores removed, and the local folder untouched. Uploaded archives remain when the deletion happens before maintenance has released them, which is the normal case right after an import: seen in the pipeline and in every real-stack E2E run (T3-01) |
| C04 | User patterns exclude as `user_excluded` and cannot re-include protected reasons | **Passed** | Protected reasons are decided before patterns, and patterns have no negation (`exclusion-patterns.ts`); unit pattern tests; pipeline pattern change gives `user_excluded`, and `.env` stays `sensitive` |
| C05 | Entry count, path bytes, depth, expanded bytes, storage quota and free disk each fail with their code at limit + 1 | **Not met** | Entries `too_many_files` and expanded `too_large` at limit + 1, `ready` at the limit; free-disk floor `disk_space` (worker) and `507 disk_space` (API); upload quota `507 storage_quota`. A local import at quota + 1 byte succeeds (T3-02) |
| U01 | Four-source switch, panels, preview, badges, history note render; keyboard-only works; axe 0 | **Passed** | UI suite 89/89 (including the four-source R-14 keyboard test); real-stack E2E with axe (WCAG 2.2 AA tags) at the ZIP preview, the local preview and the archive detail page: 0 violations ×2 runs |
| U02 | GitHub imports, pages and link behave exactly as before | **Partly met** | Existing suites pass. Display paths with control or bidirectional characters now show escaped code points (`\u{0001}`) and are capped at 1,024 characters, for GitHub snapshots too (the S10 escaping). This is visible and breaks the B-4 test (T3-11) |
| R01 | All existing suites pass unchanged; build, typecheck, lint, format, audit, setup pass; policies unchanged | **Not met** | B-4 fails (T3-11); `pnpm audit` fails on `mysql2` (T3-12, also on `main`). Everything else passes (section 7). pnpm policies unchanged; lockfile unchanged by a frozen install |
| R02 | `dev:up` applies the migration and starts with the new queue on an isolated database; `dev:down` unchanged | **Passed** | Section 8 |
| R03 | ADR 0009, `SETUP.md`, `DATA_API.md`, `SECURITY.md`, `.env.example`, memory updated; gitleaks clean | **Partly met** | Documents updated; gitleaks: no secrets in the ING-003 changes (section 6). The implementation report states that chunked uploads are refused; the API accepts them (T3-08) |

**Plan items outside the numbered criteria:**

- **Plan 5.7, read-only snapshot directories:** **Not met** (section 3).
- **Plan 5.7, cross-repository duplicate warning:** **Not implemented** (T3-13).
- **Plan S9, upload timeouts and required length:** **Not met** (T3-03, T3-08).

## 3. Documented deviations assessed against the approved criteria

| Deviation (implementation report section 6) | Requirement | Measured | Assessment |
|---|---|---|---|
| 6. Storage quota checked at upload, not before local imports | C05: the storage quota fails with its code at limit + 1; Q7 approved the limits as aggregate | Usage 207,827 bytes, quota 207,826: local source 201, import 202, import **succeeded**. The quota sums `stored_bytes` of snapshots and the sizes of live archives. It is checked only when an upload begins and while it streams. An archive's expansion, local imports and GitHub imports are never checked, and snapshots from before the migration have no `stored_bytes`, so they are not counted | **Fails C05.** Wider than documented: it covers archive expansion and GitHub imports too, not only local imports. The free-disk floor does hold at import time |
| 5. Snapshot directories not made read-only | Plan 5.7: object directories `0500`, files `0400` after publication | Directory `700`, `HEAD` and `config` `600`, objects `400` | **Fails plan 5.7.** Objects are read-only because Git writes them so; nothing else is. The API has no write path to snapshots (no route writes there), which was verified by review of the routes, not by a test |
| 7. "Uploads need a declared content-length, and chunked uploads are refused" | Plan S9: length required; idle and total timeouts | Built API: chunked upload without `content-length` → **201** (accepted and inspected). The web proxy does require a length (17 proxy tests). No idle or total timeout: a stall held the slot for 330 s, until the client gave up | **The statement is wrong at the API.** The streaming caps (size, quota, disk) still bound a chunked upload, so the impact is Low. The missing timeouts are T3-03 |
| Not documented: refused uploads get no response | Z05: refused with 413/400/415 | Bad signature and over-cap stream: the socket is reset before the 4xx reply is written (`ECONNRESET`); through the proxy the browser sees a failure, not the reason | **Fails Z05 for those cases** (T3-06) |
| Not documented: case-fold duplicates | Plan 5.5/5.7: excluded as `duplicate_path` (first wins) | Both imported, with a `case_collisions` preview warning | **Deviation** (T3-09). Exact and NFC duplicates are rejected as `archive_ambiguous`, which follows the owner's correction ("reject ambiguous archive paths … normalization collisions") rather than plan 5.7's "first occurrence wins" |

## 4. Integration harness

### 4.1 Commands and results

| Command | Result |
|---|---|
| `pnpm build` | exit 0 |
| `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test:integration` (run 1) | exit 1: 113 passed, 7 expected fail, **1 failed** (B-4, T3-11); duration 592 s |
| Same (run 2) | exit 1: identical result |
| `tests/ing003-pipeline.test.ts` on a scratch isolated stack, runs 1–7 | Runs 1–4 found test defects (fixed, section 11). Run 5: 28 passed, 7 expected fail, 1 failed (test defect). Run 6: 24 passed, 7 expected fail, 5 failed (one test defect, then the worker-restart failure and three tests that failed after it). Run 7 (local, temporary-archive, limit and migration blocks): 21 passed, 1 expected fail |
| `tests/ing003-pipeline.test.ts` within the harness | Passed in both harness runs (36 tests: 29 passed, 7 expected fail) |

The seven `it.fails` tests each assert a requirement that the implementation does not meet. They pass only while the requirement fails, so a fix turns them red, prompting their conversion into ordinary tests: C01 contract (T3-07), plan 5.7 read-only (section 3), C03 uploads (T3-01), S9 refused-upload response (T3-06), plan 5.5 case-fold (T3-09), Z03 code (T3-10), C05 local quota (T3-02).

### 4.2 Hostile archive corpus (Z02, 48 constructions)

| Outcome | Constructions |
|---|---|
| Rejected `archive_ambiguous` (14) | `../x.txt`, `/abs.txt`, `C:\x.txt`, `C:x.txt`, `a\..\b.txt`, `a/./b.txt`, `a//b.txt`, `a/../../b.txt`, `./a.txt`, a NUL in a name, exact duplicate, NFC/NFD duplicate, file/directory conflict, explicit directory and file of one name |
| Rejected `archive_invalid` (7) | Overlong UTF-8 flagged as UTF-8; local/central name mismatch; local/central method mismatch; gap between entries; truncated; non-ZIP renamed `.zip`; appended junk |
| Rejected `archive_bomb` (2) | Overlapping entries (non-recursive bomb); honest 3.5 GiB ratio bomb |
| Refused at upload (1) | Prepended stub (self-extractor): refused on its signature, but without a response (T3-06) |
| Imported, entry excluded with its reason (19) | Non-UTF-8 name, U+202E and control characters, 4,097-byte name, 65-level depth (`invalid_path`); symlink (`symlink`); FIFO, device, socket (`special_file`); encrypted (`encrypted`); methods 9, 12, 14, 93, 95, 99 (`unsupported_compression`); nested ZIP (`binary_extension`); `.git` with hooks (`vcs_metadata`, Z07); secrets (`sensitive`); LFS pointer (`lfs_pointer`) |
| Imported as data (2) | Empty archive; HTML, SVG and JavaScript stored as text, never rendered |
| Valid by design (1) | A comment containing a fake end record |
| Import failed `archive_invalid` (1) | CRC mismatch, detected while reading |
| **Wrong outcome (1)** | Case-fold duplicates imported (T3-09) |

### 4.3 Property and fuzz robustness

A scratch fuzzer mutated two valid seeds (deflate and stored, with a symlink) by byte flips, 32-bit field overwrites, truncation, insertion and deletion. It ran each mutant through `openArchive` and read every file entry, with a 10 s deadline per case.

| Seed | Cases | Rejected (typed code) | Opened and read | Hangs | Untyped errors | Slowest case | RSS |
|---|---|---|---|---|---|---|---|
| 20261222 | 5,000 | 4,844 (`archive_invalid` 4,813, `archive_ambiguous` 23, `archive_bomb` 5, `too_many_files` 3) | 156 | 0 | 0 | 4 ms | 135 MiB |
| 424242 | 5,000 | 4,821 (`archive_invalid` 4,769, `archive_ambiguous` 38, `archive_bomb` 9, `too_many_files` 5) | 179 | 0 | 0 | 2 ms | 134 MiB |

### 4.4 Temporary archives, incomplete uploads and crash recovery

| Case | Result |
|---|---|
| Unused upload past its expiry | Status `expired`; file deleted; an unknown file in `uploads/` left untouched |
| Partial `.part` of an upload whose API stopped (stale `receiving`) | Removed by maintenance; the source is removed; a new upload then succeeds |
| Aborted upload (client destroys mid-body) | No `.part` left; slot freed; no source left in `receiving` (also on the built API after the stall probe) |
| Lying `content-length` | Connection closed (no response); no file; slot freed |
| Stalled upload | In-process API: after 15 s a second upload got `409 upload_busy`. Built API: the stall was held for 330 s, until the client gave up; the server never ended it (T3-03) |
| Inspection whose worker died | Recovered after two maintenance passes 16 s apart (staleness first returns it to `received`; it is re-sent once quiet for 15 s). With the default 60 s maintenance interval, recovery takes up to about 2 minutes |
| Consumed archives | Released by the next maintenance pass, unless the repository is deleted first (T3-01) |

### 4.5 Resource measurements

| Measurement | Value |
|---|---|
| Z01 (168 KB to 3.0 MB archives, 1,000 files) | Upload and inspection 1.87–1.99 s; import 2.26 s; worker RSS +5.7 MiB |
| Z03 lying bomb (10.4 MB) | Reader stopped at the declared 524,288 bytes; import 2.06 s; worker RSS +8.1 MiB |
| Z05 in-process, 256 MiB streamed upload | API process RSS +25.9 MiB and +47.5 MiB (two runs) |
| Z05 real stack, 1 GiB through the web proxy | API +129.8 and +119.6 MiB; Next.js (`scripts/web.mjs` and its children) +211.2 and +171.9 MiB; worker +0.6 and +1.7 MiB; the upload and inspection completed within an 18.7–18.8 s browser test |
| Real stack, small fixtures only | API +7.7 MiB, Next.js +67 MiB, worker +2.5 MiB |
| Local import of 1,200 × 512 KiB files | Cancel while reading: 207–208 ms |
| L02 files-only import | 2.06–2.27 s |
| Storage usage after the pipeline | 207,827 bytes |

## 5. Migration upgrade and least privilege

An isolated stack was migrated with `main`'s six migrations, from a `main` checkout at `f3eb765` whose code equals `34b66c9`. Data like ING-001/002's was inserted as `ei_app`: a project, a GitHub repository, a succeeded import, a published snapshot, and two files, one excluded as `sensitive`. Then the branch's `prisma migrate deploy` applied the ING-003 migration.

| Check | Result |
|---|---|
| `migrate deploy` (branch) | exit 0, the ING-003 migration applied |
| `migrate status` | exit 0, "Database schema is up to date!" (7 migrations) |
| `migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` | exit 0, "No difference detected." |
| Existing rows | Repository `provider = github`, `exclusion_patterns = []`, local columns NULL; snapshot `history = git`, `tree_sha`, `content_digest` and `stored_bytes` NULL; import `exclusion_patterns = []`; both file rows kept |
| Ownership | All 10 `app` tables owned by `ei_migrate`, including `import_sources` |
| Grants | `ei_app`: SELECT, INSERT, UPDATE, DELETE on every table (`installation`: SELECT); no TRUNCATE, TRIGGER or REFERENCES; no CREATE on `app`. `ei_queue`: no USAGE on `app` and no SELECT on `import_sources` |
| New constraints on old rows | `repositories_github_shape`, `repositories_local_shape` and `repositories_source_shape` all hold for the existing GitHub row |

The pipeline's fresh-database checks agree: the constraint names and `import_sources_kind_shape` are enforced, and a second concurrent upload is refused.

## 6. Real-stack browser E2E (opt-in `tests/e2e/ing-003-real.spec.ts`)

A scratch driver started:
- an isolated Compose project (`ei-real-<8 hex>`), with the 7 migrations;
- the **built** API and worker (`dist/main.js`) in production mode, with a minimal environment, a scratch access key, a scratch `EI_DATA_DIR`, and `IMPORT_LOCAL_ROOTS` set to a scratch root;
- Next.js (`scripts/web.mjs start`), started by the spec.

The browser flow:
- unlock and create a project;
- ZIP upload through the streaming proxy, preview, change a pattern (Import stays disabled until the pattern is applied), axe check, import;
- check the files (`README.md` included, `docs/guide.md` `user_excluded`, `.env` `sensitive`) and the source-snapshot description, axe check;
- re-import from a second archive, giving a new snapshot;
- import a local folder in files-only mode, with an axe check at its preview;
- optionally, a 1 GiB upload;
- delete the archive repository.

| Run | Result | Notes |
|---|---|---|
| 1 | Playwright failed | Spec defect: expected the "no Git history" badge on the preview card. Fixed (section 11). Driver probes ran (below) |
| 2, 3 | Passed (17.5 s, 17.3 s) | |
| 4, 5 | Passed with the 1 GiB upload (18.7 s, 18.8 s) | Z05 measurements (section 4.5) |
| 6 | Passed with axe at 3 states (19.3 s) | 0 violations |

**After every run:**

- **Unchanged:** the local folder's tree hash. Process exits 0. Logs had no access key or fixture secret. No error-level log events.
- **Present:** 2 archives of the deleted repository in `uploads/`, plus the live ones (T3-01). The `.env` text appeared only in those archives (3 files), never in snapshot stores.

**Direct API probes (built API, production defaults):**

| Probe | Result |
|---|---|
| Chunked upload, no `content-length` | **201**, accepted and inspected (T3-08) |
| Bad signature, `content-length: 1000` | Socket reset after 4–5 ms; no 415 (T3-06) |
| Stall: 4 bytes of a declared 100,000, then nothing | Not ended by the server; the client closed it at 330 s (T3-03). Afterwards: no source in `receiving` |

## 7. Regression, fresh frozen install and conditions A, B and C

### 7.1 Main checkout

| Command | Result |
|---|---|
| `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test` ×3 | exit 0 ×3: 708 passed, 5 skipped (opt-in live tests) |
| `pnpm test:ui` ×2 | 89/89 ×2 |
| `vitest run --config vitest.formal.config.ts` | 9/9 |
| `pnpm test:e2e` | 21 passed, 3 skipped (the opt-in real specs ING-001, ING-002, ING-003) |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | exit 0 (format after formatting the two new test files) |
| `git diff --check` | exit 0 |
| `python3 scripts/check_setup.py` | exit 0, "Foundation structure OK." |

### 7.2 Fresh frozen installation (scratch copy)

The copy held the 455 tracked and untracked non-ignored files, without `.local` or `.env`. Install: `pnpm install --frozen-lockfile` with an empty store and cache.

| Step | Result |
|---|---|
| Install | exit 0 (155 s); lockfile byte-identical |
| Build, format, lint, typecheck, setup | exit 0 each |
| `pnpm audit --audit-level low` | **exit 1**: 1 High, `mysql2` ≤ 3.24.6, SQL injection under `NO_BACKSLASH_ESCAPES` (GHSA-f763-mv98-7rv9). Path `@prisma/client > prisma > mysql2`. `main` (`f3eb765`) fails identically (T3-12) |
| Condition A (no `.local`) ×3 | exit 0 ×3: 707 passed, 6 skipped |
| UI, formal, Playwright | 89/89; 9/9; 21 passed, 3 skipped |
| Condition B (unreachable `infra.env`) ×3 | exit 0 ×3: 707 passed, 6 skipped |
| Condition C (own project `ei-final-<12 hex>`, `db:migrate:deploy`) ×3 | exit 0 ×3: 707 passed, 6 skipped; project removed |

The sixth skip in the copy is `publishable-tree`, which skips outside a Git work tree.

### 7.3 Security scans

| Scan | Result |
|---|---|
| `gitleaks dir --redact` on the 78 changed and new files | 1 hit: `generic-api-key` on the environment variable name `ING003_E2E_SECRETS_FILE` in the new spec's skip message. False positive; no secret |
| `gitleaks git --redact` (history) | 34 hits, all `sourcegraph-access-token` on 40-character commit SHAs in published reports. These are the 28 recorded before plus 6 from the ING-002 reports merged since. None from ING-003. This report avoids full SHAs |
| `trivy fs` (vuln, secret, misconfig, license) | 1 High vulnerability: the same `mysql2` advisory, CVE-2026-139877, fixed in 3.25.0. 4 pre-existing Dockerfile misconfigurations (root user, `RUN cd`, no HEALTHCHECK). No secrets |

## 8. Isolated `dev:up` and `dev:down` (R02)

The test ran in the fresh copy with DEV-001's isolated settings: `EI_COMPOSE_PROJECT=engineering-intelligence-devtest`, `POSTGRES_PORT=55432`, `WEB_PORT=3210`, `API_PORT=3211`, `OLLAMA_BASE_URL=http://127.0.0.1:11999` and a scratch `IMPORT_LOCAL_ROOTS`. All four ports were free beforehand, and no `devtest` containers existed.

| Step | Result |
|---|---|
| `pnpm dev:up -d` | exit 0 in 11 s. Created `.local/infra.env` (0600) in `.local` (0700), started PostgreSQL, applied all 7 migrations, and started the worker, API and web. Docker was already running and was left alone. It started its own `ollama serve` on port 11999 |
| Endpoints | Web 200; `/health` 200; `/ready` 200; `/projects` 401; `/local/roots` 401 |
| Worker start-up | `storage_ownership: claimed`, `process_guard: ok`, `local_sources: roots 1, supported, git disabled:probe_git_unsupported` (no `GIT_BINARY`, so Apple Git 2.50.1 is refused, as documented), the first `source_maintenance` and `repository_maintenance` passes, `ready` |
| `pnpm dev:status` | exit 0; all apps running; "Started by dev:up: docker=false, ollama=serve, postgres=true" |
| `pnpm dev:down` | exit 0 in 2 s. Stopped api, web, worker and `ollama serve`, then `compose stop` (data volume kept); "Docker is left running." No app process or listening port remained |
| Clean-up | The `devtest` container and volume were removed with `down -v`. The owner's container was untouched |

## 9. Intermittent failures

### 9.1 Hot-reload lifecycle test (`tests/api-lifecycle.test.ts`, T2-07)

- **Failure:** "API hot reload did not restart", 5,514 ms into the test, under full-suite load (once in the implementation-stage unit run). The application's 5 s windows were left unchanged.
- **Measurement:** a scratch script reproduced the test's steps exactly and timed them without the 5 s windows:
  - copy the API into a temporary workspace and run `pnpm dev:api`;
  - edit `main.ts` on the first `"event":"listening"`;
  - time the second `listening`, with a 60 s cap.

| Checkout | Condition | Runs | Start (median) | Restart min / median / max | Missed restarts (no second `listening` in 60 s) |
|---|---|---|---|---|---|
| Branch | idle | 8 | 599 ms | 421 / 446 / 451 ms | 0 |
| `main` | idle | 8 | 591 ms | 418 / 437 / 440 ms | 0 |
| Branch | 10 CPU burners (10 cores) | 6 | 1,076 ms | 513 / 547 / 565 ms | 0 |
| `main` | 10 CPU burners | 6 | 1,018 ms | 496 / 525 / 540 ms | 0 |
| Branch | 20 CPU burners | 6 | 1,484 ms | 623 / 682 / 716 ms | 0 |
| `main` | 20 CPU burners | 6 | 1,532 ms | 658 / 695 / 741 ms | 0 |
| Branch | the unit suite looping alongside | 40 | 663 ms | 417 / 429 / 609 ms | **4** |
| `main` | the unit suite looping alongside | 40 | 688 ms | 407 / 424 / 590 ms | **1** |

- **Conclusion:** a restart either happens in under 0.75 s or does not happen at all. Even with the CPU saturated it stays under 0.75 s.
  - Under concurrent file-system and process load, the edit is sometimes never seen by `node --watch` (macOS FSEvents). It reproduces on `main`, so it predates ING-003. 4/40 against 1/40 is not a significant difference at this sample size.
  - Raising the 5 s window would not help: a missed event never restarts.
- **Formal runs:** in this stage, the three full `pnpm test` runs in the main checkout and all nine fresh-copy condition runs passed this test.
- **Status:** test-stability finding, not a product defect (T3-14).

### 9.2 Worker restart in the middle of an import (C02, T3-05)

- **Test:** start a files-only import of 1,200 × 512 KiB files, wait for the `reading` phase, `close()` the worker, start a new one, and expect `succeeded` at attempt 1 within 240 s.
- **Evidence:**
  - Full suite, run 6: timed out after 360 s (609,836 ms wall time, because the close and the following hooks continued). The next three tests then failed because the stack was left busy.
  - Runs 1–5, run 7 and both harness runs: passed. There, `close()` took 24–27 ms.
  - Six repetitions on one shared stack: passed, passed, then failed ×4. Reps 4–6 were contaminated: rep 4's worker picked up rep 3's stuck job about 10 minutes later.
  - Clean repetitions, one fresh stack each: see section 9.3.
- **Mechanism observed in the database (rep 3):**
  1. The first attempt ends `interrupted`: the import row returns to `queued` (`worker_lost`, attempt 0) and the handler throws so that pg-boss retries.
  2. `close()` returned in 26 ms.
  3. pg-boss's graceful `stop` fails the in-flight job (`failWip`) into `retry`.
  4. The new worker did not claim it within 240 s.
  5. The job ran again about 10 minutes later in a different process, and the import row stayed `queued` meanwhile.
- **What this means:** in production, the maintenance pass (default every 60 s) would eventually requeue a stale `queued` import, but the test sets maintenance to 600 s to observe the queue alone. Whether the delay comes from pg-boss's retry scheduling, the queue policy or the worker's registration is not established. A product fix needs approval.
- **Status:** intermittent, root cause not established, Medium until explained. The application's retry and stale timings were not changed.

### 9.3 Clean repetitions of the worker-restart test

Each repetition used a fresh isolated stack, ran only this test, then dumped the `repository.import` pg-boss jobs and the import rows, and removed the stack.

| Rep | Result | Wall time | First attempt | pg-boss job | Retry claimed after the first attempt |
|---|---|---|---|---|---|
| 1 | Passed | 47 s | `interrupted` | `completed`, retry_count 1 | See the clock note below |
| 2 | Passed | 65 s | `interrupted` | `completed`, retry_count 1 | 60 s |
| 3 | Passed | 41 s | `interrupted` | `completed`, retry_count 1 | 37 s |
| 4 | Passed | 61 s | `interrupted` | `completed`, retry_count 1 | 57 s |
| 5 | Passed | 61 s | `interrupted` | `completed`, retry_count 1 | 56 s |

In every clean repetition, the new worker claimed the retried job after the pg-boss retry delay (30 s with backoff), and the import succeeded at attempt 1. This means a restart does not consume an application attempt, as C02 requires.

**Docker clock skew observed.**
- In rep 1, the database timestamps (`requested_at` 14:34:25 UTC) were about 10 minutes behind the host (the run started at 14:44:03 UTC). They were back in step by rep 2. A later check found the host and a fresh container within 5 s of each other.
- pg-boss schedules a retry (`start_after`) and claims jobs by the database's clock. A Docker Desktop VM clock that drifts and is then corrected can therefore shift when a retry becomes claimable by roughly the size of the jump. That matches the 10-minute delays seen in the failures.
- This is a **candidate explanation, not an established one**. In the shared-stack rep 3, the database time matched the host, and the new worker still did not claim the retry within 240 s, while a new process claimed it at once about 10 minutes later.
- **Totals so far:** 9 passes across clean repetitions, the harness and runs 1–5 and 7. Failures: run 6 and the shared-stack reps 3–6 (reps 4–6 contaminated).
- **Next step if approved:** a focused investigation of pg-boss's claim of `retry` jobs after an in-process `stop()` and `start()`, with database-clock logging.

## 10. Findings

| ID | Severity | Finding | Location | Evidence |
|---|---|---|---|---|
| T3-01 | **High** (privacy) | Deleting an archive repository leaves its uploaded archives, with their full contents including excluded secrets, in `repositories/uploads/` indefinitely. The cascade removes the `import_sources` rows before maintenance releases the consumed archives, and maintenance never touches unknown files. Breaks Q8 ("delete uploaded archives after terminal import states") and C03 | `import_sources.repository_id ... ON DELETE CASCADE` (ING-003 migration); source maintenance releases only rows it can find | Pipeline `c03UploadsLeftAfterDelete` (2 files); every real-stack E2E run (2 orphaned archives, holding the fixture `.env` text); `it.fails` C03 |
| T3-02 | **Medium** | The storage quota is enforced only when an upload begins and while it streams. Archive expansion, local imports and GitHub imports are not checked; pre-migration snapshots count as 0 | `apps/api/src/source-routes.ts` (upload route only); `import-sources.ts` `storageUsage` | `c05LocalQuota`: quota exceeded by 1 byte, import succeeded; `it.fails` C05 |
| T3-03 | **Medium** | No idle or total upload timeout (Fastify `requestTimeout` unset): one stalled client holds the single upload slot, blocking every other upload | `apps/api/src/app.ts`, `source-routes.ts` | Built API: 330 s stall not ended; in-process: second upload `409 upload_busy` after 15 s |
| T3-04 | **Medium** | 1 GiB upload grows API RSS by 120–130 MiB (limit 64 MiB) and Next.js by 172–211 MiB on the real stack | Upload path (API route, web proxy) | Section 4.5; in-process 256 MiB: 26–47 MiB |
| T3-05 | **Medium** (intermittent) | After a worker restart mid-import, the interrupted import may stay `queued` with no worker claiming it for minutes | Worker import registration, `packages/queue` | Section 9.2 |
| T3-06 | Low | Refused uploads (bad signature, over-cap stream, lying length) get a reset socket, not their 4xx; the asynchronous `abortUpload` also lets an immediate retry see `upload_busy` | `source-routes.ts` (`body.destroy()` before reply) | Probes: `ECONNRESET`; `it.fails` S9 |
| T3-07 | Low | `PUT /repositories/:id/exclusions` answers `appliesFrom: next_import`, but an archive re-import uses only the new upload's patterns | `source-routes.ts`, `source-import.ts` | `c01RepositoryPatternsThenPlainUpload: unchanged true`; `it.fails` C01 contract |
| T3-08 | Low | The API accepts chunked uploads without `content-length`; the implementation report says they are refused (plan S9: length required). Streaming caps still bound them | `source-routes.ts`; `ING-003-implementation.md` section 6.7 | Probe: 201 |
| T3-09 | Low | Case-fold duplicate names are imported (warned) instead of excluded as `duplicate_path` (plan 5.5/5.7) | `archive-reader.ts` | Corpus; `it.fails` plan 5.5 |
| T3-10 | Low | A lying-size bomb is reported as `archive_invalid`, not `archive_bomb` (yauzl's size validation is mapped to invalid) | `archive-reader.ts` | `z03ReaderCode`, `z03ImportCode`; `it.fails` Z03 |
| T3-11 | Low (regression) | The ING-001 B-4 integration test fails deterministically: S10 escaping makes control characters 8 visible bytes and caps paths at 1,024 characters, so its 300-file page no longer exceeds 512 KiB. The byte bound itself still holds. Display paths of GitHub snapshots change visibly for such names | `tests/ingestion-integration.test.ts:837`; `packages/ingestion/src/discovery.ts` (display escaping) | Harness runs 1 and 2; a probe of `finalizeFile` on the branch and on `main` |
| T3-12 | High advisory, pre-existing | `mysql2` 3.24.4 (exact override set in UI-001) is affected by GHSA-f763-mv98-7rv9 / CVE-2026-139877 (fixed in 3.25.0, released 29 November 2026). It reaches the tree only through Prisma; the application uses PostgreSQL. `pnpm audit` fails on `main` too. Changing the override needs the owner's decision | `package.json` overrides | Audit and trivy (section 7) |
| T3-13 | Low | Plan 5.7's cross-repository duplicate warning (same archive SHA-256 or content digest as another repository's current snapshot) is not implemented | `source-inspection.ts` (warnings: case collisions, UTF-8 flag, Git metadata only) | Code review |
| T3-14 | Test stability, pre-existing | Hot-reload test misses file-watch events under load | `tests/api-lifecycle.test.ts` | Section 9.1 |
| T3-15 | Info | Inspection recovery needs `IMPORT_STALE_MS` + 15 s + two maintenance passes (up to about 2 minutes by default) | `source-inspection.ts` maintenance | Section 4.4 |

## 11. Changes made during this testing stage (tests and helpers only)

| File | Change |
|---|---|
| `tests/ing003-pipeline.test.ts` (new) | Real-stack integration suite: migration, constraints and privileges; archive import; the 48-case corpus; local folders; temporary archives; limits. Includes seven `it.fails` requirement tests |
| `tests/e2e/ing-003-real.spec.ts` (new) | Opt-in real-stack browser E2E with axe checks (skipped unless `ING003_E2E_REAL=1` and its variables are set) |
| `vitest.integration.config.ts`, `scripts/infra-integration.mjs` | Run `tests/ing003-pipeline.test.ts` in the integration harness |
| `vitest.config.ts` | Exclude `tests/ing003-pipeline.test.ts` from the unit suite (it requires the isolated stack, like `ing002-pipeline`) |

**Defects in this stage's own tests, fixed before the results above:**

- **Constraint SQL:**
  - it used a nonexistent column;
  - non-UTF-8 paths now use `display_path`.
- **Wrong fixtures and expectations:**
  - compressible fillers tripped the ratio limit; they are random hex now;
  - corpus expectations were aligned with plan 5.5;
  - the overlap fixture was rebuilt;
  - the honest bomb was reduced below the 4 GiB ZIP32 limit.
- **Timing and test isolation:**
  - the deletion wait was too short;
  - tests reused folders (409);
  - inspection recovery needs two passes;
  - partial-file recovery may legitimately remove the source.
- **Corpus test:** it now judges only archives created during that test, since the deletion test runs first (T3-01).
- **Real E2E spec:** one wrong assertion (a badge on the preview card) was removed.

**Scratch tools (not in the repository, under the session scratchpad):**

- the isolated-stack helper;
- the restart-timing script;
- the archive fuzzer;
- the real-stack driver;
- the fresh-copy script.

## 12. Platform limitations

- **Platform:**
  - Everything ran on macOS (Darwin 25.6, Apple Silicon, 10 cores), Node 24.24.0 and Docker Desktop 29.10.1. The descriptor-relative Linux folder walk was not exercised.
  - On macOS the walk is path-based with identity checks, so a race is detected (`source_changed`) rather than made structurally impossible.
  - Device nodes cannot be created without root, so L02's device case was tested only as an archive entry.
- **Git:**
  - Git-backed local import was tested with Homebrew Git 2.56.1.
  - Apple Git 2.50.1 is refused by the start-up probe; files-only mode remains.
- **Docker Desktop:** it was not running at the start. Starting it also auto-started the owner's container through its restart policy; nothing in this stage touched that container.
- **Not exercised here:**
  - real multi-gigabyte folder imports and imports near the actual free-disk floor (those were simulated by configuration);
  - concurrency above `IMPORT_CONCURRENCY=1`;
  - screen-reader testing (axe and keyboard tests only).

## 13. Blockers before code review sign-off and publication

1. **Owner decisions or fixes for the unmet criteria:**
   - T3-01, the orphaned archives (High);
   - T3-02, the quota;
   - T3-03, the upload timeouts;
   - T3-04, upload memory;
   - T3-05, the worker restart.
2. **R01:**
   - The B-4 test (T3-11) needs an approved update of its fixture, or a decision on the display-path change.
   - `pnpm audit` (T3-12) needs an owner decision on the `mysql2` override (3.25.0) or a recorded exception. It also blocks `main`.
3. **Plan deviations to fix or accept:**
   - snapshot read-only permissions;
   - T3-06 to T3-10 and T3-13.
4. **The implementation report:** correct its statement about chunked uploads (T3-08).
5. **The development database:** the owner's development database still needs the ING-002 and ING-003 migrations, by separate approval.
