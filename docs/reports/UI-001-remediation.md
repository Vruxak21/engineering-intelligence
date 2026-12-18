# UI-001 Phase 03.6 — remediation, accessibility hardening and regression verification

- Task: `UI-001` · Branch: `feat/ui-001-design-system` · Base revision: `834e0311fc9d15d7fef2dd14356a374b629d90d5`
- Date: 14 December 2026 · Runtime: Node `24.24.0`, pnpm `12.26.0`, Chromium via Playwright `1.65.2`
- Inputs: [UI-001 review](UI-001-review.md) (findings F-001–F-007), [testing report](UI-001-testing.md), [implementation report](UI-001-implementation.md), [plan](UI-001-plan.md). Those reports are preserved unchanged apart from the dated reconciliation note added to the plan header.
- Nothing has been staged, committed, pushed or merged. No Phase 04 work was done.

## 1. Executive summary

All seven review findings are **RESOLVED** in the working tree, each with regression tests and browser or live evidence. The four approved safeguards are implemented and tested: strict timestamps, a server-only boundary, a 64 KiB body limit, and status freshness.

The worker heartbeat is now optional, as in the Fastify `/ready` policy. Contradictory upstream evidence can no longer produce an all-clear. The mobile drawer releases its modal state at the desktop breakpoint. "Planned" labels pass contrast in both themes. The contrast helper is replaced by a browser-native measurement that reports unmeasurable paint explicitly.

Final clean-copy results, all with exit 0:

| Suite | Result |
|---|---|
| Node suite, condition A | 116/116 |
| UI components | 29/29 |
| Playwright | 17/17 |
| Formal | 9/9 |
| Lifecycle scenarios | 5/5 |
| Isolated PostgreSQL integration | 20/20 |
| Live Next → Fastify → PostgreSQL | 5 scenarios plus health contract |

The comprehensive contrast matrix measured 522 pairs with 0 failures. Axe recorded zero violations across the checked states.

**Publication is not ready:**

1. `pnpm install --frozen-lockfile` fails the pnpm 12 supply-chain policy on lockfile entries already on `main` (A02).
2. The same per-run policy check makes the unmodified `tests/api-lifecycle.test.ts` time out intermittently (conditions A and B in the working tree).
3. Owner visual approval, manual assistive-technology review, and publication-only checks remain open.

## 2. Approved remediation scope

The owner authorized the following work in Phase 03.6:

- F-001 to F-007.
- Strict status timestamps.
- An explicit `server-only` boundary.
- Bounded upstream bodies.
- Status freshness and refresh behaviour.
- Permanent regression tests.
- Three-condition ordinary-suite runs.
- Live PostgreSQL-backed verification.
- Accessibility checks: axe, contrast, keyboard, target size, reflow and zoom.
- Clean-source reproducibility and build independence.
- Security scans and a focused diff review.
- Screenshots, the reconciled acceptance matrix, this report, and memory updates.

The following were excluded and were not changed:

- Prisma migrations, schema, roles, volumes, the PostgreSQL image.
- Queue retry policy, heartbeat semantics, the Fastify readiness policy, secure storage, development credentials.
- Dependencies, CORS and proxy behaviour, hosted CI, Git publication, Phase 04.

## 3. Actual Git baseline

- **Branch and HEAD:** branch `feat/ui-001-design-system`, HEAD `834e0311fc9d15d7fef2dd14356a374b629d90d5`, matching `main`'s INFRA-001 completion record. Nothing was staged at the start or at the end.
- **Working tree at session start:** 110 untracked files plus the tracked modifications from the UI-001 implementation.
- **Source fingerprint mismatch:** the review's fingerprint method gave `59da78f6…` for that tree, excluding the review report. The review recorded `de26426c…`.
- **Earlier unattributed edits explain the mismatch.** Several files had been modified after the review (timestamps 9 December 23:41) and before this session: a partial remediation draft in `api-client.ts`, `status-types.ts`, `app-shell.tsx`, `sidebar.tsx`, the status components, `tests/lifecycle.test.ts`, the adapter tests, the formal spec, and `UI-001-implementation.md` (link conversion). No record identifies who made them. This phase kept and built on that draft, and every change is verified here.
- **Snapshot:** a full copy of the session-start tree was kept outside the repository for comparison.
- **Untracked count at the end:** 135 untracked paths, including the phase-03.6 evidence.

## 4. F-001 resolution — worker fixture environment isolation · RESOLVED

**Cause.** The `pnpm dev:worker` wrapper test ran in the repository. The worker's dev script loads `../../.local/infra.env` and `../../.env`, so the developer's unreachable database configuration switched the child into database mode, and it emitted `startup_failed`.

**Fix in `tests/lifecycle.test.ts`:**

- The wrapper test now runs in a test-owned temporary workspace. It contains copies of `package.json`, `pnpm-workspace.yaml` and `apps/worker/package.json`, plus a symlink to `apps/worker/src`.
- The test asserts that the workspace has no `.local/infra.env` or `.env`.
- It asserts that stderr never contains `startup_failed`.
- All four direct worker spawns, and the wrapper, use an environment stripped of `DATABASE_URL`, `QUEUE_DATABASE_URL`, `MIGRATION_DATABASE_URL` and `SHADOW_DATABASE_URL`.

**Evidence (section 16):**

