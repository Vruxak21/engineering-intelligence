# ING-002 formal code review: private GitHub repository import

**Date:** 20 December 2026.
**Branch:** `feat/ing-002-private-github-import`, from `main` at `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`. The branch is uncommitted; nothing has been committed, pushed or merged.
**Approval:** the owner approved a fresh-context formal code review once the live GitHub check passed (it passed 4/4 on 20 December 2026; see `ING-002-testing.md` section 9.1). The review covers security, credential management, local authentication, session handling, concurrency, data integrity, privacy and UI functionality.
**Code reviewed:** the branch after the T2-05 and T2-06 remediation (section 6 of this report, and `ING-002-testing.md` section 14).
**Stopped before:** any remediation of the findings below, and publication approval. Phase 06 has not started. Remediation was approved and carried out afterwards; see section 8.

## 1. Summary

- **No Critical or High findings.**
- **3 Medium:** the session cookie reaches other localhost ports (R-01); password managers may capture the GitHub token (R-02); owner-entered expiry dates show a day early west of UTC (R-03).
- **Counts:** 3 Medium, 13 Low, 10 Info (section 3). The most notable Low is R-04: the worker can mark a freshly replaced token invalid after a stalled attempt.
- **Core design holds:** token intake and format checks, AES-256-GCM with bound additional data, key-file permission checks, token transport to Git (environment-only `extraHeader`) and to the REST API (fixed origin, no redirects), fail-closed authentication, session storage and expiry, the lock protocol for rotation, disconnect, rebind and import, and response and log hygiene were each checked against the code and found sound (section 4).
- **Spec conflicts:** five places where ADR 0007, `SECURITY.md` or `DATA_API.md` describe behaviour slightly differently from the code (section 5).

## 2. Method

- **Independence:** four reviewers ran in fresh contexts, one per area group:
  1. security and credential management;
  2. local authentication and session handling;
  3. concurrency and data integrity;
  4. privacy and UI functionality.
- **Inputs:** each reviewer received the diff against `main`, the untracked files and the governing specifications (PRD, `ARCHITECTURE.md`, ADR 0006 and 0007, `SECURITY.md`, `DATA_API.md`, `UI_UX.md`). They did not receive the testing report, project memory, task files or any earlier conclusions.
- **Constraints:** strictly read-only; no application, test, network or database runs; no secrets or `.env` / `.local` files read.
- **Verification:** every finding below was then checked against the code by the review coordinator, at the cited lines. Each finding records whether it is confirmed by reading or plausible (a behaviour that depends on a browser or on timing and was not reproduced).
- **Severity scale:**
  - **Critical / High:** exploitable disclosure of credentials or private data, or data loss, under the documented threat model.
  - **Medium:** a realistic path to credential or session exposure, or a user-visible correctness error, under conditions the threat model includes.
  - **Low:** a narrow window, a misconfiguration prerequisite, or limited user impact.
  - **Info:** a design limitation, a hardening opportunity or a documentation point.

## 3. Findings

### 3.1 Medium

