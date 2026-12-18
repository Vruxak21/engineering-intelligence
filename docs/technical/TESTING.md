# Testing strategy
Unit: parsing, diff, exclusions, permissions, citation validation. Integration: PostgreSQL, job retries, Git fixtures, local provider adapter. E2E: import → index → query → citation; errors, stale states and deletion. Security: malicious archive, unsafe URL, cross-project retrieval, prompt injection, secret leaks, authorization revocation. Git fixtures: branch creation/deletion, renames, merges, force pushes, unchanged blobs, missed events. AI eval: expected sources and revisions, recall, citation support and uncertainty. Record exact commands, exit codes, environment, failures and unrun checks. Do not weaken tests to pass.

## BOOT-001 lifecycle contracts

API development commands must validate configuration before and during initial startup. Invalid or occupied API ports must terminate the complete development command nonzero and leave no watcher or server process. Valid startup preserves Node hot reload and intentional signal termination cleans up owned processes.

Worker source and compiled entry points must handle SIGINT and SIGTERM, emit ready/stopped lifecycle evidence, exit zero after cleanup and complete within five seconds. A pnpm wrapper terminated directly by a process-group signal may report signal-related status; this is not evidence of an application failure when the direct worker is known to have cleaned up. Startup, runtime and unexpected exit failures remain failures.

## INFRA-001 reliability and isolation contracts

- **Worker shutdown guarantees**: Under active job processing (SIGINT/SIGTERM, source and compiled), pending retry, or injected cleanup failures, the worker stops accepting new jobs, executes `queue.close()`, `database.invalidateHeartbeat()`, and `database.close()` in order within a 4500 ms cleanup deadline (under the 5000 ms process exit bound), ignores repeated signals, and exits nonzero without emitting `"status":"ok"` on any failure or timeout.
- **API readiness and shutdown guarantees**: `GET /ready` enforces a 3000 ms aggregate deadline with single-flight probe deduplication and bounded pools; required dependency failures return `503` while optional worker/Ollama failures do not. `GET /health` remains independent. API shutdown closes Fastify before closing readiness and database pools.
- **Infrastructure test isolation**: `pnpm test:integration` acquires an exclusive lock (`.local/test-integration.lock`), rejects concurrent or unverified stale locks without touching active resources, allocates a unique Compose project name, dynamic loopback port, database, shadow database, `.local/test-<id>.env`, and `.local/test-data-<id>`, and removes only its own resources on completion or failure. Run `pnpm build` first: the two `compiled=true` drain cases start `apps/worker/dist/main.js` and fail with "Worker exited before readiness" in a checkout that has never been built.
- **Platform limitations**: Current verification covers local macOS ARM64 (`linux/arm64` containers); Linux/AMD64 runtime execution, fresh remote-clone verification, full disaster recovery, and hosted CI remain pending or out of scope.

## UI-001 frontend, adapter, and accessibility verification