- Under condition B (synthetic unreachable `.local/infra.env`), the worker lifecycle tests passed.
- A negative control reproduced the original failure: `pnpm dev:worker` in the non-isolated tree emitted `startup_failed`, `cleanup_failed` and `stopped`.

## 5. F-002 resolution — worker treated as required · RESOLVED

**Fix.** `isCoreReady` (`apps/web/lib/status-types.ts`) now checks only `REQUIRED_CHECKS` (database, pgvector, queue, storage), matching Fastify. `deriveOverallStatus` (`apps/web/lib/api-client.ts`) reports a ready core with an inactive worker as `degraded`, with the message "Core infrastructure ready. Background worker unavailable…".

The UI presents this as:

- Header: "Core ready · Worker inactive".
- Banner: a warning, "Core infrastructure ready · Background worker unavailable".
- Diagnostics: the worker row is labelled "(optional)", with a footnote that a heartbeat shows recent activity only.

**Evidence:**

- Unit tests for the normalization.
- The real-adapter browser test (worker mode).
- The live worker-stopped scenario (section 18).

## 6. F-003 resolution — modal drawer across the breakpoint · RESOLVED

**Fix.** `apps/web/components/shell/app-shell.tsx` listens to `matchMedia("(min-width: 64rem)")` and closes the drawer when the desktop layout applies. When it closes for that reason, focus moves to the desktop sidebar's current-page link (`a[aria-current="page"]`), falling back to the first link.

**Evidence (section 20):** the browser test covers open → widen → close, the release of `aria-hidden`, `pointer-events` and the scroll lock, pointer and keyboard access afterwards, the focus target, and a 768 px tablet round trip.

## 7. F-004 resolution — Planned-label contrast · RESOLVED

**Fix.** The 0.8 opacity was removed from the "Planned" labels in `sidebar.tsx`. This was part of the earlier draft and is kept unchanged.

**Evidence.** Measured in Chromium with the disclosure open:

| Theme | Before (reconstructed with 0.8 opacity) | After | Requirement |
|---|---|---|---|
| Light | 4.20:1 (#71767c on #f3f5f6). The review measured 4.18:1. | **6.78:1** (#50565d on #f3f5f6) | 4.5:1 |
| Dark | 5.29:1 (#7e8389 on #04070a) | **7.86:1** (#9da2a9 on #04070a) | 4.5:1 |

All eight labels pass in both themes, and axe with the disclosure open reports no violations.

## 8. F-005 resolution — computed-colour contrast helper · RESOLVED

**Fix.** The new `tests/e2e/contrast.ts` converts every computed colour through the browser itself: `color-mix(in srgb, X 100%, transparent 0%)` yields `color(srgb r g b / a)` for any CSS colour space, including `lab()` and `oklch()`. It then:

- composites backgrounds from the nearest opaque ancestor, including group opacity;
- returns `indeterminate` for gradients, filters and blend modes, and `unsupported` for colours it cannot parse;
- returns `missing` for absent selectors, unless they are declared `inapplicable`;
- uses the 3:1 large-text and non-text thresholds;
- measures focus rings from the outline or the outermost solid box-shadow ring.

The formal spec (`ui-001-formal.spec.ts`) now uses this helper.

**Defect found and fixed during this phase:** the pass/fail decision used the two-decimal rounded ratio, so 2.995:1 would have passed. It now uses the unrounded ratio and reports `exactRatio` alongside.

**Evidence:** reference values, unsupported and indeterminate controls, and a 522-pair matrix (section 22).

## 9. F-006 resolution — non-portable documentation links · RESOLVED

- The 12 machine-local URLs in `UI-001-implementation.md` were already converted to repository-relative links in the tree at session start (earlier draft).
- This phase scanned all tracked and untracked Markdown and found three more absolute workstation-path link targets in the committed `docs/reports/BOOT-001-review.md`. Only the link targets were converted; the findings text is unchanged.
- Two relative links in the session-start `STATE.md` and `HANDOFF.md` pointed to a non-existent `../../design/…` path; both were corrected.
- A validator resolved all 149 relative links (with `:line` suffixes removed) from each file's directory and found 0 broken after the fixes.
- One remaining occurrence, `/private/tmp/boot001-verify-…` in the BOOT-001 testing report, is prose describing historical evidence, not a link, and is left as written.

## 10. F-007 resolution — contradictory readiness shown healthy · RESOLVED

**Fix.** `fetchBackendStatus` returns a verified `readiness` only when all of the following agree:

- the HTTP status (`200` if and only if core is ready);
- the aggregate (`ready` if and only if core is ready);
- the required checks.

Otherwise the snapshot is `reason: "inconsistent_response"`, `overallStatus: "unknown"`, `readiness: null`.

**Contract enforcement.** The snapshot schema refinement enforces the same invariants, so the browser rejects a contradictory snapshot even if it arrives directly. One rule was rejected during development: treating optional-check combinations as contradictory hid verified core readiness. It was removed before it reached any tests.

**Evidence:** section 19.

## 11. Timestamp-validation safeguard

`statusTimestampSchema` accepts only ISO-8601 UTC timestamps with millisecond precision that round-trip exactly through `Date.prototype.toISOString`. Tests cover:

- a valid timestamp;
- malformed and non-canonical timestamps (offsets, missing milliseconds, impossible dates).

On the client:

- Timestamps more than 5 s in the future are treated as aged out (clock-skew tolerance).
- Timestamps that cannot be parsed are also treated as aged out.

## 12. Server-only boundary safeguard

`apps/web/lib/api-client.ts` begins with `import "server-only"`.

- **Negative build:** a disposable client component importing the adapter failed the Turbopack build with "You're importing a module that depends on "server-only" into a React Client Component". The page was then removed.
- **Sentinel build:** a build with `API_ORIGIN=http://127.0.0.1:39871` found 0 of 21 `.next/static` files containing `39871`, `API_ORIGIN`, `readBoundedText`, `MAX_STATUS_BODY_BYTES` or the loopback validation message.
- **Positive control:** 2 server files contain the adapter internals.
- **Runtime-only origin:** no build output contains the origin value itself, which confirms the origin is read at runtime by the dynamic route.

## 13. Response-body limit safeguard

`MAX_STATUS_BODY_BYTES = 65536`. Real bodies are far smaller: `/health` is 15 bytes and `/ready` about 220 bytes. `readBoundedText`:

- rejects a declared `Content-Length` above the limit before reading;
- counts the bytes actually read and cancels the stream on overflow;
- rejects invalid UTF-8;
- cancels the reader when the deadline or the caller aborts, including when the abort happened before reading began (an edge found in self-review and fixed).

Validated bodies are re-emitted from the schema, so unknown upstream fields are dropped. A test with a secret-shaped extra field asserts this. Tests also cover:

- exactly 65536 bytes accepted, 65537 rejected;
- a bodiless small response;
- an oversized `Content-Length`;
- an endless stream;
- a stalled body that ignores abort (the adapter cancels it itself, and `cancelled === true` is asserted);
- caller cancellation.

## 14. Status freshness and refresh verification

The policy:

- A snapshot is current for 60 s from `checkedAt` (lease).
- A one-shot timer fires at the exact expiry, and a periodic interval remains as backup.
- After expiry, every surface shows "Status stale", every row shows "(last known)", and the banner turns neutral with the prefix "Last known:".
- Error states keep last-known titles ("Last known: Local API process is offline").
- A failed refresh records the latest attempt separately from the last success: "Latest attempt at X. Showing last-known results from Y."
- A valid offline snapshot replaces an older healthy one.

Tests in `tests/web/status-remediation.test.tsx` cover:

- still current at 60 000 ms and stale at 60 002 ms, with no new request;
- future-timestamp policy;
- a non-JSON body;
- rejection of a contradictory snapshot;
- live-region stability across three automatic polls (zero mutations);
- abort and timer cleanup on unmount (`vi.getTimerCount() === 0`).

The fresh-context review found that the lease previously expired up to 15 s late, at the next periodic tick, and that the test had pinned that behaviour. Both were corrected.

## 15. Exact files created and modified

The baseline is the session-start tree; the full UI-001 diff against `main` is larger.

**Product code:**

- Created: `apps/web/lib/status-view.ts`.
- Modified:
  - `apps/web/lib/api-client.ts`
  - `apps/web/lib/status-types.ts`
  - `apps/web/components/system/status-provider.tsx`
  - `apps/web/components/system/status-dashboard.tsx`
  - `apps/web/components/system/overview-readiness-card.tsx`
  - `apps/web/components/system/settings-view.tsx`
  - `apps/web/components/shell/app-shell.tsx`
  - `apps/web/components/theme/theme-selector.tsx` (arrow-key roving radio group)

**Tests:**

- Created:
  - `tests/e2e/contrast.ts`
  - `tests/e2e/ui-001-remediation.spec.ts`
  - `tests/web/status-remediation.test.tsx`
- Modified:
  - `tests/e2e/ui-001-formal.spec.ts`
  - `tests/e2e/ui-001.spec.ts` (screenshots now go to `test-results/`)
  - `tests/web-api-adapter.test.ts`
  - `tests/web-adapter-formal.test.ts`
  - `tests/web/components.test.tsx`
  - `tests/lifecycle.test.ts`

**Documentation:**

- Created:
  - `docs/reports/UI-001-remediation.md`
  - `docs/design/reviews/UI-001/phase-03.6/` (20 PNG files and `README.md`)
- Modified:
  - `docs/technical/ARCHITECTURE.md`
  - `docs/technical/TESTING.md`
  - `docs/technical/SECURITY.md`
  - `docs/design/UI_UX.md`
  - `SETUP.md`
  - `docs/reports/BOOT-001-review.md` (3 link targets)
  - `docs/reports/UI-001-plan.md` (reconciliation note)
  - `docs/memory/STATE.md`
  - `docs/memory/HANDOFF.md`
  - `docs/memory/LESSONS.md`
  - `tasks/CURRENT_TASK.md`

**Not modified:**

- `apps/web/app/api/system/status/route.ts`
- `apps/api/**`, `apps/worker/**`, `packages/**`
- migrations, infrastructure
- `package.json`, `pnpm-lock.yaml`

## 16. Worker fixture isolation evidence

- **Condition B** (clean copy with a synthetic `.local/infra.env` pointing every database URL at `127.0.0.1:1`): the Node suite excluding `api-lifecycle` passed 108/108, including all worker lifecycle tests.
- **Negative control:** in the non-isolated tree, the same configuration made `pnpm dev:worker` emit `startup_failed`.
- **Condition C:** the worker heartbeat table had 0 rows before and 0 after the full suite. So no test worker connected to the reachable database. The positive control (a real worker) created 1 row within 3962 ms.
- **Limitation:** the `existsSync` checks in the test confirm the absence of the files but do not by themselves observe the child's mode. The condition B and C evidence above is what demonstrates isolation.

## 17. Three-condition ordinary-suite results

| Condition | Environment | Result |
|---|---|---|
| A — no infrastructure configuration | Clean copy, no `.local` | **116/116**, exit 0 (final code). The earlier run in the same session was also 116/116. |
| A — working tree | Owner's real `.local/infra.env` present but unreachable; full parallel run | 110–113/116. 3–6 `tests/api-lifecycle.test.ts` cases timed out at 5 s; the other 108 passed. |
| B — unreachable loopback configuration | Clean copy, synthetic `infra.env` | 114/116 (exit 1). The 2 failures are `api-lifecycle` timeouts; 108/108 when that file is excluded. An earlier B run in this session was 115/115 (before the unknown-field test was added). |
| C — reachable isolated PostgreSQL | Test-owned Alpine container with migrations applied | **115/115**, exit 0, 11.8 s. Run before the final test addition; not rerun. |

**`api-lifecycle` timeouts.** The file is unmodified BOOT-001 coverage. It spawns `pnpm dev:api`, and with this lockfile every pnpm invocation runs a supply-chain verification that fails and takes about 3.5–5 s before the script starts.

- Run alone, the file passed 8/8 in the working tree but failed 1/8 (A) and 2/8 (B) in the clean copy.
- With pnpm's pre-run verification disabled for that diagnostic process only, it passed 8/8 under both A and B.
- So the cause is a timing margin rather than the infrastructure configuration.

Changing these BOOT-001 test timeouts was outside the approved scope; see section 43.

## 18. Optional worker live verification

The live harness provisioned an invocation-owned Compose project, `engineering-intelligence-uiverify-cba58d6e10cc` (label verified), using the hardened Alpine image. It applied migrations (exit 0) and ran the compiled Fastify API, a real worker and the production Next build. Ollama pointed to an unused loopback port.

`GET /health` returned 200 `{"status":"ok"}`.

| Scenario | Fastify `/ready` | Adapter | Header | Banner |
|---|---|---|---|---|
| Healthy, Ollama absent | 200 ready | core true, AI false, available | Core ready · AI offline | Core workspace ready · Optional AI unavailable |
| Worker stopped (heartbeat removed in 5 ms by graceful shutdown) | 200 ready, worker unavailable | core true, degraded | Core ready · Worker inactive | Core infrastructure ready · Background worker unavailable |
| Database paused | 503 degraded after 3002 ms | core false, unavailable | Core unavailable | Required infrastructure attention needed |
| Database recovered (manual refresh) | 200 | core true, degraded (worker still stopped) | Core ready · Worker inactive | warning |
| Worker restarted | 200 | core true, available | Core ready · AI offline | informational |

No all-clear appeared in any degraded scenario, and there were no off-origin requests.

Teardown removed the project's container and volume. Owner containers (including unrelated ones) and all development and rollback volumes were unchanged.

## 19. Contradictory response verification

**Unit and formal tests:**

- HTTP 503 with a `degraded` aggregate and all checks ready;
- HTTP 200 with a `degraded` aggregate;
- HTTP 200 `ready` with a failed required check;
- health 500 with a valid readiness response;
- an unexpected field;
- a contradictory snapshot delivered straight to the client.

Each yields `inconsistent_response` (or `invalid_response`) with `unknown` status, and no all-clear.

**Browser, real adapter with synthetic loopback upstreams:** 10 modes × 2 themes.

| Mode | Header |
|---|---|
| healthy | Environment ready |
| worker | Core ready · Worker inactive |
| ollama | Core ready · AI offline |
| database | Core unavailable |
| contradictory (503 + all ready) | Status inconsistent |
| mismatch200 | Status inconsistent |
| healthFail | Status inconsistent |
| invalidJson | Status unverified |
| oversized | Status unverified |
| offline | API offline |

The Overview core row matched the diagnostics row in every mode, and no request left the origin. See screenshot 15.

## 20. Modal transition browser evidence

Test: `F-003 drawer releases modal state across breakpoint transitions`. Earlier spikes showed the close happens within 28–106 ms after the resize; the test polls until the desktop is interactive. It covers:

- **Resize patterns:** 768 px, the 1023 → 1024 px boundary, desktop → mobile, repeated transitions, and resizing while the drawer opens and closes.
- **375 → 1440 px while open:** no `[role=dialog]` remains, `main` is not `aria-hidden`, `body` pointer events and scroll are restored, the sidebar link is clickable and Tab moves to a visible desktop control.
- **Focus after the close:** focus lands on the current page's desktop link (checked on `/settings`).
- **Ordinary mobile use:** Escape and route selection still restore focus to the trigger.

Screenshots 10 and 11 show this.

## 21. Before-and-after contrast measurements

See section 7 for the Planned labels.

**Lowest-margin measured pairs after remediation:**

| Pair | Theme | Ratio | Threshold |
|---|---|---|---|
| Overview secondary-action boundary (`#5c6168` on `#0e1217`) | dark | 3.0049:1 | 3:1 non-text |
| Auto-refresh button boundary | light | 3.09:1 | 3:1 |
| Auto-refresh button boundary | dark | 3.16:1 | 3:1 |

The dark secondary boundary passes with only 0.005 to spare, so a later token change could push it below threshold. The review's formal heading and primary-action samples are unchanged (headings 18.01:1 light; primary 6.22:1 light).

## 22. Comprehensive contrast-helper verification

- **Reference test:** the helper reproduces known values:
  - black on white 21:1, and identical colours 1:1;
  - alpha and group opacity at the expected half-contrast;
  - a transparent element over black;
  - `lab()` and `oklch()` black at 21:1;
  - the large-text threshold of 3;
  - a #767676 border at 4.54:1 non-text.

  It returns `indeterminate` for a gradient backdrop, `missing` and `inapplicable` for selectors, and `null` conversion for an unparseable colour. Filter and blend-mode handling exists in the code but has no reference fixture.
- **Matrix test:** 522 measured pairs, 0 `indeterminate`, 0 `unsupported`, 0 failures, across both themes on Overview, status (success, warning, info, error, unknown and offline states, plus stale), settings, hover states, the collapsed-rail tooltip and every focus ring.
- **Formal spec:** collects both themes before asserting. Its `unknown` badge is declared inapplicable because no state in that spec renders it; the remediation matrix measures it.

## 23. Automated accessibility results

`@axe-core/playwright` ran with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `wcag22aa` and recorded zero violations (`AXE_VIOLATIONS_RECORDED=[]`). States covered in both themes:

- Overview, collapsed and expanded;
- the drawer with its disclosure open;
- settings;
- status: ready, AI offline, worker inactive, core unavailable, inconsistent, unverified, API offline and stale;
- the live real-adapter worker and contradictory states.

The original 30 default-state scans from Phase 03.4 remain historical evidence.

## 24. Manual accessibility results and limitations

**Automated keyboard test:**

- Each Tab stop has a visible focus indicator with at least 3:1 contrast; Shift+Tab works.
- The skip link moves focus to `main`.
- The disclosure, sidebar toggle, navigation, refresh, auto-refresh switch and theme menu work.
- Theme radio cards use arrow keys with wrap-around and a single tab stop. This was a new Low defect: the radio group previously had no arrow-key support. It is fixed.

**Target size:** checked against WCAG 2.5.8, including its spacing exception for small inline text links.

**Reflow:** checked at 320 × 568, 640 × 400 and 320 × 200 CSS px (equivalent to 400% zoom), with no horizontal scrolling. Browser zoom was emulated through viewport size.

**Not performed:**

- screen-reader testing (VoiceOver, NVDA, JAWS);
- Windows high-contrast or forced-colours review;
- testing on real touch devices.

These need a person and are **NOT RUN**.

## 25. Theme and hydration results

From a temporary probe (deleted after use):

- **Manual change during a held request:** switching to Dark while a status request was held pending applied `dark` immediately.
- **Persistence:** the choice persisted across reload. Storage holds `localStorage.theme` only; there are no session-storage keys and no cookies.
- **System mode:** follows the OS colour-scheme changes in both directions.
- **Reduced motion:** no element ran a transition or animation longer than 10 ms.
- **Before hydration:** with all 12 `/_next/static` JS chunks blocked, the document still had class `dark` and `color-scheme: dark`, so the inline theme script applies before hydration.

Frame-level flash timing on other devices was not measured.

## 26. Responsive viewport results

**30 combinations** (1440, 1024, 768, 375 and 320 px × `/`, `/status`, `/settings` × light and dark):

- 0 px horizontal document overflow;
- exactly one `h1`;
- the theme class matches the requested scheme.

The probe flagged the "Open navigation menu" button at 1440 and 1024 px. It is `lg:hidden` (`display: none`) and excluded from sequential focus, so this was a probe false positive. The Tab-walk test independently confirms every Tab stop is visible.

## 27. Actual PostgreSQL-backed integration

- `pnpm test:integration` passed **20/20** (exit 0, 37.9 s) in the clean copy. It uses its own lock, a unique Compose project and dynamic ports.
- The live harness (section 18) exercised pause and recovery against real PostgreSQL.
- Owner Docker containers and volumes were compared before and after each run and were unchanged.

## 28. Existing infrastructure regression results

| Check | Result |
|---|---|
| Formal infrastructure | 9/9 |
| `python3 verification/lifecycle-verification.py` | 5/5 scenarios PASS. Optional-dependency outage gave 200 in about 3004–3007 ms; required outage gave 503 in about 3004–3006 ms. |
| `scripts/check_setup.py` | exit 0 |
| Integration | 20/20 |
| BOOT-001 worker and API lifecycle tests | Pass, except the `api-lifecycle` timing issue in section 17 |
| `GET /health` contract | Unchanged |
| `/ready` semantics | Unchanged |

## 29. Timeout and cancellation measurements

These used a real loopback HTTP upstream (`node:http`) and the production adapter with the default 4000 ms deadline, on Node 24.24.0. The harness was temporary and has been deleted.

| Case | Max time | Result | Open sockets after 250 ms |
|---|---|---|---|
| Healthy | 13 ms | none / available | 2 (idle keep-alive) |
| `/health` delayed 6 s | 4003 ms | inconsistent_response (readiness answered, health did not) | 0 |
| `/ready` delayed 6 s | 4003 ms | timeout | 0 |
| Both delayed | 4004 ms | timeout, API unavailable | 0 |
| `/ready` body stalls | 4004 ms | timeout | 0 |
| `Content-Length` 10 MiB | 4 ms | invalid_response | 1 (idle) |
| Endless stream, no length | 5 ms | invalid_response | 1 (idle) |
| Caller cancels at 100 ms | 102 ms | timeout | 1 (idle) |
| Valid 503 degraded | 5 ms | none, core unavailable | 2 (idle) |
| 5 sequential | 2 ms | none | 4 (idle pool) |
| 10 concurrent healthy | 11 ms | none | 20 (idle pool) |
| 10 concurrent stalled | 4003 ms | timeout | 0 |

Every request ended within the deadline plus 4 ms. Aborted and stalled connections were closed. Idle sockets belong to undici's keep-alive pool and close on its idle timeout.

Two behaviours are noted for the owner (not defects):

- A caller cancellation is reported with the reason `timeout`.
- A health timeout alongside a valid readiness response is reported as `inconsistent_response`.

## 30. Clean-source reproducibility

A clean copy was built from `git ls-files -co --exclude-standard` (no `.local`, no build output), reusing a prepared `node_modules`. After the final edits it was re-synced and verified byte-identical for every non-image file.

**`pnpm install --frozen-lockfile` FAILED** (exit 1, `ERR_PNPM_LOCKFILE_RESOLUTION_VERIFICATION`):

- **Ten Next 16.5.1 packages** fail `MINIMUM_RELEASE_AGE_VIOLATION`. They were published 7 December 2026 12:52–13:04 UTC, against a 7-day policy. This is time-limited and should clear after about 13:05 UTC on 14 December.
- **`prisma@7.10.1`** fails `TRUST_DOWNGRADE`: 7.9.0 was published from GitHub Actions, while 7.10.x was published by a different publisher identity. This persists.
- **Both entries are already on `main`** at `834e031`; UI-001 did not introduce them.
- **No policy was relaxed.** Every pnpm script prints the failure and continues using the existing `node_modules`.

All other steps passed with the final code (see section 32).

## 31. Build independence

- The web build ran under a process-scoped macOS `sandbox-exec` profile that denies all outbound IP connections except localhost, and denies the Docker socket. Both `next build` and the package wrapper `node scripts/web.mjs build` exited 0 and produced the same route table: static `/`, `/settings`, `/status`, `/_not-found`, `/icon.svg`, and dynamic `/api/system/status`.
- Control: `curl https://registry.npmjs.org/` inside the same profile failed to connect.
- No global firewall was changed.
- Status is fetched only at runtime, so builds make no infrastructure calls.

## 32. Exact executed commands and exit statuses

All commands ran with Node 24.24.0. Clean-copy logs were kept outside the repository.

| Command (clean copy unless noted) | Exit | Seconds |
|---|---|---|
| `pnpm install --frozen-lockfile` | **1** | ~4 |
| `pnpm db:generate` | 0 | 8.92 |
| `pnpm typecheck` (final) | 0 | 7.66 |
| `pnpm lint` (final) | 0 | 4.23 |
| `pnpm format:check` (final) | 0 | 4.12 |
| `pnpm test` — A (final) | 0 | 10.74 |
| `pnpm test:ui` (final) | 0 | 4.83 |
| `pnpm build` (final) | 0 | 8.40 |
| `vitest run --config vitest.formal.config.ts` | 0 | 0.38 |
| `python3 scripts/check_setup.py` | 0 | 0.04 |
| `E2E_WEB_PORT=3120 pnpm test:e2e` (final) | 0 | 42.65 |
| `python3 verification/lifecycle-verification.py` | 0 | 12.86 |
| `pnpm test` — B | **1** | 15.53 |
| `vitest run --exclude tests/api-lifecycle.test.ts` — B | 0 | 6.86 |
| `vitest run tests/api-lifecycle.test.ts` — B alone | **1** | 30.33 |
| `vitest run tests/api-lifecycle.test.ts` — A alone | **1** | 29.53 |
| Same with pre-run verification disabled for the process, A and B (diagnostic) | 0 / 0 | 28.8 / 28.6 |
| `pnpm test:integration` | 0 | 37.90 |
| `API_ORIGIN=http://127.0.0.1:39871 pnpm --filter @local/web run build` (sentinel) | 0 | 5.87 |
| `sandbox-exec -f deny-net.sb next build` / `node scripts/web.mjs build` | 0 / 0 | 3.25 / 2.49 |
| Live harness, condition C `pnpm test` | 0 | 11.8 |

**Working tree:**

| Command | Exit | Result |
|---|---|---|
| `tsc --noEmit` on `apps/web`, `tsconfig.web-tests.json`, `tsconfig.tools.json` | 0 | |
| `eslint --max-warnings 0` | 0 | |
| `prettier` | 0 | |
| `vitest run` | 1 | 110/116; `api-lifecycle` timeouts |
| `vitest run --exclude tests/api-lifecycle.test.ts` | 0 | 108/108 |
| `vitest run tests/api-lifecycle.test.ts` | 0 | 8/8 |
| `vitest run --config vitest.web.config.ts` | 0 | 29/29 |
| `E2E_WEB_PORT=3110 playwright test` | 0 | 17/17 |
| `gitleaks git --redact` | 0 | |
| `gitleaks dir --redact` | 1 | Triaged in section 35 |
| `pnpm audit --audit-level low` | 0 | |
| `git diff --check` | 0 | |

## 33. Final unit, component and browser test totals

These are automated test counts, kept separate from the acceptance groups in section 40.

| Suite | Result |
|---|---|
| Node and adapter suite | 116 tests (clean copy A: 116/116) |
| Component suite | 29/29 |
| Playwright | 17/17: 5 primary, 3 formal, 9 remediation |

## 34. Formal and process verification totals

| Check | Result |
|---|---|
| Formal infrastructure | 9/9 |
| Process lifecycle scenarios | 5/5 |
| Isolated integration | 20/20 |
| Live scenarios | 5/5 plus `/health` contract |

## 35. Dependency and security scan results

- **Dependency changes:** none. `package.json` and `pnpm-lock.yaml` are unchanged in this phase.
- **`pnpm audit --audit-level low`:** "No known vulnerabilities found".
- **gitleaks 8.30.1 `git` (17 commits):** no leaks.
- **gitleaks `dir`:** 28 hits, all triaged.
  - 8 in tracked reports are `sourcegraph-access-token` matches on 40-hex git commit IDs (`834e031`, `775ae32`, `9e01307`, `9e9a6a0`), each confirmed with `git cat-file -t` → `commit`. These are false positives, and no rule was suppressed.
  - 12 are in ignored `apps/web/.next/**` server files: generated preview and server-action keys, not under `.next/static`.
  - 8 are in the owner's ignored `.local/*.env`.
  - None of these files is tracked.
- **Client bundle:** the sentinel check passed (section 12).
- **Browser storage:** only the `theme` preference.
- **Off-origin requests:** none, in every browser run.
- **`git diff --check`:** clean. Two trailing-space hard line breaks in the unchanged, untracked `UI-001-DESIGN-PROPOSAL.md` are intentional Markdown.
- **Supply-chain policy:** the frozen-install failure in section 30 is a finding for the owner, not something to bypass.

## 36. Remediation diff review

I reviewed the diff against the session-start snapshot myself. Then a fresh-context review agent, given the code but not my conclusions, reported no High defects. Its confirmed findings were all fixed:

- the lease expired up to 15 s late (Medium);
- last-known error titles were worded as current (Low);
- the breakpoint-close focus target ignored `aria-current` (Low);
- test gaps:
  - a stalled-body test that could not fail;
  - a route test that shared port 3999 and inherited `API_ORIGIN`;
  - no unknown-field stripping test;
  - direct worker spawns that inherited database URLs.

My own later review added:

- the pre-aborted signal guard in `readBoundedText`;
- the exact-ratio contrast threshold.

No High or Medium defect remains open in the remediation diff.

## 37. Actual reviewer independence

The second reviewer was the same model in a fresh context, not an independent person or team. This does **not** count as independent sign-off. Independent human review remains an owner decision (section 43).

## 38. Updated screenshot inventory

See `docs/design/reviews/UI-001/phase-03.6/`: 20 PNG files plus a [manifest](../design/reviews/UI-001/phase-03.6/README.md) giving route, viewport, theme, data source (live, real adapter or mocked) and observations for each. No contact sheet was produced.

Historical directories were confirmed byte-identical to the session-start snapshot: implementation images in `../design/reviews/UI-001/`, `formal/`, and `phase-03.4/`. Routine Playwright runs now write to `test-results/`.

## 39. Owner visual approval status

**BLOCKED.** I inspected the changed states (worker inactive, inconsistent, stale, database paused and the breakpoint close) and they look consistent with Direction A. Visual acceptance belongs to the owner and has not been given.

## 40. Final reconciled acceptance matrix

| Group | Status | Evidence / note |
|---|---|---|
| A01 Source matches branch and revision | PASS | Branch and base `834e031` verified. The working tree includes the remediation and an earlier unattributed draft (section 3). |
| A02 Frozen install and production build | **FAIL** | Production build passes. Frozen install fails pnpm policy on lockfile entries from `main` (section 30). |
| A03 No infrastructure calls during build | PASS | Network-denied sandbox builds succeeded (section 31). |
| A04 Typecheck, lint, format, setup | PASS | All exit 0 (final). |
| A05 Ordinary suite without infrastructure | PASS | Clean condition A 116/116. Intermittent `api-lifecycle` timeouts are tracked under A02/section 41. |
| A06 Independent of unreachable config | PASS | F-001 fixed; B 108/108 excluding the timing-limited file; that file passes 8/8 with verification off. |
| A07 Reachable isolated database | PASS | Condition C 115/115, heartbeats 0 → 0. |
| A08 Identity, icon, empty state, planned work | PASS | Unchanged; screenshots. |
| A09 Routes, history, active navigation, reload | PASS | Primary spec 5/5. |
| A10 Collapse, persistence, disclosure, skip link | PASS | Primary and remediation keyboard tests. |
| A11 Mobile dialog naming, containment, Escape | PASS | F-003 test, reopen at mobile. |
| A12 Drawer releases modal on desktop | PASS | F-003 resolved (section 20). |
| A13 Theme modes, persistence, reduced motion | PASS | Section 25. |
| A14 First paint, theme during refresh, focus and hover | PASS | Pre-hydration with JS blocked; held-request theme; every Tab-stop ring and the hover matrix. Frame-level flash timing not measured. |
| A15 30 combinations reflow | PASS | Section 26. |
| A16 Visual hierarchy sign-off | **BLOCKED** | Owner approval required. |
| A17 Default-state axe | PASS | Zero violations. |
| A18 Expanded-state AA contrast | PASS | F-004: 6.78:1 / 7.86:1. |
| A19 Full computed contrast | PASS | F-005: 522 pairs, 0 failures. |
| A20 Manual assistive technology, keyboard, zoom | **NOT RUN** | Automated keyboard, reflow and zoom passed. Screen-reader and forced-colours review not performed. |
| A21 Safe adapter, sanitized responses | PASS | Unknown fields stripped; server-only. |
| A22 Fetch bounded and cancellable | PASS | Section 29, ≤ 4004 ms. |
| A23 Shared lifecycle, polling, stale, recovery | PASS | Section 14. |
| A24 Required outages, optional model failures | PASS | Real-adapter modes plus live database pause. |
| A25 Optional worker normalized | PASS | F-002 (sections 5 and 18). |
| A26 Real HTTP frontend-to-Fastify | PASS | Live harness. |
| A27 Live Alpine readiness, failure, recovery | PASS | Section 18. |
| A28 No external requests, local assets, safe storage | PASS | Zero off-origin requests; `theme` only. |
| A29 Private build value excluded from client | PASS | 0 / 21 static files. |
| A30 BOOT/INFRA formal and process contracts | PASS | 9/9, 5/5. |
| A31 Infrastructure integration guarantees | PASS | 20/20. |
| A32 Audit, licence, zero mandatory cost | PASS | Audit clean; no dependency changes. |
| A33 Secrets, Git integrity, inactive CI | PASS | Section 35; only `quality.yml.disabled` exists. |
| A34 Portable documentation | PASS | F-006 (section 9). |
| A35 Render-boundary fallback | PASS | Persistent induced fault showed the safe fallback without the secret; Retry recovered. |
| A36 Fresh remote clone and staged scan | **NOT RUN** | Publication checkpoint only. |
| A37 Contradictory data never all-clear | PASS | F-007 (section 19). |

**37 groups: 33 PASS, 1 FAIL (A02), 1 BLOCKED (A16), 2 NOT RUN (A20, A36).** No waiver was applied.

## 41. Remaining defects

| Severity | Defect | Notes |
|---|---|---|
| Medium (pre-existing, publication blocker) | The lockfile fails the pnpm 12 `minimumReleaseAge` (Next 16.5.1, time-limited) and `trustPolicy` (`prisma@7.10.1`, persistent) checks. | Frozen install fails, and nested pnpm commands spend about 3.5–5 s in verification. |
| Low (pre-existing test fragility) | `tests/api-lifecycle.test.ts` uses the default 5 s timeout for nested `pnpm dev:api` startup. | Intermittent timeouts while the verification above runs. |
| Observation | The dark secondary-action boundary is 3.0049:1. | Passes with minimal margin. |

## 42. Remaining unexecuted checks

- Screen-reader, forced-colours and real touch-device review (A20).
- Owner visual review (A16).
- Fresh remote clone, staged-content secret scan and remote CI (A36, publication only).
- Condition C was not rerun after the final test additions (115/115 before adding one test).
- Frozen install was not retried after the release-age window, which should clear about 13:05 UTC.
- No contact sheet was produced.

## 43. Owner decisions still required

1. **`prisma@7.10.1` trust downgrade:**
   - verify the publisher change and accept it explicitly;
   - pin to a version that passes;
   - or otherwise resolve it.
   Then retry the frozen install after the Next release-age window. The policy should not be weakened.
2. **`api-lifecycle` timeouts:** whether to give `tests/api-lifecycle.test.ts` an explicit per-test timeout (a BOOT-001 test change, outside this phase's scope).
3. **Visual approval** of the phase-03.6 screenshots.
4. **Manual assistive-technology review:** whether it is required before publication, or accepted as a documented limitation.
5. **Independent human review:** whether it is required.
6. **Unattributed edits:** whether to accept the earlier draft edits found at session start (section 3) as part of this change.
7. **Error-reason wording:** whether a caller cancellation should keep the reason `timeout`.

## 44. Zero-cost compliance

- No paid service, cloud API, hosted inference or new dependency was introduced.
- Every check ran locally against loopback services and invocation-owned containers.
- No model was downloaded or run.

## 45. Git and CI status

- Branch `feat/ui-001-design-system`, HEAD `834e0311fc9d15d7fef2dd14356a374b629d90d5`.
- Nothing staged, committed, pushed or merged; no pull request.
- Hosted CI is inactive (`.github/workflows/quality.yml.disabled` only).

**Left running:** a pre-existing `next-server` on port 3100, started 9 December and not by this phase. Tests used ports 3110 and 3120 instead.

## 46. Publication-readiness verdict

**NOT READY.** The remediation itself is complete and verified, but publication remains blocked by:

- the lockfile supply-chain policy failure (A02, owner decision 1);
- owner visual approval (A16);
- the open manual assistive-technology decision (A20);
- publication-only checks (A36).