| ID | Area | Finding | Locations | Scenario and evidence | Fix direction (not implemented) | Confidence |
|---|---|---|---|---|---|---|
| R-01 | Session handling | **The session cookie is sent to every port on the same host.** Cookies are scoped by host, not port, and pages on `localhost:A` and `localhost:B` are same-site, so `SameSite=Strict` does not separate them | `apps/web/lib/session-proxy.ts:21-23` (`Path=/; HttpOnly; SameSite=Strict`); `apps/api/src/local-auth.ts` (accepts any holder of the secret via `x-revfolio-session`); `docs/decisions/0007-private-github-access.md:73` | A service run by another OS account (or an untrusted dev server) on `127.0.0.1:<other port>` receives `revfolio_session` when the owner's browser visits it (a typed URL, a link in an imported README). It can then call the loopback API directly with the secret, which defeats the owner-only access-key file, the control ADR 0007 adds against other accounts on the same computer. The same service can also set a `revfolio_session` with a longer `Path`. `sessionFromRequest` (`apps/web/lib/backend-proxy.ts:34-45`) returns the first match and gives up if it is malformed, so the owner is locked out until the cookie is cleared. ADR 0007:73 says only "the same host name **and port**" is out of scope, which understates the exposure | Correct ADR 0007 and `SECURITY.md`. Consider binding the session to something only the Next.js process holds (for example, Fastify requiring a proxy-to-API secret header that only Next.js knows), so a cookie alone cannot be replayed against the API. Make `sessionFromRequest` consider every cookie of that name | Cookie attributes and direct header acceptance confirmed by reading. Cross-port delivery is standard browser behaviour (RFC 6265 §8.5); not reproduced in a browser |
| R-02 | Privacy, credential management | **Password managers may save the GitHub token and the access key.** Browsers ignore `autocomplete="off"` on password inputs | `apps/web/components/github/github-connections.tsx:185-200` (`type="password" autoComplete="off"` in a `<form>`, after the plain Label field); `apps/web/components/auth/unlock-view.tsx:77-88` | After a successful add, the dialog closes, which Chromium treats as a submitted password form. The browser may offer "Save password?" with the label as user name and `github_pat_…` as password. If accepted, the token sits in browser storage and may sync to a cloud password manager. That contradicts ADR 0007 (the token is never shown again and lives only encrypted on this machine) and the rule against external data transfer | Mark the field `autocomplete="new-password"` with the ignore attributes password managers honour (`data-1p-ignore`, `data-lpignore`, `data-bwignore`), or use a masked text field outside a `<form>`. Decide whether saving the access key is acceptable, and document it | The triggering pattern is confirmed by reading. Whether a prompt appears depends on the browser and was not reproduced (headless Playwright has no password manager) |
| R-03 | UI functionality | **An owner-entered expiry date shows as the previous day west of UTC.** The server stores the date at UTC midnight and the list formats it in local time | `apps/web/components/github/github-connections.tsx:44-49` (`Intl.DateTimeFormat(undefined, { dateStyle: "medium" })`, no `timeZone`), used at `:327` and `:554`; `apps/api/src/github-routes.ts:77-85` (`new Date(\`${value}T00:00:00Z\`)`) | In New York, entering 2027-01-15 shows "expires Jan 14, 2027 (entered by you)", while the Edit dialog pre-fills 2027-01-15. The owner may rotate or trust a token a day early or late | Format with `timeZone: "UTC"` for owner-entered dates (or always) | Confirmed by reading |

### 3.2 Low

