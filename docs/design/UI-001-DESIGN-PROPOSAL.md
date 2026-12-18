# UI-001 Visual Design & Product Identity Proposal

> **Status:** Proposed design specification awaiting owner review and approval.\
> **Task / Branch / Baseline:** `UI-001` · `feat/ui-001-design-system` · `834e0311fc9d15d7fef2dd14356a374b629d90d5`\
> **Note:** Wireframes and visual specifications below are **proposed designs**, not screenshots of existing production UI. [UI_UX.md](./UI_UX.md) remains preserved as the prior baseline design note until this specification is approved. Working product name remains **Engineering Intelligence** in source code until the owner selects a final name.

---

## 1. Product Identity Candidates

### 1.1 Ten-Candidate Shortlist (with GitHub Collision Verification)

| # | Candidate | Relevance (Code/Context/Evidence) | Pronunciation & Spelling | GitHub Repo Matches (`in:name`) | Existing Conflict Notes | Open-Source & Expansion Fit |
|---|---|---|---|---:|---|---|
| 1 | **Revfolio** *(Recommended)* | Immutable *rev*isions + living engineering *folio* (dossier) | Easy (3 syllables) | **1** (`0*`, unrelated studio repo) | No dev-intelligence conflict observed in search | Excellent across code, docs, decisions, meetings |
| 2 | **Branchlore** | Git branches + institutional engineering *lore* | Easy (2 syllables) | **1** (`0*`) | No prominent product conflict observed | Strong, though "branch" leans slightly Git-centric |
| 3 | **Tracefolio** | End-to-end traceability + evidence *folio* | Easy (3 syllables) | **9** (`2*` max) | Slight overlap with APM/observability "trace" | Strong for requirements, decisions, citations |
| 4 | **RepoWitness** | Verifiable evidence ("witnessed" citations) | Clear (4 syllables) | **3** (`1*` max) | Slightly clinical; "repo" narrows meeting scope | Good for audit/citation positioning |
| 5 | **GitLedger** | Immutable revision & decision ledger | Clear (3 syllables) | **7** (`1*` max) | "Ledger" can evoke crypto/fintech; "Git" narrows scope | Moderate |
| 6 | **Commitlore** | Commit history + narrative context | Clear (3 syllables) | **5** (`18*` max) | Existing repo (`MongLong0214/commitlore`) | Narrower to commits than meetings/requirements |
| 7 | **Linemark** | Line-level citations & navigation marks | Clear (2 syllables) | **39** (`12*` max) | Multiple unrelated utilities | Good for code, less descriptive for meetings |
| 8 | **Revnote** | Revision notes & decision capture | Clear (2 syllables) | **29** (`9*` max) | Existing `RevNotes-Desktop` | Feels slightly note-app-like |
| 9 | **CodeLore** | Codebase memory & narrative | Very clear | **47** (`15*` max) | **Conflict:** active AI codebase memory agent (`CodeLore`) | High collision risk |
| 10 | **Waymark** | Navigation & context waypoints | Very clear | **481** (`192*` max) | **Conflict:** existing self-hosted MCP context layer (`Waymark`) | Severe collision risk |

*(Domain availability and formal trademark clearance are not assumed or guaranteed; owner legal/domain checks are required before public brand launch.)*

### 1.2 Top Three Identity Proposals

1. **Revfolio (Recommended)**
   - **One-line positioning:** Local-first engineering intelligence linking repositories, history, decisions, and meetings with immutable revision citations.
   - **Short tagline:** *Evidence-backed answers from your codebase and engineering history.*
   - **Brand personality:** Precise, calm, verifiable, architectural, privacy-respecting.
   - **Logo & icon symbolism:** Clean geometric monogram combining a split folio/page corner with a Git branch-commit node (`16×16`–`64×64` crisp monochrome SVG, directly evolving from the minimal geometric icon in `apps/web/app/icon.svg`).
   - **Visual identity direction:** Editorial-technical clarity — crisp slate surfaces, tabular monospace citations (`sha@path:line`), and restrained cobalt-indigo focus accents.
   - **Potential drawbacks:** Less self-explanatory on first glance than literal "Code..." names; requires pairing with the subtitle in onboarding headers.

