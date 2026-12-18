# UI-001 formal verification · 9 December 2026

**Verdict: FAIL. Publication is blocked.** The frontend renders without infrastructure, but a missing optional worker heartbeat is presented as a core outage. The mobile navigation can block desktop interaction after resizing. Eight planned-item labels fail WCAG AA in the expanded light sidebar. Two verification defects also need attention. The local Docker daemon was unavailable, so this run cannot certify the PostgreSQL-backed path.

## Scope and baseline

Phase 03.4 covers formal verification only. Branch `feat/ui-001-design-system`, HEAD `834e0311fc9d15d7fef2dd14356a374b629d90d5`, remote `Vruxak21/engineering-intelligence`. At capture there were 24 tracked modifications, 59 untracked files and no staged files. Tested source included the uncommitted frontend, implementation artifacts and pre-existing formal harnesses. SHA-256 inventory fingerprint **1950fea08056c48208432405fe868c56476e3a761c9746fc0d53cb939e211001**: in Git enumeration order, hash each path, NUL, and binary SHA-256 of its contents (`git ls-files -co --exclude-standard -z`). The copy excluded real environment files, ignored artifacts, installed modules and generated outputs. Additional measurements used disposable harnesses in that copy. Production source, owner configuration, historic screenshots and database volumes were preserved. Hosted CI remains disabled; no publication or independent review was performed.

## Execution record

Pinned Node 24.24.0 and pnpm 12.26.0. Commands ran from a source-only copy with loopback test services, fresh browser contexts, telemetry disabled and no development credentials. No model inference. Frozen installation reused the local package store and Prisma side-effects cache. The production build generated static shell routes and a dynamic same-origin status endpoint without a live backend. A subsequent instrumented build succeeded. A Node TCP monitor recorded HTTPS tooling connections, including a Next process contacting the npm registry; it saw no connections to the local infrastructure ports. This instrumentation does not cover native subprocess sockets.

| Command / configuration | Exit | Seconds | Result |
|---|---:|---:|---|
| gitleaks dir --redact=100 --no-banner . | 1 | 0.13 | 7 digest matches, triaged below |
| pnpm install --frozen-lockfile | 0 | 1.91 | Frozen install succeeded |
| pnpm db:generate | 0 | 0.39 | Generated Prisma client |
| pnpm test · no infra.env | 0 | 7.87 | 63/63 |
| pnpm test · synthetic unreachable infra.env | 1 | 6.83 | 62/63, worker wrapper failed |
| pnpm typecheck | 0 | 4.56 | Passed |
| pnpm lint | 0 | 0.89 | Passed |
| pnpm format:check | 0 | 0.72 | Passed |
| pnpm test:ui | 0 | 0.94 | 8/8 in jsdom |
| pnpm build | 0 | 3.27 | All three apps built |
| pnpm test:e2e | 1 | 19.45 | 6/8, two failures retained |
| pnpm test:integration | 1 | 0.39 | Docker socket absent before test execution, 0/20 executed |
| pnpm exec vitest run --config vitest.formal.config.ts | 0 | 0.46 | 9/9 |
| python3 verification/lifecycle-verification.py | 0 | 12.7 | 5/5 scenarios |
| python3 scripts/check_setup.py | 0 | 0.04 | Foundation checks passed |
| pnpm audit --audit-level low | 0 | 0.57 | No known vulnerabilities returned |

The original 59 Node, six component and five browser cases are implementation counts. The current suites also include four adapter tests, two provider tests and three formal browser cases. Repeating the adapter suite with console interception disabled passed 4/4; these are already included in the 63. The separate single-field readiness comparison failed one additional fixture assertion. The 30 viewport observations and five process scenarios are reported separately from test totals.

## Findings and proposed regression tests