- **Same-origin adapter tests (`tests/web-api-adapter.test.ts` via `pnpm test`)**: Validates strict loopback `API_PORT` / `API_ORIGIN` enforcement, rejection of non-loopback/credential/path/non-HTTP origins, fixed `/health` and `/ready` paths (`redirect: "error"`, `cache: "no-store"`), HTTP `503` degraded readiness JSON handling, sanitized failure messages, and SVG `/favicon.ico` route behavior.
- **UI component tests (`tests/web/components.test.tsx` via `pnpm test:ui`)**: Uses `jsdom` + Testing Library to verify all 7 semantic `StatusIndicator` states, honest Overview copy (no fabricated metrics or internal task IDs), non-navigating collapsible `"Coming next"` disclosure, `AbortController`/sequence stale-response guards, stale-retention on refresh failure, and accessible appearance controls.
- **Browser, responsive, and WCAG 2.2 AA tests (`tests/e2e/ui-001.spec.ts` via `pnpm test:e2e`)**: Exercises production `next start` with Playwright Chromium across `1440px`, `1024px`, `768px`, and `375px` viewports, Light/Dark/System theme persistence, persisted sidebar collapse, keyboard skip-link and mobile drawer focus restoration, reduced motion, 404 handling, zero console/page errors, and zero `@axe-core/playwright` violations (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`).

### UI-001 Phase 03.6 regression coverage

- **Contract and normalization (`tests/web-api-adapter.test.ts`, `tests/web-adapter-formal.test.ts`)**: worker-only outage keeps core ready; HTTP status, aggregate and required checks must agree or the snapshot is `inconsistent_response` / `unknown`; strict canonical millisecond ISO timestamps; 64 KiB body limit (declared length, counted stream bytes, exact limit vs. one over), stalled-body cancellation by the adapter's own deadline, caller cancellation and stripping of unknown fields.
- **Presentation (`tests/web/status-remediation.test.tsx` via `pnpm test:ui`)**: one `buildStatusView` model drives header, Overview and diagnostics for every condition; last-known state after the 60 s lease (5 s future-skew tolerance) without a new request; failed attempt vs. last success; live-region stability across polls; timer and request cleanup on unmount.
- **Browser (`tests/e2e/ui-001-remediation.spec.ts` via `pnpm test:e2e`)**: computed-colour contrast matrix in both themes using `tests/e2e/contrast.ts` (browser-native colour conversion, ancestor compositing, explicit `indeterminate` / `unsupported` / `missing` results, threshold applied to the unrounded ratio); drawer breakpoint lifecycle; keyboard and focus-ring checks; WCAG 2.5.8 target size; 320 px reflow; real adapter against synthetic loopback upstreams with no off-origin requests.
- **Worker lifecycle (`tests/lifecycle.test.ts`)**: the `pnpm dev:worker` wrapper test runs in a test-owned temporary workspace with no `.local/infra.env` or `.env`, and direct worker spawns strip database URLs, so a developer's infrastructure configuration cannot switch the child into database-backed mode.
- **Screenshot output**: routine Playwright runs write to `test-results/`. Committed evidence is regenerated only deliberately with `UI_001_EVIDENCE_DIR=<docs path>`.
- **Launcher isolation**: the `pnpm dev:api` cases in `tests/api-lifecycle.test.ts` and the `pnpm dev:worker` case in `tests/lifecycle.test.ts` run in test-owned temporary workspaces (launcher copied, source linked) with database URLs stripped. Without this, a developer's `.local/infra.env` makes the dev API wait for an unreachable database. The worker `beforeAll` build has an explicit 30 s hook deadline because pnpm's pre-run verification costs 3.5–5.7 s per call while the lockfile fails policy (about 0.3 s once it passes).
- **E2E environment hygiene**: Playwright's web server and the specs' spawned Next servers strip any inherited `API_ORIGIN`, which would otherwise take precedence over the fixture `API_PORT`.
- **Cancellation semantics** (`tests/web-api-adapter.test.ts`, `tests/web-adapter-formal.test.ts`, `tests/web/status-remediation.test.tsx`): caller cancellation rejects with `AbortError` and the route answers an empty `499`; a deadline still produces `timeout`; a superseded browser request shows no failure notice.

## ING-001 repository import coverage

| Suite | Command | Covers |
|---|---|---|
| `tests/ingestion-url.test.ts` | `pnpm test` | 16 accepted and 60 rejected URL forms with their codes, canonical-remote check, Git version policy table |
| `tests/ingestion-discovery.test.ts` | `pnpm test` | `ls-tree` parsing (including malformed and inconsistent gitlink records), retained heap for 8 MiB of non-UTF-8 paths measured in a child process with explicit GC (under 16 MiB; about 448 MiB before the follow-up fix), display-prefix decoding, incremental parsing across arbitrary chunk boundaries, cumulative path-byte limit, unterminated or oversized records, paths copied out of their chunk, lossless path decoding, every exclusion rule, content sniffing, clone-progress parser (monotonic, byte counts, hostile stderr), Git failure classification, branch-name safety, REST metadata client (redirects, private, rate limits, bounded body) |
| `tests/ingestion-import-job.test.ts` | `pnpm test` | Real Git against local `file://` fixtures, see below |
| `tests/ingestion-maintenance.test.ts` | `pnpm test` | Repository deletion removes its own temporary clones first and retries while one is busy or recent; stale temporary clones of known imports removed; unknown storage, unknown snapshots and clones of unknown imports kept and counted as `unreferenced`; symlinks not followed; re-send; pruning; blocked or idempotent deletion; contained directory operations; nothing removed on unverified ownership (4 reasons); deferral on busy or unknown processes and within the quiet period |
| `tests/ingestion-storage-guards.test.ts` | `pnpm test` | Ownership marker (version 2): claim of empty storage only, refusal of non-empty storage, a copied or restored database (other database OID, other cluster id, other installation), version 1 reported as outdated and never rewritten, invalid, oversized, symlinked and malformed-digit markers, incomplete identity, concurrent claims. Process guard: parsing, path-boundary matching, fresh-snapshot signalling with PID recycling simulated, fail-closed table, non-ASCII paths `unknown` unless a probe verifies them (cached), control characters always `unknown`, a real probe against a non-ASCII directory with no probe left behind, and a real detached Git-named process stopped while a non-Git process is left running |
| `tests/publishable-tree.test.ts` | `pnpm test` | No source, test or documentation file is hidden by `.gitignore` (regression for T-01); skipped outside a Git work tree |
| `tests/repository-api.test.ts` | `pnpm test` | Fastify boundary (Host, Origin, Sec-Fetch-Site, content type, 16 KiB limit, UUIDs), 400 for unknown body fields, unknown query parameters and bodies on GET or DELETE, result mapping (including `project_not_empty` and `project_repositories_deleting`), generic 500s, queue-down behaviour |
| `tests/web-repository-proxy.test.ts` | `pnpm test` | Next.js guard matrix, query allowlists (unknown, repeated, overlong), bodies on GET or DELETE, body bounds, upstream bounds and redirects, no backend leakage, guard before identifier validation |
| `tests/web/repositories.test.tsx` | `pnpm test:ui` | First-use flow, accessible progress, untrusted text, URL hint, duplicate link, file table (non-UTF-8, gitlink), typed delete confirmation, cancel. Review C-1 to C-10: late responses after a project switch, late pages after a filter change, snapshot change while paging, refresh after a failed action, delete-input error linkage, polling failure warning with backoff and recovery, no polling while hidden, deleted-elsewhere state that stops polling, polite announcements of status changes only, form reset on project change. Each of these was checked to fail with its fix removed. Singular and plural file counts |
| `tests/e2e/ing-001.spec.ts` | `pnpm test:e2e` | Browser → Next.js → real Fastify app (in-memory store): full flow, axe, no off-origin requests, forged cross-site, form-encoded and rebinding requests refused at both layers |
| `tests/ingestion-integration.test.ts` | `pnpm test:integration` (isolated harness) | PostgreSQL privileges; race-safety and integrity, see below |
| `tests/ingestion-pipeline.test.ts` | `TEST_GIT_BINARY=<patched git> pnpm test:integration` (isolated harness; refuses an unpatched Git) | Full lifecycle with the real store, pg-boss queues and patched Git, see below |
| `tests/ingestion-live.test.ts` | `ING_LIVE_GITHUB=1 GIT_BINARY=<patched git> pnpm vitest run tests/ingestion-live.test.ts` | Opt-in import of `octocat/Hello-World` over the network |
| `tests/e2e/ing-001-real.spec.ts` | `ING_E2E_REAL=1 ING_E2E_API_PORT=<port> npx playwright test tests/e2e/ing-001-real.spec.ts` | Opt-in real stack: browser → Next.js → built API → PostgreSQL → pg-boss → built worker → patched Git → GitHub. Start the API and worker yourself against an **isolated** database (never the development database). Skipped by `pnpm test:e2e`. |

**`tests/ingestion-import-job.test.ts`** uses fixtures built with `git mktree`. It covers:

- all 11 outcomes;
- non-UTF-8 and look-alike paths, and gitlinks;
- owner-only storage, and the documented presence of excluded blobs;
- unchanged short-circuit and duplicate delivery;
- cancellation during cloning and before publication;
- deletion and ownership loss during publication;
- shutdown requeue without using an attempt, and cancellation racing a shutdown;
- size, entry, cumulative path-byte and disk limits, including free space lost during the clone; empty repository; metadata size precheck; transient retry then failure;
- a publication that committed but reported failure keeps the published snapshot; a failure while the snapshot still reads as `staging`, or an unreadable state, keeps everything (review A-3 and its follow-up);
- `cat-file` is stopped at once on unexpected output (follow-up review);
- an unchanged re-import whose snapshot storage is missing rebuilds it (review A-3);
- a fresh fencing token for each claim (review B-1), and a refused fenced write during cancellation ending as `cancelled` (review B-6);
- environment isolation, explicit proxy only, the version gate on the real binary, and refusal of non-canonical remotes.

**`tests/ingestion-integration.test.ts`** covers:

- `ei_app` DML without DDL, and read-only access to `app.installation`;
- concurrent duplicate creation, one active import, and single claim;
- cancel against publish (10 rounds);
- supersede on re-import;
- delete against publish, delete against lease, and claim or import after deletion;
- stale-worker fencing and attempt exhaustion, and orphan staging; a stale worker's metadata, staging and file-row writes refused in SQL (review B-6);
- an out-of-range cursor ordinal (review B-3), and byte-bounded pages of long paths (review B-4);
- project deletion while repositories are being deleted (review B-5), a lease waiting on a deletion lock and then refused (review B-7), the storage identity and known-import lookup (review A-1);
- prune grace and lease;
- lossless non-UTF-8 and gitlink rows with database constraint rejections;
- keyset paging over 1,205 files and cursor invalidation.

**`tests/ingestion-pipeline.test.ts`** wires the production worker's import and delete handlers to the real `pg` store (as `ei_app`), pg-boss (as `ei_queue`), the harness's `EI_DATA_DIR` and local fixture remotes. It covers:

- storage ownership claimed once for the harness data directory (a version 2 marker with the database's installation id, OID and cluster id), then verified;
- byte-exact equality of stored rows with `git ls-tree -r -l -z` (I03), bare owner-only storage, and the excluded `.env` blob still being present;
- an unchanged re-import;
- atomic publication under 4 concurrent readers that follow `nextCursor` across byte-bounded pages (each complete read sees exactly one snapshot), stale cursors, and lease-protected pruning;
- a transient failure retried by pg-boss with backoff;
- cancellation mid-clone, with Git exit ≤ 5 s measured;
- crash recovery after SIGKILL of a separate worker process (`tests/helpers/import-child.ts`), with the orphaned Git left running so maintenance must stop it before removing the temporary clone;
- final import counters equal to the discovered entries and received pack bytes;
- lease-blocked deletion completed by a pg-boss retry;
- unreferenced storage reported and never deleted, with every referenced directory kept.

Set `ING_MEASUREMENTS_FILE=/absolute/path.json` to record its timings. The integration config runs files serially (`fileParallelism: false`): the infrastructure suite's real worker processes also consume the repository queues and must not overlap the pipeline suite.

Fixture tests need a local Git; they use `TEST_GIT_BINARY` or the system Git. They may skip the version gate only together with `file://` remotes.
