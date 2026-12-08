# BOOT-001 independent review

Task / stage / date / revision:
- Task: BOOT-001
- Stage: Independent code, architecture, security and maintainability review
- Date: 8 December 2026
- HEAD: `44a61a0e4310d6a80f910ed4e3fa4d93c82309b3`
- Branch: `feat/boot-001-monorepo`
- Remote: `origin` = `Vruxak21/engineering-intelligence`

## 1. Executive summary

The implementation is a valid minimal monorepo bootstrap and introduces no database, queue, authentication, RAG, MCP, AI provider or domain package outside BOOT-001 scope. The three independent applications, loopback defaults and local-only runtime behavior are consistent with the approved plan.

This review confirms three existing failures: API development mode does not propagate startup failures to the pnpm/watch process; the favicon is missing; and the worker acceptance criterion incorrectly treats process-group `SIGTERM` on a pnpm wrapper as an application failure. The worker source and direct process exit cleanly within five seconds. No additional confirmed security, correctness or architecture defect was found in the reviewed bootstrap.

**Overall verdict:** Review complete; publication blocked pending resolution or approved clarification of the three existing findings.

**Finding count:** 1 Medium, 2 Low, 0 High/Critical.

## 2. Review scope and methodology

Reviewed the approved plan, implementation report, formal testing report, PRD, architecture, setup, testing, security, deployment, Git workflow and memory. Reviewed all BOOT-001 source, package manifests, workspace configuration, tests, CI and generated files. Compared Git branch, HEAD, status and remote identity with the implementation baseline.

Re-ran the existing Vitest suite under Node 24.23.0 and ran the dependency advisory command. Recorded the exact commands and exits below. No application fixes, dependency changes, runtime pin changes, staging, commits or publication actions were performed.

## 3. Git baseline

- HEAD equals the reported baseline: `44a61a0e4310d6a80f910ed4e3fa4d93c82309b3`.
- Current branch: `feat/boot-001-monorepo`.
- Origin: `Vruxak21/engineering-intelligence`.
- Working tree contains implementation and policy changes plus untracked files. The implementation was not staged or committed.
- `.gitignore` excludes `node_modules`, `.next`, `dist`, coverage, `.env`, `.env.*`, local data, imports, recordings and models while retaining `.env.example`.

## 4. Architecture review

The workspace has one private root and exactly three private applications: `@local/web`, `@local/api` and `@local/worker`. There are no `packages/*` implementation packages. This is appropriate for a minimal bootstrap.

The Next.js launcher, Fastify factory and worker entry point are independently invocable. The API factory does not start network resources, supporting isolated testing. The worker has no listener and has no dependency on the API or web process.

No PostgreSQL, pgvector, Prisma, pg-boss, Redis, ingestion, authentication, Ollama, RAG, MCP or meeting processing was introduced. The architecture remains consistent with local-first, no-paid-service operation.

## 5. Frontend review

The App Router layout and page are semantic and minimal. Metadata is appropriate to a development foundation. The page uses local Tailwind CSS and no system external font or remote asset reference. Next telemetry is explicitly disabled by the launcher.

The default hostname is `127.0.0.1` and the web port is validated before launch. `.env` loading is repository-root-relative, and shell variables retain precedence. The only confirmed frontend defect is the missing favicon, covered by finding F-003.

## 6. API review

The API factory owns a closed `/health` response schema and returns `{"status":"ok"}` with HTTP 200. The entry point binds only `127.0.0.1`, validates API_PORT and handles SIGINT/SIGTERM.

The shutdown path is idempotent and closes Fastify. Invalid configuration fails in production. Binding failures fail in production because no active listener remains after the listen rejection and `process.exitCode` is set.

Development is defective because `node --watch` watches the entry process rather than owning the startup status as the command-level process. Child exit codes do not terminate the watcher.

## 7. Worker review

The worker opens an interval as a keep-alive, prints a ready JSON event and clears the interval on SIGINT or SIGTERM. It is idempotent and exits without custom supervision. Direct source and compiled processes exit 0 under both signals and stop within five seconds.

The pnpm wrapper's negative process status under process-group SIGTERM is normal process-group termination semantics. It does not demonstrate orphaning or failed cleanup: the direct worker handles the signal, logs stopped and removes its interval.

**Recommended contract:** retain clean direct worker behavior and specify normal process-group SIGTERM status as wrapper behavior, not as an application failure. If operators require the package-manager command itself to exit 0 under group SIGTERM, require a justified supervisor test and add only minimal signal forwarding if it is operationally necessary.

