# ING-003 formal code review: ZIP and local project import

**Date:** 22–24 December 2026.
**Branch:** `feat/ing-003-zip-local-import`, from `main` at `34b66c9`. The branch is uncommitted, and nothing has been committed, pushed or merged.
**Approval:** formal independent code review of ING-003, approved by the owner after remediation.
**Scope:** the complete implementation and remediation, reviewed against [`ING-003-plan.md`](ING-003-plan.md), [ADR 0009](../decisions/0009-zip-and-local-import.md) and the acceptance criteria. See [`ING-003-implementation.md`](ING-003-implementation.md), [`ING-003-testing.md`](ING-003-testing.md) and [`ING-003-remediation.md`](ING-003-remediation.md).
**Stopped before:** remediation or publication approval. No production or test code was changed. Phase 07 has not started.
**Status after remediation (24 December 2026):** all five blockers and every finding the owner approved are fixed, tested and reviewed again; see [`ING-003-remediation.md`](ING-003-remediation.md), section 10. The text below records the review as it was made.
**Verdict at the time of the review:** **not ready for publication.**
- **Blockers:** five findings must be fixed first (section 2): one High and four Medium.
- **Should fix:** four more are cheap and should be fixed in the same pass (section 3).
- **Limitations:** the rest are acceptable if recorded (sections 4 and 5).
- **Not broken:** no Critical finding. No path traversal, symlink escape, excluded content in the object store, privilege escalation, or paid or cloud dependency was found.

## 1. Method

- **Five independent reviewers,** each with a fresh context. Each reviewer had the code, the plan, the ADR and the requirements, but not the earlier conclusions:
  - ZIP security;
  - local folders and filesystem containment;
  - API, uploads, authentication and the web proxy;
  - data layer, worker and queue;
  - UI, accessibility and dependencies.
- **Rules for the reviewers:**
  - They were read-only on the repository.
  - Probes went only under the session scratchpad.
  - They used no Docker and no existing database. The data-layer probes used in-memory PGlite with the real migrations and store code.
- **Verification by the lead reviewer:** before classification, every High and Medium finding was checked again, by rerunning the probe or by an independent probe and a code read. Each finding states whether it was reproduced or rests on reasoning.
- **Existing evidence:** results of the testing and remediation stages were validated by reading the tests and their recorded measurements, not by rerunning green suites.
- **Targeted checks run in this review:**
  - the focused unit suites of each area: archive/source-import/object-store 50/50; folder-walk/local-git/storage-guards 32/32; maintenance/import-job 52/52; UI 89/89;
  - `pnpm audit` (no known vulnerabilities);
  - `pnpm licenses list`;
  - the probes cited below.
- **Code unchanged:** the 83 changed and new code files had the same SHA-256 before and after the review.

**Severity scale:**
- **Critical:** exploitable security failure.
- **High:** a security or availability failure reachable with ordinary hostile input, or loss of data.
- **Medium:** an unmet requirement or a user-visible defect in a main flow.
- **Low:** a minor defect or hardening gap.
- **Info:** observations.

## 2. Publication blockers