2. **Branchlore**
   - **One-line positioning:** Local engineering memory connecting Git branches, code changes, decisions, and team context.
   - **Short tagline:** *Every branch has context. Keep the why alongside the code.*
   - **Brand personality:** Pragmatic, developer-native, approachable, craftsmanlike.
   - **Logo & icon symbolism:** Bifurcated branch glyph intersecting a bookmark/folio spine.
   - **Visual identity direction:** Graphite-slate workspace with subtle branch-graph line motifs.
   - **Potential drawbacks:** "Branch" sounds Git-only as meeting transcripts and product requirements expand in later phases.

3. **Tracefolio**
   - **One-line positioning:** Traceable codebase, requirement, and architectural decision intelligence running locally.
   - **Short tagline:** *Trace every answer back to commits, docs, and decisions.*
   - **Brand personality:** Analytical, structured, auditable, dependable.
   - **Logo & icon symbolism:** Three connected node-and-line trace links inside a rounded square frame.
   - **Visual identity direction:** High-clarity technical grid with explicit provenance chips.
   - **Potential drawbacks:** "Trace" can momentarily suggest distributed APM tracing tools.

---

## 2. Three Visual Design Directions

### Direction A — Precision Neutral Slate with Cobalt-Indigo Accent *(Recommended)*
- **Visual personality:** Calm, Linear/Vercel-inspired technical workspace; crisp 1 px hairline borders, zero decorative clutter, neutral surfaces that never compete with syntax or status colors.
- **Colors (OKLCH):**
  - Light: `--background: oklch(0.985 0.002 250)`, `--card: oklch(1 0 0)`, `--foreground: oklch(0.18 0.015 255)`, `--muted-foreground: oklch(0.46 0.015 255)`, `--primary: oklch(0.50 0.19 264)` (indigo-cobalt), `--border: oklch(0.90 0.006 255)`.
  - Dark: `--background: oklch(0.145 0.010 255)`, `--card: oklch(0.18 0.012 255)`, `--foreground: oklch(0.955 0.005 255)`, `--muted-foreground: oklch(0.70 0.012 255)`, `--primary: oklch(0.67 0.17 264)`, `--border: oklch(0.265 0.012 255)`.
- **Semantic status colors:** Distinct emerald (`success`), amber (`warning`), rose-red (`destructive`), sky (`information`), cool slate (`offline`). Primary indigo never collides with `success` green.
- **Typography:** System UI sans (`ui-sans-serif, system-ui, -apple-system, sans-serif`) + system monospace (`ui-monospace, SFMono-Regular, Menlo, monospace`) for SHAs, routes, and readiness probes. Zero external font CDN requests.
- **Density, border, radius, shadows:** Compact `4 px` grid (`240 px` expanded / `56 px` collapsed sidebar, `48 px` top bar), `1 px` hairline borders, `6–8 px` radius (`--radius: 0.5rem`), near-flat surface elevation (shadows only on popovers/sheets).
- **Advantages:** Clean separation between interactive focus/primary (`indigo-cobalt`) and status semantics (`green/amber/red`); high readability for future code diffs, citations, and markdown; effortless Light/Dark parity.
- **Drawbacks:** Restrained personality; relies on crisp typography and alignment rather than expressive color.

### Direction B — Technical Graphite & Cyan (Dark-Biased IDE Console)
- **Visual personality:** High-density engineering operations console reminiscent of IDE sidebars and terminal multiplexers.
- **Colors (OKLCH):** Deep charcoal-graphite surfaces (`oklch(0.13 0.008 230)` dark / `oklch(0.975 0.004 230)` light), cool cyan-teal accent (`oklch(0.68 0.14 205)` dark / `oklch(0.50 0.13 205)` light), tighter `12–13 px` body sizing.
- **Advantages:** Familiar to terminal/IDE users; high information density for telemetry and logs.
- **Drawbacks:** Cyan accent can resemble `information` status badges; light mode feels slightly cold for reading long living-documentation and meeting transcripts in Phase 08+.

### Direction C — Warm Paper & Pine Ink (Light-First Knowledge Workspace)
- **Visual personality:** Editorial architecture notebook evolving directly from the existing `BOOT-001` stylesheet (`#f8faf8` / `#192c26`).
- **Colors (OKLCH):** Warm paper light surfaces (`oklch(0.985 0.004 150)`), deep pine-slate ink (`oklch(0.24 0.03 165)`), forest-emerald primary (`oklch(0.45 0.11 162)` light / `oklch(0.68 0.12 162)` dark).
- **Advantages:** Warm, distinctive reading comfort for long-form architecture docs and decisions; honors `BOOT-001` initial palette.
- **Drawbacks:** Forest-emerald primary sits close in hue to `success` green (`oklch(0.55 0.15 150)`), risking visual confusion in infrastructure readiness badges unless mitigated carefully.

