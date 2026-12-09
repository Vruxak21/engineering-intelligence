# INFRA-001 final hardening

Task / stage / date / baseline:
- Task: INFRA-001
- Stage: Final security hardening and reliability verification
- Date: 9 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`

## 1. Executive summary

INFRA-001 final security hardening and reliability verification is complete against the isolated local PostgreSQL 17.12 / pgvector 1.0.0 stack. Replacing the Debian Trixie image with a reproducible multi-stage Alpine 3.25.0 build (`infrastructure/postgres/Dockerfile`) that compiles `pgvector` `v1.0.0` and `tianon/gosu` `v1.20` with `golang:1.27.5-alpine3.25` eliminated all Critical, High, Medium, and Low container package findings (down from 2 Critical / 92 High / 148 Medium / 161 Low / 32 Unknown to **0 Critical / 0 High / 0 Medium / 0 Low / 1 Unknown**).

All worker active-job, pending-retry, database-outage, injected cleanup-failure, API readiness deadline, integration lock/isolation, heartbeat lifecycle, temporary-storage ownership, role-boundary, and clean-source checks pass after the final code edit under Node `24.23.0`. An independent read-only review returned **PASS WITH FINDINGS** (0 Critical, 0 High, 3 Medium, 4 Low, 4 Informational), and all 3 Medium findings plus 3 Low items were resolved and re-verified.

## 2. Original remaining blockers

1. Trivy reported 2 Critical and 92 High findings in `pgvector/pgvector:1.0.0-pg17-trixie`. — **Resolved** via reproducible Alpine build (`0 Critical / 0 High`).
2. Active-job worker shutdown was inconclusive. — **Resolved** via deterministic IPC barrier process tests across source/compiled `SIGINT`/`SIGTERM`.
3. Pending-retry and database-disconnection shutdown were unverified. — **Resolved** via process-level retry-resume and `docker pause` outage tests (`4514–4515 ms` observed signal-to-exit).
4. Several remediation claims lacked runtime behavioral evidence. — **Resolved** via extracted shutdown/readiness modules with behavioral failure-injection tests and real-process `lifecycle-verification.py` hooks.
5. Authoritative final acceptance matrix was incomplete. — **Resolved** in Section 30 below.
6. Independent verification of the remediation diff was pending. — **Resolved** via separate read-only `research` subagent review and post-review fix re-verification.

## 3. Git baseline

- Branch: `feat/infra-001-local-infrastructure`
- HEAD / baseline commit: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Remote: `origin` (`https://github.com/Vruxak21/engineering-intelligence.git`)
- Working tree: contains tracked modifications and untracked INFRA-001 files; no commits, pushes, merges, resets, or rebases occurred.

## 4. Original image provenance

- Image: `pgvector/pgvector:1.0.0-pg17-trixie`
- Multi-arch manifest index digest: `sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`
- `linux/arm64` platform digest: `sha256:2594b17e7968e52a205d0a733836d10046cc217128a36a78e66ac38584cc1f32`
- `linux/amd64` platform digest: `sha256:daa6fb8da6420762abb3c120329cc5718851dc0eedff0e7cfbdbf88f0d3dd5a2`
- PostgreSQL / pgvector / OS: `17.12-1.pgdg13+1` / `1.0.0` / Debian Trixie (`13.8`, glibc `2.41`), created `2026-12-08T10:08:51.609375136Z`
- Release reconciliation: `pgvector` `v1.0.0` (`5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc`, released `2026-12-08`) supersedes the `0.8.x` line (`v0.8.7` released `2026-11-12`).

## 5. Full vulnerability findings summary

Scanned with Trivy `0.77.0` (`--scanners vuln --severity CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN`, DB updated `2026-12-08 19:09:48 UTC`, exit status `0`). Raw unfiltered JSON scans are saved under ignored `.local/security/`.

The remediation report's `2 Critical / 92 High / 0 Medium / 0 Low` counts reflected a severity-filtered scan (`CRITICAL,HIGH`); Medium and Low findings were excluded by filter, not absent. Unfiltered scanning of the original image found **2 Critical, 92 High, 148 Medium, 161 Low, and 32 Unknown** package-level records (435 records; 214 unique CVEs).

