# ING-002 remediation of review findings R-01 to R-16, R-21 and R-25

**Date:** 20 December 2026.
**Branch:** `feat/ing-002-private-github-import`, from `main` at `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`. Uncommitted; nothing has been committed, pushed or merged.
**Approval:** the owner approved remediation of R-01 to R-16, R-21 and documentation of R-25 from [`ING-002-review.md`](ING-002-review.md), with regression coverage, specification corrections, reruns, a focused fresh-context review of the corrections, and recording of the remaining Info findings in the backlog. For R-01 the owner chose the split-session design (cookie half and `localStorage` binding half) when asked, because it changes the authentication architecture.
**Stopped before:** publication approval. Phase 06 has not started.

## 1. Summary

- **All approved findings are remediated** (table in section 2). The focused review of the corrections found that R-01, R-02, R-06, R-15, R-16(a) and R-21 were incomplete; those gaps were closed in the same stage (section 4).
- **Regression coverage:** every fix has a test; each new fix was checked by a negative control that removes it and shows a test failing (section 5).
- **Final results:**
  - unit 546 + 5 opt-in skips ×3;
  - UI 79 ×3; formal 9;
  - integration 85/85 ×3;
  - Playwright 21 passed + 2 opt-in skips ×2;
  - real-stack browser E2E passed;
  - typecheck, lint, format, build, audit, `git diff --check` and the setup check clean;
  - gitleaks: the known false positive only.
- **Upgrade note:** sessions created before this change no longer verify (the secret format changed). The owner must unlock again once after upgrading.
- **Live GitHub evidence (P20):** not rerun. The live check exercised token transport to GitHub's REST API and to Git, which this remediation does not change; the local session and UI changes are verified by the local suites and the real-stack E2E. P20 stands as recorded in `ING-002-testing.md` section 9.1.

## 2. Findings and changes