| ID | Area | Finding | Locations | Scenario and evidence | Fix direction (not implemented) | Confidence |
|---|---|---|---|---|---|---|
| R-04 | Data integrity, credential state | **The worker marks a connection invalid without a `token_version` fence**, so a stalled old attempt can mark a newly replaced token invalid | `packages/database/src/github-connections.ts:301-308` (`markInvalid`: `WHERE id = $1` only); `apps/worker/src/repository-worker.ts:167-171` (drops `tokenVersion` from `vault.decrypt`); `packages/ingestion/src/import-job.ts:656-665` (called before the fence-checked requeue or finish) | An attempt stalls for longer than `IMPORT_STALE_MS` (60 s): a database blip, a blocked event loop or a sleeping laptop. Maintenance fails or cancels it, the owner revokes and replaces the token, then the old attempt's 401 marks the **new** token invalid. Imports, discovery and batch are refused until the owner validates again. The API path already fences (`recordValidation … AND token_version = $2`, `:282`, `:294`), and the migration comment says `token_version` lets "a worker tell that a rotation happened" | Carry `tokenVersion` into the attempt, and fence `markInvalid` on it (or use `recordValidation`). Optionally skip when the import's fence is lost | Code path confirmed; the stall timing was not reproduced. Found independently by two reviewers |
| R-05 | Data integrity | **Private and batch import bind a new repository without fencing on `token_version`**, unlike rebind | `apps/api/src/github-routes.ts:236-283` (`importPrivate`: checks access with the token decrypted once per request, then `createRepositoryWithImport({ connectionId })`); `packages/database/src/repositories.ts:512-531` (`FOR SHARE` checks status and expiry only); compare rebind at `:1557-1561` | A batch request verifies repository X with token A. Before the first row is inserted, another tab replaces the token with B, which cannot read X (`replaceToken` succeeds because no import exists yet). The row is bound and the import fails `access_denied`. No data is lost; the failure appears later | Pass the expected token version into `createRepositoryWithImport` and compare under the existing `FOR SHARE`, returning `connection_changed` | Confirmed by reading; narrow window |
| R-06 | Security, configuration | **Test-only seams turn on from environment alone in the production build.** Real tokens then go over plain HTTP to a loopback port | `packages/config/src/index.ts:223-239` (enabled by `EI_TEST_MODE === "1"`); `apps/api/package.json:9` and `apps/worker/package.json:9` (`start` reads `../../.env`); `apps/worker/src/repository-worker.ts:120-123`, `:172-175`; `packages/ingestion/src/git.ts:126-130`, `:333-337` | If `EI_TEST_MODE=1` and the origins are left in `.env`, every Bearer and Basic header goes to `http://127.0.0.1:<port>`. When the fake server is down, any OS account can bind that port. Nothing warns or refuses. ADR 0007:58 says "Production never sets them", but only convention enforces it. Checked: the owner's `.env` and `.local/infra.env` do not set `EI_TEST_MODE=1` (count only, no values read) | Refuse to start with test mode outside a test entry point (or with `NODE_ENV=production`), and log a loud start-up event whenever it is on | Confirmed by reading; needs a misconfiguration |
| R-07 | Local authentication | **The global unlock throttle lets any local process keep the owner locked out indefinitely** | `apps/api/src/local-auth.ts:158-166` (checked before the key comparison), `:183` | A process sending 10 wrong keys a minute directly to the loopback API makes every unlock, including the correct key, return 429 for as long as it keeps going. ADR 0007:72 says "one minute at a time". Recovery requires restarting the API | Compare the key before applying the throttle (the key is 256 bits), or throttle only the failure path with a delay and no hard lock; correct the ADR | Confirmed by reading |
| R-08 | Local authentication | **Concurrent attempts get past the unlock throttle** | `apps/api/src/local-auth.ts:159-160` (check), `:174` (`await auth.unlock`), `:183` (`failures.push`) | A concurrent burst passes the check before any failure is recorded, so more than 10 attempts a minute are evaluated. Brute force of a 256-bit key remains infeasible; the ADR's "10 failures a minute" is not strictly enforced | Reserve a slot synchronously before awaiting | Confirmed by reading |
| R-09 | UI functionality | **The rate-limit message promises a time that is never shown** | `apps/api/src/github-routes.ts:118-122` ("Try again after the time shown."), `:135-144` (adds `retryAt`); no `retryAt` use in `apps/web/components` or `apps/web/lib` | During Test, import by URL, discovery or rebind, the user is told to wait for a time the UI does not render | Render `retryAt` in local time, or change the message | Confirmed by reading |
| R-10 | UI functionality | **Repository browser: a stale response can overwrite the list after the filter changes** | `apps/web/components/github/private-import.tsx:118-149` (`loadPage` has no abort signal or sequence check; `githubClient.discover` accepts a `signal`) | Switching from "Private" to "All" while a page is loading: if the older request resolves last, its rows replace or join the new list, and its `finally` clears the loading state of the newer request | An `AbortController` per effect run, and drop results whose generation no longer matches | Missing guard confirmed; race not reproduced |
| R-11 | Privacy | **A typed but unsubmitted token stays in React state after Cancel**, and reappears for one render on reopen | `apps/web/components/github/github-connections.tsx:89-102` (reset only `if (open)`; the dialog component stays mounted) | The token stays in component memory and React DevTools for the session; on reopen, the first render puts it back into the password input until the effect clears it | Clear the state when `open` becomes false, or keep form state inside `DialogContent` | Confirmed by reading |
| R-12 | UI functionality | **An empty label or token gets the generic "The request is not valid."** | `github-connections.tsx:104-136`, `:275-299` (no client emptiness check); `apps/api/src/github-routes.ts:314-315`, `:443-444`, `:562` (`minLength: 1` fails schema validation before the handler); `apps/api/src/repository-routes.ts:85-91` | Submitting with an empty token shows an unhelpful message, and the token field is already cleared | Field-specific client validation, or let handlers return the specific codes | Confirmed by reading |
| R-13 | UI functionality | **The rebind panel hides a failed connection load and suggests adding a connection** | `apps/web/components/github/private-import.tsx:507` (reads only `connections`), `:53-55`, `:548-554` | A network error or 5xx tells the user they have no connections | Show the load error, as `PrivateImportPanel` does at `:401` | Confirmed by reading |
| R-14 | Accessibility | **The "Repository source" radio group has no arrow-key navigation or roving tab stop** | `apps/web/components/repositories/repositories-view.tsx:400-420`; baseline `docs/design/UI_UX.md:3`, implemented in `theme-selector.tsx:113` | Keyboard users get one tab stop per option and no arrow keys, against the project's own baseline | Reuse the theme selector's key handling, or a segmented control without radio roles | Confirmed by reading |
| R-15 | Accessibility | **Connection dialog errors are not tied to their fields** | `github-connections.tsx:162-175`, `:185-200`, `:226-230`, `:315-322`, `:343-347`, `:424-436` (no `aria-invalid` / `aria-describedby`; focus is not returned to a cleared field) | A screen-reader user hears the alert once; back in the Label field nothing says it is invalid or why it was emptied. The URL and unlock forms already link errors | Add `aria-invalid` and `aria-describedby`; focus the field after a refusal | Confirmed by reading |
| R-16 | UI functionality, accessibility | **Batch results are not announced, and the first load looks like "Load more"**; plus small state glitches | `private-import.tsx:223-242`, `:111`, `:294-308`; `github-connections.tsx:283`, `:492-495`, `:146`, `:400`; `github-routes.ts:548-597` | No live region for batch results; a spinning "Load more" on an empty list during the first load. Old errors stay visible while saving; testing two connections re-enables the first button early; dialog titles lose the label during the close animation; a rename and an expiry update are two statements, so a failing expiry leaves the rename applied while the UI shows an error | A live-region summary, a proper initial loading state and a Retry label; clear errors on submit; per-connection testing state; one statement or transaction for rename and expiry | Confirmed by reading |