## 6. Critical and High vulnerability classification

All 46 unique Critical/High CVEs (2 Critical, 44 High) from the original image are classified individually in [INFRA-001-container-security.md](./INFRA-001-container-security.md):
- **26 Go `stdlib@v1.24.6` advisories (`usr/local/bin/gosu`, Fixable)**: 1 Critical (`CVE-2025-68121`) + 25 High from Go Vulnerability Database. Eliminated by rebuilding `gosu` `v1.20` with `golang:1.27.5-alpine3.25`.
- **2 Debian `zstd` High records (`CVE-2026-124851`, Fixable)**: `libzstd1`, `zstd` `1.5.7+dfsg-1` -> `1.5.7+dfsg-1+deb13u1`. Eliminated by package update / Alpine switch.
- **18 Debian Trixie OS CVEs (Unfixed in Trixie)**: 1 Critical (`libxml2` `CVE-2026-6653`) + 17 High across `libxml2` (6), `util-linux` family (4 across 9 binary packages = 36 records), `libsqlite3-0` (3), `gnupg` family (1 across 7 packages), `ncurses` family (1 across 4 packages), `systemd` family (1 across 4 packages), `perl` family (1 across 4 packages), and `libacl1` (1). Eliminated by switching base OS to Alpine `3.25.0`.

## 7. Fixable versus unfixed vulnerability counts

| Image | Critical (Fixable) | High (Fixable) | Medium | Low | Unknown |
|---|---:|---:|---:|---:|---:|
| Original `1.0.0-pg17-trixie` | 2 (1) | 92 (27) | 148 | 161 | 32 |
| Rebuilt Trixie (`apt-get upgrade` + Go 1.27.5 `gosu`) | 1 (0) | 65 (0) | 97 | 148 | 28 |
| Selected Alpine Hardened (`Dockerfile`) | **0 (0)** | **0 (0)** | **0** | **0** | **1** |

At unique-CVE granularity, the original image had 2 Critical (1 fixable) and 44 High (26 fixable); the selected Alpine Hardened image has **0 Critical, 0 High, 0 Medium, 0 Low, and 1 Unknown**.

## 8. Candidate image comparison

| Candidate | PostgreSQL | pgvector | Architecture | Critical | High | Fixable Critical | Fixable High |
|---|---|---|---|---:|---:|---:|---:|
| `pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d...` | 17.12 | 1.0.0 | arm64/amd64 | 2 | 92 | 1 | 27 |
| `pgvector/pgvector:1.0.0-pg17-bookworm@sha256:0a878d7e...` | 17.12 | 1.0.0 | arm64/amd64 | 4 | 123 | 1 | 32 |
| `engineering-intelligence/postgres-pgvector:17-1.0.0-arm64-hardened` | 17.12 | 1.0.0 | arm64 | 2 | 90 | 1 | 25 |
| `ei-infra001-probe:pg17-trixie-hardened` | 17.12 | 1.0.0 | arm64 | 1 | 65 | 0 | 0 |
| `ei-infra001-probe:pg17-alpine` | 17.12 | 1.0.0 | arm64 | 1 | 25 | 1 | 25 |
| `engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened` | 17.12 | 1.0.0 | arm64 (multi-arch base) | **0** | **0** | **0** | **0** |

## 9. Selected image

Selected: `engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened` built via [`infrastructure/postgres/Dockerfile`](../../infrastructure/postgres/Dockerfile) and referenced identically in [`compose.yaml`](../../compose.yaml) and [`compose.test.yaml`](../../compose.test.yaml).

## 10. Replacement image digest and provenance

- Built image ID (`arm64`): `sha256:427a896015f96294c1dfeb9fed3cedca8d93619e51f115b77526936986d2ad45` (created `2026-12-09T12:04:28.960897714Z`).
- Pinned base digests:
  - `postgres:17-alpine@sha256:cc4e2396139bef278ab10859a6c70354cdf388d845381a01ca0aadce12f104c0`
  - `golang:1.27.5-alpine3.25@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d`