| Finding | Change | Main files | Tests |
|---|---|---|---|
| R-01 session reaches other ports | The session secret is 128 hex characters in two halves. The cookie half stays in the `HttpOnly; SameSite=Strict` cookie; the binding half is returned once by unlock, kept by Revfolio's page in `localStorage` (`revfolio.sessionBinding`, origin- and so port-scoped) and sent as `x-revfolio-binding`. Only the SHA-256 of both halves is stored. Fastify needs both halves on every non-public route; Next.js forwards a session only with a well-formed binding and never forwards a client-sent session header. Next.js forwards the last four same-name cookies (Revfolio's `Path=/` cookie is sent last), so cookies planted by another port with longer paths cannot push it out; Fastify refuses more than four candidates. A 401 clears the binding and returns to unlock; sign-out clears both halves | `apps/api/src/local-auth.ts`, `packages/database/src/local-sessions.ts`, `apps/web/lib/backend-proxy.ts`, `apps/web/lib/session-proxy.ts`, `apps/web/lib/repository-client.ts` | `tests/ing002-api.test.ts` (both halves required, planted cookies), `tests/ing002-web-session.test.ts` (binding forwarding, last-four candidates, padded header), `tests/e2e/ing-002.spec.ts` (cookie alone 401, cookie and binding 200, sign-out clears both), `tests/e2e/ing-002-real.spec.ts` (through Next.js and directly against Fastify) |
| R-02 password managers | Access-key and token fields use `autocomplete="off"` (not `new-password`, which invites a browser to generate and save a password) and the ignore hints of 1Password, LastPass, Bitwarden and Dashlane; visible text says to choose Never. Documented honestly as hints that built-in managers may ignore | `apps/web/components/auth/unlock-view.tsx`, `apps/web/components/github/github-connections.tsx` | `tests/web/github-ui.test.tsx` |
| R-03 expiry a day early | Owner-entered dates are formatted in UTC; GitHub-reported expiry is shown in local date and time | `github-connections.tsx` (`formatExpiry`) | `tests/web/github-ui.test.tsx` |
| R-04 unfenced invalidation | `markInvalid(id, tokenVersion)` updates only the version the import used, and only after the import finished under its fence; a lost attempt records nothing | `packages/database/src/github-connections.ts`, `packages/ingestion/src/import-job.ts`, `apps/worker/src/repository-worker.ts` | `tests/ingestion-import-job.test.ts`, `tests/ing002-integration.test.ts` |
| R-05 unfenced creation | `createRepositoryWithImport` takes `expectedTokenVersion`, checks it under `FOR SHARE`, and returns `connection_changed` (single import 409; batch stops) | `packages/database/src/repositories.ts`, `apps/api/src/github-routes.ts` | `tests/ing002-api.test.ts`, `tests/ing002-integration.test.ts` |
| R-06 test seams in production | Allowlist: `EI_TEST_MODE=1` is honoured only by the source entry points with `NODE_ENV=test`. `pnpm dev`, `pnpm start:*` and the built entry points refuse to start (`startup_failed`, reason `test_mode_refused`) | `packages/config/src/index.ts` (`testModeRefusal`), `apps/api/src/main.ts`, `apps/worker/src/main.ts` | `tests/ing002-test-mode.test.ts` (unit, and spawning both source entry points as `pnpm dev` runs them); the real-stack driver checks that both built entry points refuse |
| R-07 owner lock-out | The correct key is always accepted; the throttle only answers failures | `apps/api/src/local-auth.ts` | `tests/ing002-api.test.ts` (after 11 failures the right key gets 201) |
| R-08 concurrent bypass | Failures are counted and answered in one synchronous step after the comparison; up to 10 a minute get 401 with a 250 ms delay, then 429 with 1 s; the record is capped at 100 | `apps/api/src/local-auth.ts` | `tests/ing002-api.test.ts` (a burst of 15 gives exactly 10×401 and 5×429) |
| R-09 missing retry time | Server says "Try again later."; the UI shows the local reset time from `retryAt` | `github-routes.ts`, `github-connections.tsx`, `private-import.tsx` | `tests/web/github-ui.test.tsx` |
| R-10 stale discovery | `AbortController` and a generation counter; stale responses and errors are dropped | `private-import.tsx` | `tests/web/github-ui.test.tsx` |
| R-11 token kept after Cancel | The form is emptied whenever the dialog opens or closes, and the token on submit | `github-connections.tsx` | `tests/web/github-ui.test.tsx` |
| R-12 empty fields | Empty label and token are refused in the browser with field-specific messages | `github-connections.tsx` | `tests/web/github-ui.test.tsx` |
| R-13 rebind panel hides load errors | A failed load shows an alert with Retry; "add a connection" appears only after a successful empty load | `private-import.tsx` | `tests/web/github-ui.test.tsx` |
| R-14 radio group keys | Roving tab stop, arrow keys with wrap-around, Home and End | `apps/web/components/repositories/repositories-view.tsx` | `tests/web/github-ui.test.tsx` |
| R-15 errors not tied to fields | Browser and server errors are tied to their field (`aria-invalid`, `aria-describedby`) and focus it: label (`connection_label_exists`, `invalid_label`, `credential_in_text_field`), token (token codes) and expiry (`invalid_expiry`, `expiry_from_github`) | `github-connections.tsx` (`serverErrorField`) | `tests/web/github-ui.test.tsx` |
| R-16 UI state and data consistency | `PUT /github/connections/:id` applies rename and expiry in one transaction (`updateConnection`); the old two-statement functions are removed. Batch results go into a live region rendered before its message, and focus moves to the summary; the Test notice uses a persistent live region; first load shows Retry, not "Load more"; old errors clear on submit (also in the private URL form); testing state is per connection; dialog titles stay during the close animation | `github-connections.ts`, `github-routes.ts`, `github-connections.tsx`, `private-import.tsx` | `tests/ing002-api.test.ts`, `tests/ing002-integration.test.ts`, `tests/web/github-ui.test.tsx` |
| R-21 validation revives an invalid connection | The success update is skipped when the connection is invalid and its row changed after the validation read it; the route then answers `409 connection_changed` instead of reporting success | `github-connections.ts` (`recordValidation`), `github-routes.ts` | `tests/ing002-api.test.ts`, `tests/ing002-integration.test.ts` |
| R-25 empty key file | Documented: "Recovering a damaged key file" in `SETUP.md` | `SETUP.md` | — |

