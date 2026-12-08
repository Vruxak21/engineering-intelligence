# BOOT-001 formal verification · 8 December 2026

**Result: FAIL.** All five root quality commands passed. The API development watcher failed the fail-fast acceptance criterion, Chrome logged a favicon 404, and the worker launcher returned a signal status on group SIGTERM although the worker itself exited normally. Application fixes require approval.

## Baseline and scope

Phase 01, BOOT-001. Formal verification, Git workflow setup and memory updates were approved. The original main and fetched origin/main both pointed to 44a61a0e4310d6a80f910ed4e3fa4d93c82309b3 (0 ahead, 0 behind). Verified the origin identity as GitHub Vruxak21/engineering-intelligence and remote HEAD as main. The index was empty. Four tracked implementation documentation changes and untracked scaffold, plan, report and configuration files were preserved. The initial inventory also included apps/web/AGENTS.md with Next-generated text absent from the earlier implementation inventory. Its provenance should be reviewed before staging. Created feat/boot-001-monorepo at the same SHA. It has no upstream. No publication or reconciliation was performed.

Baseline commands included git status --short, git branch -vv, git rev-parse HEAD, git diff --cached --stat, git diff --stat, git ls-files --others --exclude-standard, sanitized git remote get-url inspection, git ls-remote --symref origin HEAD, git fetch --no-tags origin, git rev-list --left-right --count main...origin/main and git switch -c feat/boot-001-monorepo. Remote reads and branch creation exited 0.

macOS 26.6.2 arm64, 16 GiB installed per the implementation baseline. Shell Node 26.14.0. Verification used fnm exec --using 24.23.0 with Node v24.23.0 and pnpm 12.26.0. A fresh temporary directory received only files listed by git ls-files -co --exclude-standard -z. No existing node_modules, .env, .next or dist was copied. Frozen install used the local package store. A literal remote clone of the unpublished patch remains unavailable.

## Command evidence

Commands ran individually from the temporary root under the pinned runtime. Times are elapsed seconds including launcher overhead.

| Command | Exit | Seconds | Evidence |
|---|---:|---:|---|
| pnpm install --frozen-lockfile | 0 | 0.42 | 224 packages reused, fresh node_modules, lockfile accepted with supply-chain policy. Both copies have SHA-256 88507ea3f78164660d71abc245ad15f1997809c358a8b1a41c2a7d45004c2909. |
| pnpm -r list --depth 0 | 0 | 0.02 | Private root plus exactly web, api and worker. One root lockfile. |
| pnpm typecheck | 0 | 2.79 | Root tools, web route generation, all three package typechecks. |
| pnpm lint | 0 | 0.63 | Configured ESLint targets, zero warnings permitted. |
| pnpm format:check | 0 | 0.62 | Prettier accepted matched files. |
| pnpm test | 0 | 1.39 | Vitest discovered 3 files, 20 passed, 0 failed, 0 skipped. Health/schema, environment and worker signal assertions ran. |
| pnpm build | 0 | 1.99 | Next prerendered routes and wrote .next/BUILD_ID. API and worker produced dist/main.js. |
| pnpm audit | 0 | 0.42 | Registry reported no known dependency vulnerabilities. |
| python3 scripts/check_setup.py | 0 | — | 15 skills, no missing files or invalid headers. |
| gitleaks git --redact --no-banner . | 0 | — | Two commits, no findings. |
| gitleaks dir --redact --no-banner on a fresh source-only snapshot | 0 | — | Tracked and pending files, no findings at scan time. Rescan staged content before publication. |
| git diff --check | 0 | — | Tracked edits passed whitespace check. |

