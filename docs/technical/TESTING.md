# Testing strategy
Unit: parsing, diff, exclusions, permissions, citation validation. Integration: PostgreSQL, job retries, Git fixtures, local provider adapter. E2E: import → index → query → citation; errors, stale states and deletion. Security: malicious archive, unsafe URL, cross-project retrieval, prompt injection, secret leaks, authorization revocation. Git fixtures: branch creation/deletion, renames, merges, force pushes, unchanged blobs, missed events. AI eval: expected sources and revisions, recall, citation support and uncertainty. Record exact commands, exit codes, environment, failures and unrun checks. Do not weaken tests to pass.

## BOOT-001 lifecycle contracts

API development commands must validate configuration before and during initial startup. Invalid or occupied API ports must terminate the complete development command nonzero and leave no watcher or server process. Valid startup preserves Node hot reload and intentional signal termination cleans up owned processes.

Worker source and compiled entry points must handle SIGINT and SIGTERM, emit ready/stopped lifecycle evidence, exit zero after cleanup and complete within five seconds. A pnpm wrapper terminated directly by a process-group signal may report signal-related status; this is not evidence of an application failure when the direct worker is known to have cleaned up. Startup, runtime and unexpected exit failures remain failures.

## INFRA-001 reliability and isolation contracts

- **Worker shutdown guarantees**: Under active job processing (SIGINT/SIGTERM, source and compiled), pending retry, or injected cleanup failures, the worker stops accepting new jobs, executes `queue.close()`, `database.invalidateHeartbeat()`, and `database.close()` in order within a 4500 ms cleanup deadline (under the 5000 ms process exit bound), ignores repeated signals, and exits nonzero without emitting `"status":"ok"` on any failure or timeout.
- **API readiness and shutdown guarantees**: `GET /ready` enforces a 3000 ms aggregate deadline with single-flight probe deduplication and bounded pools; required dependency failures return `503` while optional worker/Ollama failures do not. `GET /health` remains independent. API shutdown closes Fastify before closing readiness and database pools.
- **Infrastructure test isolation**: `pnpm test:integration` acquires an exclusive lock (`.local/test-integration.lock`), rejects concurrent or unverified stale locks without touching active resources, allocates a unique Compose project name, dynamic loopback port, database, shadow database, `.local/test-<id>.env`, and `.local/test-data-<id>`, and removes only its own resources on completion or failure. Run `pnpm build` first: the two `compiled=true` drain cases start `apps/worker/dist/main.js` and fail with "Worker exited before readiness" in a checkout that has never been built.
- **Platform limitations**: Local verification covers macOS ARM64 (`linux/arm64` containers); hosted CI covers Linux/AMD64. Full disaster recovery remains out of scope.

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

## ING-002 suites

- **T2-05 and T2-06 regression coverage (20 December 2026):**
  - `tests/ing002-api.test.ts`: the every-route scan requires token-shaped text to be refused, and a dedicated block sends six token kinds through every non-credential field, checking that nothing is stored, echoed or logged;
  - `tests/ing002-credentials.test.ts`: detector positives and negatives, and Git 429 classified `rate_limited`;
  - `tests/ing002-pipeline.test.ts`: a Git 429 must be `rate_limited` and retried to success;
  - `tests/web/repositories.test.tsx` and `tests/e2e/ing-002.spec.ts`: the browser refuses and clears a pasted token, and the web and API detectors agree.
- **Known test-stability issues (open):** T2-07 (the hot-reload lifecycle test can miss its 5 s restart window under full-suite load) and T2-08 (`ingestion-pipeline` F-03 assumes it is the first suite to use the harness data directory). See `docs/reports/ING-002-testing.md`, section 10. Run long integration suites with `caffeinate -i` on macOS laptops.

**Unit suite (`pnpm test`):**

- **`tests/ing002-credentials.test.ts`:**
  - key-file checks: creation, no replacement, missing, symlink, permissions, directory and content;
  - token format;
  - AES-256-GCM round trip, binding to connection, installation and key, and tamper detection;
  - the vault: key creation only without ciphertext, and fixed error codes;
  - the GitHub client: failure classification, retry time, expiry header, `Link` paging restrictions, bearer header with no redirects, and exact-name matching;
  - the Git header environment and failure classification.
- **`tests/ing002-git-auth.test.ts`:** authenticated `ls-remote` and bare clone through a local `git http-backend` that requires Basic credentials (`tests/helpers/git-http-fixture.ts`). Also:
  - process-table sampling during the clone, with no token in arguments;
  - a scan of every file of the clone and its `config` for the token or its Basic encoding;
  - rejected-token and no-token classification;
  - refusal of loopback HTTP remotes without the test flag.
