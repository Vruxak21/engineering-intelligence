# ING-002 plan: private GitHub repository import

- **Task:** `ING-002`, private GitHub repository import (Phase 05; PRD modules M01 ingestion, M17 security, M18 connectors).
- **Stage:** research and planning only. No application code, dependency, schema or configuration change has been made.
- **Date:** 19 December 2026.
- **Baseline:** `main` = `origin/main` = `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7` (ING-001 PR #6, completion record PR #7, repeat-cancel fix PR #8).
- **Task branch:** `feat/ing-002-private-github-import`, created from that SHA.
- **Approval:** **approved 19 December 2026** with one significant correction: loopback binding alone is insufficient protection for private repositories and credentials. Decisions and resulting changes are in section 14. Implementation: [ING-002-implementation.md](./ING-002-implementation.md).

## 1. Objective

A user connects GitHub once with a fine-grained personal access token (PAT), sees the private repositories that token can read, selects one or more, and imports them into a project. The import, re-import, file listing, cancellation and deletion behave exactly like ING-001. The token never leaves the local installation except in requests to GitHub. It never appears in logs, process arguments, repository URLs, Git configuration, browser storage or API responses.

## 2. Scope

**In scope**

- Fine-grained PAT connections: add, validate, list, test, replace (rotate), disconnect.
- Encrypted local credential storage and key management.
- Expiry tracking and warnings, invalid and revoked token detection.
- Discovery of the private repositories a connection can read, with pagination and search, and selection for import.
- Authenticated `ls-remote`, clone, re-import and REST metadata, reusing the ING-001 pipeline.
- GitHub rate-limit, pagination and authentication-failure handling.
- Private-repository visibility in the data model and UI; deletion of private data.
- Connection management UI in Settings and private import UI on the Repositories page.
- Regression, integration, security and end-to-end tests.

**Out of scope**

- ZIP and local-folder imports (Phase 06, per your instruction; see Q10).
- GitHub Apps, OAuth Apps, SSH keys and classic PATs (section 4).
- Webhooks and automatic sync (SYNC-001), indexing (IDX-001), multi-user access control (TEAM-001).
- Organisations' SSO enforcement flows beyond reporting the error GitHub returns.

## 3. Current evidence (verified on `ef82374`)

- **Git runner** (`packages/ingestion/src/git.ts`): an allowlisted environment with `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=/usr/bin/false`, `credential.helper=` and `core.askPass=`, `GIT_ALLOW_PROTOCOL=https`, redirects refused. No credential path exists today; ING-002 must add exactly one, deliberately.
- **Process guard** (`process-guard.ts`): reads `ps -A -ww -o pid= -o pgid= -o command=`, command lines only, never environments.
- **Job payloads** (`packages/queue/src/repository-jobs.ts`): pg-boss jobs carry only an import or repository id. pg-boss stores payloads in PostgreSQL, so a token must never be placed in one.
- **Remote resolution** (`import-job.ts`): `remoteUrlFor` returns the canonical `https://github.com/<owner>/<repo>.git`; a clone records that URL (without credentials) in the bare repository's config.
- **Error catalogue** (`errors.ts`): fixed messages; raw Git output, URLs and stacks never reach users. `not_found_or_private` currently says "Only public GitHub repositories can be imported."
- **REST metadata** (`github-metadata.ts`): anonymous `GET /repos/{owner}/{repo}`, bounded body, redirects refused, 403/429 treated as rate limiting.
- **Schema** (`20261218120000_ing_001_repository_import`): `repositories` has no visibility or credential column; `canonical_url` is constrained to `https://github.com/%.git`.
- **Request boundary**: Next.js and Fastify each enforce loopback `Host`, same-origin mutations, JSON-only bodies, 16 KiB limits and unknown-field rejection. The API has no request logging; services log fixed JSON events.
- **Backups**: `pnpm infra:backup` writes a full `pg_dump` to `.local/backups/`. Anything stored in the database is in every backup.
- **Users**: there is no authentication. Anyone who can reach `127.0.0.1:3000` on this machine can use the app (section 7, risk R1).

## 4. Alternatives and recommended approach

### 4.1 How the user authenticates to GitHub

| Option | Least privilege | Zero cost and local | Setup for a self-hoster | Verdict |
|---|---|---|---|---|
| **Fine-grained PAT** | Per-repository selection; read-only Contents and Metadata | Yes | Create a token in GitHub settings | **Recommended** (your requirement) |
| Classic PAT | `repo` scope grants read and write to every private repository | Yes | Simple | Rejected by default (Q2) |
| OAuth App device flow | `repo` scope only: same over-privilege as classic | Needs a registered OAuth App; a project-wide client id is a central dependency | Medium | Rejected |
| GitHub App (user or installation tokens) | Fine-grained, short-lived tokens | Each self-hoster registers an app and guards its private key | High | Deferred to TEAM-001 |
| SSH deploy keys | One repository per key, read-only | Yes | One key per repository; adds SSH transport and host-key handling that ING-001 deliberately excludes | Rejected |
| Reuse the user's Git credential helper or `gh` login | Whatever the user's login can do | Yes | None | Rejected: breaks isolation, and ING-001 disables helpers on purpose |

### 4.2 Where the token is stored

| Option | At rest | In backups | Works headless or in Docker later | New dependencies | Verdict |
|---|---|---|---|---|---|
| `.env` variable | Plaintext | No | Yes | None | Rejected: no UI management, one token, restart to rotate |
| Plaintext `0600` file | Plaintext | No | Yes | None | Rejected |
| OS keychain via a native module (for example `@napi-rs/keyring`) | Encrypted by the OS | No | No on Linux without a secret service, or in containers | Native build: needs an `allowBuilds` exception and trust review | Alternative (Q1) |
| OS keychain via CLI (`security` on macOS) | Encrypted by the OS | No | macOS only | None | Rejected: `security add-generic-password -w <secret>` puts the secret in process arguments |
| **AES-256-GCM ciphertext in PostgreSQL, key in a separate `0600` key file** | Encrypted; key outside the database | Ciphertext only; useless without the key file | Yes | None (`node:crypto`) | **Recommended** (Q1) |

**Recommended design.** The token is encrypted with AES-256-GCM (random 96-bit nonce per encryption). The additional authenticated data binds it to the installation id, connection id and key id, so ciphertext copied to another row or database fails to decrypt. The 32-byte key lives in `.local/secrets/credentials.key` (Q12), directory `0700`, file `0600`, created atomically (`O_EXCL`) on first use, outside the database, `EI_DATA_DIR` and backups. If ciphertexts exist but the key is missing or different (detected by a stored key fingerprint), connections show `key_unavailable` and the key is never regenerated over them. A lost key means re-entering tokens, by design. Residual risk: a process running as the same OS user can read both the key and the database. That is true of every local credential store except an OS keychain with per-application access control.

### 4.3 How Git receives the token

| Option | Process arguments | Written to disk | Verdict |
|---|---|---|---|
| Token in the remote URL | Yes | Yes (bare repository config) | Rejected |
| `-c http.extraHeader=…` argument | Yes | No | Rejected |
| `GIT_ASKPASS` helper reading an environment variable | No | No | Rejected: same exposure as below plus an extra executable and an extra round trip |
| Credential helper over an inherited file descriptor | No | No | Rejected: descriptor inheritance through Git is not portable |
| **`GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_0`/`GIT_CONFIG_VALUE_0` environment, setting `http.https://github.com/.extraHeader` to an `Authorization` header** | No | No | **Recommended** |

GitHub documents the token as an HTTPS password (G1), so the header carries HTTP Basic credentials with a placeholder username. Sending them as `http.extraHeader` is not documented by GitHub (G2); the live check (P20) confirms it, and the documented password-prompt path through a `GIT_ASKPASS` helper is the fallback. The header is scoped by URL to `https://github.com/` only, redirects stay refused, and the value exists only in the Git child's environment for that command. On macOS and Linux a process environment is readable only by the same user or root. The process guard never reads environments. A test asserts the token is absent from `ps` output, the bare repository (all files) and every log line during an authenticated clone. The exact header form is fixed by section 5.1.

## 5. Design

### 5.1 GitHub facts the design relies on

Checked against GitHub's official documentation during planning; the record is in section 5.10. Items marked "unverified" there become implementation-time checks against the fake server and the opt-in live test, not assumptions. Two affect the design: the `http.extraHeader` form (G2, with an `GIT_ASKPASS` fallback) and the expiry header (G10, with a manual expiry date).

### 5.2 Data model (one forward raw-SQL migration, `app` schema, ING-001 conventions)

- **`app.github_connections`**: `id`, `label` (1–80), `github_user_id` (bigint), `github_login` (1–39), `token_kind` (`fine_grained`), `ciphertext`, `nonce`, `key_id`, `expires_at` (nullable: GitHub may report no expiry), `status` (`active`, `invalid`, `expired`, `key_unavailable`), `last_validated_at`, `last_error_code`, `created_at`, `updated_at`. Check constraints on lengths and enumerations. Unique `(github_user_id, label)`.
- **`app.repositories`**: add `visibility` (`public`, `private`, nullable until first metadata) and `connection_id` (nullable FK to `github_connections`, `ON DELETE SET NULL`; Q4). A check keeps `connection_id` null for repositories imported anonymously.
- **`app.credential_keys`**: one row per key id with a fingerprint (HMAC-SHA-256 of a constant under the key), so a wrong key file is detected without trial decryption.
- `ei_app` gets DML only, as before. Ciphertext columns are never selected by list queries; only the worker's and API's decrypt path reads them, through one store function.

### 5.3 Credential lifecycle

| Action | Behaviour |
|---|---|
| Add | Browser posts `{label, token}` once. The server checks the format (fine-grained prefix, length and character set), calls GitHub to identify the user and read the expiry, refuses classic tokens (Q2), encrypts and stores. The response holds metadata only. |
| Validate ("Test") | Decrypt in memory, call GitHub, update `status`, `last_validated_at` and `expires_at`. |
| Expiry | Stored expiry drives warnings (Q9; default 7 days) and status `expired`. Imports with an expired connection fail fast as `credential_expired` without contacting GitHub. |
| Invalid or revoked on GitHub | A 401 from REST, or Git's authentication failure, marks the connection `invalid` and fails the import as `credential_invalid` (not retried). |
| Replace (rotate) | Same flow as Add for an existing connection. The new token must belong to the same GitHub user id; otherwise it is refused (`credential_user_mismatch`), so repositories are never silently fetched as a different identity. |
| Disconnect | Deletes the ciphertext row in one transaction. Repositories bound to it keep their snapshots but cannot re-import until bound to another connection (Q4). Optional remote revocation (Q6). |

Tokens are held only in local variables for the duration of a request or Git command, never in module state, caches, errors or job payloads. Errors carry codes, never values.

### 5.4 Discovery and selection

- `GET /api/github/connections/:id/repositories?page=N&q=…` lists repositories the token can read, one GitHub page (100) at a time, with `nextPage`. The page number is validated; `Link` headers are parsed strictly and only same-origin `api.github.com` links are followed. A hard cap (for example 50 pages, 5,000 repositories) bounds work.
- Results show owner, name, private or public, archived, default branch, size and whether the repository is already in the selected project.
- The user selects up to 20 repositories per request (Q5). The server re-checks each against the connection (`GET /repos/{owner}/{repo}`) before creating rows, so a crafted request cannot import a repository the token cannot read.
- Pasting a URL still works; for a private URL the user picks the connection.
- Nothing from discovery is stored except the repositories the user imports.

### 5.5 Pipeline changes (reusing ING-001)

- `remoteUrlFor` is unchanged: Git always receives the canonical URL without credentials.
- The worker, for a repository with `connection_id`, loads and decrypts the token just before `ls-remote`, the clone and REST metadata, and passes it to the Git runner as an option. `buildGitEnvironment` adds the three `GIT_CONFIG_*` variables only when a token is supplied. The token is dropped when the command ends.
- `classifyGitFailure` gains authentication outcomes (`credential_invalid`, `access_denied`), distinguished from `not_found_or_private`, from fixed stderr patterns only. Raw stderr is still never stored or shown.
- REST metadata uses the token when present, records `visibility`, and keeps the ING-001 bounded-body, no-redirect rules.
- Re-import uses the connection's current token, so a rotation applies immediately.
- Public imports remain anonymous even when a connection exists (Q5).
- Deletion, pruning, storage ownership, the process guard and leases are unchanged and apply equally to private repositories.

### 5.6 GitHub REST client (`packages/ingestion/src/github-api.ts`)

- One small client shared by validation, discovery and metadata: fixed host `api.github.com`, `redirect: "error"`, timeouts, 1 MiB bounded bodies, `X-GitHub-Api-Version` pinned, `User-Agent` generic.
- Rate limits: reads `x-ratelimit-remaining`, `x-ratelimit-reset` and `retry-after`; a primary or secondary limit returns `github_rate_limited` with the reset time. The UI shows when to retry; the worker treats it as transient, as ING-001 does.
- Authentication failures (401), missing permission (403 without rate-limit headers) and not found (404) map to distinct codes.
- A test-only base URL override (loopback only, refused in production configuration) points the client at the fake GitHub server (Q11).

### 5.7 API (Fastify, loopback, schema-validated; mirrored in Next.js route handlers)

- `GET /github/connections`, `POST /github/connections`, `POST /github/connections/:id/validate`, `PUT /github/connections/:id/token`, `DELETE /github/connections/:id`.
- `GET /github/connections/:id/repositories`.
- `POST /projects/:id/repositories` accepts an optional `connectionId`; a new `POST /projects/:id/repositories/batch` accepts up to 20 `{owner, name}` with a `connectionId`.
- Token fields are accepted only in the two token-bearing POST/PUT bodies, validated as strings of bounded length, and never echoed, even in validation errors. Responses are `no-store`.
- Every response schema is an allowlist; a test serialises every route's response for a seeded connection and asserts the token, its prefix and any substring of 8 or more characters are absent.

### 5.8 Web

- **Settings → GitHub connections:** list (label, GitHub login, status, expiry, last checked); add form with a password field (`autocomplete="off"`, `spellcheck={false}`), cleared on submit and unmount; guidance for creating a fine-grained token with read-only Contents and Metadata on selected repositories; Test, Replace and Disconnect (typed confirmation that names the affected repositories).
- **Repositories → Import:** a source switch, "Public URL" or "Private (GitHub connection)". Private mode shows the connection picker, a searchable, paginated repository list with multi-select, and an import button.
- **List and detail:** a "Private" badge; the detail page names the connection and, for `credential_*` failures, links to Settings to fix it.
- The token is never written to `localStorage`, `sessionStorage`, IndexedDB, cookies, URLs or query strings, and never rendered back.

### 5.9 Logging and diagnostics

- New fixed events: `github_connection_added`, `…_validated`, `…_invalid`, `…_removed`, with connection id, status and error code only.
- No GitHub login, repository name or token in worker logs (repository ids only), consistent with ING-001.
- A log-scrubbing test runs the integration and E2E suites with a sentinel token and fails if the sentinel or its base64 form appears anywhere in captured output.

### 5.10 GitHub documentation verification record

Checked against docs.github.com and github.blog on 19 December 2026. Quotes come from fetched page summaries; confirm exact wording before citing in ADR 0007.

| # | Fact | Status | Source | Design consequence |
|---|---|---|---|---|
| G1 | A PAT is entered as the password for HTTPS Git operations; the username is not used to authenticate. PATs work only over HTTPS | Verified | [Managing PATs](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) | HTTP Basic credentials with a fixed placeholder username |
| G2 | Sending those credentials as an `http.extraHeader` `Authorization: Basic` header | **Unverified** (no official page) | — | Primary method, gated by the live check (P20). Fallback if it fails: a repository-shipped `GIT_ASKPASS` helper that prints the token from its environment, the documented password-prompt path, with the same exposure profile |
| G3 | A token in the clone URL is written to the repository config in plaintext | Verified (older blog) | [GitHub blog, 2012](https://github.blog/2012-09-21-easier-builds-and-deployments-using-git-over-https-and-oauth/) | Confirms rejecting URL credentials |
| G4 | `GET /user/repos` and `GET /repos/{owner}/{repo}` need Repository "Metadata: read" | Verified | [Permissions for fine-grained PATs](https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens) | Required permission in the guidance |
| G5 | Clone and fetch need "Contents: read" | Documented for GitHub Apps; **unverified** for PATs | [Choosing permissions for a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app) | Guidance asks for Contents: read; the live check confirms |
| G6 | `GET /user/repos`: `per_page` up to 100; lists repositories where the user has explicit permission | Verified | [List repositories for the authenticated user](https://docs.github.com/en/rest/repos/repos#list-repositories-for-the-authenticated-user) | Page size 100 |
| G7 | That a fine-grained PAT's `/user/repos` returns only granted repositories; `Link` pagination | **Unverified** | — | Discovery shows what GitHub returns, re-checks each selection (section 5.4), and the live check records actual behaviour |
| G8 | A fine-grained token covers one owner (user or organisation), can be limited to specific repositories, and always has read access to all public repositories | Verified | Managing PATs | Discovery shows a Private/Public badge and filters to private by default |
| G9 | Lifetime 1–366 days or none; default 30; organisations can cap it and block over-limit tokens | Verified | Managing PATs; [Organisation PAT policy](https://docs.github.com/en/organizations/managing-programmatic-access-to-your-organization/setting-a-personal-access-token-policy-for-your-organization) | Expiry warnings (Q9) |
| G10 | Response header `GitHub-Authentication-Token-Expiration` | Mentioned only in a 2021 GHES blog; format and fine-grained support **unverified** | [GHES 3.3 blog](https://github.blog/2021-11-09-github-enterprise-server-3-3-enhances-ci-cd-and-adds-a-new-security-manager-role) | Read when present; otherwise the user may enter the expiry date shown by GitHub, or leave it unknown (Q9) |
| G11 | Primary limit 5,000 requests per hour; exceeding it gives 403 or 429 with `x-ratelimit-remaining: 0`; `x-ratelimit-reset` in UTC epoch seconds; secondary limits give 403 or 429 with a message; honour `retry-after`, else wait until reset, else at least one minute with exponential backoff; continuing may ban the integration | Verified | [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) | Section 5.6 rules, including no requests before the reset time |
| G12 | Invalid credentials return 401; repeated invalid attempts cause a temporary 403 even for valid credentials; missing permission returns 404 or 403 ("Resource not accessible by personal access token"), with `X-Accepted-GitHub-Permissions` | Verified | [Authenticating to the REST API](https://docs.github.com/en/rest/authentication/authenticating-to-the-rest-api); [Troubleshooting](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api) | A 401 marks the connection invalid at once and stops further attempts with it; permission errors report the needed permission |
| G13 | Expired or revoked tokens can no longer authenticate Git or API requests; the exact status code is **unverified** (401 likely) | Partly verified | [Token expiration and revocation](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/token-expiration-and-revocation) | Treat any 401 as invalid; the fake server covers both |
| G14 | Prefixes `github_pat_` (fine-grained) and `ghp_` (classic); support tokens up to 255 characters | Verified | [About authentication](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/about-authentication-to-github); [2021 changelog](https://github.blog/changelog/2021-03-31-authentication-token-format-updates-are-generally-available/) | Format check: prefix, at most 255 characters, URL-safe characters only |
| G15 | `POST /credentials/revoke` revokes leaked credentials including `github_pat_`; unauthenticated (authenticated requests get 403); 60 requests per hour; 202 does not confirm revocation; the owner is notified | Verified | [Credential revocation](https://docs.github.com/en/rest/credentials/revoke) | Optional on disconnect (Q6), reported as "requested", never as "revoked" |
| G16 | Organisations can block fine-grained PATs; approval is required by default (owners excepted); a pending token cannot access organisation resources | Verified | Organisation PAT policy | Access failures on organisation repositories show "approval may be pending" guidance |

## 6. Files (planned)

| Area | Files |
|---|---|
| Migration | `packages/database/prisma/migrations/<ts>_ing_002_github_connections/migration.sql` |
| Data layer | `packages/database/src/github-connections.ts`; `repositories.ts` (visibility, connection id) |
| Crypto and keys | `packages/ingestion/src/credentials.ts` (AES-256-GCM, key file, fingerprint) |
| GitHub client | `packages/ingestion/src/github-api.ts`; `github-metadata.ts` refactored onto it |
| Git | `packages/ingestion/src/git.ts` (token option, `GIT_CONFIG_*`, failure classification); `errors.ts` (new codes and messages) |
| Pipeline | `packages/ingestion/src/import-job.ts`; `apps/worker/src/repository-worker.ts` |
| API | `apps/api/src/github-routes.ts`; `repository-routes.ts`; `packages/config` (key path, test-only API base) |
| Web | `apps/web/app/api/github/**`; `components/settings/github-connections.tsx`; `components/repositories/*` (source switch, picker, badges); `lib/repository-client.ts` |
| Tests | unit, API, integration (fake GitHub REST server and authenticated Git HTTP fixture server), UI, Playwright E2E, security scans |
| Docs | ADR 0007; `SECURITY.md`, `DATA_API.md`, `ARCHITECTURE.md`, `SETUP.md`, `TESTING.md`, `.env.example`; task and memory records |

No new runtime dependency is planned. The authenticated Git fixture uses `git http-backend` (part of the patched Git already required) behind a small Node test server serving only fixture repositories the tests create.

## 7. Security, privacy and resource risks

| ID | Risk | Mitigation | Residual |
|---|---|---|---|
| R1 | No user authentication: any local OS user or process that can reach `127.0.0.1:3000` can import or list private repositories through the app | Loopback, Host and Origin checks block other machines and websites | Other accounts on the same computer can reach loopback. Acceptable on a single-user machine only (Q13) |
| R2 | Same-user malware reads the key file and database | File permissions; ciphertext useless without the key | Inherent to local storage without an OS keychain (Q1) |
| R3 | Token leaks through process arguments, URLs or Git config | Environment-only `GIT_CONFIG_*`, URL-scoped header, tests on `ps`, storage and logs | Same-user processes can read a child's environment while Git runs |
| R4 | Token leaks through logs, errors, responses or browser storage | Fixed event vocabulary, allowlisted response schemas, sentinel scans, Playwright storage checks | — |
| R5 | Over-privileged tokens | Classic tokens refused; guidance for read-only selected repositories; permission check reports write access as a warning | GitHub cannot report every fine-grained permission (section 5.10) |
| R6 | Private data in backups | Backups contain file paths and metadata of private repositories, not tokens or blobs | Documented in `SETUP.md`; backups stay in `.local/backups` (`0700`) |
| R7 | Private blobs at rest (including `.env` files) | ING-001 storage controls: `0700`, UUID paths, never served, removed on deletion | Full-disk encryption recommended |
| R8 | GitHub rate limits and large organisations | Page cap, reset-aware errors, transient retry with backoff | Very large accounts must search or paste URLs |
| R9 | Hostile pagination or redirect from a spoofed API response | Fixed host, `redirect: "error"`, strict `Link` parsing | — |

Licensing: no new dependency. Zero cost: GitHub fine-grained PATs and REST access are free; no paid service is introduced.

## 8. Acceptance criteria (measurable)

| ID | Criterion | Evidence |
|---|---|---|
| P01 | A valid fine-grained token is stored encrypted; the database never contains it in plaintext | Integration test greps a sentinel token across a full `pg_dump`: 0 matches |
| P02 | Ciphertext moved to another row, database or key fails to decrypt | Unit tests (AAD, wrong key, tamper): 100% rejected |
| P03 | Missing or wrong key file yields `key_unavailable` and never regenerates a key over existing ciphertext | Integration test |
| P04 | Classic and malformed tokens are refused with a fixed message that never echoes input | Unit and API tests |
| P05 | Expired, revoked and wrong-user tokens produce `credential_expired`, `credential_invalid` and `credential_user_mismatch` | Fake GitHub server tests |
| P06 | Replace rotates the token; the next re-import uses the new token | Integration test |
| P07 | Disconnect removes the ciphertext; bound repositories keep their snapshots and fail re-import with `connection_missing` (per Q4) | Integration test |
| P08 | Discovery lists all repositories across pages; caps at the page limit; follows only `api.github.com` links | Fake server with 3 pages and a hostile `Link` |
| P09 | Rate limits (primary 403/429 with headers, secondary with `retry-after`) map to `github_rate_limited` with a reset time; imports retry | Fake server tests |
| P10 | An authenticated clone of a private fixture succeeds; a wrong token fails as `credential_invalid` | Git HTTP fixture with Basic auth |
| P11 | During an authenticated clone, the token is absent from `ps -A -ww -o command=` samples (every 50 ms), every file in the bare repository and temporary directory, and all service logs | Integration test |
| P12 | No API response for any route contains the token or any 8-character substring of it | API test over every route |
| P13 | After adding a connection and importing, browser `localStorage`, `sessionStorage`, IndexedDB, cookies, page HTML and network responses contain no token substring | Playwright |
| P14 | Job payloads in `pgboss.job` never contain the token | Integration test |
| P15 | A batch import re-checks every repository against the connection; one the token cannot read is refused without creating rows | API and integration tests |
| P16 | Deleting a private repository removes its rows and storage exactly as ING-001 | Integration test |
| P17 | Private badge, connection name and fix-the-connection guidance render; forms are keyboard and screen-reader accessible (axe: 0 violations) | UI and Playwright tests |
| P18 | All ING-001 suites pass unchanged (unit, UI, formal, integration, E2E) | Suite runs |
| P19 | Build, typecheck, lint, format, audit and setup checks pass; no new dependency; pnpm policies unchanged | Command output |
| P20 | Live check with the owner's own token on a dedicated private test repository (Q7): discovery, import and re-import succeed with Contents and Metadata read-only; it records whether `http.extraHeader` works (G2), whether `/user/repos` is limited to granted repositories (G7) and whether the expiry header is sent (G10) | Owner-run record |
| P21 | Documentation, ADR 0007 and memory updated; no secrets in the diff (gitleaks) | Review |

## 9. Test strategy

- **Unit:** token format, encryption round trip and failures, key-file creation races, `Link` parsing, rate-limit mapping, expiry parsing, Git environment builder (header only via environment, never arguments), failure classification.
- **API:** every route's schema, origin and body rules, response allowlists, sentinel scans.
- **Integration (isolated database and storage, patched Git):** a fake GitHub REST server and an authenticated `git http-backend` fixture over loopback HTTP, enabled only by a test-only option paired with loopback remotes (mirroring ING-001's `file://` test option, refused in production). Lifecycle, discovery, imports, rotation, disconnect, deletion, `ps` sampling and storage scans.
- **UI (Vitest):** connection forms, field clearing, picker pagination and selection, badges, error guidance.
- **E2E (Playwright, isolated stack):** add a connection against the fake server, discover, import, re-import, disconnect, plus the browser-storage scan.
- **Security:** gitleaks on the diff; sentinel scans of logs, database dump, storage, `.next` output and browser storage.
- **Live (opt-in, owner-run):** one import of a private test repository with your own token, entered by you (Q7). I never see the token.
- **Regression:** all ING-001 suites, three runs of the unit suite, fresh remote-clone verification before publication.

## 10. Implementation sequence

1. Migration and data layer; credential crypto and key file.
2. GitHub REST client; metadata refactor.
3. Git token support and failure classification.
4. Worker and pipeline changes.
5. API routes and Next.js handlers.
6. Settings and Repositories UI.
7. Fake servers, tests, documentation and ADR 0007.

## 11. Workflow and approval gates

Per `AGENTS.md`: implementation only after approval of this plan; stop before formal testing; stop before review; stop before fixes or publication. Publication follows `GIT_WORKFLOW.md` under the standing authorization once its conditions are met. Hosted CI stays inactive.

## 12. Estimated size

Roughly 3,000–4,500 lines of code and tests across about 35 files, one migration and one ADR.

## 13. Owner decisions

| # | Question | Recommendation |
|---|---|---|
| Q1 | Credential storage | AES-256-GCM in PostgreSQL with a separate `0600` key file. Alternative: OS keychain through a native module (stronger at rest on macOS; needs a native build exception and fails headless) |
| Q2 | Token types | Fine-grained only; refuse classic tokens |
| Q3 | Number of connections | Several, each labelled; a repository is bound to one |
| Q4 | Disconnecting a connection that has repositories | Keep repositories and snapshots; block re-import until rebound to another connection of the same GitHub user. Alternatives: refuse to disconnect, or delete those repositories |
| Q5 | Discovery and selection | List via the token's accessible repositories with search and pagination; multi-select up to 20; public URLs stay anonymous |
| Q6 | Revoking the token at GitHub on disconnect | GitHub offers `POST /credentials/revoke` (G15): unauthenticated, 60 per hour, and its 202 does not confirm revocation. Offer it as an explicit checkbox, default off, reported as "revocation requested"; always tell the user to delete the token in GitHub settings too |
| Q7 | Live verification | One opt-in run with your own token and a dedicated private test repository; automated tests use fakes only |
| Q8 | Showing token fragments | None; identify connections by label, GitHub login and expiry |
| Q9 | Expiry handling | Read the expiry header when GitHub sends it (G10, unverified); otherwise let the user enter the expiry date GitHub showed, or leave it unknown. Warn 7 days before; accept non-expiring tokens with a warning |
| Q10 | Backlog | Rename ING-002 to "Private GitHub repository import"; move ZIP and local-folder import to a new Phase 06 task |
| Q11 | Test-only GitHub API base and loopback HTTP Git remotes | Accept, guarded like ING-001's `file://` test option |
| Q12 | Key file location | `.local/secrets/credentials.key` (configurable with `EI_CREDENTIAL_KEY_FILE`) |
| Q13 | Local multi-user exposure (R1) | Accept for single-user machines and document; real access control in TEAM-001. Alternative: add a local access secret now |

## 14. Approved decisions (19 December 2026)

| # | Owner decision | How it was implemented |
|---|---|---|
| Q1 | AES-256-GCM with a separate protected key file | As planned; the additional data binds each ciphertext to the installation, the connection and the key |
| Q2 | Fine-grained PATs only | Classic and other `gh?_` tokens are refused before any network call |
| Q3 | Multiple labelled connections | Labels are unique case-insensitively |
| Q4 | Keep snapshots on disconnect; verified access before rebinding | Rebinding needs a GitHub access check with the chosen connection and an unchanged `token_version`. Any connection with verified access may be chosen, not only one for the same GitHub user. Replacing a token on an existing connection does require the same GitHub user |
| Q5 | Paginated discovery and batch import of up to 20 | 100 per page, at most 50 pages. The server re-checks every selection. No text search (not in the approved scope) |
| Q6 | Automated revocation deferred | Manual revocation instructions in the disconnect dialog and `SETUP.md` |
| Q7 | Owner-operated live verification | Still owed; see TESTING.md, "Live check" |
| Q8 | No token fragments | Connections are identified by label, GitHub login and expiry |
| Q9 | Expiry tracking and 7-day warnings | Taken from GitHub's header, else the owner-entered date, else unknown; a badge and a warning within 7 days. No extra warning for tokens without an expiry (not approved scope) |
| Q10 | ZIP and local folders move to a Phase 06 task | Backlog updated (ING-003) |
| Q11 | Strictly isolated test-only endpoints | `EI_TEST_MODE=1` plus loopback-only origins; the Git runner refuses loopback HTTP without its test flag |
| Q12 | Configurable key-file location | `EI_CREDENTIAL_KEY_FILE` and `EI_ACCESS_KEY_FILE` |
| Q13 | Minimal local authentication now; full authentication in TEAM-001 | Focused approval: an access-key file plus sessions, covering the whole app except status ([ADR 0007](../decisions/0007-private-github-access.md)) |

**Additional owner requirements:**

| Requirement | Where it is met |
|---|---|
| Rotation and disconnect cannot race active imports | Row locks in a fixed order (repository, then connection); `409 connection_in_use`; `token_version` checks; integration tests run 10 concurrent rounds |
| Disconnected private repositories are distinct from anonymous public ones | `access_mode` plus a NULL `connection_id`; a CHECK constraint; the `connection_missing` error; the UI badge |
| Access is verified before rebinding | `POST /repositories/:id/connection` |
| Insecure key-file permissions and symlinks are refused | `secret-file.ts` and `auth-key.mjs` |
| Credential leaks tested across Git config, logs, database backups, process arguments and browser storage | `ing002-git-auth`, `ing002-api`, `ing002-integration` (`pg_dump` and table scan) and `e2e/ing-002` |
| Same-user residual risks documented honestly | ADR 0007 and `docs/technical/SECURITY.md` |
