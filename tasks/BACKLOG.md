# Backlog
| ID | Task | Status |
|---|---|---|
| INFRA-001 | Local infrastructure and database foundation | Complete ([PR #3](https://github.com/Vruxak21/engineering-intelligence/pull/3), merge `9e9a6a089ac5423d42d515f9be479106aa124775`) |
| UI-001 | Foundational UI, product identity and design system | Complete ([PR #4](https://github.com/Vruxak21/engineering-intelligence/pull/4), merge `f291e6dfedc34e0cd947eebf80f75015b25ee47c`) |
| ING-001 | Public repository import vertical slice | Complete ([PR #6](https://github.com/Vruxak21/engineering-intelligence/pull/6), merge `2c8cb45d208fcaecdbef3b15bf767a2c29cdac08`) |
| ING-002 | Private GitHub repository import (Phase 05) | Complete: PR [#9](https://github.com/Vruxak21/engineering-intelligence/pull/9), merge `9a88ba3` ([plan](../docs/reports/ING-002-plan.md), [testing](../docs/reports/ING-002-testing.md), [review](../docs/reports/ING-002-review.md), [remediation](../docs/reports/ING-002-remediation.md)) |
| DEV-001 | One-command development orchestrator | Complete: PR [#11](https://github.com/Vruxak21/engineering-intelligence/pull/11), merge `89e4fb0` ([report](../docs/reports/DEV-001-orchestrator.md)) |
| ING-003 | ZIP and local-folder import (Phase 06; moved from ING-002 by owner decision Q10) | Planned; not started |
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
| ING2-T-07 | Hot-reload lifecycle test under load (T2-07) | `tests/api-lifecycle.test.ts` missed its 5 s restart window in 2 of 6 full-suite runs; passes alone. Options: run the lifecycle file alone, or measure restart time under load before changing the requirement. |
| ING2-T-08 | Suite-order dependence of F-03 (T2-08) | `tests/ingestion-pipeline.test.ts` F-03 assumes it is the first user of the harness data directory. Options: its own data directory, or assert claimed or verified with the marker contents. |
| DEV-R-01 | dev:up checks web/API ports late | The port check runs after PostgreSQL and migrations, so an occupied port fails only after that work and a rollback. Option: check the ports during preflight as well. |
| DEV-R-02 | Process start time on Linux after a clock step | procps derives `lstart` from boot time, which moves when the clock is stepped; a mismatch makes dev:down refuse to stop its own processes (fails safe). Option: compare `/proc/<pid>/stat` start ticks on Linux. |
