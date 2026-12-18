# UI-001 implementation plan

> **Reconciliation note (14 December 2026, Phase 03.6).** This plan is kept as written. Where it describes a server-rendered initial status snapshot (sections on `/`, controls and resilience, the state list and performance), the implementation differs: every route is a static Next shell, and status is loaded client-side from the dynamic, same-origin, `no-store` route `/api/system/status`. Builds therefore make no infrastructure calls. The worker heartbeat is optional and does not gate core readiness. See [UI-001-remediation.md](UI-001-remediation.md).

Task / stage / date / baseline:
- Task: `UI-001` — Foundational UI, Product Identity and Design System
- Stage: Research and implementation planning (STOP before dependency install or code edits)
- Date: 9 December 2026
- Baseline (`main`): `834e0311fc9d15d7fef2dd14356a374b629d90d5`
- Task branch: `feat/ui-001-design-system`
- Approval: pending

---

## 1. Executive summary

`UI-001` designs and plans the foundational application shell, product identity, semantic design system, accessible reusable components, honest initial overview, real infrastructure readiness UI (`/status`), and local appearance settings (`/settings`) in `apps/web`. It preserves `BOOT-001` and `INFRA-001` behavior, introduces zero paid dependencies or hosted services, keeps `Engineering Intelligence` as the working title until owner approval, and stops here for visual design and implementation approval.

## 2. BOOT-001 and INFRA-001 baseline verification