Observed direct versions matched the manifests and the implementation report. Next 16.5.1, React/DOM 19.3.1, Fastify 5.12.8, Zod 4.6.7, Tailwind and its PostCSS plugin 4.3.5, PostCSS 8.5.34, TypeScript 5.9.3, ESLint 10.16.0, typescript-eslint 8.74.0, Prettier 3.10.2, Vitest 4.1.12 and declaration packages Node 24.19.4, React 19.3.3, React DOM 19.3.0. Strict peers and engine checks were enabled. Workspace configuration contains no blanket install-script approvals or release-age exclusions.

## Acceptance matrix

Counts use one check per row. Unit assertions are counted separately. **18 PASS, 3 FAIL, 1 BLOCKED, 1 NOT RUN.**

| Check | Status | Evidence |
|---|---|---|
| Baseline, remote and task branch | PASS | Verified identity/default and zero main divergence before switching without stashing. |
| Clean-copy workspace install | PASS | Frozen install, correct discovery and unchanged lockfile. |
| Type checking | PASS | All apps and tools ran. |
| Lint | PASS | Root command succeeded. |
| Formatting | PASS | Root command succeeded. |
| Automated tests | PASS | 20/20. |
| Production compilation | PASS | Three outputs observed. |
| Web development and restart | PASS | HTTP 200, expected heading, local CSS 200 text/css, loopback listener, successful restart. |
| Browser console free of errors | FAIL | Headless Chrome reported GET /favicon.ico 404 on two page loads. |
| Browser asset/privacy baseline | PASS | DevTools Network observed only the loopback HTTP origin during sampled navigation. System font and local stylesheet in source. |
| API liveness and shutdown | PASS | 200 application/json and exact single-field payload. Both signals produced stopped event, released port and allowed restart. |
| Worker process lifecycle | PASS | Source and compiled processes announced ready and exited 0 under both signals within five seconds. No remaining process group or internet sockets observed. |
| Worker command normal exit under both group signals | FAIL | SIGINT returned 0; pnpm wrapper terminated by SIGTERM on both dev and production commands. |
| Combined development and restart | PASS | Labeled service output, worker readiness, both HTTP probes, released ports and disappearance of the process group. |
| Environment defaults, overrides and safe errors | PASS | Root .env and shell precedence observed. Both production commands rejected all invalid/occupied ports. |
| Development fail-fast on startup errors | FAIL | API watcher remained alive after both invalid and occupied ports. |
| Production startup and local operation | PASS | Built apps ran independently. Repeated HTTP checks and compiled-worker startup under loopback-only outbound policy. |
| Dependency/security and cost baseline | PASS | pnpm audit, redacted Gitleaks, ignored .env/dependencies, loopback results. No paid integration or domain infrastructure required. |
| Inactive CI configuration | PASS | Inspected permissions, full action SHAs, commands, timeout and trigger eligibility below. |
| Shared AI foundation and Git policy | PASS | Original skills retained, required files/header check passed. Root instructions and Copilot reference canonical policy. |
| Runtime pin on verification date | PASS | Published Node 24 listing showed 24.23.0. December 9 security update still announced. |
| Fresh remote clone of task revision | BLOCKED | Task branch is unpublished by instruction. Fresh source-copy install passed. |
| Hosted Linux CI execution | NOT RUN | Billing eligibility unverified; workflow intentionally inactive. |

## Runtime evidence and reproduction

In /private/tmp/boot001-verify-wiu2t_25 the harnesses were run with `fnm exec --using 24.23.0 python3 smoke.py` and `fnm exec --using 24.23.0 python3 extra.py`. They invoke pnpm dev:web, dev:api, dev:worker, dev, start:web, start:api and start:worker, each in an owned process group. Readiness used HTTP or the worker JSON event. lsof -nP -iTCP:<port> -sTCP:LISTEN -Fn verified 127.0.0.1. The baseline ports 3000 and 3001 were free. Signals to the group model terminal interruption and service-group termination. Negative return codes below are Python's signal encoding.

