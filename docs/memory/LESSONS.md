# Verified lessons
## 8 December 2026 — BOOT-001 API development fail-fast

Node `--watch` can keep its outer command alive after the watched child reports initial startup failure. A minimal launcher must forward startup failure events and terminate the watcher; successful startup should retain Node watch hot reload.

## 8 December 2026 — BOOT-001 worker signal semantics

Distinguish direct worker process exit from pnpm process-group signal status. Direct source and compiled workers should clean up and exit zero; pnpm itself may report a signal status during intentional process-group termination.

## 8 December 2026 — BOOT-001 local favicon

For Next App Router, serve both framework icon metadata and an explicit local legacy `/favicon.ico` fallback. Verify the actual HTTP route and browser behavior rather than adding metadata only.

## 8 December 2026 — BOOT-001 publication reconciliation

Reconcile SETUP-001 and INFRA-001 in the task ledger without marking BOOT-001 complete before merge and synchronization. Preserve historical reports and record actual immutable implementation and merge identifiers only after they exist.

## 8 December 2026 — BOOT-001 published verification

A fresh clone of the published task revision passed 30 tests, frozen installation, quality checks and all builds. Final task closure is evidence-based: preserve the implementation commit, pull request and merge commit, and synchronize local and remote main before marking the task complete.

## 8 December 2026 — INFRA-001 PostgreSQL role initialization

Prisma migrations require the migration role to have database `CONNECT`, `TEMP` and `CREATE` privileges plus schema ownership. With `createSchema: false` in pg-boss and `CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION :"queue_user"` in init SQL, `ei_queue` requires only database `CONNECT` and `TEMP` plus `pgboss` schema ownership rather than database `CREATE`. Forward migrations referencing default role names must guard `pg_roles` existence so custom-role deployments succeed.

## 9 December 2026 — INFRA-001 Trixie-to-Alpine cutover & container hardening

Rebuilding `tianon/gosu` `1.20` with Go `1.27.5` on `postgres:17-alpine` eliminates OS and Go-toolchain Critical/High/Medium/Low Trivy findings while preserving `pgvector` `1.0.0`. Because Debian Trixie (`glibc 2.41`) and Alpine (`musl`) differ in collation metadata, switching must use a distinct volume (`ei_postgres_alpine_data`) and filtered logical backup/restore rather than mounting the legacy glibc volume (`ei_postgres_data`) directly.

## 9 December 2026 — INFRA-001 published verification

A fresh remote clone of `9e01307df146bd6ef096a5d0e2c271bae5623368` passed frozen install, Prisma generation, typecheck, lint, formatting, 48 unit/behavioral tests, builds, setup check, 9 formal tests, 5 lifecycle scenarios, and 20 isolated integration tests under Node `24.24.0` and `pnpm@12.26.0`. PR #3 squash-merged into `main` at `9e9a6a089ac5423d42d515f9be479106aa124775`.

## 14 December 2026 — UI-001 Phase 03.6 status normalization

Derive the UI's readiness from the backend's own policy (required = database, pgvector, queue, storage), not from every reported check. Treat any disagreement among HTTP status, aggregate status and required checks as `inconsistent_response`, and never as an all-clear. Drive every status surface from one presentation model, so the header, Overview and diagnostics cannot disagree.

## 14 December 2026 — UI-001 Phase 03.6 test isolation and evidence

- Wrapper tests that run `pnpm dev:*` read `../../.local/infra.env` relative to the package. Isolate them with a test-owned temporary workspace, and also strip database URLs from directly spawned children, which inherit the shell environment.
- React 19 retries a throwing render once synchronously, so a fault that throws only once recovers silently. Induced error-boundary probes need a fault that persists until it is explicitly cleared.
- Routine Playwright runs must not write into committed evidence directories. Redirect screenshots to `test-results/` and regenerate evidence only on purpose (`UI_001_EVIDENCE_DIR`).
- Apply contrast thresholds to the unrounded ratio. Rounding to two decimals first can turn 2.995:1 into a pass.

## 14 December 2026 — pnpm 12 lockfile policy verification

