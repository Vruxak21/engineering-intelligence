# Git workflow

Use GitHub Flow with one stable default branch and a short-lived branch for each task. Reuse that branch through planning, implementation, testing, review, fixes and documentation. Use feat/<task-id>-<description>, fix/<task-id>-<description>, docs/<description>, refactor/<description>, test/<description> or chore/<description>. Give concurrent implementers separate worktrees only with explicit authorization.

## Start and maintain a task

Inspect status including untracked files, the index, branch, baseline SHA, upstream and verified remote destination. Redact credentials. Discover the remote default branch, fetch when authorized and inspect ahead/behind counts. Fast-forward a clean baseline where appropriate. Stop on unexpected divergence or unrelated history. Preserve existing changes and distinguish their ownership before switching branches. Create or safely reuse the task branch. Inspect diffs regularly and stage only approved paths. Exclude secrets, local environment files, private imports, model weights, generated dependencies and local data.

## Publication checkpoint

Standing owner authorization applies when scope is satisfied, required tests, builds, quality and regression checks pass, independent review is complete, blocking review/security findings are resolved, documentation and memory are current, the final diff is reviewed, secret detection is performed and the approved publication checkpoint is reached. Record any unverified criterion and obtain explicit owner acceptance of an exception. Earlier stage approvals still apply.

1. Inspect final status, stage named task paths, inspect the staged diff and run secret detection on intended content. Use focused Conventional Commits of the form `<type>(<scope>): <description>`. Types include feat, fix, docs, test, refactor, perf, build, ci and chore. Describe actual changes. Record the task ID in the body or report where useful.
2. Hosted checks run on free standard runners (ADR 0011, confirmed by the owner on 27 December 2026). Before a push that changes a workflow, check that it adds no larger runner, secret or paid service. Stop if required checks cannot run. Never bypass them, and never rerun a failed check until its cause is known.
3. Push the task branch to the verified project remote, setting upstream if needed. Open a PR against the discovered default using gh when appropriate. Include implementation details, test results, security findings and known limitations. Verify branch protections, required checks, reviewer decisions and the permitted merge method.
4. Merge only after requirements are satisfied. Direct local merge and push require explicit repository policy and compliance with protections. Fetch and fast-forward the clean local default branch. Compare local and remote immutable SHAs. Record branch, task commit, PR URL, merge status/SHA and synchronization evidence in the PR or session handoff. Avoid self-referential documentation commits.
5. Stop at the last verified step on authentication failure, conflicts, new remote changes, protections or failed checks. Report actual observed results.

## What hosted checks replace

This applies **once the rule for `main` requires `gate`**. Until then, do the final run and the fresh-clone check by hand.

- A green `gate` on the final commit replaces the manual final run and the fresh-clone check. Cite the run instead of repeating it.
- Still needed: focused tests while working, independent review, owner approvals, speed measurements, checks against live services, and migrations of the owner's database.
- **Run the relevant suites on macOS as well** for changes to filesystem handling, process control, parser isolation, `dev:up`/`dev:down`, native dependencies or setup. Hosted checks cover neither macOS nor Linux ARM64.

## Separate permission

Force pushes, published history rewrites, destructive reset/clean, remote branch deletion, discarding or stashing unrelated work, overwriting conflicts, changing remote destinations or repository visibility require separate explicit authorization. Preserve credentials, branch protections and required checks. Never publish unverified changes to the stable branch or push to an unidentified destination. Tags, GitHub Releases, deployments and package publication require separate authorization.
