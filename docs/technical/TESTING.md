# Testing strategy
Unit: parsing, diff, exclusions, permissions, citation validation. Integration: PostgreSQL, job retries, Git fixtures, local provider adapter. E2E: import → index → query → citation; errors, stale states and deletion. Security: malicious archive, unsafe URL, cross-project retrieval, prompt injection, secret leaks, authorization revocation. Git fixtures: branch creation/deletion, renames, merges, force pushes, unchanged blobs, missed events. AI eval: expected sources and revisions, recall, citation support and uncertainty. Record exact commands, exit codes, environment, failures and unrun checks. Do not weaken tests to pass.

## BOOT-001 lifecycle contracts

API development commands must validate configuration before and during initial startup. Invalid or occupied API ports must terminate the complete development command nonzero and leave no watcher or server process. Valid startup preserves Node hot reload and intentional signal termination cleans up owned processes.

Worker source and compiled entry points must handle SIGINT and SIGTERM, emit ready/stopped lifecycle evidence, exit zero after cleanup and complete within five seconds. A pnpm wrapper terminated directly by a process-group signal may report signal-related status; this is not evidence of an application failure when the direct worker is known to have cleaned up. Startup, runtime and unexpected exit failures remain failures.

## INFRA-001 reliability and isolation contracts

- **Worker shutdown guarantees**: Under active job processing (SIGINT/SIGTERM, source and compiled), pending retry, or injected cleanup failures, the worker stops accepting new jobs, executes `queue.close()`, `database.invalidateHeartbeat()`, and `database.close()` in order within a 4500 ms cleanup deadline (under the 5000 ms process exit bound), ignores repeated signals, and exits nonzero without emitting `"status":"ok"` on any failure or timeout.
- **API readiness and shutdown guarantees**: `GET /ready` enforces a 3000 ms aggregate deadline with single-flight probe deduplication and bounded pools; required dependency failures return `503` while optional worker/Ollama failures do not. `GET /health` remains independent. API shutdown closes Fastify before closing readiness and database pools.
- **Infrastructure test isolation**: `pnpm test:integration` acquires an exclusive lock (`.local/test-integration.lock`), rejects concurrent or unverified stale locks without touching active resources, allocates a unique Compose project name, dynamic loopback port, database, shadow database, `.local/test-<id>.env`, and `.local/test-data-<id>`, and removes only its own resources on completion or failure.
- **Platform limitations**: Current verification covers local macOS ARM64 (`linux/arm64` containers); Linux/AMD64 runtime execution, fresh remote-clone verification, full disaster recovery, and hosted CI remain pending or out of scope.