- **`tests/ing002-api.test.ts`:**
  - the fail-closed session check and public routes;
  - unlock, sign-out, sign-out everywhere and unlock throttling;
  - connection routes, with responses scanned for token material and checked against the field allowlist;
  - classic-token refusal, account mismatch on replacement, the in-use and changed mappings, and invalid marking;
  - rate limits, vault failures, batch re-checks with early stop, the batch limit, private import, and rebinding rules.
- **`tests/ingestion-import-job.test.ts` (ING-002 block):**
  - a disconnected repository is never fetched;
  - a private import fails without a credential resolver;
  - the credential is passed to `ls-remote`, metadata and the clone;
  - a rejected token is reported without being logged.

The ING-001 API tests send a test session through `tests/helpers/test-auth.ts`.

**Web tests (`tests/ing002-web-session.test.ts`, web-tests tsconfig):**

- the session secret is moved into an HttpOnly `SameSite=Strict` cookie and removed from the body;
- unlock failures set no cookie, and a malformed session from the API is refused;
- the cookie is cleared even when the API is down;
- only a well-formed cookie is forwarded, and client session headers are not;
- the post-unlock redirect stays on the same origin.

**Integration (`tests/ing002-integration.test.ts`, isolated harness only):**

- ciphertext-only storage;
- label uniqueness;
- the anonymous-with-connection CHECK;
- the computed expired status;
- the access mode on claim;
- replace and disconnect refused while imports are active;
- token-version changes;
- disconnected repositories never imported anonymously;
- invalid or expired connections refused;
- 10 concurrent rounds each of re-import against disconnect and re-import against rotation;
- rebinding rules;
- session hashing, key binding, idle and absolute expiry, and sign-out everywhere;
- a `pg_dump` and a scan of every `app` and `pgboss` table for token text.

**Playwright (`tests/e2e/ing-002.spec.ts`):**

- the unlock redirect and a wrong key;
- the HttpOnly cookie;
- adding a connection, including refusing a classic token;
- discovery and a 2-repository batch import;
- the Private badges;
- a typed disconnect leading to Disconnected badges;
- browser storage and page HTML free of the token and the session;
- the token sent exactly once;
- sign-out;
- axe checks on each page.

The ING-001 spec uses a test session cookie. Both specs share `tests/e2e/memory-store.ts`.

**Real-stack pipeline (`tests/ing002-pipeline.test.ts`, isolated harness only):**

- the production worker, PostgreSQL and pg-boss, and patched Git against a loopback `git http-backend` with Basic authentication (`tests/helpers/git-http-fixture.ts`, `githubNotFound`);
- a loopback fake GitHub REST API (`tests/helpers/fake-github-api.ts`);
- private import, re-import and concurrent imports;
- metadata rate limiting, `access_denied`, a missing key file, tampered ciphertext, revoked and expired tokens, disconnect and rebinding;
- 250-repository pagination;
- `ps` argument sampling, and leak scans of storage, `app` and `pgboss` tables, and logs.

It uses its own temporary storage root and clears connections before and after the suite, because the vault refuses ciphertext under mixed keys. `ING_MEASUREMENTS_FILE` records timings and process-table samples.

**Real-stack browser E2E (`tests/e2e/ing-002-real.spec.ts`, opt-in):**

- skipped unless `ING002_E2E_REAL=1` with `ING002_E2E_API_PORT`, `ING002_E2E_SECRETS_FILE` (`0600` JSON with a scratch access key and test-only tokens) and `ING002_E2E_CONTROL_URL`;
- an operator-run driver starts an isolated database, the API and worker from their source entry points (`EI_TEST_MODE=1` with `NODE_ENV=test`, scratch key files; since review R-06 the built entry points refuse test mode, which the driver checks first) and the loopback servers;
- the flow covers unlock, connect, discover, import, re-import, revocation, token replacement, disconnect, rebinding and a browser-storage scan.

**Remediation additions (20 December 2026):**

- `tests/ing002-api.test.ts` reads Fastify's route table, sends hostile requests to every route (29), and scans every response and log for every 8-character window of the token. The route count is pinned, so a new route fails the test until it gets cases.
- `tests/ing002-pipeline.test.ts` covers private-repository deletion, connected and disconnected, and a Git-level 429 on a private clone (`git-http-fixture` `failNext`).
- `tests/ing002-git-auth.test.ts` and `tests/ing002-credentials.test.ts` cover Git's bare-404 wording.
- `tests/git-fixture.test.ts` covers the fixture's file-descriptor input and its bounded commands (`createGitFixture(prefix, { timeoutMs })`, default 60 s).
- `tests/api-lifecycle.test.ts` copies the API source into each test workspace. The hot-reload test edits only that copy, never the checkout.

