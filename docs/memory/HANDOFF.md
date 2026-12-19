# Handoff

**ING-001 complete and published (19 December 2026); Phase 04 complete.** Implementation `d3e002aa026b2eb50d3af0415235c5ba01e1a0be` on `feat/ing-001-public-repo-import`, PR [#6](https://github.com/Vruxak21/engineering-intelligence/pull/6) squash-merged as `2c8cb45d208fcaecdbef3b15bf767a2c29cdac08`; local and remote `main` synchronized at that SHA (tree identical to the implementation commit). Fresh remote-clone verification of `d3e002a` passed: cache-free frozen install, build, typecheck, lint, format, setup, audit (no known vulnerabilities), unit 414 passed + 1 skipped ×3, UI 53/53, formal 9/9, Playwright 19/19, integration 51/51 with patched Git 2.56.1 (first integration attempt interrupted by a session end, rerun passed). Staged secret scan: one known commit-ID false positive only. Owner approved the visuals. 0 Critical/High/Medium findings open; deferred Info/Low items ING-R-* are in the backlog. Owner setup actions: rewrite the storage ownership marker as version 2 (`SETUP.md`), set `GIT_BINARY` to a patched Git, apply the three ING-001 migrations with `pnpm db:migrate:deploy`. Phase 05 not started; needs planning approval.

### Previous checkpoint (publication readiness)

**ING-001 review remediation complete and verified (18 December 2026). Stopped before publication approval.**

- All 8 Medium review findings (A-1 to A-4, C-1 to C-4) and the approved Low findings (A-5, A-7, B-1 to B-7, C-5 to C-10) are resolved, with regression tests.
- A fresh-context review of the corrections found 1 High (FR-1: non-UTF-8 path escaping retained 448 MiB for 8 MiB of paths; now 4.3 MiB) and 9 Low/Info items; all are fixed except Info items deferred to the backlog (ING-R-*).
- New migration `20261218140000_ing_001_app_role_grants` (B-2), verified on upgrade from `main` with the default and a custom app role.
- Results: unit 414 (+1 opt-in skip) ×3, UI 52, formal 9, Playwright 19 (+1 skip), integration 51/51 ×6, real-stack E2E ×3, fresh frozen copy (build, A/B/C ×3), audit clean, gitleaks only the known false positive.
- **Owner action:** the existing development data directory needs its storage marker rewritten as version 2 (`SETUP.md`); until then the worker reports `marker_outdated` or `storage_not_empty` and imports are disabled.
- Branch `feat/ing-001-public-repo-import`, uncommitted. Nothing committed, pushed or merged; Phase 05 and ING-002 not started.

[Remediation report, section 8](../reports/ING-001-remediation.md) · [Review](../reports/ING-001-review.md)

### Previous checkpoint (formal code review)

**ING-001 formal code review complete (18 December 2026). Not ready for publication: 8 Medium findings need owner decisions. No Critical or High findings.**

- All remediation verification is complete: real-stack E2E ×3 (`claimed` then `verified`), condition C ×3, upgrade from `main` with both migrations, and the publishable tree.
- Medium findings:
  - A-2: the process guard fails open for non-ASCII storage paths;
  - A-3: an ambiguous publication commit failure deletes the published snapshot directory, and an unchanged re-import never repairs it;
  - A-1: a restored or copied database keeps the same installation id;
  - A-4: discovery memory is not bounded;
  - C-1 to C-4: UI stale responses, hidden polling errors, and no live announcements.
- 13 Low findings. Recommended before publication: A-1 to A-3 and C-1 to C-4; for A-4, fix it or lower `IMPORT_MAX_TREE_ENTRIES`.
- Branch `feat/ing-001-public-repo-import`, uncommitted. Nothing committed, pushed or merged; Phase 05 and ING-002 not started.

[Review](../reports/ING-001-review.md) · [Remediation report](../reports/ING-001-remediation.md)

### Previous checkpoint (remediation)

**ING-001 remediation complete in the working tree (18 December 2026). T-01 and F-01 to F-04 are resolved, with regression tests. Three Docker-dependent re-verifications are pending because the Docker daemon stopped. Formal code review not started.**

**State:**

- Branch `feat/ing-001-public-repo-import` from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`. Uncommitted; nothing staged, committed or pushed.
- Patched Git 2.56.1 at `/opt/homebrew/bin/git`; `/usr/bin/git` 2.50.1 preserved. Set `GIT_BINARY=/opt/homebrew/bin/git` for real imports.
- New migration `20261218130000_ing_001_storage_ownership` (`app.installation`). The owner's existing data directory will not be claimed automatically if it holds repository data: imports and cleanup stay disabled until the marker is written (`SETUP.md`, Repository storage ownership).

**Fixes:**

- T-01: `.gitignore` `/imports/`; `tests/publishable-tree.test.ts` guards against recurrence.
- F-01: unknown body fields, unknown or repeated query parameters and bodies on GET or DELETE → 400 at Fastify and Next.js.
- F-02: process-table guard (fresh snapshot per signal, Git only, non-Git blocks, fail closed) and a 15 s quiet period. Residual risk: PID recycling within one snapshot-to-signal gap.
- F-03: storage marker bound to `app.installation`; no destructive step on unverified ownership; non-empty storage never claimed.
- F-04: final counters flushed; received bytes from the pack files.
- The raw SQL data layer and the other documented deviations are approved, subject to formal review.

**Results:** typecheck, lint, format, unit 391 (+1 opt-in skip) ×3, UI 38, formal 9, Playwright 19 (+1 skip), integration 46/46 ×2 (run 1 failed and was fixed; run 4 was interrupted), fresh frozen install with build, A ×3 and B ×3, audit clean, gitleaks only a known false positive.

**Pending (needs Docker):** real-stack E2E ×3, condition C ×3, the upgrade-from-`main` migration check with both migrations.

[Remediation report](../reports/ING-001-remediation.md) · [Testing report](../reports/ING-001-testing.md) · [Implementation report](../reports/ING-001-implementation.md) · [ADR 0006](../decisions/0006-repository-import.md)

### Previous checkpoint (formal testing)

**ING-001 formal testing complete (18 December 2026). Not ready for publication: High finding T-01 is open. Awaiting owner decisions and approval for formal code review.**

**State:**

- Branch `feat/ing-001-public-repo-import` from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`. Uncommitted; nothing staged, committed or pushed.
- Patched Git 2.56.1 is installed at `/opt/homebrew/bin/git` (Homebrew, owner-authorized). `/usr/bin/git` 2.50.1 is preserved. Set `GIT_BINARY=/opt/homebrew/bin/git` for real imports.

**Results:**

- Git advisory verified against official sources. The gate's version list is correct. The release date (2026-10-26) and the CVE-2026-111760 scope (not recursive-only) were corrected in the documents.
- Migrations: additive from empty and from `main`; least-privilege grants; no Prisma drift.
- Isolated pipeline (real PostgreSQL, pg-boss, patched Git): 44/44 ×4. Measured: cancel to Git exit ≤ 1,041 ms; retry; crash recovery; atomic publication; lease-blocked deletion.
- Real browser E2E against PostgreSQL, API, worker, Git and GitHub ×3; live GitHub test ×3.
- Unit 371 (+1 opt-in skip) ×12, including conditions A, B and C ×3 each in a fresh frozen install. UI 38, formal 9, Playwright 19 (+1 opt-in skip).
- Audit clean; gitleaks only the known false positives; Trivy 0 vulnerabilities and 0 secrets.

**Open findings:**

- **T-01 (High):** the unanchored `.gitignore` rule `imports/` hides 3 import route handlers from Git. Proposed fix: anchor it as `/imports/`. Needs approval.
- F-03 (Medium): orphan-storage sweep risk if `EI_DATA_DIR` is shared across databases.
- F-01 (Low): unknown body fields are stripped, not rejected.
- F-02 (Low): an orphaned Git process runs about 6 s after a worker SIGKILL.
- F-04 (Low): final progress counters are not written for fast imports.

**Fixed this stage:** test isolation in the integration config (`fileParallelism: false`). Test maintenance for the intended UI changes.

[Testing report](../reports/ING-001-testing.md) · [Implementation report](../reports/ING-001-implementation.md) · [Plan](../reports/ING-001-plan.md) · [ADR 0006](../decisions/0006-repository-import.md)

### Previous checkpoint (implementation)

**ING-001 implementation complete in the working tree (18 December 2026).** All four plan corrections were implemented with regression tests. Deviations are listed in the implementation report (raw SQL instead of Prisma models, snapshot directories named by snapshot ID, derived repository status, and others).

### Previous checkpoint

**UI-001 complete and published (18 December 2026); Phase 03 complete.** Implementation `a2d319edb131e75269505663370a376f071502a5` on `feat/ui-001-design-system`, PR [#4](https://github.com/Vruxak21/engineering-intelligence/pull/4) squash-merged as `f291e6dfedc34e0cd947eebf80f75015b25ee47c`; local and remote `main` synchronized at that SHA. Fresh remote-clone verification of `a2d319e` passed (frozen install with policies, build, typecheck, lint, format, setup, audit, unit 119/119, UI 31/31, formal 9/9, Playwright 17/17; history secret scan: 13 commit-ID false positives only). Accepted limitation: manual assistive technology (A20). Phase 04 not started; needs planning approval.

### Previous checkpoint (publication readiness)

**UI-001 ready for publication (18 December 2026).** Owner approved the visuals (A16), waived manual assistive-technology testing as an accepted limitation (A20), confirmed Prisma 7.9.1 + overrides, and authorized publication. Branch `feat/ui-001-design-system` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`, 53 uncommitted paths, nothing staged. Prisma trust blocker resolved without any exception: pinned trusted Prisma 7.9.1 (CLI, client, adapter) with exact overrides `mysql2: "3.24.4"` and `deepmerge-ts: "8.0.2"` (the versions 7.10.1 ships); audit clean; do not run `prisma studio` until the next trusted upgrade ([resolution](../reports/UI-001-prisma-trust-recommendation.md)). Final revision, fresh cache-free frozen install (PASS): conditions A, B, C 119/119 ×3 each, integration 20/20 (needs `pnpm build` first), live healthy/outage/recovery, UI 31/31, formal 9/9, Playwright 17/17, build/typecheck/lint/format/setup/audit pass. Acceptance: 35 PASS, A20 accepted limitation, A36 at the publication checkpoint. `@pnpm/exe` lockfile entry kept. Not started: Phase 04. [Final verification](../reports/UI-001-final-verification.md) · [Owner checklist](../design/reviews/UI-001/phase-03.6/OWNER-REVIEW-CHECKLIST.md)

### Previous checkpoint (final verification before blocker resolution)

**UI-001 final verification (18 December 2026, superseded) — NOT READY at the time.** Branch `feat/ui-001-design-system` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`, uncommitted, nothing staged. Next.js release age now passes. The frozen install still fails: `prisma@7.10.1` (CLI) fails `trustPolicy: no-downgrade` because it was published by a token account without the provenance earlier releases had. No compliant alternative exists (7.9.1 reintroduces High `mysql2` and `deepmerge-ts` advisories), so the exact-version exception is proposed, not applied: [recommendation](../reports/UI-001-prisma-trust-recommendation.md). Fixes this stage: API lifecycle launcher isolation (the F-001 analogue), worker build hook deadline, cancellation semantics, dark `--input` contrast 3.42:1, review fixes (E2E `API_ORIGIN`, theme Tab stop). Final tree: unit 119/119 ×2 with unreachable `infra.env`, UI 31/31, Playwright 17/17, formal 9/9; condition A/B 119/119 ×3 in a policy-passing diagnostic copy. Condition C, integration and live reruns NOT RUN on the final revision. Acceptance: 32 PASS, 1 FAIL (A02), 1 BLOCKED (A16), 3 NOT RUN (A07, A20, A36). [Final verification](../reports/UI-001-final-verification.md) · [Owner checklist](../design/reviews/UI-001/phase-03.6/OWNER-REVIEW-CHECKLIST.md)

### Previous checkpoint (Phase 03.6 remediation)

**Phase 03.6 remediation — complete in working tree; publication NOT READY, awaiting owner decisions and publication authorization.** Branch `feat/ui-001-design-system` at base `834e0311fc9d15d7fef2dd14356a374b629d90d5`, uncommitted. F-001–F-007 RESOLVED with regression tests, plus safeguards: strict timestamps, `server-only` adapter, 64 KiB upstream body limit, 60 s status lease. Clean copy: Node 116/116 (no infrastructure), UI 29/29, Playwright 17/17, formal 9/9, process 5/5, integration 20/20, live Next → Fastify → PostgreSQL scenarios passed; 522 contrast pairs, 0 failures; axe 0 violations. Acceptance: 33 PASS, 1 FAIL (A02: frozen install fails pnpm release-age/trust policy on `next@16.5.1` and `prisma@7.10.1` lockfile entries from `main`), 1 BLOCKED (A16 owner visual approval), 2 NOT RUN (A20 manual assistive technology, A36 publication-only). `tests/api-lifecycle.test.ts` times out intermittently while pnpm's per-run policy check runs. Owner decisions are listed in the report. Do not start Phase 04. [Remediation report](../reports/UI-001-remediation.md) · [Phase 03.6 screenshots](../design/reviews/UI-001/phase-03.6/README.md)

### Previous review checkpoint (Phase 03.5)

**Phase 03.5 review — remediation approval pending.** Reviewed `feat/ui-001-design-system` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`. Confirmed F-001–F-006 and new F-007 (contradictory degraded response shown healthy). Two High, four Medium, one Low. Live Alpine regression 20/20, reachable-config Node 63/63, formal 9/9, process 5/5. Worker-only classification, desktop modal lock, worker fixture, contrast and portable documentation require correction. Local screenshots reviewed; owner visual approval pending. 26 PASS, 7 FAIL, 1 BLOCKED, 3 NOT RUN. Publication blocked. [Independent review and Phase 03.6 plan](../reports/UI-001-review.md).

### Previous formal testing checkpoint

Phase 03.4 formal verification on `feat/ui-001-design-system` is **FAIL**. Clean Node suite 63/63; synthetic unreachable infra.env 62/63 (worker wrapper loads DB config). Components 8/8, Chromium 6/8, formal infrastructure 9/9 and process scenarios 5/5. Docker integration and real database-backed browser verification are blocked by the unavailable daemon. Findings include optional worker misclassification, desktop overlay after resizing, eight low-contrast labels and a broken color measurement helper. All 30 responsive combinations had zero document overflow. Owner screenshot approval and explicit independent review approval are pending. No publication. Acceptance groups: 21 PASS, 4 NOT RUN, 6 FAIL, 5 BLOCKED. [Testing report](../reports/UI-001-testing.md) · [Screenshot manifest](../design/reviews/UI-001/phase-03.4/README.md)

## Historical implementation handoff

Phase 03 · `UI-001` implementation is complete on branch `feat/ui-001-design-system` (baseline `834e0311fc9d15d7fef2dd14356a374b629d90d5`), stopped at the formal browser/accessibility testing and independent review approval gate.

- **Implemented deliverables:** Centralized Revfolio brand config (`apps/web/lib/brand.ts`), geometric SVG mark and favicon (`apps/web/components/brand/revfolio-mark.tsx`, `apps/web/app/icon.svg`, `apps/web/app/favicon.ico/route.ts`), Direction A OKLCH design system (`apps/web/app/globals.css`), UI primitives (`apps/web/components/ui/*`), shared `StatusProvider` and `AppShell` (`apps/web/components/shell/*`), routes (`/`, `/status`, `/settings`, `error.tsx`, `not-found.tsx`), and server-only same-origin loopback adapter (`GET /api/system/status`, `apps/web/lib/api-client.ts`).
- **Tests and review artifacts added:** `tests/web-api-adapter.test.ts` (11/11), `tests/web/components.test.tsx` (6/6 via `pnpm test:ui`), `tests/e2e/ui-001.spec.ts` (5/5 Playwright + `@axe-core/playwright` via `pnpm test:e2e`), and 11 inspected screenshots in `docs/design/reviews/UI-001/`.
- **Environment condition noted:** Docker Desktop daemon was offline after host restart during final re-run, leaving `.local/infra.env` active without a PostgreSQL listener (causing 1/59 env-dependent worker test failure in `tests/lifecycle.test.ts` while Docker is stopped; 59/59 passed earlier with PostgreSQL up). Start Docker Desktop (`pnpm infra:up`) before formal live-API + PostgreSQL verification.
- **Infrastructure preserved:** Alpine PostgreSQL volume `engineering-intelligence_ei_postgres_alpine_data` and Trixie rollback volume `engineering-intelligence_ei_postgres_data` untouched.

[UI-001 implementation report](../reports/UI-001-implementation.md) · [UI-001 plan](../reports/UI-001-plan.md) · [Visual design proposal](../design/UI-001-DESIGN-PROPOSAL.md)