## 8. Environment configuration review

`API_PORT` validates an exact decimal string, integer range and 1-65535 bounds. `WEB_PORT` uses equivalent bounds before Next starts. Empty values are rejected, shell values take precedence over the root `.env`, and `.env` loading is independent of working directory through the repository-relative URL.

The example file contains safe non-secret defaults. Real `.env` and `.env.*` files are ignored. No credential values are interpolated into output. The development and production web launchers share validation logic, while API development and production share `apiPort`.

## 9. Dependency and runtime review

The pinned direct toolchain and runtime are Node 24.23.0, pnpm 12.26.0, Next 16.5.1, React/React DOM 19.3.1, Fastify 5.12.8, Zod 4.6.7 and the reported TypeScript/test/lint dependencies. Engine and peer constraints are strict. The workspace uses frozen-lockfile installs, minimum-release-age strictness and no blanket script approvals.

No direct dependency known to the registry advisory service was reported at review time. The advisory command is not a complete security claim.

Official Node documentation shows 24.23.0 as the latest published Node 24 release at review time. Node announced that security releases for 24.x would be available on or shortly after 9 December 2026, but no newer compatible patch was published by 8 December. No runtime or dependency pin was changed.

**Recommended Node action:** recheck the official release directory immediately before publication; if a compatible security patch is published, obtain owner approval for a focused `.node-version`, `package.json`, lockfile and CI re-verification update.

## 10. Automated test review

The rerun produced 3 passing files and 20 passing tests. The health tests execute Fastify injection and assert exact JSON, content type and closed schema. Environment tests execute the web launcher for invalid values and directly test API range parsing. Worker tests measure readiness and each signal and clean up processes.

The suite does not falsely pass: assertions cover statuses, response shape and lifecycle events. It cannot cover pnpm process-group status as a service contract until that contract is intentionally specified.

Three broader acceptance failures remain because formal verification included browser assets and package-manager process semantics that unit tests do not exercise.

## 11. Code quality and maintainability

The implementation is small and responsibilities are clear. Fastify startup and web environment handling duplicate only bounded validation logic. No unnecessary abstraction or premature infrastructure package was found. Asynchronous startup and shutdown have explicit try/catch handling. `as any` and broad casts were not observed.

The API listen catch only sets `process.exitCode = 1`; in production this is sufficient once no handles remain, but development does not propagate because the watcher is a separate process. The shutdown catch reports an error but may not force exit if an underlying close failure retains handles.

## 12. Security and privacy review

No hardcoded credentials, secret-bearing logs or external runtime service calls were observed. Network bindings are loopback-only. The health endpoint is non-sensitive. `.env` files are ignored. The child process launchers do not use shell interpolation. CI credentials persistence is disabled and permissions are contents-read-only.

No destructive security test was performed. Bootstrap scope has no repository ingestion, ZIP, Git, AI or team authorization surface that would require the later threat-model controls.

## 13. AI instruction hierarchy review

`apps/web/AGENTS.md` was generated by Next.js and is enclosed with framework-specific generation markers. It instructs developers to read framework documentation and not remove the file or marker block. It does not grant publication, security or approval authority and does not conflict with root `AGENTS.md`.

Retain the file for Next 16.5.1 with the framework markers, as Next documentation and the generated file explicitly indicate that `next dev` re-adds it. The root instructions remain authoritative.

## 14. Generated-file review

`.gitignore` correctly excludes `.next`, `dist`, `node_modules`, coverage and local data. `apps/web/next-env.d.ts` is a Next-generated declaration file and should remain tracked by the project convention. It references generated `.next` route and parameter declarations, while `.next` remains ignored.

Next's generated `apps/web/AGENTS.md` is tracked implementation content and should remain. No build artifact or local application data was found outside ignored paths.

## 15. Git workflow review

The permanent policy is consistent across root instructions, `CONTRIBUTING.md`, the Git workflow document, the git-workflow skill and Copilot instructions: task branches, preserve user changes, scoped staging, meaningful Conventional Commits, secret detection and publication only at the approved checkpoint.

No contradictory destructive or premature-publish instruction was found. The workflow allows final automatic push/PR only after all authorized gates pass.

## 16. CI configuration review

The workflow is inactive by `.yml.disabled`. It has contents-read-only permission, credentials persistence disabled, a 15-minute timeout and a package-manager cache disabled. Third-party actions use full commit SHAs. Installation is frozen and quality/build commands are the documented root commands.

No secrets, deployment, hosted runner cost requirement or external caching was found. It must remain inactive until owner confirmation of free-runner eligibility.