- Pinned upstream git commits:
  - `pgvector/pgvector` `v1.0.0` (`5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc`)
  - `tianon/gosu` `v1.20` (`29b939aa5bd4dc588af765b8248f6e39150d2565`)

## 11. Remaining vulnerability risks

- **0 Critical, 0 High, 0 Medium, 0 Low** in the selected Alpine image.
- **1 Unknown** (`CVE-2026-39824` / `GO-2026-5024` in `golang.org/x/sys@v0.1.0` inside `gosu`): integer overflow in `NewNTUnicodeString` in `golang.org/x/sys/windows`, a Windows-only API unused in Linux containers.
- Ongoing maintenance: `Dockerfile` runs `apk upgrade --no-cache`; rebuild and rescan whenever base image or `pgvector`/`gosu` updates are published.

## 12. Required owner exceptions

**None** for container Critical/High policy compliance (0 Critical, 0 High). Owner approval is required only for executing the development-volume migration procedure (Section 14) if keeping existing data on the live dev container.

## 13. PostgreSQL and pgvector compatibility

Verified on isolated test-owned volumes:
- PostgreSQL `17.12` (`aarch64-unknown-linux-musl`, compiled by GCC `15.2.0`), `pgvector 1.0.0` (`[3,0,0] <=> [1,0,0]` cosine ordering `[1, 2, 3]`), Prisma `7.10.1` migrations, `pg-boss` `12.41.0` queues, and `20-infra-init.sh` all passed all 20 integration tests.

## 14. Development-data protection strategy

- The owner's existing development container (`engineering-intelligence-postgres-1`) and volume (`ei_postgres_data`) were **never stopped, modified, deleted, or mounted into Alpine**.
- Mounting a synthetic Trixie-initialized (`glibc 2.41`) volume directly into Alpine (`musl`) produced `WARNING: database "engineering_intelligence" has no actual collation version, but a version was recorded`. Fresh Alpine initialization and synthetic Trixie-dump -> Alpine-restore produced zero collation warnings (`datcollversion` null).
- Safe owner-approved migration procedure: `pnpm infra:backup` -> `pnpm infra:down` -> preserve `ei_postgres_data` intact for rollback -> start Alpine on a fresh volume -> `pnpm db:migrate:deploy` + restore data (`pg_restore --data-only --disable-triggers`, or restore into clean DB + rerun `20-infra-init.sh`). Rollback: restore `pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d...` in `compose.yaml` and run `pnpm infra:up` against untouched `ei_postgres_data`.

## 15. Worker active-job shutdown evidence

Verified across 4 process combinations (`compiled=false/true` × `SIGINT/SIGTERM`) in `tests/infrastructure.test.ts`:
- Worker enters active `infra.smoke` job (`handler_entered` IPC), receives signal, emits `draining`, finishes active job (`state === "completed"`), invalidates heartbeat (`count === 0`), emits `{"service":"worker","event":"stopped","status":"ok"}`, and exits `[0, null]` in `1226–1268 ms` (`< 5000 ms`).

## 16. Pending-retry shutdown evidence

Verified in `tests/infrastructure.test.ts`:
- Invalid smoke job fails initial attempt, persists `retry` state, worker exits `[0, null]` with `"stopped","status":"ok"` on `SIGTERM`, restarted worker completes remaining retries to terminal `failed` with `retryCount === 2` (3 total attempts).

## 17. Database-disconnection shutdown evidence

Verified in `tests/infrastructure.test.ts` via `docker pause` / `docker unpause` on the isolated test-owned container:
- Total `SIGTERM`-to-exit duration measured `4515 ms` (`< 5000 ms` bound), exit `[1, null]`, stderr emits `{"service":"worker","event":"cleanup_failed","component":"deadline"}`, `"status":"ok"` is absent, and after `docker unpause` `database.checkDatabase()` is `true` and new smoke jobs enqueue cleanly.

## 18. Cleanup failure verification