## 3. Specification conflicts corrected

| Review section 5 item | Correction |
|---|---|
| 1 (cookie scope) | ADR 0007, `SECURITY.md`, `DATA_API.md`, `ARCHITECTURE.md` and `SETUP.md` describe the split session, the last-four cookie rule, cookie overwrite (sign-out only) and port squatting as residual risks |
| 2 (unlock throttle) | ADR 0007 and `SECURITY.md` describe the always-accepted key and the synchronous count |
| 3 (public session routes) | ADR 0007 and `SECURITY.md`: only `GET` and `POST /session` are public |
| 4 (version fencing) | ADR 0007 and `DATA_API.md` describe fencing for worker rejections, creation and validation |
| 5 (test seams) | ADR 0007, `SECURITY.md`, `SETUP.md` and `TESTING.md` describe the `NODE_ENV=test` allowlist |
| 7 (password managers) | ADR 0007, `SECURITY.md` and `SETUP.md` say the attributes are hints that built-in managers may ignore |
| 6 (radio group), 8 (grants) | Code fixed (R-14); grants assumption documented in `DATA_API.md` |

## 4. Focused fresh-context review of the corrections

Two independent read-only reviewers received the original findings, the code and the specifications, but not the implementer's reasoning. One covered R-01, R-02, R-06, R-07 and R-08; the other R-03 to R-05, R-09 to R-16 and R-21.

| Item | Verdict at review | Action |
|---|---|---|
| R-04, R-05, R-07, R-08, R-03, R-09 to R-14 | Resolved | — |
| R-01 | Partially resolved: disclosure and replay fixed, but four longer-path planted cookies or a padded Cookie header could still sign the owner out repeatedly (N-1) | Fixed: last four candidates, no 8 KB early refusal; tests added; specs corrected |
| R-02 | Partially resolved: `new-password` invites password generation; docs overclaimed (N-3) | Fixed: `autocomplete="off"`; wording corrected |
| R-06 | Partially resolved: `pnpm dev` still honoured test mode from `.env`; denylist (N-2) | Fixed: `NODE_ENV=test` allowlist; spawn test runs the source entry points as `pnpm dev` does |
| R-15 | Partially resolved: server label and expiry errors not tied to fields | Fixed: `serverErrorField`, focus; tests added |
| R-16 | Server resolved; live regions inserted with content and focus lost (N3) | Fixed: persistent regions, focus to the summary |
| R-21 | Resolved, but validate reported success when the revival was refused (N1) | Fixed: `409 connection_changed`; test added |
| N2: batch `connection_changed` had no text | — | Fixed |
| N5: unused two-statement `setOwnerExpiry` and `renameConnection` | — | Removed |
| N-4: port squatting on Revfolio's web port | Info to Low | Documented as a residual risk (ADR 0007, `SECURITY.md`, `SETUP.md`) |
| N-5, N4, N6, N7, N8 (aria-invalid part), N9 | Info | Recorded in `tasks/BACKLOG.md` as `ING2-C-*` |

The reviewers' wording conflicts (R-04 "while it still owns the import"; the width of the R-21 check) are corrected in ADR 0007. The corrections made after the review were not reviewed again by a fresh reviewer; they are covered by the tests and negative controls below.

## 5. Negative controls

Each control removed one fix, ran the named suite, and restored the file (verified byte-identical with `cmp`).

| Fix removed | Suite | Failing tests |
|---|---|---|
| R-01: Fastify accepts the cookie half alone | `tests/ing002-api.test.ts` | 1 |
| R-01: proxy forwards a session without a binding | `tests/ing002-web-session.test.ts` | 1 |
| R-01 (N-1): first four candidates instead of last four | `tests/ing002-web-session.test.ts` | 1 |
| R-04: reject before the fence | `tests/ingestion-import-job.test.ts` | 2 |
| R-06: never refuse | `tests/ing002-test-mode.test.ts` | 3 |
| R-06 (N-2): denylist `NODE_ENV=production` instead of the allowlist | `tests/ing002-test-mode.test.ts` | 3 |
| R-07: old pre-check throttle | `tests/ing002-api.test.ts` | 1 |
| R-21 (N1): ignore the refused revival | `tests/ing002-api.test.ts` | 1 |
| N2: no text for `connection_changed` | `pnpm test:ui` | 1 |
| R-16(a) (N3): no focus move to the summary | `pnpm test:ui` | 1 |
| R-15: server label and expiry codes not mapped | `pnpm test:ui` | 4 |

