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
