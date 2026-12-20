# DEV-001 — One-command development orchestrator

Status: complete and published (20 December 2026). Kept separate from ING-002 and Phase 06. Decision record: [ADR 0008](../decisions/0008-dev-orchestrator.md). Usage: [SETUP.md](../../SETUP.md#one-command).

## 1. Scope

- `pnpm dev:up` (foreground, or `--detach`), `dev:down`, `dev:status`, `dev:logs`: `scripts/dev.mjs` (side effects) and `scripts/dev-lib.mjs` (logic, unit-tested with fakes). No new dependencies; the lockfile is unchanged.
- Steps: preflight, existing-session check, Docker, optional Ollama, PostgreSQL (`scripts/infra.mjs up`), Prisma client and `migrate deploy`, port check, worker/API/web with readiness checks, URLs and unlock hint.
- `scripts/compose-project.mjs`: one Compose project rule for `dev:*` and `infra:*` (`EI_COMPOSE_PROJECT`, recorded in `.local/infra.env`, foreign-container refusal).
- `pnpm dev` and every existing script are unchanged.

## 2. Real integration runs (isolated resources)

All on a separate Git worktree with `EI_COMPOSE_PROJECT=engineering-intelligence-devtest`, `POSTGRES_PORT=55432`, `WEB_PORT=3210`, `API_PORT=3211` and, from R4b on, `OLLAMA_BASE_URL=http://127.0.0.1:11999`. The owner's development database was never used; the owner's `engineering-intelligence-postgres-1` container and the stopped `simms-local` containers were never touched.

| Run | Scenario | Result |
| --- | --- | --- |
| R1 | `dev:up -d` from a cold worktree | Pass: isolated PostgreSQL, 6 migrations on the test database, Ollama app opened, worker/API/web ready in 14 s; web 200, `/health` and `/ready` 200, unauthenticated `/projects` 401; `infra.env` 0600, `.local/dev` 0700 |
| R1b | Repeat `dev:up -d`, `dev:status` | Pass: "already running (nothing to do)"; status picked up the recorded project |
| R2 | `dev:down --quit-ollama` | Apps stopped, ports freed, `compose stop` on the test project only, volume kept. The Ollama app declined the scripted quit: now reported as a warning, never killed |
| R3 | API port occupied by another listener | Pass: exit 1 with a clear message; rollback stopped only the test PostgreSQL; the blocker was untouched |
| R4 | Non-loopback `OLLAMA_BASE_URL` makes the API crash | Found a 60 s wait and leaked processes; fixed (fail-fast crash detection, identity fix below) |
| R4b–c | Foreground Ctrl+C | Found leaked apps: pnpm's shell wrapper `exec`s the real binary, so the recorded command changed. Fixed by matching pid, start time and command suffix |
| R5 | Foreground Ctrl+C after the fix | Pass: all apps, `ollama serve` and the test PostgreSQL stopped; ports 3210/3211/11999 free |
| R6 | Web app killed, then `dev:up -d` | Pass: only web restarted |
| R7 | SIGKILL of an app's pnpm leader | pnpm's reaper stopped the app's script group; the port was freed (basis for the M2 decision) |
| R8 | SIGHUP to a foreground session | Pass: clean teardown, nothing left |
| R9 | Second Ctrl+C during teardown | Pass: exit 130, apps killed, PostgreSQL and `ollama serve` kept on record; a later `dev:down` stopped both |
| R10 | Rerun with a different `WEB_PORT` while a partial session is recorded | Pass: kept 3210 and the web app listened on 3210 (nothing on 3220) |
| R11 | Test PostgreSQL stopped under running apps, then `dev:up -d` | Pass: infrastructure restored, `/ready` 200 |

Not run for real: the foreign-container and mismatched-project refusals (the command was blocked by the session's automated safety check because it would address the default project). Both are covered by unit tests with negative controls.

## 3. Automated checks

| Command | Result |
| --- | --- |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check` | exit 0 |
| `pnpm test` | 614 passed, 5 skipped (orchestrator file: 68 passed) |
| `pnpm test:ui` | 81 passed |
| `pnpm build` | exit 0 |
| `pnpm audit --prod` | No known vulnerabilities |
| `python3 scripts/check_setup.py` | Foundation structure OK |
| `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test:integration` | 85 passed (without `TEST_GIT_BINARY`, two files refuse to run: an environment prerequisite) |

Negative controls (fix reverted, then restored and compared with `cmp`): removing the recorded-project use, the foreign-container guard, the fork-before-exec wait, or the command-suffix identity each made its tests fail. Against the pre-review library, all 14 tests added for the review findings failed.

## 4. Independent review and remediation

A fresh-context reviewer read the code and requirements, not the test report.

| ID | Finding | Disposition |
| --- | --- | --- |
| M1 | Recorded ports were reused but the apps read their own `WEB_PORT`/`API_PORT` | Fixed: the session's ports are passed to the apps (R10) |
| M2 | Children in an app's group are not stopped once the group leader has exited | Not reproducible with pnpm 12: the leader's group contains only pnpm, and pnpm's reaper stops the script groups when pnpm dies (R7). No group signalling without a live verified leader, to avoid signalling a reused group id |
| M3 | A second Ctrl+C deleted all records | Fixed: records of PostgreSQL and `ollama serve` are kept (R9) |
| M4 | SIGHUP not handled | Fixed (R8); stderr errors are also ignored after the terminal closes |
| L1 | Stale-lock recovery race | Fixed: rename to a private name, delete only if unchanged, otherwise give it back |
| L2 | Reused lock pid blocks forever | Fixed: lock records the holder's start time; the message names the lock file |
| L3 | `ps lstart` can shift on Linux after a clock step | Deferred (DEV-R-02); fails safe (never signals the wrong process) |
| L4 | `dev:down` could run teardown alongside a slow supervisor | Fixed: waits 150 s, forces, and refuses to act alongside a supervisor that will not exit |
| L5 | Second Ctrl+C during startup could not force | Fixed: kills the apps this run started, keeps the other records, exits 130 |
| L6 | "Already running" ignored Docker and PostgreSQL | Fixed: restores the infrastructure (R11) |
| L7 | `dev:status` could throw on a bad `EI_COMPOSE_PROJECT` | Fixed; status prefers the session's project |
| L8 | `ollama serve` stopped by pid only | Fixed: stopped by its process group |
| L9 | An unidentified spawned process got SIGTERM only | Fixed: SIGKILL after 5 s |
| L10 | ADR 0008 out of date | Fixed |
| L11 | `compose stop` addressed the whole project | Fixed: `compose stop postgres` |

## 5. Limitations

- macOS is the verified platform; Linux and Windows paths are best effort.
- The port check runs after PostgreSQL and migrations, so an occupied web or API port fails late, after a rollback (DEV-R-01).
- The Ollama app can decline a scripted quit; `--quit-ollama` then only warns.
- Running `pnpm dev:up` in the main checkout applies pending migrations to the owner's development database (ING-002's migration is pending there). Use `--skip-migrate` or run `pnpm db:migrate:deploy` deliberately first.
- Removing a second checkout's test database is manual (`docker compose -p <project> … down -v`); the scripts never remove volumes.

## 6. Publication

| Item | Value |
| --- | --- |
| Branch | `chore/dev-orchestrator` |
| Implementation commit | `57cce9d16bdab452db91adef5077a937383ee84d` |
| Pull request | [#11](https://github.com/Vruxak21/engineering-intelligence/pull/11), squash-merged with `--match-head-commit` |
| Merge commit | `89e4fb081022b519c4bd988ffc26b087c10bd653`; tree `f2304fa0b358ad9ccda6a6a276c496e729ce160f`, identical to the implementation commit |
| Protections | `main` unprotected; squash merge allowed; no hosted workflow active |
| Fresh remote clone (head `57cce9d`) | Frozen install 0; typecheck, lint, format 0; unit 614 passed, 5 skipped; UI 81 passed; build 0; audit no known vulnerabilities; setup check OK; integration 85 passed |
| Synchronization | Local `main` fast-forwarded; `main` = `origin/main` = `89e4fb0` |