| ID | Severity / blocks publication | Location and reproduction | Expected, observed, impact and proposed correction |
|---|---|---|---|
| UI-001-F-001 | Medium / yes | `tests/lifecycle.test.ts:89`, `apps/worker/package.json:7`, `apps/worker/src/main.ts:44`. In a source copy compare no infra.env with a synthetic .local/infra.env containing database and queue URLs pointing to unused loopback port 1. | The wrapper test intends to check signals. Its child inherits the environment and loads that file, enables DB initialization and fails before readiness. The first stdout line begins “Failed run”; the test attempts JSON parsing. No termination assertion is reached. Explicitly isolate the child’s infrastructure configuration while preserving wrapper signal assertions. Repeat with all three requested environment conditions. |
| UI-001-F-002 | High / yes | `apps/web/lib/api-client.ts:136`; compare `apps/api/src/readiness.ts:118`. Serve healthy required checks and only worker unavailable. | Real Fastify factory returned ready; adapter produced coreReady=false and overall unavailable. A stopped optional worker is presented as a core outage. Align required checks with backend policy, preserve the heartbeat warning and add a worker-only case to adapter and browser suites. |
| UI-001-F-003 | High / yes | `apps/web/components/shell/app-shell.tsx:92`, `apps/web/components/ui/sheet.tsx:50`. Open drawer at 375 px, wait for the dialog, resize to 1440 px. | Drawer content disappears but its overlay remains open; main is aria-hidden, body pointer-events is none and hit testing the desktop reaches the overlay. Close on breakpoint transition and restore focus to a visible destination. Assert pointer and keyboard access and that main becomes accessible after resize. |
| UI-001-F-004 | Medium / yes | `apps/web/components/shell/sidebar.tsx:196`. Light theme, expand Coming next. | Axe detected eight 10 px Planned labels at **4.18:1**, #71767c on #f3f5f6, below 4.5:1. Use a higher-contrast token or remove the opacity reduction. Rerun expanded-state scans in both themes. |
| UI-001-F-005 | Medium / yes | `tests/e2e/ui-001-formal.spec.ts:75` and :275. Run the computed-color test on light Overview. | The helper returns an unsupported-color sentinel of −1 for visible text and aborts before dark mode. Independent browser canvas sRGB measurements of the primary action are 6.24:1 light and 5.01:1 dark. Use browser color conversion with alpha compositing, assert selector coverage and retain an explicit unsupported-color failure. Test known ratios and both palettes. |
| UI-001-F-006 | Low / documentation checkpoint | `docs/reports/UI-001-implementation.md:8` and following. Inspect its repository links. | Absolute file URLs identify a local workstation and fail for other contributors. Use repository-relative links in an approved documentation pass. Check published Markdown for machine-specific URLs. |

## Browser, accessibility and design evidence

[Manifest and 48 screenshots](../design/reviews/UI-001/phase-03.4/README.md). Thirty captures cover all three routes at 1440, 1024, 768, 375 and 320 CSS pixels in both themes. Each used the production web server against an unreachable backend. All had a single h1, zero horizontal document overflow, zero tagged axe findings in those default states, no observed off-origin browser requests and no uncaught page errors. The additional 18 captures document navigation and dependency states. Image 18 uses real HTTP and a synthetic Fastify readiness provider. It is not PostgreSQL-backed evidence.

The expanded-sidebar axe failure is separate from the default-state sweep. Canvas measurements resolved Chromium's computed colors into sRGB and composited ancestor backgrounds. Desktop Overview heading measured 17.99:1 light and 16.60:1 dark. Primary action text measured 6.24:1 and 5.01:1. These measurements apply to those elements only. The comprehensive token-pair contrast test failed. Full focus-indicator, non-text control, hover and badge measurements remain open.

Keyboard probes verified menu opening with Enter, focus containment over 14 Tab presses, Escape restoration after the transition, and drawer closure on route selection. Browser history returned to Overview then moved forward to System status with the correct active navigation. Initial immediate observations of URL/focus were made before navigation or animation settled; the repeated checks waited for completion. System mode responded to dark/light OS changes. Screen-reader output, physical touch, first-paint theme flashing, OS high contrast and all controls at browser zoom have not been certified. Effective 320 CSS px reflow was exercised. Visual inspection of eight representative captures showed a consistent slate shell, grouped diagnostics and single-column mobile content. The light planned labels need correction. Owner visual approval remains pending.

## Adapter, dependency security and regression evidence

The adapter tests exercised origin precedence, strict loopback origin validation, disallowed credentials, URLs and redirects, malformed responses, valid degraded 503, aborted requests, stalled responses, cache behavior and secret-safe errors. Measured default deadline **4002 ms**. A separate check started compiled production Fastify and production Next without database URLs: /health returned 200 with status ok, /ready returned 503 with storage ready and database/queue unavailable, and the web adapter returned HTTP 200 with apiProcess=available and coreReady=false. Real Next → real Fastify HTTP with controlled readiness passed for ready, degraded and optional-AI-offline states. In a separate capability-by-capability run database, vector, queue and storage each drove core readiness false. Ollama and either model independently drove AI readiness false and left core ready. Only the worker case contradicted the backend. The shared-provider tests covered an initial shared request, polling suppression in a hidden document, stale retention and recovery, and out-of-order responses. They used controlled data and clocks.