Verified directly in the repository, Git history, GitHub PR state, and running Docker infrastructure:
- `BOOT-001`: merged via PR #1 (`775ae3230426d738e6b66dc004121fd77fad0047`), recorded in [BOOT-001-completion.md](./BOOT-001-completion.md) and [COMPLETED.md](../../tasks/COMPLETED.md).
- `INFRA-001`: implementation commit `9e01307df146bd6ef096a5d0e2c271bae5623368` squash-merged via [PR #3](https://github.com/Vruxak21/engineering-intelligence/pull/3) (`2026-12-09T13:15:20Z`) at `9e9a6a089ac5423d42d515f9be479106aa124775`; completion records published on `main` at `834e0311fc9d15d7fef2dd14356a374b629d90d5` ([INFRA-001-completion.md](./INFRA-001-completion.md)).
- Reported and verified baseline: Node `24.24.0`, pnpm `12.26.0`, PostgreSQL `17.12` (Alpine `3.25.0`, `ei_postgres_alpine_data`), `pgvector 1.0.0`, Prisma `7.10.1`, `pg-boss 12.41.0`; 48 unit/behavioral tests, 20 integration tests, 9 formal tests, 5 process scenarios; legacy Trixie volume `engineering-intelligence_ei_postgres_data` preserved untouched; hosted CI (`.github/workflows/quality.yml.disabled`) inactive.
- Reconciled previous-phase minor notes:
  - `tianon/gosu` `1.20` (`29b939aa...`): verified upstream `LICENSE` and `main.go` confirm **Apache-2.0** (earlier draft note in `INFRA-001-container-security.md` already reconciled; historical reports preserved).
  - `public._prisma_migrations` has 3 rows for 2 migration files: row 1 (`ce79b308-...`) is a legitimate rolled-back initial attempt (`applied_steps_count = 0`, `rolled_back_at = 2026-12-08 18:11:19+00`); rows 2 and 3 are the two cleanly applied migrations (`20261208180000_infra_heartbeat` and `20261208190000_heartbeat_app_privileges`).

## 3. Git baseline and task branch

- Verified remote: `origin` (`Vruxak21/engineering-intelligence`), default branch `main`, zero divergence (`main...origin/main` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`).
- Created branch `feat/ui-001-design-system` from `main` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`. No code commits, pushes, PRs, or merges occurred.

## 4. Existing frontend assessment

Inspected `apps/web` and root configuration directly:
- `apps/web/package.json`: `next@16.5.1`, `react@19.3.1`, `react-dom@19.3.1`, `tailwindcss@4.3.5`, `@tailwindcss/postcss@4.3.5`, `postcss@8.5.34`, `@types/react@19.3.3`, `@types/react-dom@19.3.0`.
- `apps/web/tsconfig.json`: extends `tsconfig.base.json` (`strict: true`, `verbatimModuleSyntax: true`), `moduleResolution: "Bundler"`, `jsx: "react-jsx"`, includes `app/**/*.tsx` (note: adding `components/`, `lib/`, or `hooks/` requires updating `tsconfig.json` `include` and root `eslint`/`prettier` globs if outside `app/`).
- `apps/web/app/layout.tsx`: minimal RootLayout (`lang="en"`), static `metadata`, imports `./globals.css`.
- `apps/web/app/page.tsx`: single static centered landing `<main>` with `<h1>` and `<p>`.
- `apps/web/app/globals.css`: `@import "tailwindcss";` with hardcoded `#f8faf8` / `#192c26` / `#41544c` colors (no CSS variables or dark mode yet).
- `apps/web/app/icon.svg` & `apps/web/app/favicon.ico/route.ts`: monochrome geometric SVG icon (`#171717` / `#ffffff`) — must be preserved for `BOOT-001` favicon compatibility.
- `scripts/web.mjs`: loads root `.env`, disables Next telemetry, validates `WEB_PORT` (`1..65535`), binds `--hostname 127.0.0.1 --port <WEB_PORT>`.
- Root `vitest.config.ts`: excludes `tests/infrastructure.test.ts`; no DOM/component or browser tests exist for `apps/web` yet.

## 5. Product positioning

Per [VISION.md](../product/VISION.md) and [PRD.md](../product/PRD.md), the platform is an open-source, local-first engineering intelligence system connecting source repositories, Git history, living documentation, engineering decisions, requirements, and meeting context so developers and AI agents get verifiable, revision-cited answers. It is **not** a code editor, generic ungrounded chatbot, code-review wrapper, GitHub clone, static doc generator, or PM tracker. Before ingestion exists in Phase 04, `UI-001` must establish calm orientation, honest module availability, and live local infrastructure visibility without faking repositories or metrics.

## 6. Target user personas

*(Proposed design assumptions derived from PRD modules M01–M18; no external user interviews claimed.)*
1. **Individual Local Developer (Primary in Phases 03–06):** Runs Docker PostgreSQL + local web/API/worker + optional Ollama on a laptop to explore repositories, trace architecture decisions, and verify AI answers against exact SHAs and line numbers. Needs fast startup, clear infra readiness, keyboard efficiency, and low noise.
2. **Joining / Onboarding Engineer (Phase 08+):** Uses project overview, living docs, and decision records to understand why modules exist without bothering teammates. Needs clear information hierarchy and scannable navigation.
3. **Self-Hosted Team Maintainer (Phase 12+):** Operates shared authenticated deployments and monitors DB/queue/worker health. Needs crisp `/status` diagnostics, zero credential leakage, and responsive accessibility.

## 7. Developer workflow analysis

- **First-run local setup flow (UI-001):** Start app (`pnpm dev`) → open `/` → confirm workspace is local-first with zero repositories yet → inspect required/optional readiness summary → open `/status` if PostgreSQL/worker/Ollama shows unavailable → follow clear CLI remediation (`pnpm infra:up`, `pnpm start:worker`, `ollama serve`) → adjust theme in `/settings`.
- **Future repository workflow (Phase 04+ context):** Select workspace/repository → import via GitHub/local/ZIP → track job progress → browse code, Git history, docs, decisions, requirements, or Ask AI with pinned SHA citations (`sha@path:line`). Navigation must separate **global** views from **repository-scoped** views so the sidebar never turns into a 15-item flat list.

## 8. Competitor design references

| Reference | Transferable Patterns | Unsuitable / Excluded Patterns |
|---|---|---|
| **Linear** | Compact `4px` spacing grid, collapsible icon-rail sidebar with tooltips, crisp `1px` hairline borders, restrained single brand accent, strong keyboard/focus parity | Complex multi-team issue/triage workflows, drag-and-drop issue boards, SaaS billing prompts |
| **Sourcegraph (Code Search / Cody)** | Monospace file/line citation chips (`path:line`), side-panel evidence previews, high text legibility | Enterprise multi-tenant cluster admin chrome, proprietary branding |
| **DeepWiki** | Clean split-pane documentation + structural architecture overview, clear repository orientation | Cloud-only public repo assumptions, opaque generation queues |
| **Vercel Dashboard** | Zero-fluff top breadcrumbs, explicit readiness badges (icon + label), calm empty states with concrete next action | Hosted deployment/billing metrics, promotional banners |
| **Cursor / IDE Sidebars** | Status indicators distinguishing running/idle/error without blocking main workspace; high contrast in dark mode | Multi-pane IDE file/terminal clutter before code views exist |
| **Unblocked** | Source-attribution mindset linking code + docs + decisions | Cloud SaaS Slack/Jira sync assumptions in Phase 03 |

## 9. Product-name candidates

Evaluated 10 candidates against relevance, spelling/pronunciation, GitHub repo collisions (`gh api search/repositories`), open-source fit, and future expansion (see [UI-001-DESIGN-PROPOSAL.md](../design/UI-001-DESIGN-PROPOSAL.md) §1 for full table):
1. **Revfolio** (`1` unrelated `0*` repo) — *Recommended*
2. **Branchlore** (`1` `0*` repo)
3. **Tracefolio** (`9` repos, `2*` max)
4. **RepoWitness** (`3` repos, `1*` max)
5. **GitLedger** (`7` repos, `1*` max)
6. **Commitlore** (`5` repos, `18*` max)
7. **Linemark** (`39` repos, `12*` max)
8. **Revnote** (`29` repos, `9*` max)
9. **CodeLore** (`47` repos + active AI memory project — collision)
10. **Waymark** (`481` repos + active MCP context project — severe collision)

*(No domain availability is claimed unverified; no trademark clearance is guaranteed.)*

## 10. Top three identity proposals

Detailed in [UI-001-DESIGN-PROPOSAL.md](../design/UI-001-DESIGN-PROPOSAL.md) §1.2:
1. **Revfolio** (split-folio + branch-node monogram; *Evidence-backed answers from your codebase and engineering history*).
2. **Branchlore** (bifurcated branch + bookmark spine; *Every branch has context. Keep the why alongside the code*).
3. **Tracefolio** (3-node trace link icon; *Trace every answer back to commits, docs, and decisions*).

## 11. Recommended product identity

Recommend **Revfolio** (with temporary working title **Engineering Intelligence** retained in source code until owner approval; repository is not renamed).

## 12. Information architecture

- **Active in `UI-001` (3 real routes + 1 narrow internal status endpoint):**
  - `/` — **Overview** (orientation, honest empty state, live readiness summary, available vs planned matrix)
  - `/status` — **System Status** (detailed `/health` + `/ready` diagnostics, timestamps, refresh, remediation tips)
  - `/settings` — **Settings** (appearance Light/Dark/System, reduced-motion status, non-sensitive local runtime summary)
  - `/api/system/status` — **Internal Next.js Route Handler** (narrow server-side BFF probe to Fastify `/health` + `/ready`)
- **Planned / Deferred (Phase 04+):**
  - Global/Workspace level: `Repositories` (`ING-001`), `Ask AI` (`RET-001`), `Meetings` (`MTG-001`), `Knowledge Graph` (`M12`). Shown in a compact, clearly badged **Planned** sidebar group (`aria-disabled="true"`) — no empty stub pages.
  - Repository-scoped (Phase 05+, rendered inside `/repos/[id]/*` when a repository context is selected rather than crowding global nav): `Code Explorer`, `Git History`, `Features`, `Documentation`, `Requirements`, `Decisions`, `Reports`.
- **Future Search / Command Palette slot:** Top header breadcrumb bar reserves clean space for `⌘K` search trigger in Phase 05+ without rendering a fake search box now.

## 13. Navigation architecture

- **Expanded desktop sidebar (`240px`)**: Workspace context header (`Local Workspace · Default`), **Core** nav (`Overview`, `System Status`, `Settings`) with `aria-current="page"` active highlight, **Planned (Phase 04+)** non-navigating items with `Planned` badge and phase tooltip, footer showing `Local-first · Loopback` + collapse toggle (`[|<]`).
- **Collapsed desktop sidebar (`56px`)**: Icon-only rail with Radix `Tooltip` labels on hover/focus; state persisted in `localStorage` (`ei-sidebar-collapsed`) cleanly without hydration mismatch.
- **Mobile (`< 768px`)**: Persistent sidebar hidden; top bar menu button (`☰`) opens a focus-trapped Radix `Dialog`/Sheet drawer with full navigation and restores focus on close.

## 14. Three visual design directions

Evaluated in [UI-001-DESIGN-PROPOSAL.md](../design/UI-001-DESIGN-PROPOSAL.md) §2:
- **Direction A — Precision Neutral Slate with Cobalt-Indigo Accent *(Recommended)***
- **Direction B — Technical Graphite & Cyan (Dark-biased IDE Console)**
- **Direction C — Warm Paper & Pine Ink (Light-first Knowledge Workspace)**

## 15. Recommended design direction

Recommend **Direction A**: cleanly separates primary interactive/focus accent (`indigo-cobalt`) from semantic status tokens (`emerald` ready, `amber` degraded/warning, `rose` unavailable, `sky` checking/info, `slate` offline), avoids decorative clutter, and maintains crisp Light/Dark parity.

## 16. Design tokens

All semantic tokens defined in `apps/web/app/globals.css` using Tailwind CSS v4 `@theme inline` + `:root` / `.dark` OKLCH variables:
`background`, `foreground`, `card`, `card-foreground`, `popover`, `popover-foreground`, `primary`, `primary-foreground`, `secondary`, `secondary-foreground`, `muted`, `muted-foreground`, `accent`, `accent-foreground`, `destructive`, `destructive-foreground`, `border`, `input`, `ring`, `success`, `success-foreground`, `warning`, `warning-foreground`, `information`, `information-foreground`, `offline`, `offline-foreground`, `sidebar`, `sidebar-foreground`, `sidebar-border`, `sidebar-accent`, `sidebar-accent-foreground`. Exact OKLCH values are in [UI-001-DESIGN-PROPOSAL.md](../design/UI-001-DESIGN-PROPOSAL.md) §3.

## 17. Light theme

High-legibility neutral slate-white canvas (`oklch(0.985 0.002 250)`), pure `#ffffff` cards, `oklch(0.18 0.015 255)` primary ink, `1px` `oklch(0.895 0.008 255)` borders, cobalt-indigo `oklch(0.49 0.19 264)` primary/focus ring.

## 18. Dark theme

Deep slate-charcoal canvas (`oklch(0.145 0.010 255)`), elevated `oklch(0.18 0.012 255)` cards, `oklch(0.955 0.005 255)` primary text, `oklch(0.27 0.012 255)` hairline borders, `oklch(0.67 0.17 264)` focus/primary accent.

## 19. Typography

System font stacks (`ui-sans-serif, system-ui, ...` and `ui-monospace, SFMono-Regular, ...`) — zero external font CDN calls, zero font license risk. Scale: `12px`, `13px`, `14px` base, `16px`, `18px`, `22px` page title; `tabular-nums` for timestamps and check durations.

## 20. Component inventory

Scoped to `apps/web/components/ui/` (no premature shared UI package until a second web consumer exists):

| Component | Purpose | Variants / Sizes | Primitives & Accessibility | Unit / Browser Tests |
|---|---|---|---|---|
| `Button` | Actions & links | `default`, `secondary`, `outline`, `ghost`, `destructive`; `sm`, `md`, `icon` | Native `<button>`, `focus-visible` ring, `disabled` | Click, disabled, focus ring |
| `Badge` | Status & phase labels | `ready`, `degraded`, `unavailable`, `unknown`, `neutral`, `planned` | Non-color icon + text | Variant rendering |
| `Card` | Structured containers | Header, Title, Description, Content, Footer | Semantic `<section>` / headings | Layout & contrast |
| `Alert` | Degraded/offline notices | `info`, `warning`, `destructive` | `role="status"` / `role="alert"` | State message rendering |
| `Separator` | Section dividers | `horizontal`, `vertical` | `@radix-ui/react-separator` (or `radix-ui`) | Semantic separator |
| `Tooltip` | Collapsed rail labels | Top/right placement | Radix `Tooltip` (keyboard hover/focus) | Focus/hover label |
| `DropdownMenu` | Header theme quick menu | Standard item/radio groups | Radix `DropdownMenu` (arrow/Esc) | Keyboard menu ops |
| `Sheet` | Mobile nav drawer | Left slide-over | Radix `Dialog` (focus trap, Esc, restore focus) | Mobile 375 px drawer |
| `Skeleton` | Status loading placeholders | Card & row shapes | `motion-reduce:animate-none` | Loading state |
| `StatusIndicator` | Ready/degraded/unavailable pill | `ready`, `available`, `degraded`, `unavailable`, `unknown`, `checking`, `stale` | Icon + color + explicit text label | All 7 states tested |
| `EmptyState` | Honest zero-repo card | Title, description, primary/disabled action | Landmark-safe heading | Empty state copy |
| `Breadcrumb` | Route context | `/` separator | `<nav aria-label="Breadcrumb">`, `aria-current` | Route sync |
| `ThemeToggle` | Quick + Settings selector | `light`, `dark`, `system` | `next-themes`, `aria-pressed` / radio | Persistence & reload |

*(Deferred `Input`, `Label`, `Tabs`, `Select` until Phase 04 forms need them.)*

## 21. Application shell

`AppShell` (`apps/web/components/shell/app-shell.tsx`) composes skip-to-content link, `Sidebar` (desktop persistent/collapsible + mobile `Sheet`), `TopHeader` (breadcrumb, live mini status pill linking to `/status`, quick theme menu), and scrollable `<main id="main-content">` (`max-w-[1200px]`).

## 22. Overview dashboard

Server-rendered initial status fetch + client refresh wrapper (`/`):
- **Header:** Working product title + honest 1-line summary.
- **Empty State Card:** "No repositories connected yet" explaining repository ingestion arrives in Phase 04 (`ING-001`), with primary link `[View System Status]` and clearly disabled `[Import Repository (Planned · Phase 04)]` (no fake clickable import flow).
- **Live Readiness Summary Card:** Compact real check status (`API`, `PostgreSQL`, `pgvector`, `Queue`, `Storage`, `Worker`, `Ollama`) + last checked timestamp + `[Refresh]`.
- **Available vs Planned Matrix:** Honest list of what works today vs upcoming phases.
- **Zero fabricated metrics:** No fake repo counts, indexed files, AI queries, or productivity scores.

## 23. System status interface

Dedicated `/status` view backed by real `GET /health` (`200 { status: "ok" }`) and `GET /ready` (`200|503 { status, checks }` from `apps/api/src/app.ts`):
- **Required Infrastructure section:** API Liveness, PostgreSQL Database, pgvector Extension, Queue (`pgboss`), Local Storage.
- **Optional Capabilities section:** Worker Heartbeat (explicit note: *reflects recent worker heartbeat activity, not guaranteed future job completion*), Ollama Service, Chat Model, Embedding Model — clearly separated so optional Ollama downtime shows `"Optional capability unavailable"` without alarming as a core failure.
- **Controls & Resilience:** Initial SSR snapshot, manual `[Refresh status]` button (`AbortController` cancels prior in-flight request to prevent stale race overwrites), optional `30s` visibility-aware auto-refresh toggle (`Off` by default on load or enabled only on `/status` while visible), `Checking...` and `Stale` indicators, zero raw stack traces/DB URLs/credentials.

## 24. Settings interface

`/settings` route providing:
- Light / Dark / System selector persisted in browser `localStorage` via `next-themes` (`attribute="class"`, `defaultTheme="system"`, `enableSystem`, `suppressHydrationWarning` on `<html>` to avoid hydration mismatch & flash).
- Read-only `prefers-reduced-motion` detection note.
- Read-only non-sensitive runtime summary (local-first loopback mode, API probe status, authentication disabled until Phase 04+).

## 25. Responsive behavior

- `1440px` (Desktop wide): 240 px sidebar + multi-column cards (`grid-cols-2` / `grid-cols-3`).
- `1024px` (Compact desktop): collapsible sidebar (`240px` ↔ `56px`), 2-column grid, zero clipping.
- `768px` (Tablet): collapsed/drawer nav (`Sheet`), 2-column cards, no horizontal overflow.
- `375px` (Mobile): single-column stack (`grid-cols-1`), 48 px header with `☰` drawer trigger, `>= 44×44 px` touch targets, `overflow-x: hidden` never hiding clipped wide tables (no wide tables used).

## 26. Loading, error and empty states

Covers all 12 required states: initial page load (SSR snapshot), status skeleton (`Skeleton`), background refresh (`Checking...` badge keeping previous values), API unreachable (`API Unreachable` banner + `pnpm dev:api` hint), required infra unavailable (`503 Degraded` + `pnpm infra:up` hint), optional Ollama unavailable (`200 Ready` + calm informational notice + `ollama serve` hint), model not configured/missing (`chatModel/embeddingModel: unavailable|unknown`), zero repositories (`Overview` empty state), planned modules (`Planned` disabled badge), unexpected render error (`error.tsx` boundary without raw stack), invalid route (`not-found.tsx` inside shell), and stale status (`Stale` badge preserving last good check time when a refresh fails).

## 27. Frontend-to-backend communication

Evaluated 3 options:
- **Option A *(Recommended)* — Narrow Next.js Server-Side BFF Route Handler (`/api/system/status`) + Server Component Adapter (`apps/web/lib/api-client.ts`)**:
  - Server-only `API_ORIGIN` / `API_PORT` (default `http://127.0.0.1:3001`, validated loopback-only, never exposed via `NEXT_PUBLIC_*`, never user-supplied).
  - Hardcoded to `GET /health` and `GET /ready` with `AbortSignal.timeout(4000)`, `cache: "no-store"`, `redirect: "error"`, Zod schema validation matching `apps/api/src/app.ts`.
  - **Zero CORS changes or broadened bindings on Fastify**; handles offline API gracefully.
- **Option B (Rejected)** — Direct browser fetch to `127.0.0.1:3001`: requires CORS middleware on Fastify and exposes backend topology in client bundles.
- **Option C (Rejected)** — Generic Next.js rewrite proxy `/api/* -> 127.0.0.1:3001/*`: unnecessarily broad surface before auth exists.

## 28. Security and privacy

- Zero `NEXT_PUBLIC_*` internal URLs/credentials; zero browser storage of secrets or private data (`localStorage` holds only theme + sidebar collapse boolean).
- No `dangerouslySetInnerHTML`, no external font/icon/analytics CDNs, no telemetry (`NEXT_TELEMETRY_DISABLED=1` preserved in `scripts/web.mjs`).
- Zod-validated server-to-API status responses; sanitized error summaries only; loopback-only binding preserved (`127.0.0.1:3000` & `127.0.0.1:3001`).

## 29. Accessibility

Targeting WCAG 2.2 AA (`apps/web`):
- Skip-to-content link, `<header>`, `<nav>`, `<main>` landmarks, single `<h1>` per page.
- `>= 4.5:1` text contrast and `>= 3:1` focus/border contrast in both Light and Dark modes.
- Full keyboard reachability (`Tab`, `Shift+Tab`, `Enter`, `Space`, `Esc`), Radix `Dialog`/`DropdownMenu`/`Tooltip` focus trapping & trigger focus restoration.
- Never rely on color alone for status (`StatusIndicator` always renders icon + text).
- `aria-live="polite"` announcements for status refresh completion/errors; `prefers-reduced-motion` disables transitions/spinners.
- Verified with `@axe-core/playwright` + manual keyboard/visual walkthrough in Chromium across 375/768/1024/1440 px and Light/Dark themes.

## 30. Dependency compatibility and licensing

All candidate packages checked directly against npm registry (`strictPeerDependencies: true`, `minimumReleaseAgeStrict: true`, React `19.3.1`, Tailwind `4.3.5`, Vitest `4.1.12`):

| Package | Purpose | Candidate Version | Published (UTC) | License | React 19 / Peer Check | Needed in UI-001? |
|---|---|---:|---|---|---|---|
| `clsx` | Class merging | `2.1.1` | 2024-04-23 | MIT | No peer conflict | Yes |
| `tailwind-merge` | Tailwind v4 conflict merge | `3.7.3` | 2026-12-01 | MIT | No peer conflict | Yes |
| `class-variance-authority` | Variant styling | `0.7.1` | 2024-11-26 | Apache-2.0 | No peer conflict | Yes |
| `lucide-react` | Icons | `1.85.0` | 2026-12-01 | ISC | `^19.0.0` | Yes |
| `next-themes` | Light/dark/system persistence | `0.4.6` | 2025-03-11 | MIT | `^19` | Yes |
| `radix-ui` (or `@radix-ui/react-{dialog,dropdown-menu,tooltip,separator}`) | Accessible primitives | `1.8.2` (or individual Nov 2026 pins) | 2026-12-04 | MIT | `^19.0.0` | Yes |
| `zod` | Schema validation (`apps/web`) | `4.6.7` (already in repo!) | Existing | MIT | Already pinned | Yes (reuse `4.6.7`) |
| `@playwright/test` | Real Chromium E2E & visual tests | `1.65.2` | 2026-12-01 | Apache-2.0 | Dev-only | Yes |
| `@axe-core/playwright` | Automated a11y checks | `4.14.1` | 2026-11-24 | MPL-2.0 | Dev-only | Yes |
| `@testing-library/react` | Component unit tests | `16.3.3` | 2026-08-27 | MIT | `^19.0.0` | Yes |
| `@testing-library/dom` | DOM queries | `10.4.2` | 2026-09-13 | MIT | Dev-only | Yes |
| `@testing-library/jest-dom` | DOM matchers (**must pin `6.9.1`, NOT `8.0.0`**) | `6.9.1` | 2025-10-01 | MIT | `8.0.0` requires `vitest >=5` (incompatible with `4.1.12`) | Yes (`6.9.1`) |
| `jsdom` | Vitest DOM environment | `31.0.1` | 2026-11-13 | MIT | Dev-only | Yes |
| `@tanstack/react-query` | Query caching | `5.108.7` | 2026-12-08 | MIT | `^19` | **Defer to Phase 04+** |

## 31. Proposed frontend directory structure

```text
apps/web/
├── app/
│   ├── api/system/status/route.ts
│   ├── status/page.tsx
│   ├── settings/page.tsx
│   ├── error.tsx
│   ├── not-found.tsx
│   ├── favicon.ico/route.ts (preserved)
│   ├── icon.svg (preserved/updated only upon brand approval)
│   ├── globals.css
│   ├── layout.tsx
│   └── page.tsx
├── components/
│   ├── ui/ (button, badge, card, alert, separator, tooltip, dropdown-menu, sheet, skeleton, status-indicator, empty-state, breadcrumb)
│   ├── shell/ (app-shell, sidebar, top-header, theme-toggle)
│   └── system/ (overview-content, status-dashboard, settings-panel)
├── lib/
│   ├── api-client.ts
│   ├── navigation.ts
│   ├── status-types.ts
│   └── utils.ts
└── tsconfig.json
```

## 32. Exact files expected to be created or modified (during approved implementation)

- **Modified:** `apps/web/package.json`, `pnpm-lock.yaml`, `apps/web/tsconfig.json`, `apps/web/app/globals.css`, `apps/web/app/layout.tsx`, `apps/web/app/page.tsx`, `eslint.config.mjs` (if adding `apps/web/components` / Playwright ignores), `package.json` (optional `test:ui` / `test:e2e` scripts), `vitest.config.ts` (or `vitest.web.config.ts` for jsdom component tests), `docs/design/UI_UX.md` / active docs at completion.
- **Created:** `apps/web/app/api/system/status/route.ts`, `apps/web/app/status/page.tsx`, `apps/web/app/settings/page.tsx`, `apps/web/app/error.tsx`, `apps/web/app/not-found.tsx`, `apps/web/lib/{api-client,navigation,status-types,utils}.ts`, `apps/web/components/{ui,shell,system}/*.tsx`, `tests/web/*.test.tsx`, `tests/e2e/ui-001.spec.ts`, `playwright.config.ts`.

## 33. Ordered implementation sequence

1. Obtain owner approval on product identity, Direction A, Option A BFF, and dependency pins.
2. Add pinned UI & testing dependencies to `apps/web` and root devDependencies (`pnpm install`, verify lockfile/audit/peers).
3. Configure Tailwind v4 OKLCH tokens in `globals.css`, `next-themes` provider in `layout.tsx`, and BFF `/api/system/status` + `api-client.ts`.
4. Implement core `components/ui/*` primitives and `AppShell` (`Sidebar`, `TopHeader`, `Breadcrumb`, `ThemeToggle`, `Sheet`).
5. Implement `/`, `/status`, `/settings`, `error.tsx`, and `not-found.tsx`.
6. Write Vitest component tests (`@testing-library/react` + `jsdom`) and Playwright + `@axe-core/playwright` browser tests across 375/768/1024/1440 px and Light/Dark themes using deterministic mocked API responses + live API integration check.
7. Run full `BOOT-001`, `INFRA-001`, and `UI-001` regression suites, review, and report before publication.

## 34. Testing strategy

- **Unit & component (`Vitest` + `jsdom` + `@testing-library/react`):** Test `api-client.ts` (200 ready, 503 degraded, timeout, ECONNREFUSED, malformed JSON, non-loopback rejection), `StatusIndicator` (all 7 states), `ThemeToggle`, `AppShell` navigation/collapse, `Overview` empty state (verifying zero fake metrics). Runs **without** live PostgreSQL or Ollama.
- **Browser & accessibility (`Playwright` Chromium + `@axe-core/playwright`):** Test `/`, `/status`, `/settings` across `1440px`, `1024px`, `768px`, `375px` in both Light and Dark themes; keyboard-only tab/Esc navigation; `Sheet` focus trap & restoration; `prefers-reduced-motion: reduce`; theme persistence across reload; zero horizontal overflow; zero console/page errors; deterministic mocked `/api/system/status` for degraded/offline/Ollama-down scenarios plus live Fastify smoke verification.
- **No model inference** required.

## 35. Measurable acceptance criteria

1. `pnpm install --frozen-lockfile`, `typecheck`, `lint` (`--max-warnings 0`), `format:check`, `build`, `pnpm audit` exit `0`.
2. All 48 existing unit, 20 integration, 9 formal, and 5 process scenarios pass without weakening assertions.
3. New component + Playwright browser + `@axe-core/playwright` suites pass across `375/768/1024/1440px` and Light/Dark themes with zero serious/critical a11y violations, zero horizontal overflow, and zero console errors.
4. `GET /health` and `GET /ready` contracts remain unchanged; `apps/web` never exposes internal URLs/credentials in client bundles.

## 36. Existing regression preservation

Preserves `scripts/web.mjs`, `scripts/api.mjs`, `apps/api/src/app.ts` schemas, `apps/web/app/favicon.ico/route.ts`, `apps/web/app/icon.svg`, all 48 unit + 20 integration + 9 formal + 5 process tests, `ei_postgres_alpine_data`, and preserved rollback `ei_postgres_data`.

## 37. Resource and performance considerations

System fonts + tree-shaken `lucide-react` + minimal Radix primitives keep client JS small; server-rendered initial status avoids client waterfall; `30s` visibility-gated optional polling avoids hammering Fastify's `3000ms` readiness probes.

## 38. Zero-cost compliance

100% open-source MIT/ISC/Apache-2.0/MPL-2.0 dependencies, system fonts, local Playwright Chromium, zero paid services or hosted CI activation.

## 39. Risks and mitigations

- **Hydration mismatch on theme/sidebar state:** Mitigate with `next-themes` (`suppressHydrationWarning` on `<html>`) and safe client-mounted state for collapsed sidebar.
- **Peer/release-age failure on install:** Pin mature versions (`@testing-library/jest-dom@6.9.1`, `lucide-react@1.85.0`, etc.) checked against `vitest@4.1.12`.
- **Route/SSR timeout when API is offline:** `AbortSignal.timeout(4000)` + safe try/catch returning structured `api: "unavailable"` status without throwing 500.

## 40. Rollback strategy

`UI-001` lives on isolated branch `feat/ui-001-design-system`; zero DB schema or backend API changes are planned, so reverting `apps/web` / UI deps cleanly restores the `INFRA-001` baseline (`834e0311...`) without touching PostgreSQL volumes.

## 41. Decisions requiring owner approval

1. **Product name:** Approve **Revfolio**, **Branchlore**, **Tracefolio**, or keep **Engineering Intelligence**.
2. **Visual direction:** Approve **Direction A** (Precision Neutral Slate + Cobalt-Indigo), B, or C.
3. **API integration:** Approve **Option A** (same-origin Next.js `/api/system/status` BFF route handler).
4. **Dependencies:** Approve adding the scoped UI & Playwright/Testing Library dev/runtime packages in §30.
5. **Implementation authorization:** Authorize moving from `UI-001` planning to implementation on `feat/ui-001-design-system`.

## 42. Explicitly excluded functionality

Authentication, registration, user profiles, workspace DB models, repository ingestion, GitHub OAuth, ZIP uploads, Tree-sitter/code indexing, embeddings/RAG, AI chat, Git history UI, living docs, knowledge graph, meeting transcription, requirements/decisions extraction, team analytics, billing, public deployment, containerization, and Phase 04+ features.