## 17. Zero-cost and local-first compliance

BOOT-001 requires no paid account, external AI API, managed database, Docker daemon, Ollama, cloud storage or hosted service. The exercised web, API and worker paths run with installed dependencies and loopback listeners. Empty dependency-store installation requires registry/network access, but normal source build and runtime require no mandatory external service.

Existing hardware, electricity and internet for initial installation are external costs, but they are prerequisites for any local software and do not introduce a paid application service.

## 18. Existing failed acceptance criteria analysis

### BOOT-001-F-001: API development watcher does not fail fast
- **Severity:** Medium
- **Affected files:** [apps/api/package.json](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/api/package.json:7), [apps/api/src/main.ts](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/api/src/main.ts:21), [apps/api/src/main.ts](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/api/src/main.ts:25), [apps/api/src/main.ts](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/api/src/main.ts:30)
- **Expected:** Invalid configuration or initial binding failure exits nonzero and releases the watcher/process group.
- **Actual:** `node --watch` remains running after the child reports invalid configuration or binding failure.
- **Evidence:** Formal testing used test-owned ports and observed the watcher remaining alive; source uses `process.exit(1)` for invalid env and `process.exitCode = 1` after bind rejection.
- **Root cause:** Initial startup failure is not propagated from the watched child to the watcher or pnpm command.
- **User impact:** Operators may believe the API is unavailable and continue watching a stale process.
- **Recommended resolution:** Prevalidate configuration before entering watch mode or use a launcher that exits the watch command on initial child startup failure. In addition to child exit code, stop/release the watcher and propagate binding failure status.
- **Alternative resolution:** Owner-approved acceptance-contract change if hot reload is not required to fail fast, but this weakens the meaningful failure behavior.
- **Proposed regression tests:** Invalid port and occupied test port under `pnpm dev:api`; assert nonzero command exit, no listener and no orphaned watcher.
- **Blocks publication:** Yes.
- **Owner approval required:** Yes for implementation; contract change also requires approval.

### BOOT-001-F-002: Worker wrapper SIGTERM status
- **Severity:** Low
- **Affected files:** [apps/worker/src/main.ts](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/worker/src/main.ts:2), [apps/worker/src/main.ts](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/worker/src/main.ts:9), [apps/worker/package.json](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/worker/package.json:7), [tests/lifecycle.test.ts](/Users/vruxiee/Documents/Projects/engineering-intelligence/tests/lifecycle.test.ts:8)
- **Expected:** The application and package-manager contract must distinguish direct process status from process-group status.
- **Actual:** Direct worker exits 0 under both signals; pnpm group termination reports −15 under SIGTERM.
- **Evidence:** Formal testing and source inspection; no socket or process remained after termination.
- **Root cause:** Operating-system process-group SIGTERM terminates the pnpm wrapper and its children, not a worker-level nonzero exit.
- **User impact:** None if wrapper signal status is interpreted correctly; meaningful if deployment tooling requires every service command to exit 0.
- **Recommended resolution:** Clarify the worker acceptance criterion to cover direct application process status and cleanup rather than package-manager wrapper status. No application fix is required by current evidence.
- **Alternative resolution:** Add a minimal launch/signal-forwarding supervisor only if the owner confirms wrapper exit-zero is an operational requirement.
- **Proposed regression tests:** Direct and compiled worker signal tests plus a documented process-group test that asserts cleanup and distinguishes wrapper status.
- **Blocks publication:** Yes until the acceptance contract is approved or a justified wrapper fix is completed.
- **Owner approval required:** Acceptance-criterion clarification requires approval.

### BOOT-001-F-003: Missing favicon
- **Severity:** Low
- **Affected files:** [apps/web/app/layout.tsx](/Users/vruxiee/Documents/Projects/engineering-intelligence/apps/web/app/layout.tsx:5)
- **Expected:** Browser navigation has no favicon 404.
- **Actual:** Chrome requests `/favicon.ico`; no matching icon is supplied.
- **Evidence:** Formal testing Chrome network/console observation.
- **Root cause:** No icon or neutral favicon metadata/file is present.
- **User impact:** Browser console noise and limited favicon support.
- **Recommended resolution:** Add a neutral local icon through Next-supported metadata or a static local favicon. No branding decision is required.
- **Alternative resolution:** A neutral SVG icon or Next metadata icon, using only local assets.
- **Proposed regression tests:** Browser smoke test asserts no `/favicon.ico` 404 and no external origin request.
- **Blocks publication:** Yes under the formal acceptance matrix.
- **Owner approval required:** Fix approval, not branding choice.

