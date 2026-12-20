# ING-002 implementation: private GitHub repository import

- **Task:** `ING-002`, private GitHub repository import (Phase 05).
- **Stage:** implementation complete; **stopped before formal testing approval.** Nothing has been committed, pushed or merged, and Phase 06 has not started.
- **Date:** 19 December 2026.
- **Branch:** `feat/ing-002-private-github-import`, from `main` at `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`. All changes are uncommitted.
- **Approvals:**
  - the plan was approved with owner decisions Q1–Q13 and the correction that loopback alone is insufficient;
  - the local-authentication mechanism (access-key file and sessions) and its scope (the whole app except status) received a separate, focused approval.
- **Design record:** [ADR 0007](../decisions/0007-private-github-access.md); decisions are mapped in [plan section 14](./ING-002-plan.md#14-approved-decisions-19-december-2026).

## 1. What was built

| Area | Files |
|---|---|
| Migration | `packages/database/prisma/migrations/20261219120000_ing_002_private_github/migration.sql`: `github_connections`; the `repositories` columns `access_mode`, `connection_id` (`ON DELETE SET NULL`) and `visibility`, with a CHECK; `local_sessions` |
| Key files | `packages/storage/src/secret-file.ts`: owner-only, no symlinks, `O_NOFOLLOW` plus an `fstat` identity check, `O_EXCL` creation |
| Credentials | `packages/ingestion/src/credentials.ts` (token format, AES-256-GCM, key id, Basic header); `credential-vault.ts` (key creation only without ciphertext, fixed-code errors) |
| GitHub REST | `packages/ingestion/src/github-api.ts`: user, paginated repository list and repository access; failure classification, rate-limit retry time, expiry header, and `Link` paging limited to the same origin and path with sequential pages |
| Git | `packages/ingestion/src/git.ts`: origin-scoped `extraHeader` through `GIT_CONFIG_*` environment variables; classification of authenticated failures; the test-only loopback HTTP flag |
| Pipeline | `import-job.ts`: resolves the credential before `ls-remote`; `connection_missing` and `credential_unavailable`; marks a rejected token invalid. `github-metadata.ts`: an authenticated fetch that records `visibility` |
| Stores | `packages/database/src/github-connections.ts` (lock order, the in-use and changed checks); `local-sessions.ts`; `repositories.ts` (access summary, connection-aware create, request and claim, rebinding) |
| Config | `securityEnv` in `packages/config` (key-file paths, isolated test origins) |
| Worker | The vault and credential resolver, rejected-token reporting, and test origins |
| API | `local-auth.ts` (fail-closed session check, session routes, unlock throttling); `github-routes.ts` (connections, discovery, private and batch import, rebinding); new refusal reasons on re-import; key and vault wiring in `main.ts` |
| Web | Session cookie forwarding and PUT support in `backend-proxy.ts`; `session-proxy.ts`; `/unlock`; the Settings cards GitHub connections and Session; the Public/Private switch, connection picker, URL import, discovery dialog with batch selection, Private and Disconnected badges and a rebind panel; route handlers for every new endpoint; redirect to `/unlock` on `authentication_required` |
| Scripts and config | `pnpm auth:key` (`scripts/auth-key.mjs`, read-only with the same file checks); `.env.example` entries |
| Tests | See section 3 |
| Documentation | ADR 0007; `docs/technical/SECURITY.md`, `DATA_API.md`, `ARCHITECTURE.md`, `TESTING.md`; `SETUP.md`; plan section 14; backlog, current task and memory |

Size: 40 tracked files changed (+1,316/−332 lines) and 37 new files (about 7,400 lines, including tests and documentation). No dependency, lockfile, pnpm policy or CI change was made.

## 2. Essential checks run during implementation

All commands ran in the project checkout with Node 24.24.0 and `NEXT_TELEMETRY_DISABLED=1`. Patched Git (`TEST_GIT_BINARY=/opt/homebrew/bin/git`, 2.56.1) was used where noted.

| Command | Result |
|---|---|
| `pnpm typecheck` | Pass (0 errors) |
| `pnpm lint` | Pass (0 errors, 0 warnings) |
| `pnpm format:check`, plus `prettier --check packages` | Pass |
| `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test` | 21 files passed, 1 skipped; 502 tests passed, 1 skipped (final run, after every change) |
| `python3 scripts/check_setup.py` | Foundation structure OK |
| `pnpm test:ui` | 53/53 passed |
| `npx vitest run tests/ingestion-import-job.test.ts` (patched Git) | 34/34 passed, including 4 new ING-002 tests |
| `npx vitest run tests/ing002-web-session.test.ts` | 7/7 passed |

**Not run:** `pnpm test:integration` (needs Docker and `pnpm build`), Playwright E2E (needs a production web build), and the owner's live GitHub check (Q7). These belong to the formal testing stage, which needs approval.

## 3. Tests added or changed

New test files:

- `tests/ing002-credentials.test.ts`: 42 tests.
- `tests/ing002-git-auth.test.ts`: 4 tests, against a real `git http-backend` with Basic authentication.
- `tests/ing002-api.test.ts`: 31 tests.
- `tests/ing002-web-session.test.ts`: 7 tests.
- `tests/ing002-integration.test.ts`: isolated harness only; written, not yet run.
- `tests/e2e/ing-002.spec.ts`: written, not yet run.

New helpers: `tests/helpers/test-auth.ts`, `tests/helpers/git-http-fixture.ts` and `tests/e2e/memory-store.ts` (the ING-001 in-memory store, moved and extended).

Changed tests:

- `repository-api.test.ts` sends a test session.
- `ingestion-import-job.test.ts` has 4 new tests.
- `fake-import-store.ts` has a new `access` option.
- `e2e/ing-001.spec.ts` uses a test session cookie.
- Two fixtures gained `visibility`.

Config changes: the new integration file is excluded from the unit config and added to the integration config and the harness list. The web session test moved to the web-tests tsconfig.

During implementation, four test expectations were corrected after checking them against the code. None of these was a code defect:

- the REST client uses `redirect: "manual"`;
- realistic Git stderr includes `remote: Repository not found.`;
- the claimed access lives under `repository.access`;
- a metadata mock must return a valid result.

## 4. Defect found and fixed during implementation

The first `main.ts` wiring created the access-key file at every API start. The `api-lifecycle` test runs the real API source through a symlink without a database, and at 14:01 on 19 December 2026 it created `.local/secrets/access.key` (mode `0600` in a `0700` directory) in the project checkout. Key creation now happens only when the database pool exists. The existing file is a valid random key, the same as the API would create on its first start; it was left in place and reported to the owner.

## 5. Known limitations and follow-ups

- **G2, the Git `extraHeader`:** GitHub's documentation does not cover it. It is verified locally against `git http-backend`, but not against GitHub. The owner's live check (Q7) must confirm it; the fallback is `GIT_ASKPASS`.
- **Same-user processes:** the residual risk is documented in ADR 0007. A process running as the owner can read the key files and the Git child's environment.
- **Unlock throttling:** in memory and per API process.
- **Locked Overview page:** without a session, `/` still renders, because it uses only the public status endpoint. Repository and settings data redirect to `/unlock` when first requested.
- **Settings screenshot in the UI-001 formal spec:** that spec runs the web app against an API port with nothing listening, so the connections card shows "could not be loaded". The spec only checks accessibility and structure, so it is expected to pass. Confirm this during formal testing.
- **Not in the approved scope:** text search in discovery, and a warning for tokens without an expiry.
- **Test token strings:** test fixtures use token-shaped fake strings (`github_pat_` followed by repeated characters). A secret scanner may flag them; they are not credentials.
