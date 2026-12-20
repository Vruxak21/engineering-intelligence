# ADR 0007 — ING-002 private GitHub repositories and local access

Status: accepted (plan approved 19 December 2026 with owner decisions Q1–Q13; local-authentication mechanism and scope approved separately the same day). Implemented on `feat/ing-002-private-github-import`; formal testing, review and publication pending.

## Context

ING-001 imports public repositories anonymously. Private repositories need a GitHub credential, and once Revfolio holds credentials and private code, loopback binding is no longer enough protection: any local process or other OS account that can reach `127.0.0.1` could call the API (owner correction to the plan). The product must stay local-first and zero-cost, with no hosted service.

## Decision

### Local access (Q13)

- **Access key.** `.local/secrets/access.key` (`EI_ACCESS_KEY_FILE`) holds 32 random bytes as 64 hex characters. The API creates it on first start with a database. `pnpm auth:key` prints it.
- **Sessions.** Unlocking with the key creates a session: 64 random bytes in two halves (see **Browser**), stored in `app.local_sessions` only as a SHA-256 hash of both and bound to an HMAC identifier of the access key. Sessions created before the split (review R-01, 20 December 2026) no longer match, so the owner unlocks once more after upgrading.
  - Sessions expire after 12 hours idle and 7 days in total.
  - Rotating the key file invalidates every session.
  - Sign-out ends one session; "sign out everywhere" ends all of them.
- **Scope.** Fastify refuses every route with `401 authentication_required` unless it is marked public. The public routes are `/health`, `/ready`, `GET /session` (is this browser unlocked?) and `POST /session` (unlock); both sign-out routes need a session. An API without an authenticator refuses everything else (fail-closed). The web status page therefore keeps working while locked; every other `/api` call needs a session.
- **Browser (split session, review R-01, owner-approved 20 December 2026).** Browsers send a cookie to every port of a host (`SameSite`, `__Host-` and partitioned cookies are all site-scoped, not port-scoped), so a cookie alone cannot prove which local web origin it came from. The secret therefore has two independent halves:
  - the **cookie half**, which Next.js keeps only in an `HttpOnly; SameSite=Strict; Path=/` cookie (`revfolio_session`) and forwards as `x-revfolio-session`;
  - the **binding half**, which Next.js returns to Revfolio's own page at unlock; the page keeps it in `localStorage` (scoped to scheme, host **and port**) and sends it as `x-revfolio-binding` on every API call.
  Fastify accepts a request only with both halves, and Next.js forwards no session unless the page sent the binding half. A process on another local port that obtains the cookie therefore cannot use it, through Next.js or against Fastify directly. Browsers send longer-path cookies first and Revfolio's cookie has the shortest path (`/`), so Next.js forwards the last four same-name cookies; cookies planted by another port with longer paths cannot push the real one out. A cookie planted with the same name, host and path replaces the real one; that signs the owner out but discloses nothing. Client-supplied `x-revfolio-session` headers are never forwarded. Script running on Revfolio's own origin can read the binding half, but such script can already call the API, so this adds no new power to an XSS attacker.
- **Unlock attempts (review R-07, R-08).** The correct key is always accepted, so failed attempts by another local process can never lock the owner out. Wrong keys get a 250 ms delay; after 10 failures in a minute they get `429 unlock_rate_limited` and a 1 s delay. Each failure is counted and answered in one synchronous step, so concurrent attempts cannot get past the count. The comparison runs in constant time. With a 256-bit key this limit is a courtesy, not the protection.
- **Password managers (review R-02).** The access-key and token fields use `autocomplete="off"` (not `new-password`, which invites a browser to generate and save a password) and the ignore attributes that some third-party managers (1Password, LastPass, Bitwarden, Dashlane) honour, and they tell the owner to choose Never. These are hints only. Browsers' built-in managers may ignore them and still offer to save, especially after the unlock form is submitted; Revfolio cannot prevent that, and a saved value is outside this design's protection.
- **Full multi-user authentication** remains TEAM-001.

### Credentials (Q1–Q3, Q8, Q12)

- **Tokens.** Fine-grained personal access tokens only (`github_pat_`, at most 255 characters). Classic and other `gh?_` tokens are refused before any network call. Several labelled connections are supported.
- **Encryption.** AES-256-GCM with a 12-byte random nonce for each encryption. The additional data `revfolio:github-connection:v1:<installation id>:<connection id>:<key id>` binds a ciphertext to its database, its row and its key, so a ciphertext copied to another row or database does not decrypt.
- **Credential key.** `.local/secrets/credentials.key` (`EI_CREDENTIAL_KEY_FILE`), 32 bytes as hex. It is created only when the first connection is added and no ciphertext exists, so a lost key is never silently replaced.
- **Key files (both).** They must be regular files, owned by the user, mode `0600`, in a `0700` directory the user owns. Symbolic links are refused (`O_NOFOLLOW` plus an `lstat`/`fstat` identity check). Creation uses `O_EXCL`.
- **What is never shown.** Token text, fragments, ciphertext, nonces and key identifiers never appear in a response, log event or error. API responses are built from an allowlist of fields.

### Using the token

- **REST.** `Authorization: Bearer <token>` is sent to `https://api.github.com` only, redirects are not followed, and response bodies are bounded.
- **Git.**
  - Git receives `http.<origin>/.extraHeader = Authorization: Basic base64("revfolio:<token>")` through `GIT_CONFIG_COUNT/KEY/VALUE` environment variables, scoped to the remote origin.
  - Nothing goes into arguments, URLs or files: the clone's `config` holds no credential, which the tests verify.
  - Prompts and credential helpers stay disabled.