Verified in `tests/lifecycle-hardening.test.ts` (10 tests) and real-process `verification/lifecycle-verification.py` (5 scenarios):
- Injected `queue.close()`, `invalidateHeartbeat()`, `database.close()`, and Fastify `closeServer()` failures execute remaining independent cleanup steps in required order, set exit code `1`, emit `"status":"failed"`, never emit `"status":"ok"`, ignore repeated `SIGINT`/`SIGTERM` calls, and force `onExit(1)` when `cleanupDeadlineMs` expires without awaiting stderr drain.

## 19. Readiness deadline measurements

Verified in `tests/readiness.test.ts` (4 tests) and live-process `verification/lifecycle-verification.py`:
- Hanging required dependency returns HTTP `503` (`degraded`) in **`3006 ms`** (`createApiReadiness`) and **`3003–3006 ms`** (`verification/lifecycle-verification.py`).
- Hanging optional Ollama returns HTTP `200` (`ready`) in **`3006 ms`** (`createApiReadiness`) and **`3004–3009 ms`** (`verification/lifecycle-verification.py`).
- Concurrent (`3` simultaneous `/ready`) and sequential repeated timed-out requests invoke underlying `checkDatabase` / `ollama.status` **once** (single-flight deduplication).
- `GET /health` responds `200 {"status":"ok"}` in **`1–6 ms`** while `/ready` probes are blocked.
- Missing Ollama models keep `/ready` at `200`; DB recovery transitions `/ready` from `503` back to `200`; DB (`max=5`) and queue readiness (`max=2`) pools use `2500 ms` SQL `statement_timeout`.

## 20. Integration concurrency evidence

Verified via concurrent `pnpm test:integration` invocations and stale-lock test:
- Second concurrent run immediately exited `1` (`An INFRA-001 integration invocation already owns the lock`); owning run completed all 20 tests and removed only its own container, network, volume, env file, and `.local/test-data-<id>` directory.
- Simulated stale PID lock exited `1` (`The INFRA-001 integration lock may be stale; verify its owner before removing it`) without deleting the lock automatically.

## 21. Heartbeat verification

