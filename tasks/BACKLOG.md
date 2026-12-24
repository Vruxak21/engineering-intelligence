# Backlog
| ID | Task | Status |
|---|---|---|
| INFRA-001 | Local infrastructure and database foundation | Complete ([PR #3](https://github.com/Vruxak21/engineering-intelligence/pull/3), merge `9e9a6a089ac5423d42d515f9be479106aa124775`) |
| UI-001 | Foundational UI, product identity and design system | Complete ([PR #4](https://github.com/Vruxak21/engineering-intelligence/pull/4), merge `f291e6dfedc34e0cd947eebf80f75015b25ee47c`) |
| ING-001 | Public repository import vertical slice | Complete ([PR #6](https://github.com/Vruxak21/engineering-intelligence/pull/6), merge `2c8cb45d208fcaecdbef3b15bf767a2c29cdac08`) |
| ING-002 | Private GitHub repository import (Phase 05) | Complete: PR [#9](https://github.com/Vruxak21/engineering-intelligence/pull/9), merge `9a88ba3` ([plan](../docs/reports/ING-002-plan.md), [testing](../docs/reports/ING-002-testing.md), [review](../docs/reports/ING-002-review.md), [remediation](../docs/reports/ING-002-remediation.md)) |
| DEV-001 | One-command development orchestrator | Complete: PR [#11](https://github.com/Vruxak21/engineering-intelligence/pull/11), merge `89e4fb0` ([report](../docs/reports/DEV-001-orchestrator.md)) |
| ING-003 | ZIP and local-folder import (Phase 06; moved from ING-002 by owner decision Q10) | Complete: PR [#13](https://github.com/Vruxak21/engineering-intelligence/pull/13), merge `c636788` ([review](../docs/reports/ING-003-review.md), [plan](../docs/reports/ING-003-plan.md), [implementation](../docs/reports/ING-003-implementation.md), [testing](../docs/reports/ING-003-testing.md), [remediation](../docs/reports/ING-003-remediation.md)) |
| IDX-001 | Parsing and revision-aware indexing | Planned |
| RET-001 | Hybrid retrieval and cited chat | Planned |
| HIST-001 | History and branches | Planned |
| SYNC-001 | Incremental polling | Planned |
| DOC-001 | Living documentation | Planned |
| MCP-001 | Scoped MCP | Planned |
| REQ-001 | Requirements/decisions/features | Planned |
| MTG-001 | Transcript intelligence | Planned |
| TEAM-001 | Shared access and connectors | Planned |

## Deferred ING-001 review items

These are informational or hardening items. The owner deferred them on 18 December 2026; see [ING-001-review.md](../docs/reports/ING-001-review.md) and [ING-001-remediation.md](../docs/reports/ING-001-remediation.md).

| ID | Item | Notes |
|---|---|---|
| ING-R-A8 | Process-table requirement in slim containers | Startup now logs `process_guard` with `process_table_unavailable`. Still to do: document the procps requirement for container images and read `/proc/<pid>/cmdline` on Linux. |
| ING-R-A9 | An operator's own Git command on a clean-up target is stopped | Document it in the operations guide. |
| ING-R-A5b | Free space can overshoot the floor during a clone | The overshoot is about concurrency × 2 s × transfer rate. Optionally require `minFreeBytes + maxCloneBytes` before cloning. |
| ING-R-A7b | Group signalling between the leader's `exit` and `close` | If a helper keeps stderr open after the leader exits, termination waits for that helper. |
| ING-R-B6b | Fenced writes use non-locking `EXISTS` | A requeue that commits during a stale write can let that one write land in the stale worker's own staging snapshot, which the orphan sweep then removes. Publication is strictly fenced. Option: `FOR SHARE OF i` inside the fences, after a lock-order review. |
| ING-R-B8 | Smaller API and store items | Null check in `createRepositoryWithImport` on conflict; verbose 400 on `/health?x=1` without `DATABASE_URL`; `finishImport` records `unchanged`/`commit_sha` when cancellation wins; measure cascade deletion at the maximum tree size. |
| ING-R-C11 | UI maintainability | Duplicated name limit and `errorMessage`; split `repository-detail.tsx`; type `EXCLUSION_LABELS` against the exclusion-reason union; remove the unused `deleteProject` client. |
| ING-R-UI1 | Polling and first-load details | Tab switching skips the back-off (bounded by one request at a time). A failed first list load shows the spinner beside the error with no retry button. |
| ING-R-P1 | Probe failures are not cached | Under a path that cannot be shown verbatim, each guard call starts a new probe. Cache failures for about 60 s. |
| ING-R-UI2 | Mobile breadcrumb truncation | At 375 px the UI-001 shell truncates the breadcrumb ("Re…"). Seen in the ING-001 screenshots; predates ING-001. |
| ING-R-M1 | Memory at the maximum limits | At `IMPORT_MAX_TREE_ENTRIES=1000000` and `IMPORT_MAX_TREE_PATH_BYTES=512 MiB`, discovery needs more than 1.5 GiB of heap. Document a heap size, or lower the maximums. |

## Deferred ING-002 review items (informational)

Recorded on 20 December 2026 by owner decision; see [ING-002-review.md](../docs/reports/ING-002-review.md). The `ING2-C-*` items come from the focused review of the corrections; see [ING-002-remediation.md](../docs/reports/ING-002-remediation.md). Test-stability findings T2-07 and T2-08 (details in [ING-002-testing.md](../docs/reports/ING-002-testing.md), section 10) were deferred by the owner at publication approval as non-blocking: neither is in production code.

| ID | Item | Notes |
|---|---|---|
| ING2-R-17 | Unlocking again does not end the previous session | The old session stays valid until idle or absolute expiry. Option: end the previous session (both halves are known to the page) on a successful unlock. |
| ING2-R-18 | Session checks cost database work | Each well-formed session header costs an `UPDATE` and a `SELECT`; the access-key file is re-checked at most once a second. Option: a short in-memory cache of verified hashes. |
| ING2-R-19 | Windows key-file checks | Owner checks are skipped where `process.getuid` is absent, and mode bits are not meaningful on Windows. State Windows support, or add ACL checks. |
| ING2-R-20 | `Secure` cookie attribute | Correct for loopback HTTP; needed if HTTPS deployment is ever supported. |
| ING2-R-22 | Public repository that becomes private | It cannot be moved to a connection without deleting it and its snapshots. Option: a verified "convert to connection" path. |
| ING2-R-23 | Connection counters and bound list | `activeImportCount` and the disconnect guard count repositories being deleted, `repositoryCount` does not; `listBoundRepositories` is capped at 200 and the `repositories-bound` proxy is unused by the UI. |
| ING2-R-24 | Migration transaction | The ING-002 migration has no explicit transaction (like ING-001's); grants rely on the migration role owning the schema (documented in `DATA_API.md`). Verify Prisma's transaction behaviour or add `BEGIN`/`COMMIT` in future migrations. |
| ING2-R-26 | Credential-key rotation and repository identity | No re-encryption path if `credentials.key` is suspected compromised (delete and re-add every connection); repository identity is owner and name, so a re-created repository with the same name is treated as the same one. |
| ING2-C-N5 | Session candidate queries | An unauthenticated local caller can send four bogus cookie-half candidates per request, costing up to eight database queries. Accepted for the local model; short-circuit or rate-limit if it ever matters. |
| ING2-C-N4 | Meaning of an owner-entered expiry date | A date D is stored as `D 00:00Z`; west of UTC the badge says Expired and imports are refused from the afternoon of D−1 local time, while the card shows D. Safe-side but inconsistent. Decide whether the end of D is meant, and document it in `DATA_API.md`. |
| ING2-C-N6 | Width of the R-21 revival check | Any change to an invalid connection's row during a validation (for example a rename) also blocks the revival; the owner simply checks again. Option: an `invalidated_at` column or status counter. |
| ING2-C-N7 | Duplicate check order in private import | The connection is checked before the duplicate insert, so a repository already in the project can be reported as `connection_changed` or `connection_unusable` rather than `exists`, and a batch stops there. |
| ING2-C-N8 | Private URL field marked invalid for every error | `aria-invalid` is set on the URL input for any server error, including rate limits. Tie it to URL errors only. |
| ING2-C-N9 | Concurrent label swaps | Two concurrent edits swapping labels A↔B can deadlock on the label index (40P01, answered as 500). Pre-existing; only the single owner can trigger it. Option: map 40P01 to a retryable 409. |
| ING2-T-07 | Hot-reload lifecycle test under load (T2-07) | `tests/api-lifecycle.test.ts` missed its 5 s restart window in 2 of 6 full-suite runs; passes alone. Cause found in ING-003 testing (T3-14): a missed file-watch event, not slowness. ING-003 remediation re-saves the file each second inside the unchanged window (40/40 under load); **Closed:** ING-003 is published (24 December 2026). |
| ING2-T-08 | Suite-order dependence of F-03 (T2-08) | `tests/ingestion-pipeline.test.ts` F-03 assumes it is the first user of the harness data directory. Options: its own data directory, or assert claimed or verified with the marker contents. |
| DEV-R-01 | dev:up checks web/API ports late | The port check runs after PostgreSQL and migrations, so an occupied port fails only after that work and a rollback. Option: check the ports during preflight as well. |
| DEV-R-02 | Process start time on Linux after a clock step | procps derives `lstart` from boot time, which moves when the clock is stepped; a mismatch makes dev:down refuse to stop its own processes (fails safe). Option: compare `/proc/<pid>/stat` start ticks on Linux. |

## ING-003 open items (recorded 24 December 2026)

The non-blocking findings of the [formal review](../docs/reports/ING-003-review.md) and the accepted limitations. Every other finding is fixed; see [ING-003-remediation.md](../docs/reports/ING-003-remediation.md), section 10. ING3-L-05 (the ING-001 killed-worker test) is closed: the test now asserts on its own import.

| ID | Severity | Item | Why it can wait | Done when |
|---|---|---|---|---|
| ING3-L-01 | Low | Next.js upload proxy memory (review 5.1). **Accepted by the owner, 24 December 2026.** | A bounded constant of about 55–115 MiB per process, not proportional to upload size; Z05's limit is for the API. | A 1 GiB browser upload grows the Next.js server by at most 64 MiB on the real stack. |
| ING3-L-02 | Low | No API quota pre-check for private GitHub imports, single and batch (API-5, review 5.2). **Accepted by the owner, 24 December 2026.** | UX gap only: the worker checks before cloning and publication re-checks under the lock. | Both routes answer `507 storage_quota` before queueing when the quota is used up, with API tests. |
| ING3-L-03 | Low | Linux local-folder import: full stack and other file systems | The unit suites passed on Linux arm64 in a container (Git 2.56.1, overlayfs). The full stack, x86-64, btrfs and ZFS were not run; different device numbers inside one tree would exclude whole folders as `outside_root` (fails closed). | The integration harness passes on a Linux host, and a folder tree spanning btrfs subvolumes is imported or refused with a clear reason. |
| ING3-L-04 | Info | Sensitive-file rules miss common credential files (ZIP-8) | The rules are inherited name checks and Z06 is met as defined, but archives and folders are likelier than GitHub repositories to hold `aws/credentials`, `.ssh/config`, `.kube/config`, `.docker/config.json` or `terraform.tfstate`. Owners can exclude them with patterns today. | Those five names are excluded as `sensitive` for every source, `RULES_VERSION` is raised, and tests cover near misses such as `docs/credentials.md`. |
| ING3-R-Z4 | Low | The expanded-size limit counts excluded entries (ZIP-4) | Errs on the safe side; plan 5.4 says included files. | An archive whose included files are under the limit imports although its excluded files are over it, and bomb protection still covers every byte read. |
| ING3-R-Z5 | Low | No whole-archive ratio check (ZIP-5) | Bounded by the expanded-size, per-file and streaming limits. | An archive over a total ratio limit is rejected as `archive_bomb`, or the plan records that the other limits replace the check. |
| ING3-R-Z9 | Info | Small archive clean-ups (ZIP-9 to ZIP-11) | Unused `SourceLimits.maxDepth`, stale plan text on ambiguous names, names such as `a:b.ts` refused, two harmless header leniencies. No wrong result known. | Unused limits removed, plan text annotated, and `a:b.ts` either imported or documented as refused. |
| ING3-R-L5 | Low | The folder walk holds one descriptor per pending subfolder (LOC-5) | Very wide folders fail as `source_changed` under a low descriptor limit; nothing wrong is imported. | A folder with 5,000 direct subfolders imports under `ulimit -n 1024`. |
| ING3-R-L6 | Low | Unrelated file errors are reported as `source_changed` (LOC-6) | `ENAMETOOLONG`, `EMFILE` and `EIO` retry in vain and mislead the owner; the import fails closed. | Each has its own reason: an unreadable or over-long path is an excluded row, and resource exhaustion a retryable error with its own message. |
| ING3-R-L10 | Info | Broad Git-configuration deny-list (LOC-10) | `submodule.*`, `gpg.*`, `http.*` and `alias.*` make Git-backed import unavailable; files-only still works. | The list is narrowed to keys that can run a program or redirect a read, with a probe for each key allowed. |
| ING3-R-D4 | Low | Duplicate pg-boss jobs are possible, and a comment on `singletonKey` is wrong (DB-4) | The database claim prevents two executions. | At most one pending job per source or import, or the comment corrected and a test that shows duplicates do nothing. |
| ING3-R-D5 | Low | A worker restart during an inspection uses an attempt (DB-5) | Three restarts during one inspection reject the source as `worker_lost`; the owner uploads again. | An interrupted inspection is requeued with its attempt given back, as imports are. |
| ING3-R-D6 | Low | A `receiving` row left by an API crash blocks uploads for 10 minutes (DB-6) | Only after a crash in mid-upload; longer if storage ownership is unverified. | After an API restart, the next upload is accepted at once. |
| ING3-R-D7 | Low | The quota is a final check, not a reservation (DB-7) | The published total never exceeds the quota; work in progress is not counted, so disk use can pass it for a while. | In-progress uploads and clones count towards the quota, or `SETUP.md` states the possible overshoot. |
| ING3-R-D8 | Info | Migration notes (DB-8) | Two foreign keys without an index on small tables; constraint validation takes a short exclusive lock. | Indexes added when a query plan shows they matter. |
| ING3-R-A3 | Low | Refusals in the request hooks let Node read the whole body (API-3) | Direct clients only: the web proxy now sends no body before permission. Memory stays bounded and the API listens on loopback only. | A direct 512 MiB upload answered 401 or 415 reads at most 8 MiB. |
| ING3-R-A4 | Info | An `https:` API origin with an untrusted certificate shows only `backend_unavailable` | Refusing it is right; the default setup uses `http:` on loopback. | The log or message names the certificate problem, or `SETUP.md` explains `NODE_EXTRA_CA_CERTS`. |
| ING3-R-AI | Info | API notes (API-I1, API-I3) | Forced young-generation collection relies on a runtime flag Node calls unsupported, and degrades to more memory; source routes rely on the repository routes' error handler. | A start-up log line when the collection is unavailable, and an error handler registered independently of route order. |
| ING3-R-U6 | Low | Archive and local repositories are announced as `null/name` (UI-6) | Wrong words in a live region and a notice; no data affected. | Both use the repository's display name, with UI tests for all three providers. |
| ING3-R-U7 | Low | The folder browser shows invisible and bidirectional characters raw (UI-7) | A misleading name could be displayed; selection uses the real path. | Local paths are escaped as snapshot paths are. |
| ING3-R-U8 | Low | Focus and repeated announcements during uploads (UI-8) | Focus is lost when controls disappear, and progress may be announced at every percent. The axe checks pass but do not cover this. | Focus stays on a sensible control through upload, cancel and error; progress is announced at most every 25%; checked with a screen reader. |
| ING3-R-U9 | Low | Stale values between selections (UI-9) | The first name is kept, an edited path keeps the old preview, folder listings can arrive out of order, and missing sources are polled. | Each of the four cases has a UI test. |
| ING3-R-U10 | Low | Plan 5.10 items not built (UI-10) | Drop zone, compression ratio, archive source line and full source labels. The flow works without them. | Built, or recorded as dropped by the owner. |
| ING3-R-U11 | Low | A closed page or lost answer can leave an archive until its 24-hour expiry | The API now deletes the archive when the client is gone before the answer. Two cases are left: a client that leaves while the inspection is queued or before it reads the answer (reproduced in the final review), and a page that is closed or reloaded with an unimported preview. Expiry is the designed fallback. | An archive no open page refers to is deleted within a few minutes. |
| ING3-R-L11 | Low | Cloud-synced folders may fail as `source_changed` (**not verified**) | Reading a file that iCloud keeps online-only downloads it, which may change its ctime; the LOC-4 check would then retry and could run out of attempts. Reasoned in the focused review, not reproduced; it fails closed, and downloading the folder first avoids it. | A folder with online-only files imports, or fails with a message that says to download it first. |
