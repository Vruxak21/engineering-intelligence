# INFRA-001 formal testing

Task / stage / date / revision:
- Task: INFRA-001
- Stage: Formal integration, reliability and security testing
- Date: 9 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`
- HEAD while tested: implementation working tree on the task branch

## 1. Executive summary

Formal testing confirmed the core INFRA-001 implementation:
- PostgreSQL 17.12 and pgvector 1.0.0 are operational on ARM64.
- Prisma migrations apply in development and test databases.
- pg-boss initializes, submits, processes, retries and terminally fails synthetic jobs.
- Queue state persists across PostgreSQL restart and is processed after worker restart.
- Direct source and compiled workers exit 0 and stop within 23 ms under SIGINT/SIGTERM.
- Storage, Ollama, liveness, readiness and backup/restore paths operate.
- 30 BOOT unit tests and 8 infrastructure integration tests pass.

Formal testing also found three confirmed Medium defects:
1. Windows-style absolute storage paths are accepted.
2. Infrastructure port/database URL configuration is not validated by the Zod schema.
3. The shadow database initialization script interpolates an operator value directly into SQL.

**Overall verdict:** FAIL. Publication is blocked pending remediation approval and independent review.

**Acceptance matrix:** 32 PASS, 2 FAIL, 0 BLOCKED, 1 NOT RUN.

## 2. Approved formal testing scope

Formal testing used synthetic data, isolated Compose infrastructure and test-owned storage only. No application fixes or dependency changes were made during this stage.

## 3. Actual Git baseline

- Branch: `feat/infra-001-local-infrastructure`.
- Baseline commit: `006db321401b8fdf5b8bd422824a16471dd8a351`.
- Baseline remains in history and local branch.
- Remote and local task state were unchanged.
- Working tree contains implementation and verification-report changes.
- No staging, commit, push, PR or merge occurred.

## 4. Test environment

- macOS arm64.
- 16 GiB memory.
- Disk free: approximately 198 GiB.
- Active shell Node: v26.14.0.
- Project Node: v24.23.0.
- pnpm: 12.26.0.
- Docker CLI: 29.10.1.
- Docker Compose: 5.8.1.
- Docker Server: 29.10.1 on ARM64.
- Ollama: 0.40.21, API at `127.0.0.1:11434`.
- Models: `qwen2.5-coder:7b`, `nomic-embed-text:latest`.
- Development PostgreSQL listener: `127.0.0.1:5432`.
- Test PostgreSQL listener: `127.0.0.1:55432`.

## 5. Runtime and dependency security status

The authoritative Node 24 release directory still lists 24.23.0. No newer compatible Node 24 patch was published or identified.

The target runtime remains Node 24.23.0. No runtime pin change occurred.

pnpm audit: no known vulnerabilities.

Effect security override:
- Advisory: GHSA-7589-6fvf-x4pw / CVE-2026-121707.
- Effect affected versions: <=3.22.0.
- Patched version: 3.22.1.
- Resolved version: effect 3.22.1.
- Dependency path: Prisma config/client -> Prisma 7.10.1 -> @prisma/config -> effect.
- Prisma client generation passed with the override.
- The override is scoped in `pnpm-workspace.yaml`.

## 6. Image provenance and architecture

Configured image:
- `pgvector/pgvector:1.0.0-pg17-trixie`
- Digest: `sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`

Verified manifest:
- AMD64 and ARM64 variants are present.
- Local image architecture: arm64.
- Local server: PostgreSQL 17.12.
- pgvector extension: 1.0.0.

AMD64 and Linux runtime behavior were not executed. Docker Scout was available but could not produce a CVE summary with the configured authentication/session state.

## 7. Test isolation verification

The fixed test project `engineering-intelligence-test` had no existing instance or container before tests.

Preflight:
- Test port 55432 had no listener.
- Development PostgreSQL remained on 5432.
- Test environment used test-only database names and credentials.
- Test volume was explicitly named and removed with `down -v --remove-orphans`.
- Test project cleanup left only the development container running.

## 8. Docker Compose results

Both development and test Compose configurations passed `docker compose config`.

Development:
- Exactly one PostgreSQL service.
- Loopback host publication.
- Named persistent development volume.
- 2 GiB memory limit.
- 256 MiB shared buffers.
- UTC timezone.
- `pg_isready` healthcheck.
- No privileged container, Docker socket or application containers.

Test:
- Same image.
- Port 55432.
- Test-only database and credentials.
- Test-owned volume.
- Cleanup removed test container, network and volume.

## 9. PostgreSQL initialization results

Fresh test initialization passed:
- Test database created.
- `ei_app`, `ei_migrate` and `ei_queue` roles created.
- `app`, `infra` and `pgboss` schemas created.
- pgvector extension installed.
- Shadow database created.

The init script is idempotent for existing roles/schemas/extensions. It does not silently reset an existing database.

## 10. Database privilege test matrix

| Role | Operation | Expected | Actual |
|---|---|---|---|
| ei_app | Insert heartbeat | Allowed | Allowed |
| ei_app | Create schema | Denied | 42501 |
| ei_app | Create table in public | Denied | 42501 |
| ei_app | Create pgcrypto extension | Denied | 42501 |
| ei_app | Read pg-boss schema | Denied | 42501 |
| ei_queue | Read infra heartbeat | Denied | 42501 |
| ei_queue | Use pg-boss schema | Allowed | Allowed |
| ei_migrate | Read heartbeat table | Allowed | Allowed |
| ei_migrate | Create role | Denied | 42501 |

The queue role database `CREATE` privilege permits database schema creation, but public schema use and app/infra schemas remain isolated. The privilege should be retained only if pg-boss bootstrap requires it; formal review did not find an actual application-data escape.

## 11. Prisma generation and migration results

- Prisma 7.10.1 client generation passed.
- ESM generated client passed.
- Migration URL and runtime URL are separated.
- Shadow database URL is separated.
- Deployment migration passed in development and test databases.
- Repeated migration deployment is safe.
- `migrate dev` passed against an isolated test shadow database.
- Normal runtime and build code does not require a live database.

A one-time build invocation that ran concurrently with typecheck observed a missing generated model file. The direct concurrent generator probe and subsequent concurrent typecheck/build rerun both passed, so this remains unconfirmed rather than a confirmed stable defect.

## 12. Shadow database verification

The test shadow database was created and used successfully by `migrate dev`.

The configured shadow URL is not the development database URL. The development database and shadow database names differed.

## 13. pgvector results

Verified:
- PostgreSQL extension version: 1.0.0.
- Vector type availability.
- Parameterized three-dimensional insertion.
- Parameterized similarity ordering returned `[1,2,3]` with deterministic tie-breaking.
- Invalid two-dimensional insertion failed with: `expected 3 dimensions, not 2`.
- Temporary table cleanup was successful.
- Runtime role did not receive extension-install privileges.

## 14. Queue processing results

The isolated suite verified:
- pg-boss schema initialization.
- Queue creation.
- Validated job submission.
- Invalid payload rejection where Zod validation was exercised.
- Worker registration.
- Job consumption.
- Job completion.
- Completion state observation.

Controlled retry:
- Initial attempt threw once.
- Second attempt completed.
- Observed retry count: 1.
- Terminal queue:
- retryLimit 0.
- Reached `failed` rather than `completed`.

The implementation defines 3 total attempts when the queue options are applied.

## 15. Persistent processing results

Test-owned PostgreSQL was stopped and restarted.

Verified:
- Synthetic heartbeat row remained present.
- Queue schema survived.
- A submitted `infra.formal.persist` job remained `created`.
- After worker restart, the job was claimed and completed.
- No duplicate completion was observed.

Exactly-once execution was not claimed.

## 16. Worker lifecycle measurements

Direct source worker:
- SIGINT: ready/stopped, exit 0, 22 ms.
- SIGTERM: ready/stopped, exit 0, 21 ms.

Compiled worker:
- SIGINT: ready/stopped, exit 0, 23 ms.
- SIGTERM: ready/stopped, exit 0, 23 ms.

No remaining direct worker process or listener was observed.

The pnpm wrapper contract remains separate and was not modified.

## 17. Heartbeat and lease verification

Settings:
- Interval: 5 seconds.
- Lease: 15 seconds.

Verified:
- Fresh heartbeat table data.
- Deterministically expired heartbeat was reported inactive.
- Queue schema alone does not mark a worker active.
- Worker ready began after database/queue initialization.

Abrupt worker termination and stale-record accumulation were not tested under a long-running multi-instance harness.

## 18. Storage functionality

Verified:
- Root initialization.
- Create/read/write/list/delete.
- Temporary directories.
- 64 MiB test limit configuration.
- Traversal rejection.
- Symlink escape rejection.
- Atomic write behavior in smoke tests.

## 19. Storage security findings

INFRA-001-F-001: confirmed Windows-style absolute path acceptance.

`normalizeObjectPath` normalizes backslashes but does not reject Windows drive or UNC absolute forms. `C:\\outside.txt` resolved inside the storage root instead of being rejected.

Severity: Medium.
Publication blocking: Yes.

## 20. Ollama connectivity

Live:
- Ollama API available.
- Version: 0.40.21.
- Installed models matched both configured names.

Mock verification:
- Successful version/model responses passed.
- Missing embedding model was reported unavailable.
- Unapproved HTTPS base URL was rejected.

No model download or inference was performed.

## 21. Configuration verification

INFRA-001-F-002: confirmed missing port/database URL validation.

`POSTGRES_PORT` is stored as a string/number union and `DATABASE_URL` is an optional string. Formal tests showed 0/65536 and `not-a-database-url` are accepted.

Concurrency, timeout and heartbeat integer constraints passed existing Zod checks.

Severity: Medium.
Publication blocking: Yes.

## 22. Logging redaction

Invalid sentinel API_PORT produced no sentinel in stderr.

Occupied-port diagnostics did not include the port value.

Readiness responses contain capability names only. No connection string or private storage path was returned.

## 23. Liveness and readiness matrix

Live test:
- `/health`: 200 `{"status":"ok"}`.
- `/ready` with test PostgreSQL stopped: 503; database, pgvector and queue unavailable.
- `/ready` with PostgreSQL recovered: 200; worker separately unavailable.

Formal harness:
- All required ready: 200.
- Database unavailable: 503.
- pgvector unavailable: 503.
- Queue unavailable: 503.
- Storage unavailable: 503.
- Worker unavailable: 200.
- Ollama unavailable: 200.

## 24. Backup and restore

Verified:
- Backup command succeeded.
- Backup file existed and was mode 0600.
- Backup was 52,707 bytes.
- Archive contained public, infra and pgboss schemas, `_prisma_migrations`, heartbeat table and queue tables/data.
- Restore refused only if the fixed test destination existed.
- Restore used `--no-owner --no-privileges`.
- Synthetic heartbeat record survived restore.
- Restore cleanup dropped only the test database.

Restoring into the development database was not attempted.

## 25. Resource measurements

- PostgreSQL container memory: 26.32 MiB observed / 2 GiB limit.
- CPU: 0.04%.
- Shared buffers: 256 MiB.
- Max connections: 40.
- Active connections: 6.
- Source worker shutdown: 21-23 ms.
- Compiled worker shutdown: 21-23 ms.
- Queue round-trip and readiness times were within observed smoke bounds.

No load testing or model inference was performed.

## 26. Infrastructure commands

Passed:
- `infra:status`
- `infra:logs`
- `infra:up`
- `infra:down`
- `infra:smoke`
- `test:integration`
- `db:generate`
- `db:migrate:deploy`
- `infra:backup`
- `infra:restore:test`

Isolated `migrate dev` passed without schema changes.

An unsupported `migrate dev --skip-seed` harness option failed before migration; it was a harness command issue, not implementation behavior.

## 27. BOOT-001 regression results

- Unit tests: 30/30 passed.
- Typecheck: passed.
- Lint: passed.
- Formatting: passed.
- Production builds: passed.
- Setup checker: passed.
- API liveness: passed.
- Worker direct lifecycle: passed.
- Invalid/occupied API port fail-fast: passed.
- Sentinel-safe diagnostics: passed.

## 28. Unit and integration test counts

- BOOT unit suite: 30 passed.
- Infrastructure integration suite: 8 passed.
- Formal verification-only harness: 2 passed, 2 failed.
- Combined formal files: 40 tests evaluated, 38 passed, 2 failed.

The formal harness is outside the normal BOOT unit suite.

## 29. Clean-source reproducibility

Frozen install passed from a source-only snapshot using the local package cache.

Passed:
- Prisma client generation.
- Typecheck.
- Lint.
- Formatting.
- 30 unit tests.
- Production builds.
- Isolated integration suite 8/8.
- Setup checker.
- pnpm audit.

Formal-only harness remained 2 failed in the clean copy, consistent with the confirmed defects.

## 30. Security scan results

- pnpm audit: no known vulnerabilities.
- Gitleaks Git history: no findings.
- Source-only Gitleaks: no findings.
- Full directory Gitleaks found 20 matches in dependencies/local data; it was not used as source-only evidence.
- Docker Scout is available but could not produce the image CVE summary in the configured environment.

The init script shadow database query contains the SQL interpolation finding described below.

## 31. CI and Git policy

- Git branch remains `feat/infra-001-local-infrastructure`.
- No commit, push, PR or merge occurred.
- Hosted CI remains `.yml.disabled`.
- No hosted workflow was enabled.
- No repository visibility or protection change occurred.
- `.env`, `.local`, backup and model/data paths remain ignored.

## 32. Acceptance matrix

| ID | Criterion | Status | Evidence |
|---|---|---|---|
| INFRA-A01 | Compose services validate | PASS | One postgres service |
| INFRA-A02 | Development image is pinned | PASS | Tag and digest match |
| INFRA-A03 | ARM64 local image runs | PASS | Local arm64 container healthy |
| INFRA-A04 | AMD64/Linux actual runtime | NOT RUN | Manifest supports them; no live Linux/AMD64 execution |
| INFRA-A05 | Fresh database initialization | PASS | Test database initialized |
| INFRA-A06 | Migration reproducibility | PASS | Deploy and migrate-dev passed |
| INFRA-A07 | Shadow database isolation | PASS | Separate test shadow database |
| INFRA-A08 | Application role restrictions | PASS | Positive heartbeat and negative DDL/extension/queue checks |
| INFRA-A09 | Migration role restrictions | PASS | Infra read allowed; role creation denied |
| INFRA-A10 | Queue role restrictions | PASS | pgboss access allowed; infra read denied |
| INFRA-A11 | pgvector extension | PASS | 1.0.0 installed |
| INFRA-A12 | Vector ordering | PASS | `[1,2,3]` deterministic result |
| INFRA-A13 | Invalid vector dimension | PASS | Rejected two-dimensional vector |
| INFRA-A14 | Prisma ESM adapter | PASS | Client generated and smoke passed |
| INFRA-A15 | Queue initialization | PASS | pg-boss started in test DB |
| INFRA-A16 | Job submission | PASS | Test UUID submitted |
| INFRA-A17 | Job completion | PASS | State completed |
| INFRA-A18 | Retry behavior | PASS | Recovered after one retry |
| INFRA-A19 | Terminal failure | PASS | State failed at retry limit |
| INFRA-A20 | PostgreSQL persistence | PASS | Heartbeat survived restart |
| INFRA-A21 | Queue persistence | PASS | Job remained created across restart |
| INFRA-A22 | Worker shutdown | PASS | Direct source/compiled exit 0 in 21-23 ms |
| INFRA-A23 | Heartbeat lease | PASS | Stale heartbeat inactive |
| INFRA-A24 | Storage functionality | PASS | 30 integration assertions pass |
| INFRA-A25 | Storage security | FAIL | Windows absolute path accepted |
| INFRA-A26 | Ollama detection | PASS | Live version/model detection |
| INFRA-A27 | Environment validation | FAIL | Port/database URL validation missing |
| INFRA-A28 | Secret-safe logging | PASS | Sentinel absent |
| INFRA-A29 | `/health` contract | PASS | 200 exact JSON |
| INFRA-A30 | `/ready` contract | PASS | 200/503 required and optional behavior |
| INFRA-A31 | Backup | PASS | 0600 synthetic custom dump |
| INFRA-A32 | Restore | PASS | Synthetic record restored and cleaned |
| INFRA-A33 | Resource configuration | PASS | Memory/connection measurements |
| INFRA-A34 | Clean-source reproducibility | PASS | Frozen install and quality suites pass |
| INFRA-A35 | BOOT-001 regression | PASS | 30 unit tests and lifecycle checks pass |

Counts: 32 PASS, 2 FAIL, 0 BLOCKED, 1 NOT RUN.

## 33. Confirmed defects

### INFRA-001-F-001: Windows absolute storage paths are accepted
- Severity: Medium
- Affected: [packages/storage/src/index.ts](../../packages/storage/src/index.ts:27)
- Expected: reject POSIX, Windows drive and UNC absolute paths.
- Actual: `C:\\outside.txt` is normalized to a relative path and written beneath the storage root.
- Impact: cross-platform storage API rejects fewer unsafe inputs; an approved Windows path could be interpreted incorrectly.
- Recommendation: reject drive paths and UNC-style paths before separator normalization.
- Regression test: formal storage harness.
- Blocks publication: Yes.

### INFRA-001-F-002: Infrastructure port and database URLs are not validated
- Severity: Medium
- Affected: [packages/config/src/index.ts](../../packages/config/src/index.ts:11)
- Expected: decimal port range and database URL validation before startup.
- Actual: POSTGRES_PORT 0/65536 and `not-a-database-url` pass the current schema.
- Impact: invalid infrastructure configuration may fail late or create unclear startup errors.
- Recommendation: add an exact decimal port schema and PostgreSQL URL validation for required database variables.
- Regression test: formal configuration harness.
- Blocks publication: Yes.

### INFRA-001-F-003: Shadow database name is interpolated into SQL
- Severity: Medium
- Affected: [20-infra-init.sh](../../infrastructure/postgres/init/20-infra-init.sh:65)
- Expected: operator-supplied identifiers are parameterized or strictly allowlisted.
- Actual: `POSTGRES_SHADOW_DB` is inserted directly into a SQL string in the shadow database existence check.
- Impact: unusual identifier characters or malicious environment configuration could alter SQL.
- Recommendation: validate the shadow database name against an identifier allowlist or use a parameterized psql lookup.
- Regression test: test identifier rejection with synthetic sentinel values.
- Blocks publication: Yes.

## 34. Unverified assumptions

- Actual Linux/AMD64 runtime.
- Docker Scout CVE summary.
- Concurrent/hostile local filesystem races.
- Stale heartbeat accumulation over extended periods.
- Exactly-once queue execution.
- Cross-platform storage guarantees.

## 35. Remaining blockers

- F-001 remediation and storage regression test.
- F-002 remediation and configuration tests.
- F-003 remediation and shadow identifier tests.
- Independent code/security review after formal testing approval.
- Final formal test rerun after remediation.

## 36. Zero-cost compliance

No paid service or mandatory cloud dependency was used.

## 37. Recommended next approval stage

STOP. Application fixes require separate remediation approval. Independent review must follow approved fixes and rerun formal verification.