Verified in `tests/infrastructure.test.ts`:
- Multi-worker test spawns two independent workers (`2` distinct `instance_id` rows), gracefully stops `workerA` (`SIGTERM`, preserving `workerB`'s row and `checkWorkerHeartbeat(15000) === true`), abruptly `SIGKILL`s `workerB` (row remains until lease expiry; `checkWorkerHeartbeat(15000) === true` immediately, `checkWorkerHeartbeat(100) === false` after 150 ms), and verifies `cleanupStaleHeartbeats(24 * 60 * 60 * 1000)` deletes a 25-hour-old row while preserving an active row. Heartbeat reflects recent worker liveness, not guaranteed future execution.

## 22. Temporary-storage cleanup verification

Verified in `tests/storage.test.ts` (3 tests) and `tests/infrastructure.test.ts`:
- `temporaryDirectory()` creates `0700` directories under `<root>/tmp`.
- Cleanup succeeds in `finally` after thrown errors, rejects cross-instance cleanup (`/not owned/i`), rejects deleting `storage.root`, `tmp` root, or unrelated directories, and rejects `"."` for `create`/`read`/`write`/`delete` without writing temp files outside `realRoot`.

## 23. Exact retry-policy evidence

`tests/lifecycle-hardening.test.ts` and `tests/infrastructure.test.ts` import and assert `INFRA_SMOKE_RETRY_POLICY` (`retryLimit: 2`, `retryDelay: 1`, `retryBackoff: false`): recoverable failure completes at `retryCount === 1`; terminal failure reaches `failed` at `retryCount === 2` with `terminalAttempts === 3` (no fourth attempt).

## 24. Database role and migration evidence

- Original `20261208180000_infra_heartbeat` remains unchanged.
- Forward migration `20261208190000_heartbeat_app_privileges` guards `ei_migrate`/`ei_app` role checks before `ALTER DEFAULT PRIVILEGES` and `GRANT` so fresh custom-role deployments succeed without failing on missing default role names.
- `tests/infrastructure.test.ts` verifies `ei_custom` init reconciliation + heartbeat `INSERT`, `ei_migrate` future-table default privileges granting DML to `ei_app`, `ei_app` DDL denial (`42501`), `ei_queue` isolation from `infra.worker_heartbeats` (`42501`), and `has_database_privilege('ei_queue', current_database(), 'CREATE') === false`.

## 25. Runtime security status

- Configured runtime: `.node-version` `24.23.0`, `package.json` `>=24 <25`, `pnpm@12.26.0`, `effect@3.22.1` override, `minimumReleaseAgeStrict: true`, `strictPeerDependencies: true`.
- Official Node.js `latest-v24.x/SHASUMS256.txt` and the 9 December 2026 security advisory (`https://nodejs.org/en/blog/vulnerability/december-2026-security-releases`) now publish **`v24.24.0`** fixing 4 High CVEs (`CVE-2026-143941` HTTP/2 `respondWithFD` UAF, `CVE-2026-143942` TLS renegotiation `authorized` retention, `CVE-2026-143943` bracketed IPv6 SAN bypass, `CVE-2026-143948` OpenSSL PEM pass-phrase DoS) plus Medium CVEs (`CVE-2026-143884`, `CVE-2026-143936`, `CVE-2026-144275`, `CVE-2026-143937`).
- Runtime pin `.node-version` was **not** silently modified (`24.23.0` retained per Section 23); **recommended focused update**: bump `.node-version` to `24.24.0` before or alongside publication.
- `pnpm audit` exited `0` (`No known vulnerabilities found`).

## 26. Unit, integration and formal test totals

All counts below were observed **after the final code edit** under Node `24.23.0`:
- Unit & behavioral lifecycle/readiness/storage tests (`pnpm test`): **48 passed** across 7 files (`tests/storage.test.ts` 3, `tests/health.test.ts` 2, `tests/env.test.ts` 16, `tests/lifecycle-hardening.test.ts` 10, `tests/lifecycle.test.ts` 5, `tests/api-lifecycle.test.ts` 8, `tests/readiness.test.ts` 4).
- Infrastructure integration tests (`pnpm test:integration`): **20 passed** (`tests/infrastructure.test.ts`, isolated Alpine container).
- Formal verification tests (`vitest --config vitest.formal.config.ts verification/formal-infra.test.ts`): **9 passed**.
- Real-process failure-injection & deadline harness (`python3 verification/lifecycle-verification.py`): **5 passed** (`worker queue`, `worker heartbeat`, `worker database`, `api database optional`, `api database required`).

## 27. Quality/build results

Executed after the final code edit under Node `24.23.0`:
- `pnpm install --frozen-lockfile` — exit `0`
- `pnpm db:generate` — exit `0`
- `pnpm typecheck` — exit `0`
- `pnpm lint` (`eslint --max-warnings 0`) — exit `0`
- `pnpm format:check` (`prettier --check`) — exit `0`
- `pnpm build` — exit `0` (API, worker, and Next.js web)
- `python3 scripts/check_setup.py` — exit `0` (`15 skills found; missing=[]; invalid=[]`)
- `pnpm audit` — exit `0` (`No known vulnerabilities found`)
- `gitleaks git --no-banner .` — exit `0` (`14 commits scanned`, `no leaks found`)
- `pnpm infra:smoke`, `pnpm infra:backup`, `pnpm infra:restore:test` — exit `0` (verified against dev container and isolated restore DB)

## 28. Clean-source reproducibility

Executed after the final code edit in `/tmp/ei-clean-source-verify` (created from `git ls-files --cached --others --exclude-standard`, excluding `.local/`, `.env`, `node_modules/`, `dist/`, `.next/`, `generated/`, `.git/`):
- `gitleaks dir --no-banner .` — exit `0` (`423.89 KB`, `no leaks found`)
- `pnpm install --frozen-lockfile` (reusing 364 packages from the local pnpm content-addressable store), `pnpm db:generate`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` (48/48), `pnpm build`, `formal-infra.test.ts` (9/9), `python3 scripts/check_setup.py`, and `pnpm test:integration` (20/20 on isolated `engineering-intelligence-test-c06813401ddd`) — **all exited 0** in `54s`. Temporary directory removed afterward. (This verifies clean-source reproducibility locally, not a fresh remote clone.)

## 29. Independent remediation diff review

A **genuinely independent read-only `research` subagent** (separate conversation context, read-only sandbox) reviewed the complete diff, Dockerfile, Compose config, init SQL, migrations, storage, config, worker/API shutdown, readiness, and tests:
- **Verdict**: **PASS WITH FINDINGS** (0 Critical, 0 High, 3 Medium, 4 Low, 4 Informational); 0 secrets, 0 unapproved external services, 0 Phase 03 code.
- **Confirmed findings resolved after review**:
  - Medium #1: Guarded `ei_migrate`/`ei_app` role existence in `20261208190000_heartbeat_app_privileges/migration.sql`.
  - Medium #2 (+ Informational #11): Rejected `"."` in `LocalStorage` file operations (`create`, `read`, `write`, `delete`) and added temp-file cleanup on write error (`packages/storage/src/index.ts`, `tests/storage.test.ts`).
  - Medium #3: Updated all reports, task state, and memory docs and re-ran the full post-fix verification suite + clean-source check.
  - Low #4, #5, #6: Added bounded `onExit(1)` on `createApiShutdown` deadline timeout, moved `apiPort()` validation before pool/storage setup in `apps/api/src/main.ts` with startup pool cleanup on listen error, and rejected empty DB path URLs (`///`) in `packages/config/src/index.ts`.
- Remaining unimplemented minor items (Low #7 / Info #8–10): shell variable vs `psql` variable in `20-infra-init.sh` (validated by strict identifier allowlist), `apk upgrade --no-cache` build-time freshness (mitigated by mandatory rescan on rebuild), separate `PrismaPg` pool without `statement_timeout`, and `NODE_ENV=test`-gated IPC test barrier hook.

## 30. Final acceptance matrix

| Requirement | Status | Blocking? | Evidence |
|---|---|---|---|
| Original INFRA-001 acceptance (DB, pgvector, Prisma, queue, storage, Ollama, API, worker) | PASS | No | 48 unit, 20 integration, 9 formal, `infra:smoke`, `infra:backup`/`restore-test` |
| F-001 storage path validation | PASS | No | `normalizeObjectPath` + `O_NOFOLLOW` + `"."` file-op guard (`tests/storage.test.ts`, `formal-infra.test.ts`) |
| F-002 exact port & DB URL validation | PASS | No | `packages/config/src/index.ts` (`///` rejected, `formal-infra.test.ts`) |
| F-003 shadow SQL identifier safety | PASS | No | `validate_identifier` allowlist in `20-infra-init.sh` (`formal-infra.test.ts`) |
| F-004 custom-role migration & default grants | PASS | No | `20261208190000_heartbeat_app_privileges` role guards + `ei_custom` & `ei_migrate` integration tests |
| F-005 worker cleanup & bounded exit | PASS | No | `apps/worker/src/shutdown.ts`, `tests/lifecycle-hardening.test.ts`, `lifecycle-verification.py` |
| F-006 API cleanup independence & order | PASS | No | `apps/api/src/shutdown.ts`, `tests/lifecycle-hardening.test.ts`, `tests/api-lifecycle.test.ts` |
| F-007 readiness 3000 ms deadline & single-flight | PASS | No | `tests/readiness.test.ts` (`3006 ms`), `lifecycle-verification.py` (`3003–3009 ms`) |
| F-008 relative & absolute storage roots | PASS | No | `apps/api/src/main.ts`, `formal-infra.test.ts` |
| F-009 integration isolation & ownership | PASS | No | `scripts/infra-integration.mjs`, `tests/infrastructure.test.ts` |
| Container security policy | PASS | No | `infrastructure/postgres/Dockerfile` Trivy scan: **0 Critical / 0 High / 0 Medium / 0 Low / 1 Unknown** |
| Exact queue retry policy (`INFRA_SMOKE_RETRY_POLICY`) | PASS | No | Exported `retryLimit: 2` asserted; 3 attempts terminal failure + recovery (`tests/infrastructure.test.ts`) |
| Active-job worker shutdown (`SIGINT`/`SIGTERM`, source/compiled) | PASS | No | 4 process tests (`1226–1268 ms`, heartbeat invalidated, `"stopped":"ok"`) |
| Pending-retry worker shutdown & resume | PASS | No | Process test exits 0 on `SIGTERM` in `retry`, resumes to `failed` (`retryCount: 2`) |
| Database-disconnection worker shutdown | PASS | No | `docker pause` test exits `[1, null]` in `4515 ms`, `"cleanup_failed":"deadline"`, DB recovers |
| Injected cleanup failures & repeated signals | PASS | No | `tests/lifecycle-hardening.test.ts` (10 tests) + `lifecycle-verification.py` (5 scenarios) |
| Concurrent integration & stale lock | PASS | No | Concurrent run exited `1` without disrupting owner; stale lock exited `1` |
| Temporary-resource ownership & cleanup | PASS | No | `0700` mode, `finally` cleanup, cross-instance & root/`tmp`/`"."` rejection (`tests/storage.test.ts`) |
| Multi-worker heartbeat, abrupt kill & 24h cleanup | PASS | No | `tests/infrastructure.test.ts` (2 workers, graceful isolation, `SIGKILL` lease, 25h cleanup) |
| Existing migration history preserved | PASS | No | `20261208180000_infra_heartbeat` unchanged |
| BOOT-001 regressions | PASS | No | `tests/env.test.ts` (16), `tests/health.test.ts` (2), `tests/lifecycle.test.ts` (5), `tests/api-lifecycle.test.ts` (8) |
| Clean-source reproducibility | PASS | No | `/tmp/ei-clean-source-verify` (`gitleaks`, frozen install, build, 48 unit, 9 formal, 20 integration) |
| Independent remediation diff review | PASS | No | Read-only `research` subagent review completed; Medium #1–3 fixed & re-verified |
| Node 24 security patch pin (`24.24.0` available) | NOT APPLIED (Rec.) | Decision | `24.23.0` passes; `24.24.0` fixes 4 High CVEs (owner decision to bump `.node-version`) |
| Linux/AMD64 runtime | NOT RUN | Non-blocking (documented) | macOS ARM64 local hardware only; multi-arch base images pinned |
| Fresh remote clone | NOT RUN | Publication checkpoint | Deferred until final authorized Git publication |
| Hosted CI | NOT RUN | Non-blocking (documented) | `.github/workflows/quality.yml.disabled` remains inactive |

Explicit scope boundaries:
- Hosted CI remains inactive.
- Linux/AMD64 runtime remains unverified live (manifest-verified base images only).
- Fresh remote clone remains pending the authorized publication checkpoint.
- Full disaster recovery (roles/privileges/cluster restore) remains outside INFRA-001 scope.
- Exactly-once queue semantics are not claimed (at-least-once retry/requeue semantics apply).
- Hostile concurrent same-user filesystem mutation remains outside the approved initial threat model.

## 31. Remaining blockers

**None** for code, reliability, or fresh-stack container security. Pending owner checkpoints before publication/cutover:
1. Owner approval to bump `.node-version` from `24.23.0` to `24.24.0` (recommended for 9 December 2026 security fixes).
2. Owner execution/approval of the Trixie-to-Alpine backup/restore migration procedure for the pre-existing `ei_postgres_data` development volume (or confirmation to retain untouched rollback snapshot).
3. Final owner authorization for Git commit, push, PR, and publication under `docs/technical/GIT_WORKFLOW.md`.

## 32. Required owner decisions

1. Approve bumping `.node-version` from `24.23.0` to `24.24.0` (or accept `24.23.0` for INFRA-001).
2. Approve migrating the local dev PostgreSQL volume `ei_postgres_data` from Debian Trixie to Alpine via the documented backup/restore procedure.
3. Authorize the INFRA-001 Git publication checkpoint (`feat/infra-001-local-infrastructure` -> `main`).

## 33. Zero-cost compliance

Zero paid registries, scanners, hosted databases, or inference APIs were used. All containers, scanners (`trivy`, `gitleaks`), and dependencies are open-source and local-first.

## 34. Recommended publication readiness

**READY FOR OWNER PUBLICATION DECISION (subject to dev-volume migration notice and optional Node `24.24.0` patch bump).** All technical, reliability, container-security, clean-source, and independent-review blockers are resolved.
