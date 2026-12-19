# Backlog
| ID | Task | Status |
|---|---|---|
| INFRA-001 | Local infrastructure and database foundation | Complete ([PR #3](https://github.com/Vruxak21/engineering-intelligence/pull/3), merge `9e9a6a089ac5423d42d515f9be479106aa124775`) |
| UI-001 | Foundational UI, product identity and design system | Complete ([PR #4](https://github.com/Vruxak21/engineering-intelligence/pull/4), merge `f291e6dfedc34e0cd947eebf80f75015b25ee47c`) |
| ING-001 | Public repository import vertical slice | Review remediation complete and verified, uncommitted; awaiting publication approval ([remediation](../docs/reports/ING-001-remediation.md)) |
| ING-002 | Private repository and ZIP import | Planned |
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
