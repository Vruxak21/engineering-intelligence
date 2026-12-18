# Phase 03.6 remediation evidence

Chromium screenshots captured on 14 December 2026 after the Phase 03.6 remediation. Earlier evidence in `../` (implementation), `../formal/` and `../phase-03.4/` is unchanged and remains the historical record. Viewport sizes are given; full-page captures can be taller. Owner visual approval of these images has **not** been given.

Data source key:

- **Live**: production Next build → real Fastify API → invocation-owned isolated PostgreSQL 17 Alpine container (`engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened`) with a real worker process. Ollama was pointed at an unused loopback port. The container and volume were removed after capture.
- **Real adapter**: production Next build and the real server-side adapter reading a synthetic loopback HTTP upstream that returns the stated Fastify payload. No database.
- **Mocked**: the browser request to `/api/system/status` was fulfilled by Playwright with a schema-valid snapshot (the adapter did not run).

Files 01–16 were produced by `tests/e2e/ui-001-remediation.spec.ts` with `UI_001_EVIDENCE_DIR` set. Files 17–21 were produced by the Phase 03.6 live harness. Numbers 07 and 12 are intentionally unused.

| Capture | Route | Viewport | Theme | Source | Observation |
|---|---|---|---|---|---|
| [01-desktop-overview-light.png](01-desktop-overview-light.png) | / | 1440 × 900 | light | Mocked (all ready) | Header shows “Environment ready”; readiness card lists core, worker and AI rows. |
| [02-desktop-overview-dark.png](02-desktop-overview-dark.png) | / | 1440 × 900 | dark | Mocked (all ready) | Same content in the dark palette. |
| [03-desktop-status-light.png](03-desktop-status-light.png) | /status | 1440 × 900 | light | Mocked (all ready) | Success banner “All local checks passed”; worker row labelled optional with heartbeat footnote. |
| [04-desktop-status-dark.png](04-desktop-status-dark.png) | /status | 1440 × 900 | dark | Mocked (all ready) | Same in dark palette. |
| [05-desktop-settings-light.png](05-desktop-settings-light.png) | /settings | 1440 × 900 | light | Mocked | Readiness labelled “Readiness (last check)”; theme radio group. |
| [06-desktop-coming-next-expanded-light.png](06-desktop-coming-next-expanded-light.png) | / | 1440 × 900 | light | Mocked | F-004: “Planned” labels at full opacity (6.78:1 measured). |
| [06-desktop-coming-next-expanded-dark.png](06-desktop-coming-next-expanded-dark.png) | / | 1440 × 900 | dark | Mocked | F-004: “Planned” labels 7.86:1 measured. |
| [08-mobile-overview-375.png](08-mobile-overview-375.png) | / | 375 × 812 | light | Mocked | Stacked cards, drawer trigger in header. |
| [09-mobile-status-375.png](09-mobile-status-375.png) | /status | 375 × 812 | light | Mocked | Stacked diagnostics, no horizontal overflow. |
| [10-mobile-drawer-open-375.png](10-mobile-drawer-open-375.png) | /status | 375 × 640 | light | Mocked | Navigation drawer open as a modal dialog. |
| [11-desktop-after-breakpoint-close.png](11-desktop-after-breakpoint-close.png) | /status | 1440 × 640 | light | Mocked | F-003: after widening past 1024 px the drawer closed and the desktop page is interactive. The highlighted brand link is pointer hover left by the earlier trigger click, not focus; the test separately asserts focus lands on the current-page link. |
| [13-status-worker-unavailable-real-adapter.png](13-status-worker-unavailable-real-adapter.png) | /status | 1440 × 900 | light | Real adapter (HTTP 200, worker unavailable) | F-002: header “Core ready · Worker inactive”; warning banner; required checks Ready; no all-clear. |
| [14-status-ollama-unavailable-mocked.png](14-status-ollama-unavailable-mocked.png) | /status | 1440 × 900 | light | Mocked (Ollama unavailable) | Informational banner “Core workspace ready · Optional AI unavailable”; models “Service offline”. |
| [15-status-contradictory-real-adapter.png](15-status-contradictory-real-adapter.png) | /status | 1440 × 900 | light | Real adapter (HTTP 503 with aggregate “degraded” and every check “ready”) | F-007: “Readiness evidence is inconsistent”; capability rows Unknown; header “Status inconsistent”; no all-clear. |
| [16-status-stale-mocked.png](16-status-stale-mocked.png) | /status | 1440 × 900 | light | Mocked, then refresh aborted | Stale alert with latest attempt and last-known times; neutral “Last known:” banner; every row “(last known)”; header “Status stale”. |
| [17-live-healthy-required-ollama-absent.png](17-live-healthy-required-ollama-absent.png) | /status | 1440 × 900 | light | Live | Fastify `/ready` 200; required checks and worker ready; Ollama absent. Header “Core ready · AI offline”. Timestamps in live captures use a 24-hour clock, unlike the 12-hour clock in files 01–16; the two harnesses created their browser contexts differently and the formatting follows the browser locale. Not investigated further. |
| [18-live-worker-stopped-core-ready.png](18-live-worker-stopped-core-ready.png) | /status | 1440 × 900 | light | Live | Real worker stopped (heartbeat row removed by graceful shutdown). `/ready` still 200; header “Core ready · Worker inactive”; warning banner. |
| [19-live-database-paused.png](19-live-database-paused.png) | /status | 1440 × 900 | light | Live | Database container paused; `/ready` 503 “degraded” after its 3 s check timeout; header “Core unavailable”; attention banner. |
| [20-live-database-recovered.png](20-live-database-recovered.png) | /status | 1440 × 900 | light | Live | Container unpaused; manual refresh recovered required checks; worker still stopped, so “Core ready · Worker inactive”. |
| [21-live-worker-restarted.png](21-live-worker-restarted.png) | /status | 1440 × 900 | light | Live | Worker restarted; heartbeat present; header back to “Core ready · AI offline”. |

Automated checks during capture: tagged axe rules (WCAG 2.0/2.1/2.2 A and AA) reported no violations for the states listed in the remediation report. Automated results do not replace manual assistive-technology review.
