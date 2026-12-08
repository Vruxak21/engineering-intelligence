# BOOT-001 remediation

Task / stage / date / revision:
- Task: BOOT-001
- Stage: Approved remediation and regression testing
- Date: 8 December 2026
- HEAD: `44a61a0e4310d6a80f910ed4e3fa4d93c82309b3`
- Branch: `feat/boot-001-monorepo`

## 1. Executive summary

The approved BOOT-001 remediation is complete:

- F-001 is resolved through a minimal API development launcher that propagates initial startup failures while retaining Node hot reload.
- F-002 is resolved by the approved distinction between direct worker process status and pnpm process-group signal status.
- F-003 is resolved with a local Next-supported icon and an explicit `/favicon.ico` SVG fallback.

The complete local verification suite passes, with 30 automated tests, all three production builds and a clean source-copy install. Headless Chrome loads the page without favicon or asset errors. No new dependency or architectural change was introduced.

## 2. Approved remediation scope

Remediation was limited to F-001, F-002, F-003, relevant regression coverage and directly related documentation. The implementation does not introduce database, Docker, AI, authentication, MCP or Phase 02 functionality.

## 3. Original findings

- F-001: API development watcher remained alive after invalid or occupied-port startup failures.
- F-002: A process-group SIGTERM against pnpm was interpreted as a worker application failure instead of as package-manager signal behavior.
- F-003: Chrome observed `/favicon.ico` 404 responses.

## 4. Actual root causes

- Node `--watch` controls child restart behavior and does not terminate the outer watch command when the first child exits unsuccessfully.
- Process-group SIGTERM is delivered to pnpm and the worker; pnpm wrapper status is separate from direct worker cleanup status.
- No framework-supported icon metadata or local favicon route was present.

## 5. F-001 implementation details

Added `scripts/api.mjs` as the API development launcher.

The launcher:
- Loads the repository-root `.env` without overriding shell variables.
- Performs the existing decimal/1-65535 API_PORT validation before spawning.
- Spawns `node --watch src/main.ts` with explicit process pipes.
- Forwards child output to the pnpm command.
- Detects a machine-readable `startup_failed` event and terminates the owned watcher nonzero.
- Forwards SIGINT/SIGTERM and uses bounded cleanup.

Updated `apps/api/src/main.ts` to emit secret-safe `startup_failed` events for invalid configuration and listen failures. The listen catch closes Fastify before setting `process.exitCode = 1`.

Loopback binding remains `127.0.0.1`.

## 6. F-002 approved acceptance-contract clarification

Classification: **RESOLVED BY APPROVED CONTRACT CLARIFICATION**

The direct source and compiled workers handle SIGINT and SIGTERM, emit ready/stopped evidence and exit zero after cleanup. Shutdown remains within five seconds in direct lifecycle tests.

A pnpm wrapper interrupted by a process-group signal may report signal status. This is treated as intentional wrapper behavior, not evidence of a worker failure. Unexpected startup/runtime failures remain failures.

No custom worker supervisor was added and the worker implementation was unchanged.

## 7. F-003 implementation details

Added:
- `apps/web/app/icon.svg` for the Next framework-supported local icon route.
- `apps/web/app/favicon.ico/route.ts` to provide an explicit neutral `/favicon.ico` fallback.

Both routes return local SVG content and no external assets or packages. No final product branding was established.

## 8. Generated-file decisions

- `apps/web/AGENTS.md` is retained. It contains compatible Next.js framework guidance and does not override root approval or Git policies.
- `apps/web/next-env.d.ts` is ignored and not tracked. It is generated framework declaration content and is not manually edited.
- `.next`, `dist`, `node_modules`, real `.env` files and local data remain ignored.
- Next type generation and production build do not require recurring manual edits.

## 9. Files created and modified

Created:
- `scripts/api.mjs`
- `apps/web/app/icon.svg`
- `apps/web/app/favicon.ico/route.ts`
- `tests/api-lifecycle.test.ts`
- `docs/reports/BOOT-001-remediation.md`

Modified:
- `apps/api/package.json`
- `apps/api/src/main.ts`
- `tests/lifecycle.test.ts`
- `SETUP.md`
- `docs/technical/TESTING.md`
- `tasks/CURRENT_TASK.md`
- `docs/memory/HANDOFF.md`

## 10. Regression tests added

The suite now has 30 tests:
- Invalid, empty, out-of-range and sentinel API_PORT values.
- Test-owned occupied loopback port.
- Successful API hot reload and source restoration.
- API process cleanup under SIGTERM.
- Direct source worker SIGINT/SIGTERM.
- Compiled worker SIGINT/SIGTERM.
- Pnpm process-group worker SIGTERM contract.