---

## 3. Recommended Design Tokens (Direction A — Tailwind CSS v4 `@theme inline`)

```css
/* Proposed for apps/web/app/globals.css */
:root {
  --radius: 0.5rem;
  --background: oklch(0.985 0.002 250);
  --foreground: oklch(0.18 0.015 255);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.18 0.015 255);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.18 0.015 255);
  --primary: oklch(0.49 0.19 264);
  --primary-foreground: oklch(0.985 0.002 250);
  --secondary: oklch(0.945 0.006 255);
  --secondary-foreground: oklch(0.22 0.015 255);
  --muted: oklch(0.955 0.005 255);
  --muted-foreground: oklch(0.46 0.015 255);
  --accent: oklch(0.94 0.012 260);
  --accent-foreground: oklch(0.20 0.02 264);
  --destructive: oklch(0.54 0.21 25);
  --destructive-foreground: oklch(0.985 0.002 250);
  --border: oklch(0.895 0.008 255);
  --input: oklch(0.87 0.01 255);
  --ring: oklch(0.49 0.19 264);
  --success: oklch(0.50 0.15 152);
  --success-foreground: oklch(0.985 0.002 250);
  --warning: oklch(0.58 0.16 68);
  --warning-foreground: oklch(0.18 0.02 68);
  --information: oklch(0.52 0.14 235);
  --information-foreground: oklch(0.985 0.002 250);
  --offline: oklch(0.50 0.012 255);
  --offline-foreground: oklch(0.985 0.002 250);
  --sidebar: oklch(0.968 0.004 255);
  --sidebar-foreground: oklch(0.20 0.015 255);
  --sidebar-border: oklch(0.895 0.008 255);
  --sidebar-accent: oklch(0.928 0.014 260);
  --sidebar-accent-foreground: oklch(0.20 0.02 264);
}

.dark {
  --background: oklch(0.145 0.010 255);
  --foreground: oklch(0.955 0.005 255);
  --card: oklch(0.18 0.012 255);
  --card-foreground: oklch(0.955 0.005 255);
  --popover: oklch(0.195 0.012 255);
  --popover-foreground: oklch(0.955 0.005 255);
  --primary: oklch(0.67 0.17 264);
  --primary-foreground: oklch(0.14 0.015 264);
  --secondary: oklch(0.235 0.012 255);
  --secondary-foreground: oklch(0.94 0.005 255);
  --muted: oklch(0.22 0.010 255);
  --muted-foreground: oklch(0.71 0.012 255);
  --accent: oklch(0.25 0.022 262);
  --accent-foreground: oklch(0.96 0.005 255);
  --destructive: oklch(0.64 0.20 25);
  --destructive-foreground: oklch(0.14 0.015 25);
  --border: oklch(0.27 0.012 255);
  --input: oklch(0.30 0.012 255);
  --ring: oklch(0.67 0.17 264);
  --success: oklch(0.68 0.15 152);
  --success-foreground: oklch(0.14 0.02 152);
  --warning: oklch(0.76 0.15 72);
  --warning-foreground: oklch(0.18 0.03 72);
  --information: oklch(0.70 0.14 235);
  --information-foreground: oklch(0.14 0.02 235);
  --offline: oklch(0.62 0.012 255);
  --offline-foreground: oklch(0.14 0.01 255);
  --sidebar: oklch(0.125 0.010 255);
  --sidebar-foreground: oklch(0.92 0.005 255);
  --sidebar-border: oklch(0.24 0.012 255);
  --sidebar-accent: oklch(0.22 0.020 262);
  --sidebar-accent-foreground: oklch(0.96 0.005 255);
}
```