**Live check (Q7, owner-operated, `tests/ing002-live.test.ts`, opt-in):**

- skipped unless `ING002_LIVE=1`, `GIT_BINARY`, `ING002_LIVE_TOKEN_FILE` (an owner-only `0600` file), `ING002_LIVE_REPOSITORY` (granted) and `ING002_LIVE_DENIED_REPOSITORY` (a private repository not granted) are set; `ING002_LIVE_EXPECTED_PRIVATE_COUNT` and `ING002_LIVE_MAX_EXPIRY_DAYS` are optional;
- checks identity and the expiry header; REST and Git isolation against the denied repository; a read-only probe of the push endpoint; and an authenticated import, re-import and no-trace checks;
- prints only booleans, counts, statuses and error codes;
- step-by-step instructions are in `docs/reports/ING-002-testing.md`, section 9.

## IDX-001 suites

| Suite | Runs in | Covers |
|---|---|---|
| `tests/idx001-parser-process.test.ts` | `pnpm test` | Framing, answer checks, sandbox reach, limits, crashes, cancellation, 37 hostile files |
| `tests/idx001-extraction.test.ts` | `pnpm test` | Labelled fixtures (`tests/fixtures/indexing`), byte ranges, export flags, damaged files, Python around syntax errors, detection, comparison with the TypeScript compiler on this repository |
| `tests/idx001-chunks.test.ts` | `pnpm test` | Coverage of every byte, limits, streaming fallback |
| `tests/idx001-api.test.ts`, `tests/web/code-index.test.tsx` | `pnpm test`, `pnpm test:ui` | Routes, source reader, UI |
| `tests/idx001-pipeline.test.ts` | `pnpm test:integration` | PostgreSQL, Git and the parser together: reuse, clean-up, races, crashes, shutdown, revisions |
| `tests/integration-harness.test.ts` | `pnpm test` | Every database suite is in one group of `scripts/integration-groups.mjs` and in the Vitest list, and every group has a CI job |
| `tests/e2e/idx-001.spec.ts` | `pnpm test:e2e` | Keyboard, accessibility, inert source, revision links |
| `verification/idx-001/` | By hand | Comparison with Go's, Java's and Python's own parsers |

- `idx001-pipeline` needs `TEST_GIT_BINARY`, an absolute path to a patched Git. With another version it stops at once and names the version found and the ones accepted. Debian 13's Git 2.47.3 is not accepted.
- `ANALYZE` in a test needs the tables' owner (`MIGRATION_DATABASE_URL`). For the application role it is skipped with a notice only.
- Tests that interfere with a run hold its parser before a chosen file (`heldParser` in `tests/helpers/index-fixture.ts`). Do not rely on a run lasting long enough.

## Hosted checks (CI-001)

`.github/workflows/quality.yml` runs on every pull request, on pushes to `main` and by hand, on Ubuntu 24.04 x86-64:

| Job | Runs |
|---|---|
| Quick checks | gitleaks on the new commits (the whole history when started by hand), setup check, types, lint, format, build, `pnpm test`, `pnpm test:ui`, and `pnpm audit` if a dependency file changed |
| Browser tests | `pnpm test:e2e` with Chromium; results are kept for 7 days, on failure only |
| Integration (`core`, `local-import`, `code-index`) | `pnpm test:integration --group <name>`, each on its own machine and database |
| `gate` | Passes only if every job above succeeded |

- `scripts/ci.mjs` holds the decisions, and `tests/ci-workflow.test.ts` tests them and the safety rules of both workflows.
- **A new database suite** goes into a group in `scripts/integration-groups.mjs`. A new group also needs an entry in the matrix; a test fails if it is missing.
- **Logs and results are public.** Use synthetic data and throw-away credentials only.
- **A failure needs a cause.** Do not rerun until it passes, and do not raise a limit to hide it.
- **Not covered:** macOS, Linux ARM64, other browsers, speed measurements, and the opt-in suites that need a real stack. `GIT_WORKFLOW.md` lists the changes that still need local checks.
- **Package manager in tests:** a temporary workspace that starts `pnpm` must call `pinPackageManager` (`tests/helpers/pnpm-workspace.ts`). Without it, `pnpm` asks the npm registry about itself before it runs any script, and the test depends on the network (IDX1-R-03).
- `.github/workflows/security.yml` runs `pnpm audit` and Trivy weekly. It fails on any known vulnerability in the dependencies, on a found secret, and on High or Critical vulnerabilities in a newly built PostgreSQL image. The known Dockerfile notes are only reported. GitHub can disable scheduled workflows after 60 days without repository activity.
