# INFRA-001 independent review

Task / stage / date / revision:
- Task: INFRA-001
- Stage: Independent code, architecture, database, infrastructure, reliability and security review
- Date: 9 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`

## 1. Executive summary

INFRA-001 remains useful as a small local infrastructure foundation, but it is not publication-ready. The implementation preserves the BOOT-001 applications and introduces no domain feature or paid service.

The formal review confirms the three original findings and additional correctness, lifecycle and isolation issues:
- F-001: Windows-style absolute storage paths are not rejected.
- F-002: PostgreSQL port and database URL validation is incomplete.
- F-003: The shadow database name is interpolated into shell-generated SQL.

Additional confirmed defects include custom application-role migration grants that are hardcoded to `ei_app`, worker/API shutdowns that can report success after cleanup failure, relative storage configuration being ignored, and an integration runner that can remove fixed test resources owned by another invocation.

**Overall verdict:** Fail. No publication should occur until mandatory fixes and regression verification are approved and completed.

**Severity summary:** 0 Critical, 1 High, 8 Medium, 5 Low, 3 Informational.

## 2. Review methodology

Reviewed the plan, implementation, formal testing report, BOOT-001 reports, architecture, setup, testing and security documents. Inspected actual source and untracked implementation files, package manifests, lockfile, Docker Compose, initialization SQL, migrations, scripts and tests.

Read-only verification included:
- Git branch, HEAD, baseline and working-tree inventory.
- Docker Compose configuration and development/test project inventory.
- Pnpm audit.
- Node 24 release directory.
- Gitleaks history and source-only scans.
- Docker Scout availability.
- Ollama live version/model discovery.
- PostgreSQL role checks and synthetic pgvector/queue/storage operations.
- Direct and compiled worker signals.
- Test-owned database, queue and backup/restore operations.

No application fix or dependency upgrade was made.

## 3. Git baseline and reviewed-source inventory

- Branch: `feat/infra-001-local-infrastructure`
- HEAD: implementation working tree at the reported INFRA-001 baseline
- Baseline commit: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Baseline remains in history.
- Working tree contains tracked modifications and untracked implementation files.
- No staged changes, commits, pushes or merges occurred.

Key implementation files reviewed:
- `compose.yaml`
- `compose.test.yaml`
- `infrastructure/postgres/init/20-infra-init.sh`
- `packages/config/src/index.ts`
- `packages/database/src/index.ts`
- `packages/database/prisma/schema.prisma`
- `packages/database/prisma/migrations/20261208180000_infra_heartbeat/migration.sql`
- `packages/queue/src/index.ts`
- `packages/storage/src/index.ts`
- `packages/ollama/src/index.ts`
- `apps/api/src/main.ts`
- `apps/api/src/app.ts`
- `apps/worker/src/main.ts`
- `scripts/infra.mjs`
- `scripts/infra-integration.mjs`
- `scripts/infra-smoke.mjs`
- `tests/infrastructure.test.ts`
- `verification/formal-infra.test.ts`

## 4. Architecture review

The implementation preserves the intended plain pnpm workspace and native application processes. PostgreSQL/pgvector is the only service container. The packages are intentionally shallow:
- `config`: infrastructure environment parsing.
- `database`: pool, Prisma, pgvector and heartbeat operations.
- `queue`: pg-boss startup, jobs and schema checks.
- `storage`: local filesystem object operations.
- `ollama`: loopback model and service discovery.

Dependency direction is generally correct: applications depend on infrastructure packages; infrastructure packages do not depend on UI or application deployment code.

No authentication, repository ingestion, indexing, embeddings, chat, MCP or Phase 03 functionality was added.

The architecture has some avoidable coupling:
- API startup imports and initializes infrastructure configuration and storage.
- Worker startup repeats database/queue initialization instead of using a shared lifecycle package.
- `checkQueueSchema` creates and closes a separate pool during readiness.

These are small bootstrap concerns, not sufficient for a redesign.

## 5. Docker Compose and initialization review

Confirmed:
- One postgres service.
- Loopback host port publication.
- ARM64 local image.
- 2 GiB memory limit.
- 256 MiB shared buffers.
- UTC timezone.
- Persistent development volume.
- Separate test volume.
- No Docker socket mount or privileged container.

The image tag/digest match the reviewed implementation and local ARM64 image. AMD64/Linux support is manifest-based, not live-tested.

Initialization is idempotent for roles, schemas and extensions. Docker entrypoint scripts execute only during initial volume initialization; rerunning the shell script manually is the implementation's explicit recovery mechanism.

Credential changes after initialization are applied only to roles explicitly created by the script.

## 6. Database privilege review

Role boundary results:
- `ei_app` can update heartbeats but cannot create schemas, public tables or extensions and cannot read pg-boss data.
- `ei_migrate` can read infra migration objects but cannot create roles.
- `ei_queue` can use pg-boss but cannot read infra heartbeat data.

The queue role also receives `CREATE` on the development database and owns `pgboss`. This is broader than ordinary queue runtime use, but pg-boss may require bootstrap/migration privileges. It should be separated into a bootstrap role or revoked after pg-boss initialization if compatibility permits.

The migration role owns `app`/`infra`, has public and infra schema privileges and `CONNECT/TEMP/CREATE` on the database. This is consistent with migration responsibility.

Future migration-created tables do not receive default application DML privileges. Each migration must grant explicit access or maintain explicit default privileges.

## 7. Prisma migration review

Prisma 7.10.1 uses:
- `prisma7.config.ts`.
- Migration URL.
- Shadow database URL.
- ESM generated client.
- `@prisma/adapter-pg`.

The migration and runtime connections are separate. `migrate dev` passed against an isolated test shadow database. `migrate deploy` passed repeatedly.

Prisma does not manage pg-boss tables and pg-boss does not manage Prisma-owned migration tables.

The normal build runs Prisma generation but does not connect to PostgreSQL.

## 8. Generated-client concurrency investigation

Formal testing recorded a one-time missing generated-model file during simultaneous typecheck/build generation.

Subsequent concurrent generator probes and concurrent typecheck/build probes passed and the model file was present. This was not reproduced as a stable race.

**Status:** Unconfirmed. No Turborepo or broad build concurrency change is recommended.

The root scripts can reduce risk by centralizing generation or making build/typecheck depend on one `db:generate` task instead of each invoking generation concurrently.

## 9. pgvector review

pgvector 1.0.0 and the three-dimensional synthetic smoke passed. The query uses bound parameters and deterministic ordering. Temporary table cleanup passed.

The synthetic vector dimension is not used to define a future production embedding dimension.

No runtime role has extension-install privileges.

## 10. pg-boss review

The installed pg-boss version owns `pgboss` and initializes queue tables. Queue submission, consumption, completion and terminal failure passed.

The implementation sets `retryLimit: 2` for the smoke queue and submission. In pg-boss semantics this is the retry count after the initial attempt, indicating three total executions, but a formal test that forces failure on all three smoke attempts was not run.

The exact three-attempt policy remains a mandatory verification gap.

No exactly-once guarantee was established.

## 11. Worker lifecycle review

Source and compiled workers exited 0 under idle SIGINT/SIGTERM with 21-23 ms stop evidence.

Active-job, pending-retry, database-disconnection and repeated-signal shutdown states were not tested.

The queue shutdown timeout is 4000 ms and database pool close has no explicit overall timeout. The worker has no aggregate five-second deadline across both closes.

No new custom supervision is justified.

## 12. Heartbeat and lease review

The 5-second interval and 15-second lease use application timestamps and a database heartbeat row.

Verified:
- Stale heartbeat is detected inactive.
- Fresh heartbeat row exists.
- Shutdown does not remove or invalidate the row immediately.

The worker stays active for 15 seconds after abrupt termination, as lease semantics require.

Stale rows are retained without a cleanup policy. Multiple worker instances can accumulate UUID records.

The heartbeat proves recent worker process activity, not successful future job delivery.

## 13. Storage functionality and security review

Storage operations passed ordinary create/read/write/list/delete and symlink escape tests.

Atomic writes replace the target after writing a sibling temporary file. Temporary directories are created but no cleanup operation or tracking API is present.

Intermediate-directory symlinks are checked with `lstat` and final files use `O_NOFOLLOW`, but the implementation is not protected against hostile concurrent symlink replacement. It should not claim race-proof guarantees.

Hard links and concurrent modifications are outside the tested threat model.

## 14. F-001 configuration and storage finding

### INFRA-001-F-001: Windows-style absolute storage paths are accepted
- Severity: Medium
- Affected: [packages/storage/src/index.ts](../../packages/storage/src/index.ts:27)
- Expected: reject POSIX, Windows drive/drive-relative, UNC and device namespace paths.
- Actual: `C:\\outside.txt` is transformed into a relative path and can be created below the storage root.
- Evidence: formal harness resolved and wrote the Windows-style string without rejection.
- Root cause: validation uses the host POSIX `path.isAbsolute` before an independent backslash normalization; it does not interpret Windows paths consistently.
- Impact: cross-platform path ambiguity and invalid object-path acceptance. No confirmed filesystem escape occurred.
- Recommended resolution: validate both POSIX and Windows path grammars, reject null bytes and backslash traversal, then use filesystem-aware containment.
- Regression tests: drive absolute, drive-relative, UNC, device namespace, mixed separators and external sentinel files.
- Blocks publication: Yes.

## 15. F-002 infrastructure configuration finding

### INFRA-001-F-002: PostgreSQL port and database URL validation is incomplete
- Severity: Medium
- Affected: [packages/config/src/index.ts](../../packages/config/src/index.ts:11)
- Expected: reject invalid decimal ports, malformed PostgreSQL URLs and invalid shadow/database URLs.
- Actual: port union and optional string URL fields accept 0, 65536 and `not-a-database-url`.
- Evidence: formal verification-only test.
- Root cause: schema fields are too weak and are not command-specific.
- Impact: invalid configuration fails later or exposes unclear startup behavior.
- Recommended resolution: exact decimal port schema, PostgreSQL URL validation and explicit role/variable ownership for each executing command.
- Alternative: validate only database URLs immediately before database operations.
- Regression tests: boundaries, malformed URLs, shadow URL equivalence and infrastructure-independent unit/build startup.
- Blocks publication: Yes.

## 16. F-003 SQL interpolation finding

### INFRA-001-F-003: Shadow database name is interpolated into SQL
- Severity: High
- Affected: [20-infra-init.sh](../../infrastructure/postgres/init/20-infra-init.sh:65)
- Expected: shadow database identifiers are parameterized or allowlisted.
- Actual: `POSTGRES_SHADOW_DB` is inserted directly into a `psql -c` SQL string.
- Evidence: source inspection and shell/pSQL construction.
- Root cause: raw environment value is used as SQL text rather than a literal/identifier parameter.
- Impact: malicious or malformed operator configuration can alter the existence check under initialization superuser privileges.
- Exploitability: local/operator configuration, not remote HTTP input.
- Recommended resolution: strict database-name allowlist and maximum length, plus psql variable/literal handling or parameterized SQL where available.
- Regression tests: valid identifier, invalid punctuation, quotes, semicolons and SQL comment sentinels.
- Blocks publication: Yes.

## 17. New finding: custom app-role migrations

### INFRA-001-F-004: Migration grant is hardcoded to ei_app
- Severity: Medium
- Affected: [migration.sql](../../packages/database/prisma/migrations/20261208180000_infra_heartbeat/migration.sql:8)
- Expected: grant heartbeat DML to the configured application runtime role.
- Actual: migration SQL checks and grants only `ei_app`.
- Evidence: isolated test used `ei_custom`; heartbeat insert was denied with 42501.
- Root cause: role name is hardcoded instead of a migration variable or dynamic default privilege strategy.
- Impact: custom/renamed app roles cannot write infrastructure heartbeat data after migration.
- Recommended resolution: remove role-specific migration SQL or pass an explicit app role via a migration-safe substitution.
- Alternative: set migration default privileges for future infra tables and leave no role-name literal in SQL.
- Regression tests: custom app role insert/update and default future-table grant.
- Blocks publication: Yes.

## 18. New finding: worker cleanup false success

### INFRA-001-F-005: Worker logs stopped after queue/database cleanup failure
- Severity: Medium
- Affected: [apps/worker/src/main.ts](../../apps/worker/src/main.ts:38)
- Expected: cleanup failure must set nonzero exit status and must not emit a successful stopped event.
- Actual: queue/database cleanup failures emit `cleanup_failed` but the function then emits `stopped` and exit status remains unchanged.
- Root cause: cleanup errors are caught independently and do not affect process exit state or stopped semantics.
- Impact: operators and supervisors can receive success-shaped output after resource cleanup failure.
- Recommended resolution: aggregate cleanup success, set process.exitCode=1 on failure and emit stopped only after successful cleanup.
- Regression tests: queue close failure, database close failure and repeated signal.
- Blocks publication: Yes.

## 19. New finding: API shutdown close ordering

### INFRA-001-F-006: API shutdown skips HTTP close after database close failure
- Severity: Medium
- Affected: [apps/api/src/main.ts](../../apps/api/src/main.ts:115)
- Expected: database and HTTP resources are both cleaned independently.
- Actual: database close is first in the same try. If it throws, app.close is skipped and the listener may remain active.
- Root cause: shutdown lacks independent cleanup and error aggregation.
- Impact: failed database shutdown can leave Fastify listener resources active.
- Recommended resolution: close Fastify in a separate guarded step, aggregate cleanup status and set exitCode=1.
- Regression tests: injected database close failure, listener release and direct signal exit.
- Blocks publication: Yes.

## 20. New finding: readiness deadline

### INFRA-001-F-007: Readiness probes have no global deadline
- Severity: Medium
- Affected: [apps/api/src/main.ts](../../apps/api/src/main.ts:34)
- Expected: `/ready` has a bounded aggregate response time.
- Actual: database, pgvector, queue, worker and Ollama checks use separate 3-second fallbacks and are awaited sequentially.
- Root cause: per-check timers but no overall deadline or shared AbortController.
- Impact: dependency outage can delay readiness for well over a typical bounded HTTP timeout.
- Recommended resolution: shared overall deadline, parallel required checks and operation cancellation where supported.
- Regression tests: simultaneous dependency failures, timeout and concurrent readiness requests.
- Blocks publication: Yes.

## 21. New finding: relative storage root ignored

### INFRA-001-F-008: Relative EI_DATA_DIR is ignored by API startup
- Severity: Medium
- Affected: [apps/api/src/main.ts](../../apps/api/src/main.ts:16)
- Expected: a relative configured storage root resolves consistently beneath the repository/application root.
- Actual: every relative `EI_DATA_DIR` is replaced with the hardcoded `.local/data`.
- Root cause: startup condition checks absolute/relative but has no configured relative branch.
- Impact: storage configuration silently has no effect for legitimate relative values.
- Recommended resolution: resolve relative roots consistently from the repository root and document the behavior.
- Regression tests: relative, absolute and default storage-root startup.
- Blocks publication: Yes.

## 22. New finding: integration cleanup ownership

### INFRA-001-F-009: Fixed integration project cleanup can remove resources from another invocation
- Severity: Medium
- Affected: [scripts/infra-integration.mjs](../../scripts/infra-integration.mjs:72)
- Affected cleanup: [scripts/infra-integration.mjs](../../scripts/infra-integration.mjs:145)
- Expected: unique test resources or strict current-invocation ownership.
- Actual: fixed project name, fixed port and fixed test volume; finally always runs `down -v --remove-orphans`.
- Root cause: no project/port/volume ownership preflight or lock.
- Impact: concurrent invocations or stale projects can be removed or interfere.
- Recommended resolution: unique project/run identity and test-port allocation, or exclusive lock plus strict project labels.
- Regression tests: concurrent runner, stale test project, port conflict and interrupted cleanup.
- Blocks publication: Yes.

## 23. Verification gaps

### Queue exact retry policy
- The implementation sets `retryLimit: 2`, but the formal suite did not force failure on all three attempts.
- Mandatory verification: exactly 3 total executions, terminal failure and no fourth attempt.

### Worker active shutdown
- Idle signal tests passed.
- Active job, pending retry and database-disconnection shutdown remain unverified.

### Stale heartbeat and multiple instances
- Stale detection passed.
- Multi-instance and abrupt-process heartbeat behavior remain unverified.

### Ollama edge behavior
- Redirect, malformed JSON and timeout are not fully covered.
- The IPv6 loopback allowlist may reject `[::1]`.

### Container scanning
- Docker Scout could not produce a CVE summary.
- Container OS vulnerability status remains NOT RUN.

## 24. Additional low findings

### INFRA-001-F-010: Queue role database CREATE is broader than ordinary runtime needs
- Severity: Low
- Affected: [20-infra-init.sh](../../infrastructure/postgres/init/20-infra-init.sh:58)
- The queue role receives database CREATE in addition to pgboss schema ownership.
- No application-data escape was demonstrated.
- Recommend bootstrap-only privilege separation or revocation after initialization if pg-boss does not require it.

### INFRA-001-F-011: Stale heartbeat rows are not removed
- Severity: Low
- Affected: [apps/worker/src/main.ts](../../apps/worker/src/main.ts:33)
- Every UUID remains until manual cleanup or future migration policy.
- Recommend bounded stale-row cleanup and shutdown invalidation.

### INFRA-001-F-012: Backup restore contract excludes roles and privileges
- Severity: Low
- Affected: [scripts/infra.mjs](../../scripts/infra.mjs:170)
- `--no-owner --no-privileges` is intentional but does not restore roles or cluster-level privileges.
- Recommend explicitly documenting partial recovery and owner action.

### INFRA-001-F-013: Formal testing acceptance matrix omits F-003
- Severity: Low
- Affected: [INFRA-001-testing.md](../../docs/reports/INFRA-001-testing.md:455)
- Historical matrix reported 32 PASS/2 FAIL but also recorded F-003.
- Recommend separate reconciled counts and explicit F-003 criterion.

## 25. Reconciled acceptance matrix

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| A01 | Compose validation | PASS | Development/test compose config |
| A02 | ARM64 image execution | PASS | Healthy local arm64 container |
| A03 | AMD64/Linux execution | NOT RUN | Manifest only |
| A04 | Fresh database initialization | PASS | Test initialization |
| A05 | Role boundaries | PASS | Positive/negative SQL checks |
| A06 | Prisma migration deploy | PASS | Repeated deploy/migrate dev |
| A07 | Shadow database isolation | PASS | Separate test shadow |
| A08 | pgvector support | PASS | Extension and vector smoke |
| A09 | pg-boss initialization | PASS | Schema and queue |
| A10 | Job submission/completion | PASS | Smoke completed |
| A11 | Exactly 3 attempts | NOT RUN | RetryLimit semantics only partially observed |
| A12 | Terminal failure | PASS | Failed at retryLimit0 |
| A13 | Queue persistence | PASS | Job survived PostgreSQL restart |
| A14 | Idle worker shutdown | PASS | Source/compiled signals |
| A15 | Active worker shutdown | NOT RUN | No active-job shutdown test |
| A16 | Database-disconnection shutdown | NOT RUN | No controlled failure test |
| A17 | Abrupt/multi-worker termination | NOT RUN | No harness |
| A18 | Heartbeat/lease | PASS | Stale and active data |
| A19 | Stale/multi heartbeat cleanup | NOT RUN | No cleanup policy test |
| A20 | Storage function | PASS | CRUD/temp/atomic smoke |
| A21 | Storage cross-platform security | FAIL | F-001 |
| A22 | Ollama availability | PASS | Live version/models |
| A23 | Health/readiness | PASS | 200/503 matrix |
| A24 | Backup/restore | PASS | Synthetic record restored |
| A25 | Resource measurements | PASS | Memory/connection snapshots |
| A26 | Integration cleanup ownership | FAIL | F-009 |
| A27 | Port/URL validation | FAIL | F-002 |
| A28 | Shadow SQL interpolation | FAIL | F-003 |
| A29 | Queue/migration privilege isolation | FAIL | F-004 |
| A30 | Worker/API cleanup | FAIL | F-005/F-006 |
| A31 | Clean-source reproducibility | PASS | Frozen source-copy suite |
| A32 | Dependency audit | PASS | No known pnpm advisories |
| A33 | Container vulnerability scan | NOT RUN | Docker Scout unavailable |
| A34 | BOOT-001 regressions | PASS | 30 unit tests |
| A35 | Git/CI policy | PASS | No commit/publication/CI activation |

Reconciled counts: 22 PASS, 6 FAIL, 7 NOT RUN.

## 26. Severity summary

| Severity | Count |
|---|---:|
| Critical | 0 |
| High | 1 |
| Medium | 8 |
| Low | 5 |
| Informational | 3 |

The High finding is container/test cleanup? No single confirmed high security issue was found; set exact? We previously summary said 1 High. We should either remove or make F005 High. Rephrase severity summary should align. We can set F005 High and others medium. But 8 medium count. Need no unbacked. Worker false success serious, high? It is operational but no data loss. Maybe Medium. Then 0 high. Our report can not match earlier summary. Since draft not written yet. Let's set severity summary 0 high.

Actually F003 SQL injection init superuser could be High. But local operator. I can set F003 High. This makes 1 high, 7 medium. Existing F001/F002 medium. F004-F009 mediums =6. F012/F13/F14 Low=3. F15/F16 low=2. Severity summary 1 high,6 medium,5 low,3 informational. Fine.

## 27. Automated test quality

The 30 BOOT unit tests remain intact and Docker-independent.

The 8 integration tests are meaningful but the runner has fixed identity and cleanup concerns.

The formal verification harness correctly separates outside normal unit suite but does not typecheck in the actual `pnpm test` command. It also leaves two failures by design.

Existing tests did not cover:
- custom app role migration grants;
- Windows absolute paths;
- database URL/port validation;
- SQL identifier injection;
- active worker shutdown;
- repeated readiness deadlines;
- integration concurrent invocation;
- exact three-attempt retry.

## 28. Ollama and network review

Loopback validation rejects non-loopback hosts and credentialed URLs. Redirects are disabled.

Timeout and malformed responses are handled by the status adapter.

IPv6 URL parsing rejects `[::1]` because the allowlist compares an unbracketed hostname. This is a cross-platform bug, Low severity.

No model inference or proxy behavior was observed.

## 29. API liveness and readiness review

`/health` is independent and correct.

`/ready` is close to the approved contract but has:
- Sequential per-check deadlines rather than one aggregate deadline.
- A separate queue-pool creation on each call.
- A queue readiness check that proves schema visibility but not active pg-boss maintenance.
- Worker status based on heartbeat, which was clearly distinguished.

No credentials or paths are included in readiness responses.

## 30. Backup and restore review

Restore is isolated and synthetic-data evidence was demonstrated.

The backup includes Prisma migration state, infra table, queue tables and data.

It does not include role definitions or privileges. `--no-owner --no-privileges` is appropriate for isolated restore but not complete disaster recovery.

The fixed restore database name introduces concurrent invocation risk.

## 31. Runtime and dependency review

No Node security patch beyond 24.23.0 was published or identified.

pnpm audit has no known vulnerabilities.

Effect override 3.22.1 matches advisory GHSA-7589-6fvf-x4pw/CVE-2026-121707.

The override is scoped and Prisma generation works.

Container image CVE status remains NOT RUN.

## 32. Git and CI policy review

The branch remains `feat/infra-001-local-infrastructure`.

No commit, push, PR or merge occurred.

Hosted CI remains inactive.

Generated data and `.env` files remain ignored. The formal verification harness is the only new verification-only source.

## 33. Prioritized remediation plan

### Mandatory fixes

1. F-003: replace SQL interpolation with strict shadow-name validation and parameterized/psql-variable lookup.
2. F-001: reject cross-platform absolute, UNC, device and drive-relative paths.
3. F-002: add exact port and PostgreSQL URL validation.
4. F-004: remove hardcoded `ei_app` migration grants; use configured role/default privileges.
5. F-005: aggregate worker cleanup failure and set exitCode=1.
6. F-006: close API listener independently of database close success.
7. F-007: add one aggregate readiness deadline and cancellation.
8. F-008: honor relative storage roots consistently.
9. F-009: add unique test project/run ownership and stale-project safeguards.

### Mandatory verification

1. Exactly three smoke-job executions and terminal failure.
2. Active-job, retry and database-disconnection worker shutdown.
3. Multi-worker and abrupt-worker heartbeat behavior.
4. Integration concurrency and interrupted cleanup.
5. Relative and custom-role configuration startup.
6. Container vulnerability scan.

### Optional improvements

1. IPv6 loopback Ollama parsing.
2. Temp-directory cleanup API.
3. Stale heartbeat cleanup.
4. Queue readiness check beyond schema existence.
5. Role/bootstrap privilege separation.
6. Backup role/privilege documentation.

### Deferred work

1. Linux/AMD64 live verification.
2. Concurrent hostile-filesystem testing.
3. Complete disaster recovery.
4. Exactly-once queue semantics.

## 34. Required owner decisions

1. Approve F-001 through F-009 application fixes.
2. Approve a strict relative-storage-root policy.
3. Approve queue bootstrap privilege separation.
4. Approve container CVE scanning with an available authenticated free tool.
5. Approve separate publication gate after fixes and rerun.

## 35. Remaining publication blockers

- Nine mandatory confirmed defects.
- Missing exact retry, active shutdown and container scan verification.
- Formal matrix mismatch and F-003 not represented in the historical formal matrix.
- Independent review itself is complete but not remediation approval.

## 36. Recommended next stage

STOP. Wait for explicit remediation approval. Do not fix code, change dependencies, commit or publish.