pnpm 12 checks the lockfile against `minimumReleaseAge` and `trustPolicy` before every script (`verifyDepsBeforeRun`), using registry metadata (about 3–4 s per invocation). With a lockfile that violates policy, scripts warn and continue, a frozen install fails, and tests that spawn nested `pnpm` commands can time out under parallel load. Do not relax the policy to make tests pass. Resolve the flagged entries, or record an explicit owner decision.

## 18 December 2026 — UI-001 final verification

- A build from prepared `node_modules` does not show that installation is reproducible. Only a frozen install in a fresh source-only copy does.
- A clean vulnerability audit does not override a trust-policy failure. For Prisma 7.10.x, the trusted alternative (7.9.1) was the one with High advisories.
- Measure package-manager overhead separately from application timing. A policy-failing lockfile made every `pnpm` script cost 3.5–5.7 s instead of 0.3 s, which hid a real test-isolation defect: `scripts/api.mjs` loads `.local/infra.env`, so `pnpm dev:api` tests depended on a developer's infrastructure configuration.
- Final acceptance requires complete final-revision suite runs. Partial, verification-disabled or earlier-revision runs do not count.
- Keep verification evidence that must outlive a session somewhere durable. The scratch area was cleared by the operating system between sessions, and a `cd` into it then failed silently, so a command ran in the repository instead.

## 18 December 2026 — UI-001 blocker resolution

- Before choosing between a trust exception and a vulnerable older release, diff the two releases' dependency manifests. Prisma 7.9.1 → 7.10.1 changed only `mysql2` and `deepmerge-ts`, so exact overrides to the versions upstream itself shipped gave a trusted, advisory-free tree without any exception.
- When a stale lockfile entry fails policy, pnpm verifies it before re-resolving. Remove only the affected entries and importer references in a disposable copy; a full re-resolution drifts unrelated transitive packages.
- Check what a downgrade loses in the upstream changelog against actual project usage (`$transaction`, shadow database guard, Studio) and record the residual exposure.
- `compose.yaml` pins `name: engineering-intelligence`; any isolated database in a copy must use an explicit `-p` project name or it reuses the owner's project and volumes.
- `pnpm test:integration` needs a prior `pnpm build`; the compiled-worker cases fail with "Worker exited before readiness" otherwise.
- Before pushing, check the active GitHub CLI account (`gh auth status`): git uses `gh auth git-credential`, and on this machine the active account may not be the repository owner. Switch only with owner approval and switch back afterwards.

## 18 December 2026 — ING-001 implementation

- Check the host toolchain against current security advisories before depending on it. Apple's bundled Git 2.50.1 predates the 2026-10-26 security fixes, so a version gate that only checked "≥ 2.50" would have accepted a vulnerable Git. Verify advisory details (dates, scope, patched versions) against official upstream sources: downstream articles misdated the release and understated CVE-2026-111760 as recursive-clone-only.
- A bare clone keeps every blob of the commit. Excluding a file from analysis does not remove it from disk, so the storage itself must be treated as sensitive.
- Escape display forms injectively. Escaping only invalid bytes as `\xNN` let a valid path containing the literal text `\xff` collide with a raw `0xff` byte; doubling backslashes in every display path fixes it. Real-Git fixtures built with `git mktree -z` caught this.
- With an optional capture group after a lazy `.*?`, the group can match empty and silently never capture. Parse optional fields with a separate pattern, and test the captured value rather than only the main match.
- Next.js augments `NodeJS.ProcessEnv` with a required `NODE_ENV`, so a shared package that passes a `Record<string, string>` env to `spawn` typechecks in Node configurations but fails in the web-tests configuration. Any shared code reachable from web test imports must typecheck under both.
- Keep full test-run output in a file. One intermittent unit failure could not be identified because only a summary line was captured.
- Verify publication contents, not just the working tree: build and test a fresh copy made from `git ls-files` plus untracked, non-ignored files. In ING-001 a pre-existing unanchored `.gitignore` rule (`imports/`) silently hid three new route handlers; every working-tree check passed. Anchor root-only ignore rules with a leading `/`.
- Integration suites that share one isolated database must not run in parallel when any of them starts real workers: a worker consumes every queue it registers, including another suite's jobs.

## 18 December 2026 — ING-001 remediation

