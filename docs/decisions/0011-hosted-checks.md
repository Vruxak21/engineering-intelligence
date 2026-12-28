# ADR 0011: hosted checks on GitHub Actions

Status: accepted (plan CI-001 approved on 27 December 2026 with amendments). Replaces the line of ADR 0004 that kept hosted Actions inactive.

## Context

Every task ended with the same long local runs: quality, tests, integration harness and a fresh clone. Nothing stopped a broken change from reaching `main`. The repository is public, and GitHub's standard runners are free for public repositories.

## Decision

- **Two workflows.** `quality.yml` runs on every pull request, on pushes to `main` and by hand. `security.yml` runs weekly and by hand.
- **One required check, `gate`.** It always runs, and passes only if every other job reports exactly `success`. A skipped required check would count as passed on GitHub, so skipped and cancelled jobs fail it.
- **No path filters.** A required check that never starts would block a merge, so documentation changes run everything too.
- **Standard runners only** (`ubuntu-24.04`). No larger runners, no paid services, no stored secrets, no self-hosted runner: on a public repository, pull requests could run code on it.
- **Safety:** read-only token, never `pull_request_target`, actions pinned to commits, tools pinned by version and checksum, no GitHub expression inside a shell command. `tests/ci-workflow.test.ts` checks these rules.
- **The runner's own Git.** It must meet the product's minimum (`isPatchedGitVersion`), not one exact version, so that a routine image update does not block every merge.
- **`pnpm audit`** blocks a pull request only if a dependency file changed. New advisories against unchanged dependencies are found by the weekly run.
- **No deployment.** Revfolio runs on its owner's computer.

## Consequences

- A green `gate` replaces the manual final run and the fresh-clone check. The rule for `main` is active since 28 December 2026, without a bypass for anyone.
- It does not replace independent review, owner approvals, speed measurements, or macOS checks for the areas listed in `GIT_WORKFLOW.md`. Linux ARM64 and macOS are not covered.
- Logs and Playwright results are public. Tests must use synthetic data and throw-away credentials only.
- GitHub can disable scheduled workflows after 60 days without repository activity. Re-enable `security.yml` in the Actions tab.
- A GitHub outage delays merges. Only the owner may switch the rule off for a repair (`GIT_WORKFLOW.md`).

## Alternatives

Local checks only (repetition stays, nothing protects `main`), a self-hosted runner (unsafe here), and CodeQL (useful, but brings its own findings to triage; possible later task).