### Typography, Spacing, Radius & Motion Tokens
- **Font families:** `--font-sans: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`; `--font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`.
- **Type scale:** `xs` `12px/16px`, `sm` `13px/18px`, `base` `14px/20px`, `lg` `16px/24px`, `xl` `18px/26px`, `2xl` `22px/28px` (workspace page titles, avoiding giant promotional marketing heroes).
- **Spacing & layout:** `4px` base unit (`4, 8, 12, 16, 20, 24, 32`); sidebar `240px` expanded / `56px` collapsed; header `48px`; content max-width `1200px` (`px-6 py-6`).
- **Radius scale:** `sm = 4px`, `md = 6px`, `lg = 8px`, `xl = 12px`.
- **Focus & Motion:** `2px` solid `--ring` with `2px` offset (`focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2`); transitions `150ms cubic-bezier(0.16, 1, 0.3, 1)` disabled under `@media (prefers-reduced-motion: reduce)`.

---

## 4. Component Examples & Status Semantics

Every status badge pairs **icon + shape/color + text label** (never color alone, WCAG 1.4.1):
- `[● Ready]` (`CheckCircle2`, emerald tint) — required dependency healthy (`200`)
- `[● Available]` (`CheckCircle2`, emerald tint) — optional capability online (Ollama / models)
- `[▲ Degraded]` (`AlertTriangle`, amber tint) — core API up, required or optional check impaired
- `[■ Unavailable]` (`XCircle`, rose-red tint) — required check failed or API unreachable
- `[○ Unknown]` (`HelpCircle`, neutral slate) — model status unknown because Ollama is offline, or API unreachable
- `[◷ Checking...]` (`Loader2` static under reduced motion, sky tint) — active refresh in flight
- `[⏱ Stale]` (`Clock`, amber outline) — last successful check predates failed refresh or threshold

---

## 5. Wireframes (Proposed Designs — All 8 Views)

### 5.1 Desktop Application Shell & Overview Empty State (1440 px — Light & Dark)

```text
+---------------------------------------------------------------------------------------------------+
| [Sidebar 240px]            | [Top Header 48px]                                                    |
| [◈] Engineering Intel. [|<]| Workspace / Overview          [● System: Ready]  [Theme: ☾/☀] [⚙]    |
|----------------------------+----------------------------------------------------------------------|
|  Local Workspace           |                                                                      |
|  [Default Local] (Single)  |  Engineering Intelligence                                            |
|                            |  Local-first workspace for codebase, history & decision evidence.    |
|  CORE                      |                                                                      |
|  > [⌂] Overview    (Active)|  +----------------------------------------------------------------+  |
|    [◉] System Status       |  | Getting Started — No Repositories Connected Yet                |  |
|    [⚙] Settings            |  | Repository ingestion arrives in Phase 04 (ING-001). While      |  |
|                            |  | ingestion is planned, verify your local database, queue,     |  |
|  PLANNED (PHASE 04+)       |  | storage, and optional Ollama runtime below.                    |  |
|    [ ] Repositories  [Plan]|  | [View System Status ->]   [Import Repository (Planned · Ph.04)]|  |
|    [ ] Ask AI        [Plan]|  +----------------------------------------------------------------+  |
|    [ ] Docs & ADRs   [Plan]|                                                                      |
|    [ ] Meetings      [Plan]|  +------------------------------+  +------------------------------+  |
|    [ ] Knowledge Graph[Pln]|  | Infrastructure Readiness     |  | Available vs Planned Modules |  |
|                            |  | ● API Liveness       Ready   |  | [Active]  System Health/Ready|  |
|  (Repo-scoped in Phase 05: |  | ● PostgreSQL 17      Ready   |  | [Active]  Theme & Appearance |  |
|   Code, History, Reqs)     |  | ● pgvector 1.0.0     Ready   |  | [Planned] GitHub/ZIP Ingestion| |
|                            |  | ● Queue (pg-boss)    Ready   |  | [Planned] Hybrid Code Q&A    |  |
|                            |  | ● Local Storage      Ready   |  | [Planned] Living Docs & Graph|  |
|----------------------------|  | ● Worker Heartbeat   Ready   |  |                              |  |
|  Local-first · Loopback    |  | ○ Ollama (Optional)  Avail.  |  | Checked: 18:55:12 · [Refresh]|  |
+----------------------------+  +------------------------------+  +------------------------------+  |
```