## 19. New findings

No additional confirmed defects were found. The following items are recommendations, not new findings:
- Recheck the Node 24 security release after the December 9 window.
- Decide whether package-manager SIGTERM exit-zero is an operator contract.
- Retain Next-generated AGENTS and declaration files.

## 20. Severity summary

| Severity | Count |
|---|---:|
| Critical | 0 |
| High | 0 |
| Medium | 1 |
| Low | 2 |
| Informational | 3 |

## 21. Prioritized remediation plan

**Mandatory application fixes**
1. Fix API development fail-fast and initial binding propagation.
2. Provide a neutral local favicon.

**Acceptance-contract clarification**
1. For F-002, approve a contract that distinguishes direct application status from pnpm wrapper/process-group status.

**Security fixes**
- None confirmed.

**Dependency or runtime updates**
- No change now. Recheck Node 24 after the announced December 9 release window and seek approval before pinning.

**Generated-file policy**
- Retain `apps/web/AGENTS.md`; add `next-env.d.ts` to ignore rules and continue ignoring `.next` and build outputs.

**Documentation corrections**
- Clarify service exit-status semantics in SETUP and testing documentation after the owner decision.

**Optional improvements**
- Add browser asset smoke coverage.
- Add process-group API/worker command regression tests.

**Deferred work**
- Phase 02, database, ingestion, authentication and other product modules.

## 22. Recommended acceptance-contract changes

Add explicit wording for F-002:
- Direct worker source and compiled entry points shall handle SIGINT/SIGTERM, stop resources and exit cleanly.
- pnpm wrapper status under a process-group SIGTERM is package-manager/OS behavior and is not evidence of application cleanup failure.
- Cleanup acceptance requires ready, stopped, listener/process disappearance and five-second deadline evidence.

No owner-approved weakening is recommended for F-001 or F-003.

## 23. Proposed regression testing

- Start `pnpm dev:api` with invalid API_PORT and an occupied test-owned port; assert nonzero command exit and no orphan process.
- Browser smoke test loading `/` and asserting 200, CSS 200, no `/favicon.ico` 404 and only loopback origin traffic.
- Retain direct worker lifecycle tests and add explicit process-group wrapper interpretation.
- Retain existing 20 Vitest assertions.

## 24. Remaining uncertainties

- Exact release publication and patch version for Node 24 after 9 December 2026.
- Whether pnpm wrapper exit-zero under process-group SIGTERM is an actual deployment requirement.
- Cross-platform Linux and Windows behavior beyond the inspected macOS environment.
- Hosted CI execution remains not run.

## 25. Publication blockers

1. Accepted resolution or approved contract clarification for F-001.
2. Accepted resolution or approved contract clarification for F-002.
3. Accepted resolution for F-003.
4. Final review, approved fixes, affected regression tests, documentation and memory updates.
5. Final staged secret scan and immutable diff review.

## 26. Required owner decisions

1. Approve remediation of API development fail-fast behavior.
2. Approve either no worker application fix plus an explicit acceptance-contract clarification, or an operationally justified launcher fix.
3. Approve neutral favicon remediation.
4. Approve a Node runtime pin update only if an actual compatible security patch is published.
5. Approve progression to fixes and regression testing.

## 27. Recommended next stage

STOP. BOOT-001 remains in independent-review status. No application code or dependency changes should occur until the owner approves the remediation plan.

## Commands executed / exit codes / results

- `python3 scripts/check_setup.py` — exit 0; 15 skills found, missing 0, invalid 0.
- `fnm exec --using 24.23.0 pnpm test` — exit 0; 3 files passed, 20 tests passed.
- `fnm exec --using 24.23.0 pnpm audit` — exit 0; no known vulnerabilities found.
- `fnm exec --using 24.23.0 node --version` — exit 0; v24.23.0.
- `fnm exec --using 24.23.0 pnpm --version` — exit 0; 12.26.0.
- `git diff --check` — exit 0.
- `git diff --stat` — exit 0; implementation baseline patch plus existing task changes.
- Git status/inventory commands — exit 0; all expected tracked and untracked implementation files inventoried.

## Checks not run and why

- Hosted CI was not activated or dispatched because runner billing eligibility was not verified.
- Fresh remote clone of the unpublished task revision was unavailable and was not fetched or published.
- Linux/Windows runtime matrices were not run; review evidence is macOS ARM64 plus documented assumptions.
- License text was not exhaustively audited in this stage.