- Fastify's default Ajv `removeAdditional: true` turns `additionalProperties: false` into silent stripping. Set `removeAdditional: false` when unknown fields must be rejected, and give routes without a schema an explicit empty strict one.
- Never signal a stored PID: re-read the process table and match the command line immediately before each signal, and fail closed when the table cannot be read. A Git child that outlives a killed worker keeps writing into its directory.
- Bind destructive storage clean-up to a database identity (`app.installation` plus a marker), and never claim non-empty storage automatically. Use create-if-absent (`link()`), so concurrent claims cannot both win.
- A new startup log line can break an existing "first line is ready" contract. Add log lines after `ready` rather than loosening the contract test.
- Write the final progress counters explicitly; a 1 s heartbeat alone leaves fast jobs reporting zero.

## 18 December 2026 — ING-001 formal review

- Command-line matching against `ps` output is not byte-exact. Under `LC_ALL=C`, macOS `ps` vis-encodes non-ASCII bytes (`É` → `M-CM^I`), so a guard comparing raw paths silently reports "idle". Treat any path that `ps` cannot print verbatim as unknown.
- A random id stored in the database is copied by every dump, restore and template copy. It identifies a lineage, not one live database, so binding storage to it cannot tell a restored copy apart.
- Clean-up after an error must not assume the failed step had no effect: a `COMMIT` whose reply is lost may have succeeded. Re-read the state before deleting anything the transaction may have published.
- Fresh-context reviewers given the code without the author's conclusions found defects in the controls the author had just added and documented. Review new safety controls independently before claiming their guarantees.

## 18 December 2026 — ING-001 review remediation

- V8 keeps a string built by appending one byte at a time as one node per append. Escaping 8 MiB of non-UTF-8 paths that way retained 448 MiB. Join the parts once, decode only what is displayed, and measure retained heap in a child process with `--expose-gc` rather than trusting estimates.
- Storage ownership must survive database copies: bind the marker to the database OID and the cluster `system_identifier` as well as a stored id. Never delete directories the database does not reference. Rows are created before directories and removed after them, and a deletion must remove its own temporary data before its rows cascade away.
- After an ambiguous `COMMIT` failure, a state read on another connection can still see the old state. Remove nothing; let a later locked sweep decide.
- macOS `ps` escapes non-ASCII text under `LC_ALL=C`. A process match is only trustworthy after proving that the table shows the exact characters.
- `pnpm db:migrate:deploy` loads the repository's `.local/infra.env`. For isolated databases, run Prisma directly under `env -i` with only the isolated URL.
- A UI regression test counts only once it has been shown to fail with its fix removed.
- When the active GitHub CLI account is not the repository owner, pass the owner's token per command (`GH_TOKEN=$(gh auth token --user <owner>)`) instead of switching the global account.
- Long verification scripts should record each step's result as it finishes, so an interrupted run can be resumed from the failed step rather than repeated.

## 19 December 2026 — ING-002 implementation

- A test that runs real application source through a symlink resolves `import.meta.url` to the real checkout, so the code's "repository root" is the developer's checkout. Startup code must not create files (such as key files) unless the feature that needs them is actually configured.
- Fastify `onRequest` hooks also run for unmatched routes, so a fail-closed check returns `401` instead of `404` for unknown paths when no session is present. Mark only the intended routes `public`.
- Git's message for a missing or unreachable private repository starts with `remote: Repository not found.`. Test classification against realistic stderr, not a shortened sample.
- Keep secrets out of browser JavaScript entirely. Have the Next.js route handler move the session secret from the API response into an HttpOnly cookie, and forward it to the API as a header. Never forward a client-supplied session header.

## 20 December 2026 — ING-002 formal testing

- Integration suites that share one database must not depend on file order. Vitest reorders files between runs, so a suite must clean up rows that another suite's assertions count (for example claimed imports or stored ciphertext under a different key), and must not assume another suite created shared schemas such as `pgboss`.
- `timestamptz` keeps microseconds, but a JavaScript `Date` keeps milliseconds. Match test rows by a key, never by a round-tripped timestamp.
- Without a server message, Git reports an HTTP 404 as ``fatal: repository '<url>/' not found``; `remote: Repository not found.` appears only when the server sends that text. Make fixtures behave like the real server, and classify both forms.
- A synchronous child-process call blocks Vitest's timeouts. An `execFileSync` with stdin input hung for 14 minutes on macOS. Prefer files or async spawns with timeouts in fixtures.
- A test that edits a real source file and restores it in `finally` can leave the edit behind if the test times out. Edit a copy, or give the test a timeout longer than its internal waits.
- In a script that samples the process table during a child run, start the child with async `spawn`. A synchronous `spawnSync` stops the sampler.
- A checkbox's accessible name includes its label's badges and description. Match names by prefix, not exactly.