### 3.3 Info

| ID | Area | Note | Locations |
|---|---|---|---|
| R-17 | Session | Unlocking again does not end the previous session; it stays valid until idle (12 h) or absolute (7 d) expiry. Not fixation, since the server generates every secret | `apps/web/lib/session-proxy.ts:25-63`; `apps/api/src/local-auth.ts:174-195` |
| R-18 | Session | Any well-formed session header costs an `UPDATE` and a `SELECT`, and the access-key file is re-checked at most once a second: a small local denial-of-service amplifier | `packages/database/src/local-sessions.ts:50-77`; `apps/api/src/local-auth.ts:64-74` |
| R-19 | Platform | Secret-file owner checks are skipped where `process.getuid` is absent (Windows), and mode bits are not meaningful there. Windows support is not stated either way | `packages/storage/src/secret-file.ts:40-41`, `:62-63`, `:81-84`, `:101`; `scripts/auth-key.mjs:46`, `:58`, `:78` |
| R-20 | Session | No `Secure` attribute or `__Host-` prefix on the cookie. Correct for loopback HTTP as ADR 0007 states; needed if HTTPS deployment is ever supported | `apps/web/lib/session-proxy.ts:22` |
| R-21 | Data integrity | A successful validation can overwrite an `invalid` status the worker set at the same token version, briefly showing a revoked token as active until the next import fails | `apps/api/src/github-routes.ts:383-428`; `packages/database/src/github-connections.ts:276-289` |
| R-22 | Data retention | A public (anonymous) repository that later becomes private cannot be moved to a connection; it must be deleted (losing snapshots) and imported again | `packages/database/src/repositories.ts:1550`; `apps/api/src/github-routes.ts:927-932` |
| R-23 | Data integrity, UI | `activeImportCount` and the disconnect guard count imports of repositories being deleted, while `repositoryCount` does not; `listBoundRepositories` is capped at 200 while the count is not. The web proxies `repositories-bound` but no UI calls it | `packages/database/src/github-connections.ts:66-71`, `:108-111`, `:378` |
| R-24 | Migration | The ING-002 migration has no explicit transaction, like the ING-001 migrations, and is forward-only; a mid-file failure would need manual repair. Whether Prisma wraps it in a transaction was not verified. Grants come from default privileges, which assumes the migration role owns the schema (true for the documented `ei_migrate` setup) | `packages/database/prisma/migrations/20261219120000_ing_002_private_github/migration.sql:1-58` |
| R-25 | Key files | A crash between creating a key file (`O_EXCL`) and writing it leaves an empty file that fails as `invalid_content` and is never recreated. This is fail-closed, but recovery is a manual delete that is not documented | `packages/storage/src/secret-file.ts:121-168`; `packages/ingestion/src/credential-vault.ts:48-62` |
| R-26 | Design limits | No credential-key rotation: if `credentials.key` is suspected compromised, every connection must be deleted and added again, and every bound repository rebound. Repository identity is owner and name only, so a deleted and re-created repository of the same name is treated as the same one | `packages/ingestion/src/credential-vault.ts:85-101`; `apps/api/src/github-routes.ts:938-946`; `packages/ingestion/src/github-api.ts:366-371` |

## 4. Areas checked and found sound

