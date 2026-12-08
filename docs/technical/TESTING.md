# Testing strategy
Unit: parsing, diff, exclusions, permissions, citation validation. Integration: PostgreSQL, job retries, Git fixtures, local provider adapter. E2E: import → index → query → citation; errors, stale states and deletion. Security: malicious archive, unsafe URL, cross-project retrieval, prompt injection, secret leaks, authorization revocation. Git fixtures: branch creation/deletion, renames, merges, force pushes, unchanged blobs, missed events. AI eval: expected sources and revisions, recall, citation support and uncertainty. Record exact commands, exit codes, environment, failures and unrun checks. Do not weaken tests to pass.

## BOOT-001 lifecycle contracts

API development commands must validate configuration before and during initial startup. Invalid or occupied API ports must terminate the complete development command nonzero and leave no watcher or server process. Valid startup preserves Node hot reload and intentional signal termination cleans up owned processes.

Worker source and compiled entry points must handle SIGINT and SIGTERM, emit ready/stopped lifecycle evidence, exit zero after cleanup and complete within five seconds. A pnpm wrapper terminated directly by a process-group signal may report signal-related status; this is not evidence of an application failure when the direct worker is known to have cleaned up. Startup, runtime and unexpected exit failures remain failures.
