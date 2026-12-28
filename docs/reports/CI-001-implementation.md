# CI-001 implementation: hosted checks

**Date:** 27 December 2026. **Branch:** `chore/ci-001-hosted-checks`, from `main` at `8b2a4c6`.
**Plan:** [`CI-001-plan.md`](CI-001-plan.md) with its amendments. **Decision:** [ADR 0011](../decisions/0011-hosted-checks.md).
**State:** complete and published on 28 December 2026. The rule for `main` is active; see the sections from "Trial" on.

## IDX1-R-03: cause and fix

**Cause:** the launcher tests copy `package.json`, which names a `pnpm` version, into a temporary workspace without a lockfile. `pnpm` then asks the npm registry for that version's checksums before it runs any script, and writes them to a new lockfile. The first call with an empty cache depends on the network; later calls use the cache. The product is not affected: a real checkout has the lockfile.

| Evidence (Linux container) | Before | After |
|---|---|---|
| First start in a prepared container, traced | 7.6 s, network connections, lockfile written | 0.6 s, no connections, lockfile unchanged |
| Both test files without any network | 8 of 13 fail | 13 of 13 pass |
| Cold starts with an empty cache | – | 12, no network calls |

An empty file cache and slow disk writes were tested as causes and ruled out. The earlier note that a missing `pnpm` cache had been ruled out was wrong: that experiment reused one workspace, which already had the new lockfile.

**Fix:** `tests/helpers/pnpm-workspace.ts` copies the first section of the lockfile, which pins `pnpm`. The API tests also check that `pnpm` left it unchanged. No limit was raised, and nothing is retried.

## Found by the trial: the hot-reload test stopped its own restart

On the first commit, one of the hosted runs failed in "pnpm dev:api starts hot reload and cleans up on SIGTERM", without a change to that code.

**Cause:** the test edits the source every second until the API has restarted, because macOS sometimes loses a file event. Where the API needs more than about a second to start, every edit stops the restart that the one before had begun, and the API never announces itself. In a container limited to 0.3–0.38 processors, repeated edits failed 8 of 8 times and a single edit worked 8 of 8 times. The product is not affected.

**Fix:** the edits end with the first reported restart. At 0.35 processors the old test failed 4 of 4 times and the new one passed 4 of 4. The 5 s limit is unchanged.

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

- GitHub offers "run by hand" and schedules only for workflows on `main`. The trial therefore repeated the pull request's own run, and tried `security.yml` through a temporary pull request.
- A local PostgreSQL image that was built some time ago misses Alpine's later fixes. The weekly scan builds a new one and does not see the owner's.

## Trial

Five full passes in a row on `fa3adc2`: [run 52006260148](https://github.com/Vruxak21/engineering-intelligence/actions/runs/52006260148), attempts 1 to 5. Each ran 1,344 tests in 65 files, with the same counts per suite as locally, in 7.4 to 7.8 minutes.

| Job | Shortest to longest | Tests |
|---|---|---|
| Quick checks | 91–122 s | 1,000 unit and 128 UI passed |
| Browser tests | 177–228 s | 33 passed |
| Integration (`code-index`) | 133–156 s | 43 passed |
| Integration (`core`) | 277–325 s | 85 passed |
| Integration (`local-import`) | 430–457 s | 46 passed |
| `gate` | 5–14 s | – |

**Nine tests are skipped:** 4 in `ing002-live`, 1 in `ingestion-live` and 3 real-stack browser tests are opt-in and need live services; 1 in `ing003-folder-walk` applies to macOS only and runs locally.

| Planned fault | Gate | Pull request |
|---|---|---|
| Type error | Failed | [#18](https://github.com/Vruxak21/engineering-intelligence/pull/18) |
| Failing unit test | Failed | [#19](https://github.com/Vruxak21/engineering-intelligence/pull/19) |
| Failing integration test | Failed | [#20](https://github.com/Vruxak21/engineering-intelligence/pull/20) |
| Skipped job | Failed | [#21](https://github.com/Vruxak21/engineering-intelligence/pull/21) |
| Cancelled jobs of a replaced run | Failed | [attempt 3](https://github.com/Vruxak21/engineering-intelligence/actions/runs/52003514656/attempts/3) |

The weekly scan passed in [#22](https://github.com/Vruxak21/engineering-intelligence/pull/22). The runner had Git 2.56.1. A scan of the public logs found no credentials.

## Publication (28 December 2026)

| Item | Value |
|---|---|
| Pull request | [#17](https://github.com/Vruxak21/engineering-intelligence/pull/17), squash-merged with `--match-head-commit` |
| Commits / merge | `f7c6bf6`, `fa3adc2` / `dfb3fc3` (trees identical) |
| Push run on `main` | [52248679236](https://github.com/Vruxak21/engineering-intelligence/actions/runs/52248679236), passed |
| Run by hand on `main` | [52248694856](https://github.com/Vruxak21/engineering-intelligence/actions/runs/52248694856), passed; gitleaks scanned the whole history (42 commits) without a finding |

## GitHub settings, as read back

| Setting | Before | Now |
|---|---|---|
| Ruleset "Protect main" (30685046), only for `main` | None | Active, bypass list empty, `current_user_can_bypass: never` |
| Pull request required | No | Yes, 0 approvals |
| Required check | None | `gate` from GitHub Actions, branch up to date |
| Force push and deletion of `main` | Allowed | Blocked |
| Workflow approval for outside contributors | First-time contributors | All outside contributors |
| Secret scanning | Off | On; no alerts at the first look |
| Push protection | Off | On |

- GitHub also set `require_extra_approval_for_unattributed_changes` in the new rule. According to its documentation this concerns Copilot pull requests only and has no effect with zero approvals.
- All other settings are unchanged.
- **To restore the earlier state:** delete the ruleset, set the approval policy to `first_time_contributors`, and turn both scans off.

**Proof that merging is blocked:** [#23](https://github.com/Vruxak21/engineering-intelligence/pull/23) had one failing unit test. GitHub reported `mergeStateStatus: BLOCKED`, the required check `gate` as failed, and `viewerCanMergeAsAdmin: false`. No merge was attempted. Force pushes and deletion were confirmed from the active rule, not by trying them.

## Remaining risks

- macOS and Linux ARM64 are not covered; `GIT_WORKFLOW.md` lists the changes that need local checks.
- Some tests still depend on speed (backlog CI1-V-01).
- GitHub can disable the weekly scan after 60 days without repository activity.
- The weekly scan builds a new PostgreSQL image. It does not see an older image on the owner's computer; `DEPLOYMENT.md` says when to rebuild that one.
- When GitHub Actions is down or broken, nothing can be merged; `GIT_WORKFLOW.md` describes the recovery.
