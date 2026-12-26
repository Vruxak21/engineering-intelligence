# CI-001 implementation: hosted checks

**Date:** 27 December 2026. **Branch:** `chore/ci-001-hosted-checks`, from `main` at `8b2a4c6`.
**Plan:** [`CI-001-plan.md`](CI-001-plan.md) with its amendments. **Decision:** [ADR 0011](../decisions/0011-hosted-checks.md).
**State:** steps 1 and 2 are done. The results of the trial on GitHub are in the pull request, because a change here would restart its count. They are added to this report with the completion record.

## IDX1-R-03: cause and fix

**Cause:** the launcher tests copy `package.json`, which names a `pnpm` version, into a temporary workspace without a lockfile. `pnpm` then asks the npm registry for that version's checksums before it runs any script, and writes them to a new lockfile. The first call with an empty cache depends on the network; later calls use the cache. The product is not affected: a real checkout has the lockfile.

| Evidence (Linux container) | Before | After |
|---|---|---|
| First start in a prepared container, traced | 7.6 s, network connections, lockfile written | 0.6 s, no connections, lockfile unchanged |
| Both test files without any network | 8 of 13 fail | 13 of 13 pass |
| Cold starts with an empty cache | – | 12, no network calls |

An empty file cache and slow disk writes were tested as causes and ruled out. The earlier note that a missing `pnpm` cache had been ruled out was wrong: that experiment reused one workspace, which already had the new lockfile.

**Fix:** `tests/helpers/pnpm-workspace.ts` copies the first section of the lockfile, which pins `pnpm`. The API tests also check that `pnpm` left it unchanged. No limit was raised, and nothing is retried.

## Changes

- `.github/workflows/quality.yml` (was `.disabled`) and `security.yml`.
- `scripts/ci.mjs`: commit range, audit rule, Git version check and gate.
- `scripts/integration-groups.mjs`, and `pnpm test:integration --group <name>`. Without a group, all suites run.
- `.gitleaks.toml`: the full history gave 36 hits, all false: 34 public Git commit hashes in documents and 2 times the name of a variable. Only these two forms are allowed, only in those places. Planted tokens are still found, in documents too.
- `tests/ci-workflow.test.ts` and an extended `tests/integration-harness.test.ts`.

No product code changed.

## Local checks (macOS ARM64)

| Check | Result |
|---|---|
| Types, lint, format, build, setup, audit, actionlint 1.7.12, gitleaks (full history) | Pass |
| `pnpm test` / `test:ui` | 1001 passed, 5 skipped / 128 passed |
| `pnpm test:e2e` | 33 passed, 3 skipped |
| `pnpm test:integration` | 85 (`core`) + 46 (`local-import`) + 43 (`code-index`) = 174 passed |

The logs contain no connection strings, passwords or tokens.

## Limits

- GitHub offers "run by hand" and schedules only for workflows on `main`. Before the merge, the trial repeats the pull request's own run, and `security.yml` is tried through a temporary pull request.
- A local PostgreSQL image that was built some time ago misses Alpine's later fixes. The weekly scan builds a new one and does not see the owner's.