**Credential management**
- Only fine-grained tokens are accepted (`^github_pat_[A-Za-z0-9_]{20,244}$`, at most 255 characters); classic and other `gh*_` tokens are refused before any network call; the character set rules out header injection (`packages/ingestion/src/credentials.ts:24-41`).
- AES-256-GCM, a fresh 12-byte nonce each time, additional data binding installation, connection and key id; every decrypt failure collapses to a fixed error; database CHECK constraints match (`credentials.ts:97-149`; `credential-vault.ts:141-144`; migration).
- A key is created only when the file is missing and no ciphertext exists; the worker never creates one; a mixed key is refused (`credential-vault.ts:48-62`, `:93-94`).
- Key and access-key files: owner-only directory and file, `O_NOFOLLOW`, dev/inode re-check after open, bounded size, exact hex content (`packages/storage/src/secret-file.ts:50-150`; `scripts/auth-key.mjs:56-93`).

**Token transport**
- Git: the token is only in the child's environment as an origin-scoped `extraHeader`, never in arguments; credential helpers and prompts disabled; system and global config ignored; redirects off; HTTPS only; no trace variables inherited; the remote must be canonical GitHub (`packages/ingestion/src/git.ts:106-196`, `:350-358`; `github-url.ts:145-153`).
- REST: fixed origin, `redirect: "manual"`, timeouts and bounded bodies, encoded path parts, `Link` pagination reduced to a page number from the same origin and path (`packages/ingestion/src/github-api.ts:144-167`, `:225-277`).
- Untrusted GitHub data is re-validated; renamed or transferred repositories are refused by exact owner/name match (`github-api.ts:169-211`, `:291-298`, `:366-371`).

**Credential-in-text-field guard (T2-05)**
- Runs at `preValidation`, after authentication, over body and query including object keys, with a fixed reply; exempting `token` and `accessKey` is safe because strict schemas reject stray keys elsewhere; params are UUID-validated; the regexes are linear (`apps/api/src/credential-guard.ts`; `apps/api/src/request-security.ts:51-72`).
- The web helper matches the API detector, and each form refuses and clears the field before sending and on the server's code.

**Local authentication and sessions**
- 256-bit access key compared in constant time after a format check; 250 ms delay on failure; 503 and never unlock when the file is missing or insecure (`apps/api/src/local-auth.ts:84-89`, `:167-184`).
- Sessions: 32 random bytes, only the SHA-256 stored, unique; idle (12 h) and absolute (7 d) expiry enforced in SQL with database time; bound to the access key's HMAC id, so replacing the key file ends every session within about a second (`packages/database/src/local-sessions.ts:30-90`; `local-auth.ts:36-80`).
- Fail-closed: only routes with `config.public === true` (`/health`, `/ready`, `GET` and `POST /session`) skip authentication; unknown routes, OPTIONS and error paths get 401 (`local-auth.ts:119-132`; `app.ts:45-48`).
- CSRF and DNS rebinding: loopback `Host`, `Sec-Fetch-Site` and `Origin` checks and JSON-only mutations in both Next.js and Fastify (`apps/web/lib/backend-proxy.ts:74-147`; `apps/api/src/request-security.ts:73-128`).
- Client-supplied session headers are never forwarded; the unlock secret is moved into the cookie and removed from the body; `?next=` cannot redirect off-site (`backend-proxy.ts:243-252`; `session-proxy.ts:34-58`; `repository-client.ts:467-471`).

**Concurrency and data integrity**
- Token replacement (`FOR UPDATE`, version compare-and-set, refused while imports are active), import requests and repository creation (connection `FOR SHARE`), disconnect (repository rows then connection) and rebind (repository `FOR UPDATE`, version check) take locks in a consistent order; no deadlock path found (`packages/database/src/github-connections.ts:227-368`; `repositories.ts:512-647`, `:1531-1570`).
- A disconnected private repository is never fetched anonymously (`connection_missing`); the `access_mode`/`connection_id` CHECK and `ON DELETE SET NULL` hold that invariant (migration `:35-44`).
- Rows-without-enqueue is repaired by maintenance; duplicate sends are harmless; batch is idempotent through `ON CONFLICT DO NOTHING` (`repositories.ts:1287-1300`).
- Existing ING-001 rows migrate to `anonymous` with data preserved.

**Privacy and UI**
- Responses use the `publicConnection` allowlist; logs carry fixed codes only; Fastify has no logger; the error handler returns fixed text; Next.js has no `console` calls; `localStorage` holds only preferences and the selected project; every proxy response is `no-store` (`apps/api/src/github-routes.ts:88-103`; `apps/api/src/repository-routes.ts:79-117`; `backend-proxy.ts:24`, `:307-311`).
- The token is cleared from state on submit and never displayed again; untrusted GitHub names and descriptions render as text only; the disconnect confirmation is exact; batch selection is capped at 20 on both sides; the private panel resets per project.