| ID | Severity | Finding | Location | Evidence | Fix (indicative) |
|---|---|---|---|---|---|
| **ZIP-1** | **High** | A hostile archive can block the worker's event loop for tens of minutes. The parent-folder conflict check is quadratic in path depth (`segments.slice(0, n).join("/")` for every prefix), and it runs synchronously. The reader declares `maxDepth` (64) and `maxEntryPathBytes` (4,096) but never enforces them; depth and length are checked only later, in classification. While the event loop is blocked, heartbeats stop, leases expire, the 2-minute inspection timeout cannot fire and shutdown cannot proceed. The cost is paid again by the import (`listArchive` runs twice) and on each inspection retry. Breaks plan 5.4 (limits) and the inspection timeout | `packages/ingestion/src/archive-reader.ts:392-402` (loop), `:30-31,44-45` (unused limits); `source-import.ts` (`listArchive` has no abort signal) | Reproduced. One stored entry 8,000/16,000/32,000 segments deep: 0.26 s / 0.68 s / 2.7 s (quadratic). An event-loop stall equal to the whole listing (7.9 s for 3 entries). A 128 MiB central directory can hold about 1,000 such names (64 MiB path-byte limit), about 45 minutes of CPU per pass | Reject names over `maxEntryPathBytes` or `maxDepth` while indexing (`invalid_path` or `archive_ambiguous`); make the parent check linear (incremental prefix set) |
| **ZIP-2** | Medium | The S10 display escaping changed classification, for GitHub imports too. `decodePath` now returns escaped text (`\u{fe0f}`), and `isUnsafePath` tests that text for `\`. So ordinary names that contain an emoji variation selector, a zero-width joiner, a soft hyphen or bidirectional marks become `invalid_path`. `RULES_VERSION` was not bumped, so the "unchanged" shortcut mixes old and new classifications. Breaks U02 (GitHub imports behave as before) and D01 (such names are *shown escaped*, not excluded). Testing's T3-11 judged the escaping display-only; it is not. As a side effect, ADR 0009's HFS-ignorable `.git` handling (`vcs_metadata`) is unreachable, because those names are `invalid_path` first. They are still excluded, so this part is safe | `packages/ingestion/src/discovery.ts:209,223` (escaped text), `:417` (`includes("\\")`), `:13` (`RULES_VERSION = 1`) | Reproduced on the branch and on `main`. `docs/❤️.md`, `src/family👨‍👩.ts` and `notes/co­operate.md` are `invalid_path` on the branch (GitHub and source classifiers) and included (`null`) on `main` | Classify on the raw decoded text (control bytes are already checked on the raw bytes). If excluding bidirectional characters is intended, make it an explicit rule and bump `RULES_VERSION` |
| **LOC-1** | Medium | Folders *inside* Revfolio's protected folders can be selected and imported. `resolveSelection` compares only the selected folder's own device and inode with the protected identities; the walk prunes a protected folder only when it meets it on the way down. With a root that contains the Revfolio checkout (for example `~/Projects`), the owner can select `.local/data/repositories/<id>` (other projects' snapshot stores, including excluded secret blobs), `.local/backups` or `.local/dev/logs`. Breaks plan 5.x ("never walked: `EI_DATA_DIR`, `.local/secrets`, the credential key, the checkout's `.local`"), L01 and ADR 0009 Q3 | `packages/ingestion/src/local-source.ts:197`; `apps/api/src/main.ts:198`, `apps/worker/src/repository-worker.ts:154` (protected list) | Reproduced. The probe's root contains `app/.local/data`. Selecting `data` gives `null`, but selecting `data/repositories` is accepted, and the walk includes `other-project/uploads/secret.txt` (reason `null`) | Check every ancestor of the selection against the protected identities; drop or refuse a configured root that is inside a protected folder |
| **API-1** | Medium | The upload file name (`x-revfolio-filename`) bypasses the credential guard: a token-shaped name is stored as `original_name` and returned by `GET /sources/:id`. This is a regression from remediation T3-04. The guard on `main` walked the request stream and so incidentally refused its raw headers; the narrowed guard searches only parsed data, and nothing replaced that check. Breaks ING-002 T2-05 | `apps/api/src/source-routes.ts:258,311,188`; `apps/api/src/credential-guard.ts:47-52`; `apps/web/lib/upload-proxy.ts:63` | Reproduced. API, and client → real proxy → API: `201` with the token-shaped name stored. Lead check: `main`'s guard function on a real `IncomingMessage` carrying that header returns `true`; the branch guard returns `false` | Check the decoded file name with `containsGitHubCredential` in the route (400 `credential_in_text_field`), and in the browser |
| **UI-1** | Medium | Refusals the API sends before it reads the body reach browser users as `502 backend_unavailable` ("The local API is not reachable."). This covers 413, 507 `storage_quota`/`disk_space`, 409 `upload_busy` and 404. The API replies, drains at most 8 MiB and closes. Node `fetch` (`duplex: "half"`) in the proxy then usually rejects with `EPIPE`/`ECONNRESET` instead of resolving with the reply, and the proxy maps that rejection to 502. The commonest trigger is a ZIP over the 1 GiB default (the proxy's own cap is 8 GiB). The T3-06 fix therefore holds for direct API clients only. A bad signature, detected after the first chunk, was delivered in the reviewer's chain test | `apps/web/lib/upload-proxy.ts:110-117`; `apps/api/src/source-routes.ts:137,144-156` | Reproduced end to end (lead probe: the real `handleUploadProxy` in front of the real API route with a full quota). 1 MiB → 507 delivered; 64, 256 and 512 MiB → **502 in 5 of 7 trials**. The reviewer's fetch-level probe gave the same pattern | Let the proxy read and return the API's response when the request body fails after the response has started (for example, keep the response promise and prefer it over the body error), and add a proxy test with a large body and an early refusal |

## 3. Should fix in the same pass (small, verified)

| ID | Severity | Finding | Location | Evidence |
|---|---|---|---|---|
| **DB-1** | Medium | A rejected archive whose rejection is not `archive_*` (for example `too_large`) shows an enabled pattern editor. But its file is deleted, and its size and hash are cleared, as soon as it is rejected. Applying patterns moves it back to `received`, and re-inspection always fails with `upload_missing`. The flow the UI offers cannot work. DB-2 (Low) is the race variant: a pattern edit between listing and `markReleased` leaves the deleted archive counted in the quota until the next pass | `packages/database/src/import-sources.ts:273-279,398,426-433`; `apps/worker/src/repository-worker.ts:336-337`; `apps/web/components/repositories/source-import.tsx:461-475`; `source-inspection.ts:148` | Reproduced on PGlite with the real store code: `setSourcePatterns after release: updated`, then the re-inspection claim gets `sha256: null` |
| **ZIP-3** | Low | The preview's example paths are cut with `slice(0, 300)` in UTF-16 units, which can leave a lone surrogate. PostgreSQL then rejects the preview JSON, so a legitimate archive with a long name ending in an emoji fails inspection | `packages/ingestion/src/source-import.ts:223,231`; `packages/database/src/import-sources.ts:335-342` | Reproduced: the JSON contains `\ud83d` alone; PGlite rejects the `::jsonb` cast with "invalid input syntax for type json" |
| **LOC-3** | Low (incorrect security rationale) | `git.ts`, `local-git.ts` and ADR 0009 say that the `-c` settings forced on `git clone`/`ls-remote` reach the source repository's `upload-pack`. They do not: Git strips them for the local transport. The source side is actually protected by upload-pack ignoring the repository's own program-naming settings, the inspection deny-list and the start-up isolation probe, and the probe confirmed that nothing ran. The safety outcome holds; the documented reason is wrong | `packages/ingestion/src/git.ts:215`; `local-git.ts:12-13`; ADR 0009 line 77 | Reproduced by the lead with Git 2.56.1: `git -c uploadpack.hiderefs=refs/heads/secret ls-remote` and `clone --bare --no-local` both still list `secret`; the same setting in the repository's config hides it. `LESSONS.md` recorded the wrong claim and has been corrected |
| **API-5** | Low (report accuracy) | Private GitHub imports (single and batch) have no API quota pre-check, but the remediation report said GitHub routes were covered. It is correct only for the public route. The worker checks the quota before cloning, caps the work by the quota left, and re-checks at publication under the lock, so this is a UX gap: a queued import fails with `storage_quota` instead of an immediate 507 | `apps/api/src/github-routes.ts:236-299` | Grep and code path. **The remediation report has been corrected** (section 2, T3-02 row) |

## 4. Other findings (not blocking)

### Medium

| ID | Finding | Location | Evidence | Disposition |
|---|---|---|---|---|
| UI-2 | An upload is not aborted when its panel unmounts. Arrow keys on the source switch change the source at once, and navigation or collapsing the re-import panel also unmounts it. The XHR keeps sending and holds the installation's only upload slot, so other uploads get 409 `upload_busy` until it finishes | `source-import.tsx:344-375`; `repositories-view.tsx:388-405` | Reproduced (jsdom: sends 1, aborts after unmount 0) | Fix soon: abort and abandon in an effect cleanup |
| UI-3 | `sourceClient.abandon` is never called. Replaced, switched-away or orphaned archives (up to 1 GiB each) stay on disk and in the quota until their 24-hour expiry | `repository-client.ts:682` | Grep | Fix with UI-2 |
| UI-4 | "Files only" silently resets to Git-backed after "Apply and preview again" (the effect on `[preview]` resets the mode). The radio shows the state, but the import body sends `mode: "git"` | `source-import.tsx:581-586` | Reproduced | Fix soon |
| UI-5 | Unsaved pattern edits are overwritten on every poll (an effect keyed on the array's identity): every 2 s on the detail page during an import, and every 1.5 s while a source is inspecting | `source-import.tsx:139` | Reproduced | Fix soon |
| LOC-2 | Git-backed mode does not re-verify the folder after inspection. A folder swapped for a link between inspection and clone imports a repository outside the roots, whose `.git` was never inspected. This needs another local user or process with write access to the parent. Files mode re-verifies | `packages/ingestion/src/import-job.ts:758-815`; `source-inspection.ts:174-187` | Reproduced with deterministic sequencing (content of the outside repository imported); nothing executed | Record device and inode before and after the clone (`source_changed` on mismatch); document the residual window |
| DB-3 | A slow interrupted unwind (cleanup of a large temporary clone or sealed staging tree) can exceed the 2.5 s handler grace. The grace plus pg-boss's 3 s stop timeout also exceeds the worker's 4.5 s exit deadline. The import then stays `running` until the stale reconciliation (60 s) and keeps its attempt, which C02 says a restart must not cost | `apps/worker/src/repository-worker.ts:49,454-459`; `packages/queue/src/repository-jobs.ts:212`; `apps/worker/src/main.ts:33`; `import-job.ts:1058-1069` | Code path, with pg-boss 12.41.0 internals read. C02 evidence covers only the fast path (`close()` 28–33 ms) | Requeue before cleanup, or align the budgets; add a test of the slow path |
| API-2 | Next.js serves with Node's default `requestTimeout` (300 s), so a browser upload taking more than 5 minutes is cut at the Next.js hop with Node's own 408, whatever `IMPORT_UPLOAD_TOTAL_TIMEOUT_MS` says (default 30 min, at most 6 h). The proxy's own bound (60 min) is also below the 6 h maximum | `apps/web/node_modules/next/dist/server/lib/start-server.js:238-246`; `upload-proxy.ts:22` | Code and Node defaults; not run against `next start` | Document, or set the Next server's request timeout and align the proxy bound |

### Low

| ID | Finding | Location | Evidence |
|---|---|---|---|
| ZIP-4 | The expanded-bytes limit counts excluded entries; plan 5.4 says "included files". Errs on the safe side | `archive-reader.ts:360-361,421-425` | Reproduced (3 MiB in `node_modules/` → `too_large`, limit 2 MiB) |
| ZIP-5 | No independent whole-archive ratio check (plan 5.5 "per-entry or total"); bounded by the expanded-size cap, the per-file cap and streaming checks | `archive-reader.ts:362-369` | Reproduced (933:1 total accepted, every entry under the per-entry floor) |
| ZIP-6 | Case-fold collision between a file and a folder (`A` and `a/b`) is not rejected | `archive-reader.ts:343-352,388-402` | Reproduced |
| ZIP-7 | Two rejection details show raw bidirectional characters (`JSON.stringify` instead of the escaping helper) | `archive-reader.ts:390,399` | Reproduced |
| LOC-4 | A file rewritten in place during the read is not detected: identity is checked before reading only. L06's mid-read change can store torn content | `local-source.ts:571-589` | Reproduced: 1 torn read accepted in 14 clean reads (32 MiB, same size) |
| LOC-5 | The walk keeps one open descriptor per pending subdirectory | `local-source.ts:467-499` | Reproduced: 3,000 subfolders → 3,012 descriptors; failed as `source_changed` under `ulimit -n 1024` |
| LOC-6 | Unrelated errors (`ENAMETOOLONG`, `EMFILE`, `EIO`) become `source_changed`, so some folders can never import and the error misleads | `local-source.ts:471-475,507-513,563-565` | Reproduced (1,087-byte path fails 3 of 3 attempts) |
| LOC-7 | Linux only: `openWalker` re-opens the root without the `/proc` readlink check; a swapped ancestor could leak entry names (not content) | `local-source.ts:225,596-605` | Reasoning only |
| LOC-8 | A home directory is accepted as a root (plan: not `/` or a home directory itself) | `local-source.ts:149`; `packages/config/src/index.ts:218-229` | Reasoning only |
| DB-2 | Race variant of DB-1 (quota counts a deleted archive until the next pass) | `source-inspection.ts:275-282` | Reproduced on PGlite as an interleaving |
| DB-4 | Duplicate pg-boss jobs are possible (handover and retry; maintenance between requeue and mark). The comment saying `singletonKey` collapses inspect jobs is wrong for the `standard` policy. The database claim (compare-and-set with a fencing token) prevents concurrent execution | `repository-worker.ts:292-299`; `repositories.ts:1709-1711`; `packages/queue/src/repository-jobs.ts` | pg-boss source read; no double execution possible |
| DB-5 | A worker shutdown during inspection uses up an inspection attempt (imports give it back); three restarts reject the source as `worker_lost` | `import-sources.ts:292,353-355` | Code path |
| DB-6 | A stale `receiving` row (API crash mid-upload) blocks every upload for at least 10 minutes, or indefinitely while storage ownership is unverified | migration `:116-117`; `repository-worker.ts:252` | Code path |
| DB-7 | The quota is a final check, not a reservation: in-flight staging and clones count as 0; re-imports count the snapshot they replace; pre-ING-003 snapshots are estimated until measured. The published total stays within the quota (advisory lock in a transaction on a dedicated client, released at commit) | `import-sources.ts:98-105`; `repositories.ts:1430-1470` | Code path |
| API-3 | Refusals in the `onRequest` hooks (401, 403, 415, 421) let Node read the whole upload body. Memory is bounded by GC (+54 to +69 MiB of array buffers), and the route is loopback only | `request-security.ts:98-136`; `local-auth.ts:171-183` | Reproduced (512 MiB read for a 401 and a 415) |
| API-4 | An exception after `beginUpload` (for example in `finishUpload` or `rename`) skips `abortUpload`: the slot and the file are held until the worker's 10-minute reap | `source-routes.ts:329,411,413` | Reproduced (500, then the next upload 409) |
| UI-6 | The live-region announcement and the deletion notice use `owner/name`: "null/demo: Ready." for archive and local repositories | `live-updates.tsx:104`; `repository-detail.tsx:184` | Reproduced (announcement) |
| UI-7 | The folder browser and the local path show bidirectional and invisible characters raw (plan 5.10: escaped for every source) | `local-source.ts:380`; `source-import.tsx:695,709-718`; `repository-detail.tsx:202-208` | Code path |
| UI-8 | Focus is lost when the file input is disabled and when the cancel button disappears; the progress and polling-error regions are created together with their text and re-announce every percentage | `source-import.tsx:422,429-457,759-761` | Code path (jsdom cannot show focus); axe checks do not cover this |
| UI-9 | Stale state between selections: the name of the first folder or archive is kept; an edited path keeps the old preview; `browse()` has no latest-request guard; 404 sources are polled every 4 s | `source-import.tsx:105-109,356,588-612` | Name case reproduced |
| UI-10 | Plan 5.10 items not implemented and not recorded as deviations: drop zone, compression ratio, the archive source line on the detail page, full source labels | `source-import.tsx` | Grep |

### Info

- **ZIP-8:** the sensitive-file rules are inherited basename heuristics. `aws/credentials`, `.ssh/config`, `.kube/config`, `.docker/config.json` and `terraform.tfstate` are imported, while `.env`, keys, `credentials.json` and `.npmrc` are excluded. Z06 is met as defined; archives and folders are likelier than GitHub repositories to hold such files (backlog).
- **ZIP-9:** unused limits: `ArchiveLimits.maxDepth` and `maxEntryPathBytes` (see ZIP-1), and `SourceLimits.maxDepth`.
- **ZIP-10:** plan 5.5 says ambiguous names are "recorded and excluded"; the code and ADR 0009 reject the archive (owner corrections). The plan text is stale. The drive-letter check also rejects names such as `a:b.ts`.
- **ZIP-11:** harmless leniencies: a 24-byte data-descriptor allowance, and no local-header size check for ZIP64 sentinels. Reads use central-directory values and verify CRC and size.
- **LOC-10:** the Git-config deny list is broad: `submodule.*`, `gpg.*`, `http.*`, `alias.*` and `uploadpack.*` make Git-backed mode unavailable (files-only fallback, which fails closed).
- **DB-8:** the migration applies cleanly over pre-existing data (PGlite); `import_sources.repository_id` and `repository_imports.source_id` have no index (small tables); the new CHECK constraints take an exclusive lock while validating; grants rely on the ING-001 default privileges, consistent with `DATA_API.md`.
- **API-I1 (forced GC):** `setFlagsFromString("--expose-gc")` does not put `gc` on the main global, but gives every later `vm` context a `gc` function. The API runs no untrusted code in a `vm`, so nothing is exposed. A minor collection costs 0.06 ms on average (2.7 ms at most), 128 times per GiB. Without it, a 1 GiB upload grows the API by about +66 MiB (just over Z05); with it, +7 to +9 MiB. Node documents runtime flag changes as unsupported, so a future Node could ignore it; the code then degrades to the larger growth without failing.
- **API-I3:** the source routes get the sanitised 500 handler only because the repository routes register it first. `main.ts` always registers both.
- **DEP-1/2:** `yauzl@3.4.0`, `pend@1.2.0` and `@types/yauzl` are MIT and have no install scripts or network code. `mysql2@3.25.0` is MIT. pnpm policies are unchanged. The plan's mention of `buffer-crc32` is stale.

## 5. Specific assessments requested by the owner

### 5.1 Next.js memory overhead

- **Cause:** the proxy streams the browser's body to `fetch` (undici, `duplex: "half"`) with working backpressure, so there is no backlog. Each chunk is copied once (`new Uint8Array(value)` in undici's body extraction). The resulting array buffers are freed only after V8's external-memory trigger, about 64 MiB. This is the same mechanism that remediation T3-04 bounded in the API with a periodic minor collection.
- **Measurements:**
  - Lead probe (the real `handleUploadProxy` streaming to a draining loopback sink):
    - 1 GiB: RSS +110, +5 and +15 MiB over three runs;
    - 4 GiB: RSS +54 MiB, with array buffers at most +85 to +95 MiB and the heap flat.
  - Reviewer: 256 MiB to 2 GiB, at full speed and throttled, +76 to +113 MiB.
  - With a minor collection every 10 ms in the proxy process: +14 MiB.
- **Verdict:** a bounded constant of about 55–115 MiB per Next.js process, not proportional to upload size or speed. It matches the real-stack +107 MiB. Z05's limit applies to the API, so this is an **acceptable limitation**. Backlog ING3-L-01 stays open. A fix (the same minor collection, or a Node-stream pipe) is optional.

### 5.2 Quota pre-check gaps

| Route | Checked before queueing |
|---|---|
| Upload | yes: remaining quota and declared size, re-checked under the lock in `finishUpload` |
| Archive import | yes (its own archive excluded) |
| Local import | yes |
| Public GitHub import | yes |
| Re-import | yes |
| **Private GitHub, single and batch** | **no** |

- **Correctness:** the worker enforces the quota for every provider before cloning, caps the work by the quota left, and re-checks at publication under one advisory lock. That lock is held in a transaction on a dedicated client and released at commit, and the published total stayed within the quota in the concurrent test.
- **Verdict:** the gap is **UX only** (a queued import that fails with `storage_quota` instead of an immediate 507), not a correctness or security gap. Acceptable limitation (backlog ING3-L-02). The remediation report's overstatement has been corrected (API-5).
- **Related limitations:** pre-checks are not reservations, and in-flight work is not counted (DB-7).

### 5.3 Unverified Linux behaviour

- **What was never run:** no ING-003 code has run on Linux. Hosted CI is inactive, and every test ran on macOS.
- **Review of the Linux path:**
  - Opening relative to a parent descriptor through `/proc/self/fd/N/<name>` with `O_NOFOLLOW`, listing through `/proc/self/fd/N`, and the readlink identity check are correct by reading.
  - `ENOTDIR` for a link opened with `O_DIRECTORY|O_NOFOLLOW` is treated as a refusal.
  - `DT_UNKNOWN` falls back to `lstat`.
  - A missing `/proc` makes the start-up probe disable local import (fails closed).
- **Weaker points:**
  - LOC-7 (the root re-opened without the readlink check).
  - Reads and root verification by absolute path; the identity checks compensate.
  - Device numbers that differ inside one tree (btrfs subvolumes, ZFS datasets, overlayfs) would prune whole folders as `outside_root`.
- **Verdict:** the security risk is low because the design fails closed; the functional risk is real. **Acceptable for publication only if the release notes and `SETUP.md` say that local-folder import is verified on macOS only.** Before claiming Linux support, the folder-walk, local-Git and storage-guard suites must pass on a Linux host or container.

### 5.4 Intermittent ING-001 recovery-test failure

- **Failure:** in one of four integration-harness runs, "recovers from a worker killed mid-clone" counted four `requeued` events instead of one.
- **What the count measures:** `report.reconciled.requeued` counts every `running` import in the whole shared database whose heartbeat is older than 3 s.
- **The remediation could not have added to it:**
  - The handover leaves rows `queued`, not `running`.
  - The changed `listImportsToEnqueue` feeds `enqueued`, not `requeued`.
- **The file's own workers could not have produced it:** its live worker heartbeats every second, and its child process claims one import.
- **Candidate sources:**
  - `tests/ingestion-integration.test.ts` deliberately leaves GitHub imports `running` under fake worker IDs and never cleans the database.
  - Vitest orders files by previous duration, so the order varies.
  - Leftovers younger than the earlier 60 s maintenance pass survive to the 3 s pass.
- **Verdict:** **most likely test pollution, not established.** The settling evidence is the `worker_id` of the extra rows, which the diagnostic added in remediation now prints:
  - `w1`, `w2`, `crashed` or `fresh` means pollution;
  - `ing003-pipeline-…` would point to DB-3 in practice.
- **Recommendation:** assert on the crashed import's own row, or isolate the file's database. **Not a publication blocker**; record it as an open test-stability item.

## 6. Acceptance criteria affected by this review

The remediation report's matrix (section 9) stands except for these criteria:

| ID | Remediation status | Status after review | Reason |
|---|---|---|---|
| Z05 | Passed (API) | **Partly met** | Refusal codes reach direct API clients; through the web UI, early refusals become 502 (UI-1) |
| L01 | Passed | **Not met** | Subfolders of protected folders are selectable (LOC-1); Git-backed mode can be redirected by a swap after inspection (LOC-2, needs another local writer) |
| L06 | Passed | **Partly met** | A same-size rewrite during the read is not detected (LOC-4) |
| C02 | Passed | **Partly met** | The fast restart path is verified; a slow unwind can cost an attempt (DB-3) |
| U02 | Passed | **Not met** | GitHub classification changed for names with emoji modifiers, joiners or bidirectional marks (ZIP-2) |
| R03 | Passed | **Partly met** | ADR 0009 and code comments give an incorrect upload-pack rationale (LOC-3); the remediation report overstated quota coverage (API-5, corrected) |
| Plan 5.4 limits | — | **Not met** | Path length and depth are not enforced in the reader (ZIP-1) |
| ING-002 T2-05 | — | **Regressed** | Upload file name not guarded (API-1) |

## 7. Blockers and decisions before publication

1. **Fix the blockers:**
   - ZIP-1 (High): enforce path length and depth while indexing; make the parent check linear.
   - ZIP-2: classify on raw text; decide on bidirectional characters; bump `RULES_VERSION` if classification changes.
   - LOC-1: check ancestors against protected folders; refuse roots inside them.
   - API-1: guard the upload file name.
   - UI-1: deliver early API refusals through the proxy.
2. **Fix in the same pass:**
   - DB-1: disable the pattern editor for a rejected archive whose file is released, or keep the file until patterns are settled;
   - ZIP-3;
   - the LOC-3 rationale in code comments, ADR 0009 and `SECURITY.md`.
3. **Owner decisions:**
   - accept or schedule the Medium findings UI-2 to UI-5, LOC-2, DB-3 and API-2;
   - accept the Next.js overhead (5.1) and the private-GitHub pre-check gap (5.2) as limitations;
   - require a "macOS only" note for local import or a Linux run (5.3);
   - choose the ING-001 test fix (5.4).
4. **Regression tests to add with the fixes:**
   - a deep-path archive timing bound;
   - GitHub classification of emoji and joiner names on the branch compared with `main`;
   - selection of a subfolder of a protected folder;
   - a token-shaped upload file name;
   - a proxy test with a large body and an early refusal;
   - pattern editing of a released rejected archive.
5. **After the fixes:**
   - rerun the affected suites, the integration harness and the real-stack E2E;
   - run a focused fresh-context review of the corrections.

## 8. Owner resources

- No production or test code was changed; the 83 code files' SHA-256 values were identical before and after.
- No database, Docker project or container was created or touched by this review; the data-layer probes used in-memory PGlite.
- The development database, credentials, volumes, `.local` files and original project folders were not used. Probe folders were created only under the session scratchpad.
- Documentation changed:
  - this report;
  - a correction and a review note in `ING-003-remediation.md`;
  - the corrected `upload-pack` lesson in `LESSONS.md`;
  - project memory.

## 9. Status after remediation (24 December 2026)

| Status | Findings |
|---|---|
| **Fixed** | ZIP-1, ZIP-2, ZIP-3, ZIP-6, ZIP-7; LOC-1, LOC-2, LOC-3, LOC-4, LOC-7, LOC-8; DB-1, DB-2, DB-3; API-1, API-2, API-4; UI-1 to UI-5; the ING-001 recovery test (5.4) |
| **Accepted by the owner** | Next.js memory (5.1), private GitHub quota pre-check (5.2, API-5) |
| **Backlog** | ZIP-4, ZIP-5, ZIP-8 to ZIP-11; LOC-5, LOC-6, LOC-10; DB-4 to DB-8; API-3, API-I1, API-I3; UI-6 to UI-10 |
| **Linux (5.3)** | Unit suites pass on arm64 in a container; the full stack is not verified there |

A focused fresh-context review of the corrections found nine further gaps, one Medium. Eight are fixed and one, unverified, is in the backlog (remediation report, section 10.2).
