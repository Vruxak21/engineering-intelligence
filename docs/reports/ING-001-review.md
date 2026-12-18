# ING-001 formal code review

| Item | Value |
|---|---|
| Task | ING-001: public GitHub repository import |
| Stage | Formal code review (stage 4), approved 18 December 2026; read-only |
| Branch | `feat/ing-001-public-repo-import` from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`, uncommitted |
| Method | Three fresh-context reviewers, each given the code and specifications but not the author's conclusions: (A) storage ownership, destructive cleanup, orphaned processes, Git security, snapshot lifecycle and limits; (B) database, migrations, concurrency, request validation and privacy; (C) UI, accessibility and maintainability. The author then checked each finding against the code (section 4). |
| Verification | Real-stack E2E ×3, condition C ×3, upgrade from `main` and the publishable tree; see [ING-001-remediation.md](ING-001-remediation.md) section 4b |

> **Resolution (18 December 2026):** the owner approved remediation of all 8 Medium findings and of A-5, A-7, B-1 to B-7 and C-5 to C-10. All are resolved and verified, and the remaining Info items are deferred to the backlog. A focused fresh-context review of the corrections found one more High and several Low items, which were also fixed. See section 6 and [ING-001-remediation.md](ING-001-remediation.md) section 8.

## 1. Summary

There are **no Critical or High findings.** The review confirmed **8 Medium**, **13 Low** and several Info findings.

Four Medium findings affect data safety or the guarantees documented in the remediation stage:

- **A-2:** the process guard *fails open* for storage paths with non-ASCII characters. This contradicts the "fail closed" claim in `SECURITY.md`.
- **A-3:** an ambiguous `COMMIT` failure during publication deletes the directory of a published snapshot, and nothing repairs it.
- **A-1:** a restored or copied database keeps the same installation id, so the ownership marker cannot tell two databases from the same lineage apart.
- **A-4:** memory during discovery is not bounded by the configured limits.

The other four Medium findings are in the UI:

- **C-1, C-2:** stale responses can overwrite current state;
- **C-3:** polling errors are hidden once the page has loaded;
- **C-4:** import completion and failure are not announced to assistive technology.

**Recommendation:** ING-001 is **not ready for publication** until the owner decides on these findings.

- Fix before publication: A-1, A-2, A-3 and C-1 to C-4.
- A-4: fix, or accept as a documented limitation with a lower default `IMPORT_MAX_TREE_ENTRIES`.
- Low findings can be fixed now or recorded as follow-ups.

## 2. Findings

Severity: **Medium**, a defect with a realistic failure, or one that weakens a documented control; **Low**, narrow, unlikely or easily recovered; **Info**, a note or hardening.

### Storage, processes and lifecycle (A)

| ID | Severity | Finding | Evidence | Failure scenario | Recommended fix |
|---|---|---|---|---|---|
| A-2 | **Medium** | The process guard fails open when the storage path contains non-ASCII (or other non-printable) bytes | `packages/ingestion/src/process-guard.ts`: `ps` runs with `LC_ALL=C`; `commandReferencesPath` compares the raw path. **Reproduced:** `ps` printed `…/Équipe/log` as `…/M-CM^Iquipe/log`. | With `EI_DATA_DIR` (or the checkout) under a non-ASCII directory, `status` and `stopGitProcesses` always return `idle`. Then: deletion and pruning remove trees while Git still reads them; orphaned Git is never stopped; temporary clean-up relies only on the 15 s quiet period. | Return `unknown` for any path that is not printable ASCII (no tab or newline), or validate `EI_DATA_DIR` at start-up. On Linux, read `/proc/<pid>/cmdline` as bytes. Add a test with a non-ASCII directory. Correct `SECURITY.md`. |
| A-3 | **Medium** | An ambiguous publication failure deletes a published snapshot's directory | `import-job.ts`: the `catch` calls `cleanup()`, which removes `snapshotRelative`. `publishSnapshot` can throw after `COMMIT` succeeded (lost reply). `deleteSnapshotRow` correctly refuses a published row. The unchanged short-circuit (`current.commitSha === head.sha`) never checks that the directory exists. | The row stays `published` and points at a missing directory. Re-imports of the same commit report `unchanged`, so the snapshot is never rebuilt until upstream changes. The same applies after storage loss. | On a publication error, re-read the snapshot state and remove the directory only if the row is still `staging`. In the unchanged path, require the snapshot directory to exist and be a bare repository, and otherwise re-clone. Add a test for a throw after commit. |
| A-1 | **Medium** | The ownership marker does not tell databases of the same lineage apart | Migration `20261218130000…`: one random id inserted once; `scripts/infra.mjs` backups are full `pg_dump`s including `app`. `verifyStorageOwnership` compares only the id. `SETUP.md` says the marker exists to stop "a new or restored database" from using an old directory. | A backup restored into a second database, with a worker on the shared default `EI_DATA_DIR`, is `verified`. Its maintenance then removes every repository and snapshot directory created after the backup, which the live database still uses. Only the 15 s quiet period applies. | Bind the marker also to something a copy does not reproduce (for example `pg_control_system().system_identifier` plus `current_database()`), or rotate `app.installation.id` on restore and document it. Also refuse bulk orphan removal above a threshold without an operator setting. Correct the `SETUP.md` wording. |
| A-4 | **Medium** | Discovery memory is not bounded by the configured limits | `import-job.ts`: the `ls-tree` output is capped at `min(512 MiB, maxTreeEntries × 4,200)` and buffered, then concatenated (about 2×). `discovery.ts`: an 8 KiB sniff prefix is kept per blob until the end; paths are up to 32 KiB. `IMPORT_MAX_TREE_ENTRIES` allows up to 2,000,000. | A crafted public repository with about 200,000 long paths and compressible blobs over 8 KiB stays under the 2 GiB clone limit. It can still need more than 1 GiB of buffers plus prefixes, so the worker runs out of memory. Retries repeat this up to `max_attempts`. *Likely; not reproduced.* | Classify each blob while streaming and keep only the result; parse `ls-tree` incrementally; cap total path bytes. Or document the limit and lower the default and maximum of `IMPORT_MAX_TREE_ENTRIES`. |
| A-5 | Low | The free-space check ignores the clone size and concurrency | `import-job.ts`: a single `available < minFreeBytes` check before cloning. | With `IMPORT_CONCURRENCY` raised (default 1, maximum 4), several 2 GiB clones can pass the 5 GiB floor together and fill the disk, which can affect PostgreSQL. | Require `available ≥ minFreeBytes + maxCloneBytes`, or re-check free space in the clone-size poll. |
| A-7 | Low | After the Git leader is reaped, group signalling has a theoretical PGID-reuse window; and the "kill helpers" step is a no-op on a normal exit | `git.ts` `killGroup` on `close`. | A `-pgid` signal could reach a new group that reused the number (needs PID wrap-around within milliseconds). The comment promises a helper cleanup that does not run. | Signal the group only while the leader is unreaped (track the `exit` event), or rely on `terminate()` plus the maintenance guard, and correct the comment. |
| A-6 | Info | Cleanup can target a directory this job did not create | `import-job.ts`: `temporaryRelative` and `snapshotRelative` are assigned before `reserveDirectory` and `promoteDirectory` succeed. | Only on a 48-bit random or UUID collision. | Assign them after the create or rename succeeds. |
| A-8 | Info | Without a usable `ps`, deletion and cleanup wait forever | `process-guard.ts`: a missing `ps`, or busybox `ps` (no `-ww`), gives `unknown` everywhere. | In a slim container, deletions never finish; only a `deferred` count is logged. | Log a distinct `process_table_unavailable` event and document the procps requirement. |
| A-9 | Info | An operator's own Git command on a clean-up target is stopped, with its process group | `process-guard.ts` targets any `git*` process naming the directory. | `git --git-dir=<tmp clone> log \| less` is terminated. Acceptable for directories being removed. | Document it. |

### Database, API and privacy (B)

| ID | Severity | Finding | Evidence | Failure scenario | Recommended fix |
|---|---|---|---|---|---|
| B-1 | Low | The stale-worker fence is per process, not per attempt | `apps/worker/src/main.ts`: `workerId: instanceId`. `repositories.ts`: `reportProgress`, `publishSnapshot`, `finishImport` and `requeueImport` check `worker_id` and status, but not `attempt`. | If a stale attempt is requeued and the new delivery lands on the same process, both executions pass the fence. Publication is still serialized under row locks, so the cost is wasted work and a misleading attempt count. | Make the token per claim (`instanceId:randomUUID()`), or add `attempt = $n` to every worker transition. Add a same-process test. |
| B-2 | Low | `app` grants hard-code the default role names, which are configurable | Both ING-001 migrations check `rolname = 'ei_app'` / `'ei_migrate'`; `.env.example` and `compose.yaml` allow other names. The INFRA-001 migrations use the same pattern, but the init script covers only schema `infra`. | With `POSTGRES_APP_USER=myapp`, the grants are silently skipped and every repository endpoint returns 500. This fails closed. | Grant through the init script with `%I` (including default privileges on `app`), or document that role names are fixed. |
| B-3 | Low | A crafted file cursor with a large ordinal gives 500 instead of 400 | `decodeFileCursor` accepts any safe integer; `snapshot_files.ordinal` is `INTEGER`. | `o = 3,000,000,000` → PostgreSQL 22003 → generic 500. Nothing leaks. | Bound `o` to ≤ 2,147,483,647. |
| B-4 | Low | The largest allowed page can exceed the proxy's 1 MiB response limit | Files route `limit` up to 500; display paths up to 1,024 characters; `MAX_PROXY_RESPONSE_BYTES` = 1 MiB. | `?limit=500` on a repository with long non-ASCII or control-character paths → 502 from the proxy. The UI uses `limit=100`. | Cap `limit` near 200, or bound the response size on the server. |
| B-5 | Low | A project can look empty but still refuse deletion | Project counts include only `active` repositories; `deleteProject` hits the RESTRICT key on `deleting` rows and returns `not_empty`. | While a deletion is pending (worker stopped, or ownership unverified), the user sees 0 repositories but gets 409 "Delete the project's repositories…". | Return a distinct code (for example `repositories_deleting`) with an accurate message. |
| B-6 | Info | Some store writes have no ownership fence | `updateRepositoryMetadata`, `createStagingSnapshot` and `insertSnapshotFiles` do not check `worker_id` or status. | A stale worker can overwrite repository metadata or create staging rows; the orphan sweep removes those rows later. | Join on the owned, running import. |
| B-7 | Info | The lease API has a latent race (no production reader yet) | `acquireSnapshotLease` reads the repository lifecycle without locking the row. | A lease taken during `requestDelete` can commit after the deletion check. Must be fixed before IDX-001 uses leases. | `FOR SHARE` on the snapshot and repository rows. |
| B-8 | Info | Smaller items | `createRepositoryWithImport` dereferences a conflicting row without a null check (a tiny window gives 500). Without `DATABASE_URL`, `/health?x=1` returns Fastify's default verbose 400. `finishImport` records `unchanged`/`commit_sha` even when cancellation wins. Cascade deletion of very large snapshots under the worker's 120 s statement timeout is unmeasured. | | Fix opportunistically; measure the cascade at the maximum tree size. |

### UI, accessibility and maintainability (C)

| ID | Severity | Finding | Evidence | Failure scenario | Recommended fix |
|---|---|---|---|---|---|
| C-1 | **Medium** | A late poll can show another project's repositories | `repositories-view.tsx`: the interval and `onImported` call `loadRepositories()` without an abort signal; the clean-up aborts only the effect's own request. | After switching from project A (importing) to B, a late response for A replaces B's list. If it shows A as finished, polling stops and the wrong list stays. | Abort in-flight requests on project change, or ignore responses for a project that is no longer selected. |
| C-2 | **Medium** | "Load more" can append a page from the old filter or snapshot | `repository-detail.tsx`: the "Load more" request has no signal. Its `finally` also clears `loading` during the new reset load. ("Load more" is disabled while loading, so double clicks are not the trigger.) | Click "Load more", then change the filter before it returns: included files appear under "Excluded", the cursor belongs to the old query, and duplicate `ordinal` keys are possible. | One abort controller in a ref, aborted on every reset and new page; check filter and snapshot before appending. |
| C-3 | **Medium** | Polling errors on the detail page are hidden once loaded | `repository-detail.tsx`: `loadError` is shown only when `!repository`. | If the API stops during an import, the progress freezes and polling continues every 2 s with no message. A repository deleted elsewhere (404) keeps showing as importing. | Show a non-blocking "Live updates paused" warning; treat 404 as deleted and stop polling; back off after repeated failures. |
| C-4 | **Medium** | Import completion and failure are not announced (WCAG 2.2 SC 4.1.3) | Status badges, the progress label and the "Last import failed" alert in `repository-status.tsx`, `repositories-view.tsx` and `repository-detail.tsx` are not in live regions. | A screen-reader user is not told when an import becomes Ready, Failed or Cancelled. | One visually hidden `aria-live="polite"` region per page announcing phase and terminal changes; `role="alert"` on a new failure. |
| C-5 | Low | `snapshot_changed` (409) cannot be recovered from in the page | `repository-detail.tsx`: the error is shown and the old cursor is kept. | "Load more" keeps returning the same 409 until the browser page is reloaded. | On `snapshot_changed`, reload the repository and reset the file table. |
| C-6 | Low | A failed action does not refresh the page | `repository-detail.tsx` `run()`: `load()` only after success. | After `import_active`, `import_not_active` or `repository_deleting`, the page shows stale buttons and no progress. | `load()` in `finally`, or on any 409. |
| C-7 | Low | The detail page does not poll while a repository is being deleted | `repository-detail.tsx` polls only for an active import. | A repository opened in the Deleting state never updates or reports deletion. | Also poll for `deleting`; treat 404 as deleted. |
| C-8 | Low | The import form keeps its URL and error after a project switch | `repositories-view.tsx`: `<ImportForm>` has no `key`. | A `repository_exists` link for project A stays visible under project B. | `key={selectedId}`. |
| C-9 | Low | The delete-confirmation input is not linked to its error | `repository-detail.tsx`: no `aria-invalid`/`aria-describedby`. The error itself has `role="alert"`, so it is announced. | The input is not programmatically marked invalid. | Use the same pattern as the URL and project-name inputs. |
| C-10 | Low | Polling continues in hidden tabs, and requests can overlap | Fixed `setInterval(…, 2000)` in both views; the detail page sends 2 requests per tick. | Background load for the whole import; slow responses pile up (making C-1 more likely). | Chain a timeout after each response; pause on `visibilitychange`. |
| C-11 | Info | Maintainability | The project-name limit 80 is duplicated (client and API); `errorMessage` and `POLL_INTERVAL_MS` are duplicated; `repository-detail.tsx` is 624 lines with 5 components; `EXCLUSION_LABELS` is not typed against the exclusion-reason union; `deleteProject` in `repository-client.ts` is unused. The web tests have no polling, "Load more", `snapshot_changed` or project-switch coverage. | | Refactor opportunistically; add the missing tests with the C-1 to C-3 fixes. |

### Documentation corrections

- `SECURITY.md` and the remediation report call the process guard "fail closed"; that is not true for non-ASCII paths (A-2).
- `SETUP.md` says the marker stops a restored database; it does not (A-1).
- `DATA_API.md` describes import progress as monotonic; progress resets to 0 when an import is requeued (B-8).

## 3. Areas reviewed and found sound

- **Storage containment:** every storage helper rejects absolute paths, `..` and symlinked components; the root may not be a symlink. The marker is read only as a small regular file; the claim is atomic (`link()`), never applied to non-empty storage, and verified before every destructive step and import.
- **Process guard (ASCII paths):** signals go only to PIDs from a fresh snapshot, re-verified before SIGKILL; there is no negative-PID signalling and its own PID is excluded; argument-boundary path matching; non-Git processes only block.
- **Git hardening:**
  - environment and configuration: allowlisted environment, no system or global configuration, `https` only, no redirects, no hooks or template, fsck, `safe.bareRepository=explicit`, no checkout (so no LFS or submodule execution);
  - argument safety: `--` and `--end-of-options`, validated branch names and SHAs;
  - remote and process limits: the canonical-remote check, a correct version gate, and timeouts and output caps on every command.
- **SQL:** fully parameterized; interpolated fragments are constants. Lock order is always repository then import. Cancel, claim and delete are compare-and-set operations. Partial unique indexes enforce one active import and one published snapshot. A composite deferrable foreign key keeps the current snapshot in its repository.
- **Privileges and migrations:** `ei_app` has DML only; `app.installation` is read-only to it; `ei_queue` has no `app` access. Upgrade from `main` is additive (verified on real PostgreSQL).
- **Request boundary:**
  - Fastify: strict schemas everywhere (`removeAdditional: false`, injected empty schemas), loopback Host, no Origin, JSON only, 16 KiB, generic errors, bound to 127.0.0.1.
  - Next.js proxy: query allowlists, UUIDs validated before path building, fixed upstream headers, `redirect: "error"`, timeouts and bounded bodies.
- **Queue:** validated payloads, claim-based idempotency, singleton delete jobs, and attempt limits owned by the database.
- **Privacy:** logs carry fixed event names and codes only (no URLs, paths, owners or content). This was confirmed in the real-stack worker and API logs, which contained no credentials or paths.
- **UI:**
  - untrusted text rendered as React text, and safe external links;
  - the Radix dialog (focus trap, Escape, focus return, labelling);
  - progress-bar semantics, labelled inputs with linked errors (project and URL forms), table caption and column headers, text labels beside colour, reduced motion and heading order;
  - UUID-validated detail route, and no server-only modules in client code.

## 4. Verification of the reviewers' findings

- **Reproduced:** A-2, using macOS `ps` with `LC_ALL=C` on a directory named `Équipe`.
- **Confirmed by reading the code:** A-1, A-3, A-5, A-6, A-7, B-1 to B-5, and C-1 to C-9.
- **Corrected while checking:**
  - **A-4:** the reviewer stated an 840 MB `ls-tree` cap; the code caps it at 512 MiB. The memory concern remains: retained sniff prefixes alone can exceed 1 GiB at the default limit.
  - **C-2:** the trigger is a filter or snapshot change during a "Load more" request, not a double click; the button is disabled while loading.
  - **A-5:** depends on raising `IMPORT_CONCURRENCY` above its default of 1.
- **Recorded as reported, not separately checked:** the remaining Info items.
- No reviewer ran a database, Docker, servers or the network. The A reviewer ran a single `ps` probe in the scratchpad.

## 5. Next steps (owner approval required)

1. Decide on the scope of remediation. Recommended: A-1, A-2, A-3 and C-1 to C-4, with regression tests and the documentation corrections. A-4: fix it, or accept it with a lower `IMPORT_MAX_TREE_ENTRIES`. Low and Info findings: fix them or record them in the backlog.
2. After remediation: rerun the affected suites, the integration harness and the real-stack E2E, then do the publication checkpoint under `docs/technical/GIT_WORKFLOW.md`.

No code was changed in this stage. Nothing was committed, pushed or merged, and Phase 05 was not started.

## 6. Resolution status

| ID | Severity | Status |
|---|---|---|
| A-1 | Medium | **Resolved.** Marker version 2 binds the installation id, the database OID and the cluster system identifier. Unreferenced storage, snapshots and temporary clones of unknown imports are never deleted, only counted. Residual risk, documented: a physical copy of the whole cluster. |
| A-2 | Medium | **Resolved.** `ps` runs in a UTF-8 locale; non-ASCII character sets need a verified probe; control characters are always `unknown`; startup logs `process_guard`. |
| A-3 | Medium | **Resolved.** An ambiguous publication removes nothing; the unchanged path requires the bare repository and otherwise rebuilds it (`snapshot_storage_missing`). |
| A-4 | Medium | **Resolved.** Streaming `ls-tree` parsing and blob classification; cumulative path-byte limit (`IMPORT_MAX_TREE_PATH_BYTES`); entry maximum lowered to 1,000,000; display-prefix decoding (follow-up FR-1). |
| A-5 | Low | **Resolved.** Free space is checked during and after the clone. |
| A-6 | Info | **Resolved** (cheap hardening). |
| A-7 | Low | **Resolved.** No group signal after the leader is reaped. |
| A-8, A-9 | Info | Deferred (backlog ING-R-A8, ING-R-A9). Startup now logs `process_table_unavailable`. |
| B-1 | Low | **Resolved.** Per-claim fencing token. |
| B-2 | Low | **Resolved.** Migration `20261218140000_ing_001_app_role_grants`, verified with a custom role name. |
| B-3 | Low | **Resolved.** Out-of-range cursor ordinal returns `400 invalid_cursor`. |
| B-4 | Low | **Resolved.** 512 KiB page budget. |
| B-5 | Low | **Resolved.** `409 project_repositories_deleting`. |
| B-6 | Info | **Resolved.** Metadata, staging and file-row writes are fenced in SQL. The non-locking window is deferred (ING-R-B6b). |
| B-7 | Info | **Resolved.** The lease takes share locks, repository first (follow-up FR-5). |
| B-8 | Info | Deferred (ING-R-B8). The `DATA_API.md` progress wording is corrected. |
| C-1 to C-4 | Medium | **Resolved**, including follow-ups FR-6 and FR-7. |
| C-5 to C-10 | Low | **Resolved**, including follow-ups FR-8 and FR-9. |
| C-11 | Info | Deferred (ING-R-C11). |