The existing real-process harness verified injected queue, database and heartbeat cleanup failures. Backend optional timeout responses were 200 in 3003–3008 ms, required failures 503 in 3004–3007 ms, concurrent liveness 200 in 2–6 ms. These are API probe measurements, distinct from the frontend adapter deadline. Dev PostgreSQL and the isolated DB were unavailable through Docker. The ordinary-suite run with a reachable isolated DB, the 20 database regressions, and the browser path to real DB-backed readiness and recovery remain blocked. Ollama CLI exists; the default loopback version endpoint did not return a version. No model was downloaded. The previously published Alpine policy scan reported 0 Critical/High/Medium/Low and 1 Unknown. This stage did not rescan that image or repeat the data migration.

Installed dependency metadata retained strict peer/engine checks, strict release-age policy, Prisma engine-only build approval and Effect 3.22.1 override. Full low-through-critical pnpm audit returned no known vulnerabilities. Git history secret scan returned zero findings over 17 commits. Intended-source scan returned seven Sourcegraph-token-rule matches, all at Git revision references in UI-001-plan.md lines 7, 20, 21, 29 and 30. No rule was suppressed. Real env, backup and generated test outputs are ignored. Staged-content scanning and a fresh remote clone remain publication gates. Local package-cache reuse and a passing registry audit do not establish a cache-free build or comprehensive security. CI was inactive; no paid runner, service, license or cloud account was introduced.

Installed public frontend and test packages, versions and declared licenses:

- @axe-core/playwright 4.14.1 MPL-2.0
- @playwright/test 1.65.2 Apache-2.0
- @testing-library/dom 10.4.2 MIT
- @testing-library/jest-dom 6.9.1 MIT
- @testing-library/react 16.3.3 MIT
- @types/node 24.19.4 MIT
- eslint 10.16.0 MIT
- jsdom 31.0.1 MIT
- prettier 3.10.2 MIT
- typescript 5.9.3 Apache-2.0
- typescript-eslint 8.74.0 MIT
- vitest 4.1.12 MIT
- @radix-ui/react-dialog 1.3.1 MIT
- @radix-ui/react-dropdown-menu 2.2.1 MIT
- @radix-ui/react-separator 1.2.0 MIT
- @radix-ui/react-slot 1.5.0 MIT
- @radix-ui/react-tooltip 1.4.1 MIT
- class-variance-authority 0.7.1 Apache-2.0
- clsx 2.1.1 MIT
- lucide-react 1.85.0 ISC
- next 16.5.1 MIT
- next-themes 0.4.6 MIT
- react 19.3.1 MIT
- react-dom 19.3.1 MIT
- tailwind-merge 3.7.3 MIT
- zod 4.6.7 MIT
- @tailwindcss/postcss 4.3.5 MIT
- @types/react 19.3.3 MIT
- @types/react-dom 19.3.0 MIT
- postcss 8.5.34 MIT
- tailwindcss 4.3.5 MIT

## Acceptance matrix

The IDs below group related checks with the same result. A failing or unexecuted portion has its own row. Counts describe acceptance groups, not test cases or axe nodes.