*Light vs Dark rendering note:* In Light mode, the sidebar uses `--sidebar` (`oklch(0.968 0.004 255)`) against a `#ffffff` `--card` surface separated by `1px` `--sidebar-border`. In Dark mode, `--sidebar` (`oklch(0.125 0.010 255)`) frames `--background` (`oklch(0.145 0.010 255)`) and slightly elevated `--card` (`oklch(0.18 0.012 255)`) panels with `1px` `--border` hairlines and zero drop shadows.

### 5.2 System Status Page (`/status`)

```text
+---------------------------------------------------------------------------------------------------+
| Workspace / System Status                        [● Ready (200)]   [↻ Refresh Status]  [☀/☾]      |
|---------------------------------------------------------------------------------------------------|
|  Overall Status: READY — All required local infrastructure checks passed.                         |
|  Last verified: 2026-12-09 18:55:12 UTC  ·  Auto-refresh (30s): [Off]                            |
|                                                                                                   |
|  REQUIRED INFRASTRUCTURE (Affects /ready HTTP 200 vs 503)                                         |
|  +---------------------------+---------------------------+---------------------------+------------+
|  | API Process (/health)     | PostgreSQL Database       | pgvector Extension        | Queue      |
|  | ● Ready (HTTP 200)        | ● Ready                   | ● Ready (vector active)   | ● Ready    |
|  +---------------------------+---------------------------+---------------------------+------------+
|  | Local Storage                                                                                  |
|  | ● Ready (root accessible)                                                                      |
|  +------------------------------------------------------------------------------------------------+
|                                                                                                   |
|  OPTIONAL CAPABILITIES (Unavailability does NOT degrade core API readiness)                       |
|  +---------------------------+---------------------------+---------------------------+------------+
|  | Worker Heartbeat          | Ollama Service            | Chat Model                | Embeddings |
|  | ● Ready (recent lease)    | ● Available               | ● Available               | ● Available|
|  | Note: Indicates recent    | Note: Native loopback     | Configured in .env /      | Configured |
|  | activity, not guaranteed  | runtime (optional)        | local Ollama tags         | local tags |
|  | future job completion.    |                           |                           |            |
|  +---------------------------+---------------------------+---------------------------+------------+
+---------------------------------------------------------------------------------------------------+
```

### 5.3 Settings Appearance Page (`/settings`)

```text
+---------------------------------------------------------------------------------------------------+
| Workspace / Settings                                                      [● System: Ready]  [☾]  |
|---------------------------------------------------------------------------------------------------|
|  Appearance & Local Runtime Preferences                                                           |
|  Stored locally in this browser only. No user account or database storage is used.                |
|                                                                                                   |
|  +----------------------------------------------------------------------------------------------+ |
|  | Theme                                                                                        | |
|  | Choose how the workspace renders across light and dark environments.                           | |
|  |  [ ☀ Light ]     [ ☾ Dark ]     [ ◐ System (Active) ]                                        | |
|  +----------------------------------------------------------------------------------------------+ |
|                                                                                                   |
|  +----------------------------------------------------------------------------------------------+ |
|  | Accessibility & Motion                                                                       | |
|  | OS Reduced Motion Preference: Respecting system setting (prefers-reduced-motion)             | |
|  +----------------------------------------------------------------------------------------------+ |
|                                                                                                   |
|  +----------------------------------------------------------------------------------------------+ |
|  | Local Runtime Summary (Read-Only, Non-Sensitive)                                             | |
|  | Deployment Mode: Local-first loopback   ·   API Probe: Available   ·   Auth: Not enabled (Ph.04+)|
|  +----------------------------------------------------------------------------------------------+ |
+---------------------------------------------------------------------------------------------------+
```

### 5.4 Collapsed Sidebar (Desktop 1024 px+)

```text
+----+----------------------------------------------------------------------------------------------+
|[◈]>| Workspace / System Status                                   [● System: Ready] [↻] [☾]       |
|----+----------------------------------------------------------------------------------------------|
|[⌂] | (Main content expands smoothly to fill remaining width up to max-w-[1200px], centered)       |
|[◉] | Tooltip on hover/focus: "System Status"                                                      |
|[⚙] |                                                                                              |
|----|                                                                                              |
|[ ] | Tooltip on hover/focus: "Repositories (Planned · Phase 04)"                                  |
|[ ] |                                                                                              |
+----+----------------------------------------------------------------------------------------------+
```

### 5.5 Mobile Navigation & Responsive Behavior (375 px)