| Command | SIGINT, seconds / wrapper exit | SIGTERM, seconds / wrapper exit |
|---|---|---|
| pnpm dev:web | 0.038 / 0 | 0.076 / −15 |
| pnpm dev:api | 0.018 / 0 | 0.076 / −15 |
| pnpm dev:worker | 0.019 / 0 | 0.069 / −15 |
| pnpm dev | 0.053 / 0 | 0.076 / −15 |
| pnpm start:web | 0.009 / −2 | 0.076 / −15 |
| pnpm start:api | 0.018 / 0 | 0.068 / −15 |
| pnpm start:worker | 0.019 / 0 | 0.039 / −15 |

All groups above disappeared. HTTP listeners released their ports. Worker stop events were present. Direct `node apps/worker/src/main.ts` took 0.004 s for each signal. Direct `node apps/worker/dist/main.js` took 0.001 s for each. All four exited 0. The first socket probe failed to identify child PIDs by command text. A repeat using the actual child PID and lsof -nP -a -p PID -i returned no internet sockets for either worker. Source inspection found only the idle timer and lifecycle handlers.

Synthetic .env in the temporary root selected WEB_PORT=23100 and API_PORT=23101. With the file still present, shell ports 23102 and 23103 took precedence. Both combined runs returned correct HTTP/worker results. The harness exclusively created and removed its own .env. Production web and API rejected empty, synthetic-sentinel, 0, 65536, −1 and 3.5, exit 1 with expected variable-specific diagnostics and no sentinel disclosure. A test-owned occupied loopback socket produced exit 1 for both. Dev web also rejected the sentinel and collision. Dev API logged the error and entered watch mode awaiting edits; the harness stopped it after two seconds.

Chrome used a temporary profile and DevTools Network, Runtime, Page and Log events. The heading rendered and CSS loaded. The favicon was the observed browser error. Production offline reproduction used `fnm exec --using 24.23.0 sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' python3 offline.py`. The page, stylesheet, health endpoint and worker startup succeeded. No database, queue, Docker or model configuration was supplied. This verifies the exercised paths; browser traffic evidence is limited to the observation window.

## Security, CI and preservation

The Node project announced high-severity fixes on or after December 9. The published 24.x directory still listed 24.23.0 on December 8. Recheck before publication and request approval for a new pin once available. [Release directory](https://nodejs.org/download/release/latest-krypton/) · [Security announcement](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases)

The sole quality workflow ends in .yml.disabled. It references .node-version and pnpm 12.26.0, frozen install and the five verified quality commands. Standard ubuntu-24.04, 15-minute timeout, contents: read, persist-credentials: false, cache disabled, two full SHA references, no secrets or deployment. No hosted run was dispatched. The setup checker validates structure and header conventions; live Copilot/Codex skill discovery was outside this check. Existing architecture, completion ledger and Phase 02 scope were preserved. Next regenerated next-env.d.ts in the disposable copy. Review the generated web AGENTS.md and declaration-file policy before publication.

Created docs/technical/GIT_WORKFLOW.md and .agents/skills/git-workflow/SKILL.md. Updated AGENTS.md, Copilot instructions, CONTRIBUTING.md, implement-feature, review-code, update-project-memory and the setup checker. The canonical policy grants conditional standing authorization only at the publication checkpoint. No commit, push, PR, merge or release occurred.

## Findings and next gate

1. **API dev startup:** validate configuration before launching watch mode and propagate initial bind failures. Add command-level regression tests asserting exit status and released ports.
2. **Worker command exit semantics:** direct worker SIGTERM is clean. Decide whether the documented service entry point is the compiled Node process or the pnpm process group. If wrapper exit zero is required, implement and test signal forwarding and status handling at the supervisor boundary.
3. **Frontend console:** provide a local favicon or approved neutral icon metadata and repeat the browser check. No product branding decision is required to diagnose the 404.

Approve independent review next. Resolve accepted findings and rerun affected tests under a separate fixes approval. Publication remains ineligible pending those gates, final documentation, final diff and staged secret scan.