| ID | Requirement and expected result | Verification and actual evidence | Status | Blocks |
|---|---|---|---|---|
| UI-A01 | Source under review matches approved branch and revision | Git identity and source fingerprint above | PASS | No |
| UI-A02 | Reproduce frozen install and production build without services | Clean source; static routes, all apps built and production web served | PASS | No |
| UI-A03 | No infrastructure calls during build | Build succeeded with no services; Node TCP probe saw HTTPS tooling traffic only; native socket tracing incomplete | BLOCKED | Evidence |
| UI-A04 | TypeScript, lint, format and setup | Four commands exit 0; UI-specific tsconfig includes component, adapter and browser tests | PASS | No |
| UI-A05 | Ordinary unit suite without infrastructure | 63/63 | PASS | No |
| UI-A06 | Ordinary suite independent of unreachable development configuration | 62/63; F-001 | FAIL | Yes |
| UI-A07 | Ordinary suite with isolated reachable database | Docker socket unavailable | BLOCKED | Yes |
| UI-A08 | Identity, local icon, empty state and planned work | Framework routes; component assertions, favicon, 404 and screenshots | PASS | No |
| UI-A09 | Direct routes, history, active navigation and reload | Browser sweep and settled Back/Forward check | PASS | No |
| UI-A10 | Collapsed navigation, persistence, disclosure and skip link | Desktop Playwright case passed | PASS | No |
| UI-A11 | Mobile dialog naming, focus containment, Escape and selection | Manual keyboard probe and baseline responsive case | PASS | No |
| UI-A12 | Open mobile drawer releases modal state on desktop | F-003, desktop main hidden behind overlay | FAIL | Yes |
| UI-A13 | System, Light, Dark, persistence and reduced motion | Browser and component checks, system media changed dynamically | PASS | No |
| UI-A14 | First-paint hydration, theme during refresh and every focus/hover state | No frame timing or exhaustive state measurements | NOT RUN | Evidence |
| UI-A15 | All 30 route/width/theme combinations reflow | Viewport measurements and screenshots, 0 overflow | PASS | No |
| UI-A16 | Neutral slate visual hierarchy | Eight captures inspected; owner signoff pending | BLOCKED | Owner |
| UI-A17 | Default-state automated accessibility | 30 scans with tagged rules, zero findings | PASS | No |
| UI-A18 | Expanded-state AA text contrast | F-004, eight nodes failed | FAIL | Yes |
| UI-A19 | Full computed contrast contract | F-005, sentinel failure; independent sample measurements above | FAIL | Yes |
| UI-A20 | Manual assistive-technology and exhaustive keyboard/zoom review | Tab, Escape and reflow evidenced separately; full audit incomplete | NOT RUN | Evidence |
| UI-A21 | Safe local adapter and sanitized responses | Node adapter suites exercise schema, origin, redirect, cancellation and sanitized messages | PASS | No |
| UI-A22 | Status fetch bounded and cancellable | Targeted suite 4/4; default observed 4002 ms | PASS | No |
| UI-A23 | Shared status lifecycle, polling, stale retention and recovery | 8/8 component tests including shared fetch and timer scenarios | PASS | No |
| UI-A24 | Required outages and independent optional model failures | Single-check HTTP fixture compared eight capabilities | PASS | No |
| UI-A25 | Optional worker accurately normalized | F-002, backend ready becomes core unavailable | FAIL | Yes |
| UI-A26 | Real HTTP frontend-to-Fastify transport | Browser pass using Fastify factory with injected readiness | PASS | No |
| UI-A27 | Live Alpine readiness, failure and recovery | Docker unavailable; synthetic HTTP did not exercise persistence | BLOCKED | Yes |
| UI-A28 | No external browser requests, local assets and safe stored preferences | Thirty offline captures, favicon test and settings inspection | PASS | No |
| UI-A29 | Synthetic private build value excluded from client assets | Rebuilt with server-only sentinel; 0 matches in all 21 .next/static files | PASS | No |
| UI-A30 | BOOT/INFRA formal and process contracts independent of DB | 9/9 formal, 5/5 process scenarios; unit API and worker baseline | PASS | No |
| UI-A31 | Retain queue, storage, role, backup and shutdown integration guarantees | Integration command exit 1 before test discovery; original 20 cases unexecuted | BLOCKED | Yes |
| UI-A32 | Audit, license and zero mandatory cost | Frozen metadata, low-severity audit, package licenses above | PASS | No |
| UI-A33 | Secrets, git integrity and inactive CI | Git diff check, history scan and source triage; no stages or remote writes | PASS | No |
| UI-A34 | Portable public documentation | F-006, historical report contains workstation paths | FAIL | Before publication |
| UI-A35 | Render-boundary fallback under an induced error | 404 tested; unexpected render failure not induced | NOT RUN | Evidence |
| UI-A36 | Fresh remote clone and staged-content secret verification | Deferred to authorized publication checkpoint | NOT RUN | At publication |

**Totals:** 21 PASS, 4 NOT RUN, 6 FAIL, 5 BLOCKED.

## Gate

Independent review requires owner approval. Prioritize worker/core semantics, modal breakpoint cleanup, contrast and the worker fixture. Request a test-owned Docker-capable environment for the blocked regression and live-browser rows. The owner should review the screenshots after accessibility corrections. Fixes, dependency changes, CI, publication and Phase 04 remain pending.
