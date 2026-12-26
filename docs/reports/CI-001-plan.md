# CI-001 plan: automatic checks on GitHub

**Date:** 27 December 2026.
**Status:** approved on 27 December 2026 with the amendments at the end, which take precedence.
**Baseline:** `main` at `8b2a4c6`.

**Goal:** every pull request is checked automatically, and `main` only accepts changes that pass.
**Not included:** deployment, releases, automatic merging, automatic dependency updates, changes to the product.
**Cost:** free standard machines only, as you confirmed on 27 December 2026. No larger machines, paid services or stored secrets.

## Step 1: make the tests ready
- Find the cause of IDX1-R-03, the start-up test that fails on the first run in a new Linux container. No longer limit, no retries.
- Let `pnpm test:integration` run chosen suites. Without arguments it still runs all of them.
- Extend `tests/integration-harness.test.ts`: it fails if a suite is missing from the CI groups.

## Step 2: the workflows
- `quality.yml` replaces `quality.yml.disabled`. It runs on pull requests, on pushes to `main` and by hand.
- **Quick job:** setup check, types, lint, format, build, unit tests, UI tests, `pnpm audit`, and a gitleaks scan of the new commits.
- **Browser job:** the Playwright suite. The report is kept for 7 days, only on failure.
- **Integration, 3 jobs in parallel:** (a) infrastructure, ING-001 and ING-002; (b) ING-003; (c) IDX-001. Each has its own machine and database.
- **`gate` job:** passes only if all the others passed. It is the only check that `main` needs to require.
- `security.yml` runs weekly and by hand: `pnpm audit`, and Trivy on the repository and the PostgreSQL image. The 4 known Dockerfile notes are reported but do not fail it.
- The machines are Ubuntu 24.04 x86-64, our first runs on that platform. The image lists Git 2.56.1, which our tests accept. If that changes, the tests stop with a clear reason.

## Safety
- Read-only permissions, no secrets, and never `pull_request_target`, so code from a fork gets no access.
- Actions pinned to full commit hashes; gitleaks and Trivy pinned by version and checksum.
- A time limit on every job. A new push cancels the older run of a pull request, but never a run on `main`.

## Step 3: try it, then protect `main`
- Open the pull request; its own checks are the trial. Repeat until 5 full runs in a row pass on the same code. Every failure gets a cause, not a rerun.
- Prove that it blocks: a temporary pull request with one failing test and one type error must fail `gate`. It is closed, never merged.
- Then, with your separate approval, change the GitHub settings: require `gate` and an up-to-date branch, block force pushes to `main`, and turn on secret scanning and push protection.
- If GitHub does not offer a setting for a personal repository, I report it and do not work around it.

## Step 4: fewer repeated tasks
- `GIT_WORKFLOW.md`: a green `gate` on the final commit replaces the manual final run and the fresh-clone check.
- Still done by people or agents: independent review, your approvals, speed measurements, live GitHub checks, and applying migrations.
- New ADR 0011. Update ADR 0004, `TESTING.md`, `TECH_STACK.md`, `DEPLOYMENT.md`, `SETUP.md`, `README.md`, backlog and project memory.

## Done when
- All suites run in CI with the same test counts as locally, apart from documented platform skips.
- 5 runs in a row pass, and a pull request takes about 15 minutes or less. If it takes longer, I report the measured time.
- The failing pull request is blocked, and `main` cannot be changed without a green `gate`.

## Risks
- Tests with time limits may fail on slower machines. I fix the test or its cause; anything unsolved comes back to you before `gate` is required.
- x86-64 may show real product faults. I report them separately and do not fix them silently.
- If GitHub is down, merging waits. You can switch the rule off in the settings.
- **Undo:** remove the rule and rename the workflow back to `.disabled`.

## Alternatives considered
- Checks only on your computer: no new setup, but the repetition stays and nothing protects `main`.
- Your own machine as the runner: unsafe for a public repository, because pull requests could run code on it.
- CodeQL: useful, but it brings its own findings to triage. Better as a later task.

## Approvals
- Branch `chore/ci-001-hosted-checks`, before Phase 08.
- CI can only be tested by pushing it. Approving this plan therefore includes committing, pushing the branch, opening the pull request and the trial runs, unlike our usual order.
- I stop after step 1 and the local checks if a product fault appears, after the trial runs, and before the settings change and the merge.

## Amendments (owner approval, 27 December 2026)

- **Gate:** always runs, and fails unless every job is exactly `success`. No path filters.
- **Concurrency:** only runs of the same pull request replace each other.
- **Audit:** blocks a pull request only if a dependency file changed. **gitleaks** scans the whole range; manual runs scan the whole history.
- **Safety:** no credentials kept after a checkout, only synthetic data in public logs and reports, no contributor text in shell commands.
- **Git:** check the actual version on the runner against the safe minimum, not one exact version.
- **IDX1-R-03:** find the root cause, or stop. Compare the test counts per suite and explain every skip.
- **Trial:** 5 full passes in a row on one commit. Temporary pull requests must show that `gate` fails for a type error, a failing unit test, a failing integration test, and a skipped or cancelled job.
- **Documentation:** `gate` replaces manual runs only once the rule is active. macOS checks remain for some areas.
- **Settings are proposed, not applied:** require pull requests, `gate` and an up-to-date branch; no force push or deletion of `main`; no bypass for administrators; no required review; approval before workflows run for outside contributors.
- **Order after approval:** merge, enable the rule, then prove with a failing pull request that merging is blocked.
- **Stop after the trial.** No merge, no settings change, no Phase 08.