The UI corrections made before the review (R-03, R-10) were mutation-checked by the implementing agent.

## 6. Commands and results

Node 24.24.0, patched Git 2.56.1 (`/opt/homebrew/bin/git`), Docker 29.10.1. Long runs used `caffeinate -i`.

| Command | Exit | Result |
|---|---|---|
| `pnpm typecheck` (includes the test projects) | 0 | Clean |
| `pnpm lint` | 0 | Clean |
| `pnpm format:check` | 0 | Clean |
| `pnpm build` | 0 | Clean |
| `pnpm test` ×3 | 0 | 546 passed, 5 opt-in skipped, each run |
| `pnpm test:ui` ×3 | 0 | 79 passed each run |
| `vitest run --config vitest.formal.config.ts` | 0 | 9 passed |
| `pnpm test:integration` ×3 (`TEST_GIT_BINARY=/opt/homebrew/bin/git`) | 0 | 85 passed each run (81 before plus 4 fence and consistency tests) |
| `pnpm test:e2e` ×2 | 0 | 21 passed, 2 opt-in skipped, each run |
| Real-stack driver (`ei-real-6830ad39`) | 0 | Playwright passed; both built entry points refused test mode; no session gives 401; token in 0 `ps` argument samples of 109, `pg_dump`, logs, storage and Git configs; 2 environment samples (the documented same-user Git-child residual); key 600, directory 700; compose down 0 |
| `pnpm audit` | 0 | No known vulnerabilities |
| `git diff --check` | 0 | Clean |
| `python3 scripts/check_setup.py` | 0 | Foundation structure OK |
| `gitleaks dir` on a copy of changed and untracked files | 1 | The known `sourcegraph-access-token` false positive in `ING-002-testing.md` line 4 only |

**Failures along the way, and their causes:**

- The first round of long runs (logs `r4/`) was invalid. All three integration runs stopped at start-up on a stale integration lock: an earlier run had been stopped mid-way to pick up the review corrections. The lock owner's process was confirmed gone, and its run ID matched the cleaned-up project, before the lock was removed. That project's container, volume and network had already been removed.
- Two browser tests failed in that round:
  - The Playwright "sign out" test navigated before the unlock had finished. With the split session, the binding half exists only once unlock completes. The test now waits for the redirect; it then passed three runs in a row, and in both full runs.
  - The real-stack helper `latestImport` called the API with the cookie only. It now sends the binding half.
- Both were test-code issues; the product behaved as designed, refusing a cookie without a binding.

**Owner data preserved:**

- The access key `.local/secrets/access.key` still has SHA-256 prefix `95d214da78e4abb2` and mtime 19 December 14:01.
- The development database container and volumes, `.local/data`, `.local/infra.env`, `.env` and the test environment files were untouched.
- Every test database used its own compose project and was removed; no test containers remain.

## 7. Limitations

- **Password managers:** browsers' built-in password managers may still offer to save the access key or a token. Revfolio can only hint; the owner must choose Never.
- **Cookie overwrite:** another local port can overwrite the session cookie at the same path and sign the owner out. It cannot use the session.
- **Port squatting:** a process that binds Revfolio's web port while the web app is stopped runs at Revfolio's origin. Stop the API with the web app; prefer an uncommon `WEB_PORT` on shared machines.
- **Upgrade:** existing sessions must unlock again once.
- **Still open:** T2-07 and T2-08 (`ING-002-testing.md`) are unchanged. Neither occurred in this stage's runs.

## 8. Final verification before publication (20 December 2026)

The owner approved final verification and publication.

**Mandatory acceptance criteria.** P01 to P21 in `ING-002-testing.md` (section 2.1) are all Met:

| Criteria | Evidence |
|---|---|
| Credential storage and transport (P01 to P11) | Rerun after this remediation; the real-stack E2E repeats the `ps`, `pg_dump`, log and storage scans |
| No token in browser storage, HTML or responses (P12, P13) | Every-route test and Playwright. Browser storage now holds only the session binding half |
| ING-001 regressions and quality gates (P18, P19) | Section 6 above and the fresh frozen installation below |
| Live GitHub check (P20) | Met on 20 December 2026; token transport unchanged since |
| Documentation (P21) | Updated in this stage |

No mandatory criterion is unverified.

**Visual approval.**

- The owner approved the ING-002 visuals on 20 December 2026, recorded in the session. No agent approval was substituted. The owner reviewed screenshots of:
  - the unlock page;
  - the connections card and its dialogs;
  - discovery and batch results;
  - disconnect;
  - the repository list in the private, disconnected, dark and 375 px views.
- Two display defects found during capture were fixed with tests and included in that approval:
  - the `/unlock` breadcrumb read "Page not found" (`apps/web/lib/navigation.ts`);
  - a connection without an expiry read "expires Unknown", now "expiry unknown".
- The 375 px breadcrumb truncation is the existing backlog item ING-R-UI2.

**Deferred findings.** At publication approval the owner deferred T2-07 and T2-08 as non-blocking test-stability items (backlog ING2-T-07 and ING2-T-08). Neither is in production code.

**Gitleaks.** Both matches of the `sourcegraph-access-token` rule were checked against the full matched value. Line 4 of `ING-002-testing.md` and of this report each hold exactly the 40-character commit ID of `main` (`ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`). Both are false positives.

**Session re-authentication.**

- The session format changed. Every browser must unlock once after upgrading.
- Connections, tokens and repositories are unaffected.
- This is documented in `SETUP.md` (Unlock the app) and ADR 0007.

**Residual security limitations.** Accepted for the single-owner local model, and listed in `SETUP.md`, `SECURITY.md` and ADR 0007:

- programs running as the same OS user;
- backups, which are safe only while kept apart from `credentials.key`;
- browser built-in password managers;
- cookie overwrite, which can sign the owner out but never discloses the session;
- port takeover while the web app is stopped;
- the per-process unlock limit;
- manual token revocation on GitHub.

## 9. Publication record (20 December 2026)

| Item | Value |
|---|---|
| Branch | `feat/ing-002-private-github-import` (from `main` at `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`) |
| Implementation commit | `ae9c26eefe3ac8b92e88c0fc1d2e786fe170112a` (95 paths) |
| Staged checks | `git diff --cached --check` clean; `gitleaks git --staged`: 3 matches, each the 40-character `main` commit ID quoted in a report (verified false positives) |
| Pull request | [#9](https://github.com/Vruxak21/engineering-intelligence/pull/9), squash-merged by the repository owner account |
| Merge commit | `9a88ba35407caa2fbf4a3802630aacee3a7a3c68`; tree identical to the implementation commit |
| `main` synchronization | local `main` = `origin/main` = `9a88ba3` |
| Fresh remote clone | clone of the pushed branch, HEAD verified; cache-free `pnpm install --frozen-lockfile` (467 downloaded, 0 reused; supply-chain policies pass); build, typecheck, lint, format, setup, audit (no known vulnerabilities) exit 0; unit 546 passed + 5 skipped ×3; UI 81/81; formal 9/9; Playwright 21 passed + 2 opt-in skips; integration 85/85 (patched Git 2.56.1, isolated compose project); tree clean afterwards. Results posted on the PR |
| Branch protection and CI | none on `main`; hosted CI inactive by policy (`quality.yml.disabled`) |
| Authentication | per-command token for the repository owner account; the global active GitHub CLI account was not changed |
| Owner data | access key unchanged (SHA-256 prefix `95d214da78e4abb2`); development database container and volumes and `.local` data untouched; the ING-002 migration was not applied to the development database |
| Separate work | the `pnpm dev:up` / `dev:down` orchestrator stays on its own branch `chore/dev-orchestrator`, unpublished |