## 20 December 2026 — ING-002 remediation

- A test that runs a dev server from a copied workspace needs only the package's own `node_modules` linked. pnpm refuses a symlinked root `node_modules` ("task run state directory").
- A child-process timeout kills only the direct child. To prove a bound, stall a single-process command (such as `git credential-cache--daemon <socket>`), not a shell alias that leaves an orphan.
- Find "every route" from the framework's own route table (Fastify `printRoutes`), and pin the count, so a new route cannot silently escape a security scan.
- Scan for token windows with a non-repeating test token; a repeated pattern makes most windows identical and the scan weak.
- A whole-suite log is shared state. Assertions about "no X logged" must look only at the lines the test itself produced.
- Prove each new regression test fails with its fix removed (done here for T2-01 and the every-route scan), then restore the file byte for byte.

## 20 December 2026 — ING-002 T2-05/T2-06 and formal review

- A rule that applies to every route (refuse a credential outside its field) belongs in one framework hook (`preValidation`, after authentication), not in each handler; the every-route test then proves coverage.
- Build token-shaped test values at run time (`"ghp_" + "Ab9".repeat(12)`) so scanners do not flag the source and no literal looks like a real credential.
- Long integration runs on a laptop can be invalidated by system sleep: check `pmset -g log` when one test takes far longer than its own timeout, and wrap long runs in `caffeinate -i`.
- Vitest runs previously failed files first; a suite that depends on being first (shared data directory claimed by a worker) fails in the run after an unrelated failure.
- For a fresh-context review, give independent reviewers the code and the specs but not the testing report, then verify every finding at the cited lines before recording it.

## 20 December 2026 — ING-002 review remediation

- A cookie cannot be scoped to a port. To keep a local session from other ports, put a second half where only the origin can read it (`localStorage`) and require both halves on every server.
- When several same-name cookies arrive, browsers send longer paths first. Revfolio's `Path=/` cookie is therefore last, so keep the last candidates.
- Make test-only seams an allowlist (`NODE_ENV=test`), not a denylist. A development launcher that loads `.env` must not honour them.
- `autocomplete="new-password"` invites browsers to generate and save a password. For secrets the owner must not save, use `off` plus third-party ignore hints, and document them only as hints.
- A live region must already be in the page before its message is set, or screen readers may stay silent.
- An end-to-end test that clicks a form button and then navigates at once races the response. Wait for the redirect first.
- Stopping a long integration run can leave its lock behind. Before removing the lock, check that its PID has exited and that its run ID matches the project you cleaned up.
- A fresh-context review of the corrections found six incomplete fixes that the tests passed. Run it even after green suites.
- Capture screenshots for the visual approval, and look at them before asking: the final capture found two display defects (a "Page not found" breadcrumb on `/unlock`, and "expires Unknown") that every suite had passed.

## 20 December 2026 — DEV-001 dev orchestrator

- A launcher can `exec` another binary under the same pid: `~/Library/pnpm/bin/pnpm` is a shell script, so a command line read right after spawn changes later. Identify a spawned process by pid, exact start time and a stable argument suffix, not by its whole command.
- pnpm 12 runs each script in its own process group and a signal-immune reaper kills those groups when pnpm dies. Signal the pnpm leader's group and let pnpm stop the rest; verify such claims by killing the leader in a real run.
- Two signals sent back to back can reach Node as one; test "second Ctrl+C" paths with a delay between signals.
- A second checkout of the same repository shares the default Compose project name. Pin every compose call with `-p`, record the project in the checkout's generated env file, and refuse to generate credentials when the project already has containers.
- `osascript … to quit` can be declined by the app (error -128); check the result instead of assuming the app quit.