```text
+----------------------------------+    +----------------------------------+
| [☰] Engineering Intel.  [●] [☾] |    | [X] Close          Local-first   |
|----------------------------------|    |----------------------------------|
| Workspace / Overview             |    | CORE                             |
|                                  |    | > [⌂] Overview                   |
| +------------------------------+ |    |   [◉] System Status              |
| | Getting Started              | |    |   [⚙] Settings                   |
| | No repositories connected.   | |    |                                  |
| | [View System Status ->]      | |    | PLANNED (PHASE 04+)              |
| +------------------------------+ |    |   [ ] Repositories       [Plan]  |
|                                  |    |   [ ] Ask AI             [Plan]  |
| +------------------------------+ |    |   [ ] Docs & ADRs        [Plan]  |
| | Infrastructure Readiness     | |    |   [ ] Meetings           [Plan]  |
| | ● API Liveness        Ready  | |    |   [ ] Knowledge Graph    [Plan]  |
| | ● PostgreSQL 17       Ready  | |    +----------------------------------+
| | ● pgvector 1.0.0      Ready  | |    (Radix Sheet focus-trapped drawer;
| | ○ Ollama (Optional)   Avail. | |     Esc / backdrop closes; restores
| +------------------------------+ |     focus to [☰] menu button)
+----------------------------------+
```

### 5.6 Error & Degraded States — Required Infrastructure Unavailable vs Optional Ollama Unavailable

```text
Case A: Required Infrastructure Unavailable (e.g., PostgreSQL down -> /ready HTTP 503)
+---------------------------------------------------------------------------------------------------+
| [■ DEGRADED] Required infrastructure is unavailable (PostgreSQL, pgvector, or queue offline).     |
| Impact: Core persistence and background jobs cannot run until infrastructure recovers.            |
| Next steps: Start Docker Desktop and run `pnpm infra:up` in the repo root, then refresh.          |
| [↻ Retry Status Check]                                                                            |
+---------------------------------------------------------------------------------------------------+

Case B: Optional Ollama Unavailable (DB/pgvector/queue/storage ready -> /ready HTTP 200)
+---------------------------------------------------------------------------------------------------+
| [● READY] Core local workspace is ready.                                                          |
| [○ OPTIONAL NOTICE] Local Ollama service is not running (Chat & Embedding models: Unknown).       |
| Impact: Core infrastructure works normally; local AI inference features (Phase 06+) require       |
| Ollama at http://127.0.0.1:11434 when enabled.                                                    |
| Next step: Run `ollama serve` if you want local AI capabilities verified now. [↻ Refresh]        |
+---------------------------------------------------------------------------------------------------+

Case C: Fastify API Unreachable (/health & /ready timeout or ECONNREFUSED)
+---------------------------------------------------------------------------------------------------+
| [■ API UNREACHABLE] Cannot connect to the local Fastify API.                                      |
| Impact: Live infrastructure readiness checks cannot be retrieved; displayed checks are unknown.    |
| Next step: Start the API with `pnpm dev:api` (or `pnpm start:api`), then retry.   [↻ Retry]       |
+---------------------------------------------------------------------------------------------------+
```

---

## 6. Accessibility & Owner Visual Decisions

- **Accessibility commitments (WCAG 2.2 AA target):** Skip-to-content link, `<nav>` / `<main>` / `<header>` landmarks, `aria-current="page"` on active route, `aria-live="polite"` status announcements, focus trap and trigger focus restoration on mobile Sheet, `>= 4.5:1` text contrast and `>= 3:1` UI/focus contrast verified in both Light and Dark themes, keyboard-only navigation across all interactive controls, and `prefers-reduced-motion` support.
- **Decisions requiring explicit owner approval before implementation:**
  1. **Product identity selection:** Approve **Revfolio**, **Branchlore**, **Tracefolio**, or keep **Engineering Intelligence** as the active UI title.
  2. **Visual design direction:** Approve **Direction A (Precision Neutral Slate + Cobalt-Indigo)**, Direction B, or Direction C.
  3. **Frontend-to-backend integration:** Approve **Option A** (same-origin Next.js server-side BFF `/api/system/status` route handler reading loopback `API_ORIGIN`/`API_PORT` with zero Fastify CORS/binding changes).
  4. **Frontend dependencies:** Approve installing the scoped UI & testing dependencies listed in [UI-001-plan.md](../reports/UI-001-plan.md) §30.
