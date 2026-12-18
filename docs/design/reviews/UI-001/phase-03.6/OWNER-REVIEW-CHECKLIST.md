# UI-001 owner review checklist

This checklist is for the owner's visual acceptance and an optional manual VoiceOver pass. Nothing needs to be uploaded anywhere. Look at the files in this folder, or run the app locally with `pnpm build && pnpm --filter @local/web run start`.

Mark each item ✅ accept, ✏️ change requested, or ⏭ not reviewed. Owner decisions are recorded at the end.

## Quick start (about 15 minutes)

1. Screenshots only: open this folder in Finder and press Space on each file listed below.
2. Live app (optional, uses your own development database):
   ```sh
   pnpm infra:up && pnpm build
   pnpm start:api      # terminal 1
   pnpm start:worker   # terminal 2
   pnpm start:web      # terminal 3, then open http://127.0.0.1:3000
   ```
   Stop with Ctrl-C in each terminal and `pnpm infra:down`. Check both themes in Settings and a narrow window (about 375 px) for the drawer.
3. Optional VoiceOver pass: follow the section below (about 10 minutes).
4. Record your decisions in the table at the end.

## Visual review (screenshots in this folder)

| # | View | Files | Check |
|---|---|---|---|
| 1 | Desktop Overview, light and dark | `01-desktop-overview-light.png`, `02-desktop-overview-dark.png` | Hierarchy, Revfolio identity, honest empty state, readiness card. |
| 2 | System status, all ready | `03-desktop-status-light.png`, `04-desktop-status-dark.png` | Card grouping (required vs optional), banner tone, worker footnote. |
| 3 | Settings | `05-desktop-settings-light.png` | Theme cards; "Readiness (last check)" wording. |
| 4 | Expanded "Coming next" navigation | `06-desktop-coming-next-expanded-light.png`, `06-desktop-coming-next-expanded-dark.png` | "Planned" labels now full strength; still read as future work. |
| 5 | Collapsed navigation | Historical `../phase-03.4/07-desktop-sidebar-collapsed.png` (unchanged by Phase 03.6) | Icon rail and tooltips. |
| 6 | Mobile layout and drawer | `08-mobile-overview-375.png`, `09-mobile-status-375.png`, `10-mobile-drawer-open-375.png` | Stacking, drawer layout. |
| 7 | Drawer closed at the desktop breakpoint | `11-desktop-after-breakpoint-close.png` | Desktop is interactive after widening. |
| 8 | Worker unavailable, core ready | `13-status-worker-unavailable-real-adapter.png`, live `18-live-worker-stopped-core-ready.png` | Warning tone (not error), optional label, no all-clear. |
| 9 | Contradictory status | `15-status-contradictory-real-adapter.png` | "Readiness evidence is inconsistent" and Unknown rows are clear rather than alarming. |
| 10 | Stale information | `16-status-stale-mocked.png` | "(last known)" labelling, neutral banner, attempt vs. last-success times. |
| 11 | Live database outage and recovery | `19-live-database-paused.png`, `20-live-database-recovered.png`, `21-live-worker-restarted.png` | Error tone for required failure; recovery wording. |

## Optional manual VoiceOver pass (macOS)

Start VoiceOver yourself with ⌘F5 (this changes a system accessibility setting; turn it off again with ⌘F5). Use Safari or Chrome against the local app.

1. **Landmarks:** VO-U → Landmarks lists the banner (header), the "Primary navigation" and "Breadcrumb" navigation regions, and main.
2. **Skip link:** first Tab from the page top announces "Skip to main content", and activating it moves to main.
3. **Sidebar:** links announce name and "current page" for the active route; "Coming next" announces collapsed/expanded.
4. **Appearance:** the header theme menu announces as a menu; on Settings the theme cards announce "radio button, n of 3" and arrow keys change the selection.
5. **Mobile drawer** (narrow window): "Open navigation menu" opens a dialog named "Revfolio navigation", focus stays inside, and Escape closes it and returns focus to the button.
6. **Refresh:** "Refresh checks" announces as a button; the auto-refresh switch announces on/off state.
7. **Status announcements:** after refresh, the header status announces once and is not repeated on unchanged automatic polls. An outage banner is announced as an alert.

Record any phrase that is confusing, missing or repeated. Automated checks (axe, accessibility-tree, keyboard and focus tests) passed, but they are not a substitute for this listening pass.

## Not covered by this checklist

- Windows forced colours / High Contrast.
- NVDA and JAWS.
- Real touch devices.

These remain NOT RUN unless someone performs them; accepting them as limitations is an owner decision.

## Owner decision record

| Decision | Owner entry (date and choice) |
|---|---|
| Visual approval (items 1–11) | 18 December 2026: **approved** |
| VoiceOver pass | 18 December 2026: **waived** (not performed) |
| Forced colours, NVDA, JAWS, touch accepted as limitations | 18 December 2026: **accepted as unverified limitations** |