## 5. Conflicts between the specifications and the code

| # | Specification says | Code does | Related |
|---|---|---|---|
| 1 | ADR 0007:73: another app on "the same host name and port" is out of scope | Cookies reach every port on the host | R-01 |
| 2 | ADR 0007:72: a local attacker can delay unlocking "one minute at a time"; ADR 0007:20: "10 failures a minute" | The lock-out lasts as long as the attacker continues; concurrent bursts exceed 10 | R-07, R-08 |
| 3 | ADR 0007:18 and `SECURITY.md`: "the session routes" are public | Only `GET` and `POST /session` are public; both sign-out routes need a session (stricter) | — |
| 4 | ADR 0007: a 401 marks the connection invalid "until the token is replaced"; the migration: `token_version` lets a worker detect rotation. ADR 0007 and `DATA_API.md`: access is re-verified, fenced by version for rebinding | The worker's invalidation is unfenced; create and batch are not version-fenced | R-04, R-05 |
| 5 | ADR 0007:58: "Production never sets" the test seams | Enforced only by convention | R-06 |
| 6 | `UI_UX.md:3`: radio groups use arrow keys and a roving tab stop | The new source radio group does not | R-14 |
| 7 | ADR 0007 and `SECURITY.md`: the credential lives only encrypted on this machine | Password-manager capture is not addressed | R-02 |
| 8 | `DATA_API.md`: default privileges cover new tables | True only when the migration role owns the schema (the documented setup) | R-24 |

## 6. Code state reviewed

The review covered the branch after the approved T2-05 and T2-06 remediation:

- **T2-05:** an app-wide `preValidation` guard (`apps/api/src/credential-guard.ts`, registered in `apps/api/src/app.ts`) refuses a recognizable GitHub credential in any body or query field other than `token` and `accessKey`, with `400 credential_in_text_field` and a fixed message. The detector is `containsGitHubCredential` in `packages/ingestion/src/credentials.ts`. The web forms (project name, public and private URL, connection label on add and edit) refuse it before sending and clear the field, and clear it again on the server's code (`apps/web/lib/credential-text.ts`).
- **T2-06:** `classifyGitFailure` maps Git's `returned error: 429` to `rate_limited` in both access modes; `rate_limited` stays transient, so retries are unchanged, and 5xx stays `network` (`packages/ingestion/src/git.ts`).

Test evidence for both is in `ING-002-testing.md` section 14.

## 7. Recommendation and next step

- No finding blocks correctness of the approved scope or exposes a stored credential under the documented threat model, but R-01 and R-02 are realistic credential-exposure paths and R-03 shows wrong dates; they are recommended before publication.
- R-04 to R-16 are narrow or low-impact; R-04 and R-05 (version fencing) and R-06 (test-mode refusal) are small, contained changes.
- The Info items are documentation or design decisions for the owner.
- **Nothing in this report has been fixed.** Remediation requires the owner's approval, finding by finding or as a set.

## 8. Remediation status (added 20 December 2026)

The owner approved remediation of R-01 to R-16, R-21 and documentation of R-25, and asked for the remaining Info items to be recorded in the backlog. Details, tests, negative controls and the focused review of the corrections are in [`ING-002-remediation.md`](ING-002-remediation.md). Sections 1 to 7 above are kept as written at review time.

| Finding | Status |
|---|---|
| R-01 | Resolved: split session (cookie half and `localStorage` binding half; owner decision), both required by Fastify and Next.js; the last four same-name cookies are forwarded (corrected after the focused review) |
| R-02 | Mitigated: `autocomplete="off"` and third-party ignore hints, honest wording; built-in browser managers may still offer to save (documented limitation) |
| R-03 | Resolved: owner dates are formatted in UTC |
| R-04, R-05 | Resolved: token-version fencing for worker rejections and repository creation |
| R-06 | Resolved: test mode is an allowlist (`NODE_ENV=test`, source entry points only); tightened after the focused review |
| R-07, R-08 | Resolved: the correct key is always accepted; failures are counted synchronously |
| R-09 to R-16 | Resolved; R-15 and R-16(a) completed after the focused review |
| R-21 | Resolved: a revival refused by the database is reported as `409 connection_changed` |
| R-25 | Documented: key-file recovery steps in `SETUP.md` |
| R-17 to R-20, R-22 to R-24, R-26 | Recorded in `tasks/BACKLOG.md` |