## 11. Exact commands executed

- `fnm exec --using 24.23.0 pnpm install --frozen-lockfile`
- `fnm exec --using 24.23.0 pnpm typecheck`
- `fnm exec --using 24.23.0 pnpm lint`
- `fnm exec --using 24.23.0 pnpm format:check`
- `fnm exec --using 24.23.0 pnpm test`
- `fnm exec --using 24.23.0 pnpm build`
- `python3 scripts/check_setup.py`
- `fnm exec --using 24.23.0 pnpm audit`
- `gitleaks git --redact --no-banner .`
- Source-only `gitleaks dir --redact --no-banner <snapshot>`
- `git diff --check`

## 12. Automated test counts

- Current repository suite: 4 files, 30 tests, 30 passed.
- Clean source-copy suite: 4 files, 30 tests, 30 passed.
- Frozen install accepted supply-chain policies.
- Typecheck passed.
- Lint passed with zero warnings.
- Formatting passed.
- All three app builds passed.

## 13. Complete updated acceptance matrix

Compared with 23 formal acceptance rows: three failed rows are now passing and the worker row is clarified.

| Status | Count |
|---|---:|
| PASS | 21 |
| FAIL | 0 |
| BLOCKED | 1 |
| NOT RUN | 1 |

Blocked:
- Fresh remote clone remains blocked because the task revision is unpublished.

Not run:
- Hosted Linux CI remains inactive and unexecuted because billing eligibility was not authorized.

## 14. Runtime measurements

- Headless development smoke: page, icon and favicon all returned 200.
- Development API health: 200 JSON.
- Worker direct and compiled signal tests completed within five seconds.
- Test-owned API port and web port listeners were released after termination.

## 15. API hot reload evidence

The API lifecycle test started a test-owned valid port, observed initial listening, modified the source briefly and observed a second listening event. The test restored source and terminated the process group. It passed with no orphaned test server.

## 16. Browser verification evidence

Local Chrome headless verification on port 31997:
- `/` loaded with the expected heading.
- `/icon.svg` returned 200 `image/svg+xml`.
- `/favicon.ico` returned 200 `image/svg+xml`.
- No favicon 404 or asset error was observed in Chrome stderr.

Development and production HTTP smoke both returned 200 for the page and icon routes.

## 17. Production build and startup results

Production web, API and worker builds passed. Production web startup on test port 31996 returned:
- `/`: 200 `text/html`
- `/icon.svg`: 200 `image/svg+xml`
- `/favicon.ico`: 200 `image/svg+xml`

## 18. Security verification results

- pnpm audit: no known vulnerabilities.
- Repository Git gitleaks scan: no leaks.
- Source-only directory gitleaks scan: no leaks.
- Dependency advisory scanning does not establish complete security.
- Loopback-only API/web binding remains unchanged.
- Startup diagnostics contain no supplied secret values.
- No new dependency, external runtime call or CI privilege was introduced.

## 19. Node security release status

Authoritative Node 24 release listing still lists 24.23.0. No newer compatible Node 24 security patch was published at review time. The existing pin remains unchanged.

## 20. Dependency changes

No dependencies or package versions changed.

## 21. Zero-cost compliance

The remediated application remains local-first and requires no paid account, external AI API, database, Docker daemon or mandatory hosted service.

## 22. Remediation diff review

The diff is scoped to:
- API launcher and startup failure reporting.
- Neutral local icon assets.
- Lifecycle and API regression tests.
- SETUP and testing documentation.
- Required task/handoff memory.

No Phase 02 implementation or architectural redesign is present.

## 23. Unresolved issues

No confirmed remediation finding remains unresolved.

## 24. Deferred and unexecuted checks

- Fresh remote clone remains deferred until publication.
- Hosted Linux CI remains NOT RUN.
- Cross-platform Windows/Linux process-group behavior was not added beyond macOS local evidence.

## 25. Git branch and working-tree status

- Branch: `feat/boot-001-monorepo`
- HEAD: `44a61a0e4310d6a80f910ed4e3fa4d93c82309b3`
- No commit, push, merge or remote publication occurred.
- Existing implementation, reports and policy files remain preserved.

## 26. Publication blockers

No BOOT-001 remediation blocker remains. Final publication remains pending owner authorization for the final documentation and publication stage, plus final Git/secret/diff checks and the fresh remote-clone check.

## 27. Recommended next stage

WAIT for final documentation and publication-stage authorization. Do not mark BOOT-001 complete or publish until the owner approves the final stage.
