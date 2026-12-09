# INFRA-001 remediation

Task / stage / date / baseline:
- Task: INFRA-001
- Stage: Remediation and regression testing
- Date: 9 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`

## 1. Executive summary

INFRA-001 remediation resolved the nine approved publication-blocking findings:

- F-001: cross-platform storage path validation.
- F-002: exact PostgreSQL port and URL validation.
- F-003: strict shadow database identifier validation and safe SQL lookup.
- F-004: application-role migration grants and forward migration reconciliation.
- F-005: worker cleanup aggregation and failure exit status.
- F-006: API listener and database cleanup independence.
- F-007: aggregate 3-second readiness deadline.
- F-008: consistent repository-relative and absolute storage-root resolution.
- F-009: unique integration project, port, volume and environment ownership.

Remediation verification passed 30 unit tests, 9 infrastructure integration tests, 9 formal-only remediation checks, all root quality/build checks and a clean-source copy.

A container scan found 2 CRITICAL and 92 HIGH Trivy findings in the pinned PostgreSQL/pgvector image. This remains an unresolved publication blocker pending an approved base-image remediation decision.

This report records the remediation-stage result. Subsequent approved hardening changes and their final verification are documented in [INFRA-001-final-hardening.md](./INFRA-001-final-hardening.md); this historical report is not the current acceptance status.

## 2. Approved remediation scope

The implementation changed only infrastructure, storage, configuration, lifecycle and test-isolation code. No Phase 03 functionality or paid service was introduced.

## 3. F-001 resolution

Status: RESOLVED.

The storage path validator now rejects:
- POSIX absolute paths.
- Windows drive absolute and drive-relative paths.
- UNC paths.
- Windows device namespace paths.
- Null bytes.
- Parent traversal.
- Mixed separator traversal.
- Reserved Windows names.
- Unsupported provider-neutral filename characters.

The existing realpath and `O_NOFOLLOW` containment checks remain.

## 4. F-002 resolution

Status: RESOLVED.

PostgreSQL port validation accepts exact decimal strings only and rejects values outside 1-65535.

Database URL fields now require PostgreSQL/postgres protocols, host and database components.

Migration/shadow URLs are checked for the same target to prevent accidental shadow/development identity.

## 5. F-003 resolution

Status: RESOLVED.

The init script now:
- Allows only PostgreSQL-style identifiers.
- Limits names to 63 characters.
- Rejects malformed database, role and shadow names.
- Uses the allowlisted shadow name in the database existence lookup.
- Creates shadow databases only after validation.

## 6. F-004 resolution

Status: RESOLVED.

The applied migration file was preserved. A forward migration grants the default `ei_app` role DML privileges.

Init reconciliation now:
- Grants existing heartbeat table DML to the configured application role.
- Sets default infra-table privileges for future migration-created objects.
- Supports custom application runtime role names.

A 9-test integration suite verified custom role heartbeat insertion.

## 7. F-005 resolution

Status: RESOLVED FOR DIRECT CLEANUP PATH.

The worker now:
- Clears heartbeat scheduling.
- Invalidates its own heartbeat.
- Aggregates queue/database cleanup.
- Uses a five-second overall cleanup deadline.
- Clears deadline timers after cleanup.
- Emits stopped status `ok` or `failed`.
- Sets exitCode 1 for cleanup failure.

An active-job shutdown probe was inconclusive and remains unverified.

The later hardening pass added process-level pending-retry and database-outage tests and ordered queue shutdown before heartbeat invalidation and database close. Deterministic active-handler signal coverage remains incomplete; see the final-hardening acceptance matrix.

## 8. F-006 resolution

Status: RESOLVED.

API shutdown now closes Fastify first, then queue-readiness resources and database resources independently.

Cleanup success/failure is aggregated and exitCode 1 is set on failure.

## 9. F-007 resolution

Status: RESOLVED.

`GET /ready` now:
- Runs independent checks in parallel.
- Uses a 3000 ms aggregate deadline.
- Clears the aggregate timer when probes complete.
- Uses PostgreSQL server-side statement timeouts for probe pools.
- Reuses a bounded queue readiness pool.
- Separates required and optional capabilities.
- Preserves GET `/health` independence.

## 10. F-008 resolution

Status: RESOLVED.

Relative `EI_DATA_DIR` values resolve from the repository root consistently.

Absolute values are accepted as trusted operator configuration only and subject to storage-root safety checks.

Broad roots such as filesystem root, home directory and repository working directory are rejected.

## 11. F-009 resolution

Status: RESOLVED.

Integration runs now use:
- Unique Compose project identity.
- Dynamically reserved loopback port.
- Unique test database and shadow database names.
- Unique test environment file.
- Unique test storage directory.
- A local exclusive integration lock.
- Run-owned volume and cleanup.

Finally cleanup removes only the current project and run-owned files.

## 12. F-010 queue privilege hardening

Status: RESOLVED WITH DOCUMENTED BOOTSTRAP TRADEOFF.

The queue role retains database CREATE because pg-boss bootstrap and schema migration require it in this PostgreSQL setup.

The queue role is schema-isolated and cannot read the infra heartbeat or app domain data.

## 13. F-011 heartbeat cleanup

Status: RESOLVED.

The worker invalidates its heartbeat row during graceful shutdown.

Worker startup/interval cleanup removes stale rows older than 24 hours.

Lease semantics remain 5-second refresh and 15-second lease.

## 14. F-013 Ollama IPv6 handling

Status: RESOLVED.

IPv4 and IPv6 loopback forms are accepted.

Non-loopback, credential-bearing and unsupported protocol URLs remain rejected.

## 15. F-014 container image security

Status: UNRESOLVED; original counts below are the initial HIGH/CRITICAL-only report and are superseded by the full scan inventory in [INFRA-001-container-security.md](./INFRA-001-container-security.md).

The initial Trivy report recorded:
- 2 CRITICAL findings.
- 92 HIGH findings.

The pinned tag/digest remains unchanged because no owner-approved replacement base image was selected.

This finding blocks publication until an approved image update or an explicit owner exception is recorded.

## 16. Exact files changed

Implementation and remediation files include:
- `packages/config/src/index.ts`
- `packages/storage/src/index.ts`
- `packages/database/src/index.ts`
- `packages/database/prisma/migrations/20261208190000_heartbeat_app_privileges/migration.sql`
- `packages/queue/src/index.ts`
- `packages/ollama/src/index.ts`
- `infrastructure/postgres/init/20-infra-init.sh`
- `apps/api/src/main.ts`
- `apps/worker/src/main.ts`
- `scripts/infra.mjs`
- `scripts/infra-integration.mjs`
- `scripts/infra-smoke.mjs`
- `tests/infrastructure.test.ts`
- `verification/formal-infra.test.ts`

## 17. Regression coverage

The permanent integration suite now covers:
- Custom application runtime role heartbeat DML.
- Exact smoke-job retry semantics.
- Terminal failure.
- Heartbeat expiry.
- Storage traversal and symlink escape.
- Ollama loopback and missing model behavior.
- API liveness and readiness.

The formal-only harness now covers:
- Windows absolute paths.
- PostgreSQL port and URL validation.
- Shadow identifier allowlisting.
- Relative storage roots.
- IPv6 loopback.
- Shutdown cleanup source structure.

## 18. Exact retry-policy evidence

The permanent integration test sets retryLimit 2 for a terminal-failure queue and records:
- Initial attempt.
- First retry.
- Second retry.
- Terminal failed status.
- Exactly three attempts.
- No fourth attempt.

## 19. Worker shutdown evidence

Direct source and compiled idle worker tests pass under SIGINT and SIGTERM.

Infrastructure-mode idle worker shutdown remains close to 20 ms.

Active-job, pending-retry and database-disconnection shutdown remains unverified.

## 20. Readiness deadline evidence

Formal and source assertions cover a 3000 ms aggregate deadline.

Live database-down readiness returned 503.

Live recovered readiness returned 200.

## 21. Database role and migration evidence

The custom-role integration test reruns init reconciliation and inserts a heartbeat using `ei_custom`.

The forward migration applies in the test database.

The queue role retained database CREATE only for pg-boss bootstrap support.

## 22. Integration ownership evidence

The integration runner uses unique:
- Project name.
- Test port.
- Test database.
- Shadow database.
- Storage directory.
- Environment file.
- Volume/network names through Compose project identity.

The runner owns a lock file and removes only its environment, storage directory and Compose project.

## 23. Storage and configuration evidence

The formal harness passed Windows, traversal and root tests.

Invalid port and URL values are rejected.

Relative storage roots are covered.

## 24. Backup and restore evidence

The restore destination now uses a random isolated database name.

Synthetic record restore remains verified.

Backup remains a partial recovery artifact because roles and privileges are excluded.

## 25. Container vulnerability evidence

Initial filtered Trivy scan:
- CRITICAL: 2.
- HIGH: 92.

The image digest remains unchanged. A later unfiltered scan identified additional Medium, Low and Unknown records; see the container security report for the complete current inventory.

## 26. Final verification summary

- Unit tests: 30 passed.
- Infrastructure integration: 9 passed.
- Formal remediation-only harness: 9 passed.
- Typecheck: passed.
- Lint: passed.
- Format check: passed.
- Production build: passed.
- Setup checker: passed.
- pnpm audit: no known vulnerabilities.
- Gitleaks history/source: no findings.
- Clean-source frozen install: passed.
- Clean-source unit/integration/formal/build suites: passed.
- Active-worker shutdown probe: inconclusive.

## 27. Remaining blockers

1. Trivy CRITICAL/HIGH image findings require an approved base image update or exception.
2. Active-job and database-disconnection worker shutdown evidence remains incomplete.
3. Docker Scout/Trivy policy owner decision is required for publication.
4. Independent remediation review and rerun remain required.

## 28. Recommended next stage at remediation close

At remediation close, independent review and a final formal publication gate remained. Subsequent hardening and verification are recorded in [INFRA-001-final-hardening.md](./INFRA-001-final-hardening.md). No commit, push, PR or merge occurred.