- **Live check still owed.** GitHub documents tokens as the HTTPS password but does not document `extraHeader` (plan G2). The owner-run live check (Q7) must confirm it; the fallback is a `GIT_ASKPASS` helper.
- **Rejected tokens.** A 401, or Git's authentication failure, marks the connection `invalid` (`credential_invalid`), and imports stop using it until the token is replaced.
- **No access.** A 403 without rate-limit signals, or a 404, is `access_denied`.
- **Rate limits.** Follow GitHub's documented order: `retry-after`, then `x-ratelimit-reset` when remaining is 0, otherwise one minute.

### Repositories and races (Q4, additional requirements)

- **Access mode.** `repositories.access_mode` is `anonymous` or `connection`. A CHECK constraint forbids an anonymous repository with a connection, and `connection_id` is set to NULL when its connection is deleted.
- **Disconnected repositories.** A private repository whose connection is gone (`connection` with a NULL id) is *disconnected*. It is shown with a badge and is never fetched anonymously (`connection_missing`).
- **Lock order.** Repository rows are always locked before the connection row.
  - Token replacement and disconnect lock the connection `FOR UPDATE` and refuse with `409 connection_in_use` while any bound repository has a queued, running or cancelling import.
  - Creating a repository and requesting an import take the connection `FOR SHARE` and refuse invalid or expired connections.
  - Token replacement also checks the expected `token_version` (`409 connection_changed`).
  - Creating a bound repository (private and batch import) stores the binding only if the connection still has the `token_version` whose access GitHub just confirmed (`connection_changed` otherwise; review R-05).
  - An import that GitHub rejects marks its connection invalid only for the `token_version` it used, and only after it has finished the import under its fence (a lost attempt records nothing), so a stalled attempt cannot invalidate a replacement token (review R-04). A successful validation does not revive a connection that is invalid and whose row changed after the validation read it (any change, for example a rename, counts); the owner sees `409 connection_changed` and checks again (review R-21).
- **Rebinding (Q4).** The API first checks with GitHub that the chosen connection can read the repository. It then stores the binding only if the connection's `token_version` is unchanged and no import is active. Snapshots are kept on disconnect.
- **Selections.** Discovery (Q5) lists repositories in pages of 100, follows only same-origin, same-path, sequential `Link` pages, and stops at 50 pages. Batch import takes up to 20 repositories, and the server re-checks each one with GitHub.
- **Expiry (Q9).** Taken from GitHub's `github-authentication-token-expiration` header, or entered by the owner when GitHub sends none. The UI warns from seven days before expiry.
- **Revocation (Q6, deferred).** Revfolio does not revoke tokens on GitHub. The disconnect dialog and `SETUP.md` give the manual steps.

### Test-only seams (Q11)

`EI_TEST_MODE=1` with loopback `EI_TEST_GITHUB_API_ORIGIN` / `EI_TEST_GIT_REMOTE_ORIGIN` (`http://127.0.0.1:<port>` only) and the Git runner's `allowLoopbackHttpRemotesForTests` let tests use local fake servers. Review R-06: test mode is an allowlist: the API and worker honour `EI_TEST_MODE=1` only from their source entry points with `NODE_ENV=test`, which only the test runners set. `pnpm dev`, `pnpm start:*` and the built entry points (`dist/`) refuse to start when it is set (`startup_failed`, reason `test_mode_refused`), so a value left in `.env` cannot redirect real tokens; the processes that honour it, and they log `test_mode_enabled`. The runner refuses loopback HTTP remotes without the flag.

## Alternatives considered

- **GitHub App / OAuth device flow.** Needs an app registration and per-installation setup; it is out of proportion for a single-owner local tool, and kept for TEAM-001.
- **OS keychain.** Platform-specific and needs a native dependency; the protected key file works the same on every OS the project supports.
- **Token in the Git URL or a credential helper.** The URL leaks into process arguments and Git config.
- **Loopback-only protection.** Rejected by the owner.
- **Full user accounts.** Deferred to TEAM-001.

## Consequences and residual risks

- **Same-user processes.** A process running as the same OS user can read both key files and the database credentials. During a clone, it can also read the Git child's environment (`ps eww`, `/proc/<pid>/environ`), which holds the Basic header. The design protects against other OS accounts, browsers and other origins, logs, backups and process arguments, not against malware running as the owner. Full-disk encryption and a dedicated OS account are recommended.
- **Backups.** Database backups contain ciphertext. Without `credentials.key` they cannot be decrypted. With it, they can. Back up the key separately, and never alongside dumps.
- **Unlock throttling.** The limit is in memory and per process, and resets on restart. It never blocks the correct key.
- **Cookie scope.** Browsers send the session cookie to every port of the host, so other local services can receive it; it is useless to them without the binding half (see **Browser**). Another web application served on Revfolio's own origin (the same host name **and** port) could read the binding half and is outside this model. That includes another process, possibly another OS account's, that binds Revfolio's web port while Revfolio's web app is stopped: the owner's browser would run its script at Revfolio's origin, where it could read the binding half and receive the cookie. Stop the API whenever the web app is stopped, and prefer an uncommon `WEB_PORT` on shared machines.
- **Session sign-out by another port.** Another local port can overwrite the session cookie (same name, host and path) and so sign the owner out. It cannot read or use the session.
- **Browser password managers.** See **Password managers**: built-in managers may still offer to save the token or key.
