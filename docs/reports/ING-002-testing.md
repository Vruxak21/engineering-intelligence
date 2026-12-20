# ING-002 formal testing: private GitHub repository import

**Date:** 19–20 December 2026. Testing ran on 19–20 December; the approved remediation of T2-01 to T2-04 ran on 20 December.
**Branch:** `feat/ing-002-private-github-import`, from `main` at `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`. The branch is uncommitted, and nothing has been committed, pushed or merged.
**Approvals:** formal testing of the areas in section 2; remediation of T2-01 to T2-04; remediation of T2-05 and T2-06; the formal code review ([`ING-002-review.md`](ING-002-review.md)).
**Stopped before:** further remediation (T2-07, T2-08 and the review findings) and publication approval. Phase 06 has not started. The review findings R-01 to R-16 and R-21 were later remediated; see section 15 and [`ING-002-remediation.md`](ING-002-remediation.md).
**Verification status:** every approved area is verified, including the owner's live GitHub check (section 9.1, 20 December 2026).

## 1. Summary

- **Automated testing:** every approved area passes on isolated infrastructure (section 2, acceptance matrix in section 2.1).
- **Live check (P20):** passed against github.com with the owner's read-only fine-grained token: 4/4 tests (section 9.1). It confirmed G2, G7 and G10, access isolation against a repository the token was not granted, refused writes, and an authenticated import and re-import with no trace.
- **Remediation of T2-01 to T2-04:** complete and verified (section 13).
  - **One production change:** `classifyGitFailure` now recognizes Git's bare-404 wording (T2-01). Everything else is tests and test helpers.
  - **Results:** after the remediation:
    - integration 81/81 ×3;
    - unit 506 + 5 opt-in skips ×3;
    - real-stack browser E2E passed;
    - Playwright ×2 passed;
    - condition C passed;
    - audit clean.
- **T2-05 and T2-06:** resolved and verified (section 14). Token-shaped values in non-credential fields are refused, never stored, echoed or logged; a Git 429 is reported as `rate_limited` and still retried.
- **New test-stability findings:** T2-07 (the hot-reload lifecycle test misses its 5 s restart window under full-suite load, 2 of 6 runs) and T2-08 (an ING-001 integration test depends on suite order). Neither is in production code; both await owner decisions.
- **Severity:** no Critical, High or Medium findings at any point.
- **Owner resources preserved:**
  - the access key `.local/secrets/access.key` (same SHA-256 prefix `95d214da…` and mtime `19 Dec 14:01` throughout);
  - `.local/data`, `.local/infra.env`, `.local/test-data`, `.local/test.env` and `.env`;
  - the volumes `engineering-intelligence_ei_postgres_alpine_data` and `engineering-intelligence_ei_postgres_data`.
- **Observation:** the container `engineering-intelligence-postgres-1` was already absent from `docker ps -a` before this stage's first Docker command. Nothing here touched it.
- **Isolation:** every database used its own compose project with an explicit `-p`, removed with `down -v`.

## 2. Acceptance status by approved area

| Approved area | Status | Evidence (sections) |
|---|---|---|
| Encrypted storage, key-file permissions, tampering, missing-key recovery | **Passed** | Unit key-file and vault tests. Pipeline: the key file renamed away gives `credential_unavailable`, tampered ciphertext gives `credential_unavailable`, and both recover. `pg_dump` scans. The real stack created the credential key `0600` in a `0700` directory (4, 6) |
| Local authentication, session expiry, logout, unlock throttling, unauthorized API access | **Passed** | API tests: fail-closed for unknown routes, throttling, sign-out everywhere. Integration: idle and absolute expiry. Web session tests. Playwright sign-out. The built API returned `401` for `/api/projects` without a session (3, 4, 6) |
| Discovery, pagination, import, re-import, token rotation, disconnect, rebinding | **Passed** (automated and live) | Pipeline: 250 repositories over 3 pages through the real client. Real worker imports, re-imports, rotation, disconnect and rebind. The real-stack browser E2E covered the whole flow ×3 (4, 6, 13) |
| Credential leakage: logs, backups, Git configuration, process arguments, browser storage, job payloads | **Passed**, with the documented same-user residual risk | 0 hits in logs, `pg_dump`, storage files, Git `config`, `ps` arguments, browser storage and `pgboss` jobs. Every API route scanned for every 8-character window of the token (T2-04a). `ps -E` shows the Basic header to the same OS user, as ADR 0007 states (4, 6, 13) |
| Concurrent imports, credential replacement, disconnect races | **Passed** | Integration: 10 rounds each of re-import against disconnect and re-import against rotation. Pipeline: two concurrent imports (4) |
| Rate limits, expired tokens, revoked tokens, insufficient permissions | **Passed** | Metadata rate limit (the import still succeeds). Git-level 429 retried to success (T2-04c; see T2-06). `credential_expired`. A revoked token gives `credential_invalid` and marks the connection invalid. A forbidden repository, and a bare 404, give `access_denied` (T2-01). Account mismatch (4, 13) |
| Migration compatibility and least-privilege grants | **Passed** | Upgrade from `main`'s 5 migrations with a custom app role. Existing data kept. Grants are DML only. `ei_queue` has no access to `app` (5) |
| Real-stack integration and Playwright E2E on isolated infrastructure | **Passed** | Integration 79/79 ×4, then 81/81 ×3 after remediation. Real-stack browser E2E ×3. Playwright 21 + 2 opt-in skips ×4 (4, 6, 7, 13) |
| ING-001 regressions, conditions A/B/C, fresh frozen install, builds, security scans | **Passed** | A ×3. B ×3 (one intermittent failure, fixed as T2-02). C ×4. Frozen install from an empty store. Audit, gitleaks and trivy clean (7, 8, 13) |
| Owner-operated live GitHub verification (access isolation, authenticated import, re-import, expiry header) | **Passed** | 4/4 against github.com (section 9.1) |

### 2.1 Acceptance matrix (plan criteria P01–P21)

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P01 | Token stored encrypted; no plaintext in the database | Met | Integration and real-stack `pg_dump` scans: 0 hits |
| P02 | Ciphertext unusable with another row, database or key | Met | Unit: AAD binding, wrong key, tamper |
| P03 | Missing or wrong key gives a key error and never regenerates over ciphertext | Met | Unit vault tests. Pipeline: renamed key file, tampered ciphertext, recovery |
| P04 | Classic and malformed tokens refused without echo | Met | Unit and API tests. Every-route scan (T2-04a) |
| P05 | Expired, revoked and wrong-user tokens give their codes | Met (fake GitHub); live: a never-issued token gives `credential_invalid` | Pipeline `credential_expired` and `credential_invalid`. API `credential_user_mismatch` |
| P06 | Replace rotates; the next re-import uses the new token | Met | Pipeline and real-stack E2E |
| P07 | Disconnect keeps snapshots; re-import gives `connection_missing` | Met | Integration, pipeline and real-stack E2E |
| P08 | Discovery across pages, capped, same-origin links only | Met | Unit `Link` rules. Pipeline: 250 repositories over 3 pages |
| P09 | Rate limits mapped with reset time; imports retry | Met | API mapping; metadata rate limit; Git 429 classified `rate_limited` and retried to success (T2-06, section 14) |
| P10 | Authenticated clone succeeds; a wrong token gives `credential_invalid` | Met (local and live; G2 confirmed) | Git HTTP fixture tests and pipeline |
| P11 | No token in `ps` arguments, files or logs during a clone | Met | Pipeline and real-stack sampling, storage and log scans |
| P12 | No response on any route holds the token or an 8-character substring | Met | Every-route test over 29 routes with a negative control (13). Since T2-05, token-shaped values in text fields are refused and never echoed (14) |
| P13 | No token in browser storage, HTML or responses | Met | Playwright mock and real-stack E2E. Since the R-01 remediation, browser storage holds only the session binding half (`revfolio.sessionBinding`), never a token; rerun ×2 plus real-stack on 20 December ([`ING-002-remediation.md`](ING-002-remediation.md)) |
| P14 | No token in `pgboss.job` | Met | Integration and pipeline queue scans |
| P15 | Batch re-checks every repository; an unreadable one creates no rows | Met | API and integration tests |
| P16 | Deleting a private repository removes rows and storage as in ING-001 | Met | Pipeline: connected and disconnected deletion (13) |
| P17 | Private badge, connection name and guidance render; axe 0 violations | Met | UI tests and Playwright with axe |
| P18 | All ING-001 suites pass | Met | Unit, UI, formal, integration, Playwright |
| P19 | Build, typecheck, lint, format, audit, setup pass; no new dependency | Met | Sections 7, 8 and 13 |
| P20 | Owner's live check with a read-only fine-grained token | Met | Section 9.1: 4/4. G2, G7 and G10 confirmed |
| P21 | Docs, ADR 0007 and memory updated; no secrets in the diff | Met; final gitleaks rerun in section 13 | Sections 8 and 13 |

## 3. Environment

- **Runtime:** Node 24.24.0 (fnm) and pnpm with the unchanged lockfile and policies.
- **Git:** patched Git 2.56.1 at `/opt/homebrew/bin/git`, passed as `TEST_GIT_BINARY` and `GIT_BINARY`.
- **Infrastructure:** Docker 29.10.1, with an isolated PostgreSQL per compose project. Project names:
  - `engineering-intelligence-test-<12 hex>` for the harness;
  - `ei-final-<8 hex>` for condition C;
  - `ei-upgrade-<8 hex>` for the upgrade check;
  - `ei-real-<8 hex>` for the real-stack E2E.
- **Scratch files:** scratch drivers and logs are in the session scratchpad. They are not part of the repository.

## 4. Integration harness (`pnpm build` then `pnpm test:integration`)

Command: `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test:integration`. It ran 5 files and 79 tests: infrastructure 17, ING-001 integration 23, ING-001 pipeline 9, ING-002 integration 17 and ING-002 pipeline 10.

| Run | Exit | Result | Cause or note |
|---|---|---|---|
| 1 | 1 | 16 failed | Test defects: both ING-002 suites shared one database but each used its own credential key, so the vault refused the mixed keys, as designed. The session-expiry fixture matched rows by a timestamp cut to milliseconds. The fixture Git server answered a bare 404 (leading to T2-01) |
| 2–4 | 1 | 11, 10 and 11 failed | Test defects: fixture URLs without `.git` failed the ING-001 CHECK; the session update broke `expires_at > created_at`; the ING-002 pipeline used the harness data directory, which the ING-001 suite asserts is unclaimed (F-03) |
| 5 | 1 | 2 failed | Test defects that depend on file order: with ING-002 first, `pgboss` had no tables yet, and claimed ING-002 imports were counted by the ING-001 stale-import check (`requeued` 2, expected 1) |
| 6, 7 | 0 | 79/79 | 173 s and 176 s |
| 8 | 143 | Interrupted | The ING-001 fixture helper hung for 14 minutes (T2-03). I stopped my own processes by PID; the harness removed its compose project |
| 9, 10 | 0 | 79/79 | 175 s and 189 s |

Fixes for runs 1–5 are listed in section 10. After the fixes there were 4 consecutive passing runs, plus the interrupted run 8, whose hang was not in ING-002 code.

**ING-002 pipeline measurements** (production `startRepositoryWorker`, real PostgreSQL and pg-boss, patched Git, loopback fake GitHub API and `git http-backend` with Basic authentication):

| Measurement | Result |
|---|---|
| Private import time | 2.70–2.84 s in 7 of 8 runs, 4.73 s once |
| `ps -ax -ww` argument samples per run | 56, with 0 holding the token or its Basic encoding |
| `basicHeaderSeenInProcessEnvironment` (`ps -wwE`) | `true` in all 8 runs. This is the same-user exposure documented in ADR 0007, not a new finding |
| Leak scan | 88 table scans (`app` as `ei_app`, `pgboss` as `ei_queue`) and 20 queue jobs: 0 hits. Storage files and captured logs: 0 hits |

## 5. Migration upgrade and least privilege

I made a fresh copy of the tree (section 7) and used the isolated project `ei-upgrade-faf07a72` with a custom application role, `ei_custom_app`. No `ei_app` role existed in that project.

| Step | Result |
|---|---|
| Move the ING-002 migration aside; `prisma migrate deploy` | Exit 0, the 5 migrations from `main` applied |
| Insert ING-001 data (a project and an anonymous repository) | Exit 0 |
| Restore the ING-002 migration; deploy | Exit 0, only `20261219120000_ing_002_private_github` applied |
| Redeploy | Exit 0, "No pending migrations to apply." |
| `prisma migrate status` | Exit 0, "6 migrations found", "Database schema is up to date!" |
| `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` | Exit 0, "No difference detected." |
| Existing repository after upgrade | `access_mode=anonymous`, `connection_id` null, `visibility` null. `projects` content hash unchanged |
| Grants added | `ei_custom_app` got SELECT, INSERT, UPDATE and DELETE on `github_connections` and `local_sessions`; `ei_migrate` owns both. No existing grant was removed |
| `ei_custom_app` privileges on `github_connections`, `local_sessions`, `repositories` and `projects` | DML true. TRUNCATE, REFERENCES and TRIGGER false |
| Schema privileges | `ei_custom_app` has no CREATE on `app` or `public`. `ei_queue` has no USAGE on `app` and no SELECT on any `app` table |
| Constraints | An anonymous repository with a connection id is refused (`repositories_anonymous_has_no_connection`). Deleting a connection leaves `connection,null` (disconnected). `token_kind='classic'` is refused |
| Table owners | All 9 `app` tables are owned by `ei_migrate` |
| Clean-up | `down -v --remove-orphans` exit 0. The migration directory was restored (6 entries) |

## 6. Real-stack browser E2E (opt-in `tests/e2e/ing-002-real.spec.ts`)

**Path:** browser → Next.js production server → built `apps/api/dist/main.js` → PostgreSQL → pg-boss → built `apps/worker/dist/main.js` → patched Git → loopback `git http-backend` with Basic authentication. The GitHub REST API was a loopback fake.

**Driver:** a scratch script that:
- creates project `ei-real-<id>` and applies all 6 migrations;
- starts the API and worker with a minimal environment (`PATH=/usr/bin:/bin` plus the isolated URLs);
- points both at scratch files: `EI_ACCESS_KEY_FILE` and `EI_CREDENTIAL_KEY_FILE` in a temporary `0700` directory (never the owner's), and an absolute temporary `EI_DATA_DIR`;
- sets `EI_TEST_MODE=1` with the loopback origins;
- generates test-only tokens per run.

**Flow:**
1. Unlock with the scratch key.
2. Add connection "Work".
3. Create a project, discover repositories and import `octo/secret`. It shows Ready and Private.
4. Re-import: `succeeded`.
5. The fake GitHub revokes token A. Re-import gives `failed` / `credential_invalid`, the connection shows "Token rejected", and "Last import failed" appears.
6. Replace the token with B. The connection is Active again, and a re-import gives `succeeded`.
7. Add "Backup" and disconnect "Work" with typed confirmation. The repository shows "has no connection" and keeps its snapshot.
8. Rebind to "Backup": "Imported through Backup". Re-import: `succeeded`.
9. Scan browser storage.

| Measurement | Run 3 | Run 4 |
|---|---|---|
| Playwright | 1 passed (12.5 s) | 1 passed |
| Unauthenticated `GET /api/projects` on the API | 401 | 401 |
| `ps` argument samples holding a token or Basic value | 0 of 111 | 0 of 111 |
| `ps -E` environment samples holding it (same user, ADR 0007) | 6 of 111 | 4 of 111 |
| `pg_dump` (71.8 kB) holding a token, Basic value or `github_pat_` | No | No |
| API and worker logs (21 lines) holding a token, Basic value, `github_pat_` or the access key | No | No |
| Storage files (8) holding a token or Basic value; Git `config` with `extraheader` or `authorization` | 0; 0 | 0; 0 |
| Browser localStorage, sessionStorage, cookies, IndexedDB and HTML holding tokens or the session | No | No |
| Request bodies holding token A; token B | 1; 2 | 1; 2 |
| Credential key mode; secrets directory mode | `600`; `700` | `600`; `700` |
| Rows: connections, private repositories, imports, jobs | 1, 1, 5, 5 | 1, 1, 5, 5 |
| API and worker exit on SIGTERM; `down -v` | 0, 0; 0 | 0, 0; 0 |

Driver runs 1 and 2 failed because of defects in the spec and driver, which I fixed. A dialog wait assumed it would close within 5 s. A checkbox match was exact, but the accessible name also contains the Private badge and the description. The process sampler did not run during a synchronous spawn. None of these was a product defect.

## 7. Regression, fresh frozen installation and conditions A, B and C

| Check | Exit | Result |
|---|---|---|
| `git status --ignored` | 0 | No ING-002 source file is ignored. `*.key` and `.local/` keep key files out of Git |
| `pnpm build` (working tree) | 0 | All new routes built (6 GitHub routes; session, sessions, batch, private and connection; `/unlock`) |
| `pnpm test` ×3 (working tree, before the live test was added) | 0 | 502 passed + 1 skipped, each |
| `pnpm test` after this stage's test changes | 0 | 502 passed + 3 skipped (the opt-in ING-001 live test and the 2 ING-002 live tests) |
| `pnpm test:ui` | 0 | 53/53 |
| `npx vitest run --config vitest.formal.config.ts` | 0 | 9/9 |
| `pnpm test:e2e` ×2 (final working tree) | 0 | 21 passed, 2 skipped (`ing-001-real` and `ing-002-real` opt-ins), each about 40 s |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `git diff --check`, `python3 scripts/check_setup.py` | 0 | All clean after the final test changes |

**Fresh frozen installation.** I copied 404 paths: `git ls-files` plus untracked, non-ignored files, with no `.local` and no `.env`. Then:
- `pnpm install --frozen-lockfile` with an empty store and cache: exit 0 ("Done in 2m 42.2s"). 467 packages were downloaded and 0 reused. "Lockfile passes supply-chain policies". Only `@prisma/engines@7.9.1` was built.
- The lockfile SHA-256 is unchanged.
- Build, typecheck, lint, format and setup: exit 0.
- UI 53/53, formal 9/9, Playwright 21 passed and 1 skipped.

**Condition A ×3** (no `.local`): 501 passed and 2 skipped, each.

**Condition B ×3** (synthetic `.local/infra.env`, all URLs at `127.0.0.1:1`):
- B1 and B2: 501 passed and 2 skipped.
- **B3: 1 failed.** The failing test was `api-lifecycle`, "pnpm dev:api starts hot reload…", with a 5000 ms timeout; see T2-02.
- Investigation:
  - the test alone ×10: 10/10 passed, about 1.1 s each;
  - the full suite verbose ×5: all passed (1,082–1,126 ms).

**Condition C ×3** (fresh copy, projects `ei-final-a01ebf3a`, `ei-final-a75c1915` and `ei-final-d1309cc4`; random loopback ports; generated credentials):
- `pnpm db:migrate:deploy` applied 6/6 each time;
- `pnpm test` gave 501 passed and 4 skipped each time;
- `down -v --remove-orphans` exited 0.

The synthetic condition-B `infra.env` in the copy was restored afterwards.

## 8. Security scans

| Scan | Exit | Result |
|---|---|---|
| `pnpm audit --audit-level low` | 0 | "No known vulnerabilities found" |
| `gitleaks dir --redact` on a copy of the 83 changed and new paths | 0 | No leaks |
| `gitleaks dir --redact` on the test files changed or added in this stage | 0 | No leaks |
| `gitleaks git --redact` (history) | 1 | 28 findings, all the known `sourcegraph-access-token` false positives (commit ids in the UI-001 and ING-001 reports). None new |
| `trivy fs --scanners vuln,secret,misconfig` (excluding `node_modules`, `.local`, build output and generated code) | 0 | 0 vulnerabilities, 0 secrets. 4 misconfigurations in the unchanged INFRA-001 Dockerfile (DS-0002, DS-0013 ×2, DS-0026) |

## 9. Owner-operated live GitHub verification (P20, Q7)

`tests/ing002-live.test.ts` runs the production REST client, Git runner and import job against github.com with your own token. Neither the token nor any part of it is shared in chat, written to the repository, passed on a command line or printed. The test reads it from a file only you can read, and its assertions and output contain only booleans, counts, HTTP statuses and fixed error codes.

Successful discovery alone does not prove access isolation, so the test checks every layer against a second private repository that the token was **not** granted.

| Test | What it proves |
|---|---|
| Identity and expiry | The token belongs to the repository owner. GitHub sends the expiry header (G10), and the expiry is within the limit you set. A never-issued token is rejected (`credential_invalid`) |
| REST isolation | Paginated private discovery lists the granted repository and **not** the denied one, with the exact expected private count (G7). The denied repository is also absent from `visibility=all` discovery. A direct lookup of the granted repository succeeds and reports it as private; the denied one gives `not_found_or_no_access` |
| Git isolation and read-only access | Anonymous Git sees the granted repository as missing (`not_found_or_private`). A wrong token gives `credential_invalid`. Your token on the denied repository gives `access_denied`; on the granted repository it succeeds through the `extraHeader` (G2). GitHub refuses the push endpoint (`git-receive-pack` advertisement, status 401, 403 or 404), which shows the token cannot write. That request sends and changes nothing |
| Import and re-import | A full authenticated import gives a published snapshot with visibility `private`. A re-import with that snapshot current asks GitHub for the head with the token and finishes unchanged. No token or Basic value appears in process arguments (sampled every 20 ms), in any stored file, in Git `config` (no `extraheader`) or in job state and events |

### Steps

1. **Create two private repositories on GitHub** under your personal account:
   - `revfolio-live-test`, with "Add a README file" ticked;
   - `revfolio-live-denied`, also private, with a README. The token must **not** be granted access to this one.
2. **Create the fine-grained token.** Go to GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token, and set:
   - Token name: `revfolio-live-check`;
   - Resource owner: **your personal account**, not an organization;
   - Expiration: **7 days**;
   - Repository access: **Only select repositories**, then choose `revfolio-live-test` only;
   - Permissions → Repository permissions: **Contents: Read-only**. **Metadata: Read-only** is added automatically and is mandatory. Leave every other permission at "No access", including all account permissions.

   Generate the token and copy it. Do not paste it anywhere except the prompt in step 3.
3. **Store the token in a file only you can read** (zsh, in Terminal). The token is read without echo. It does not reach shell history or any process argument, because `read` and `printf` are shell builtins.

   ```sh
   umask 077
   mkdir -p ~/.revfolio-live
   read -rs "T?Paste the token, then press Enter: "
   printf '%s' "$T" > ~/.revfolio-live/token
   unset T
   chmod 600 ~/.revfolio-live/token
   ```
4. **Run the live test.** Replace `<you>` with your GitHub login, twice.

   ```sh
   cd ~/Documents/Projects/engineering-intelligence
   export PATH="$HOME/.local/share/fnm/node-versions/v24.24.0/installation/bin:$PATH"
   ING002_LIVE=1 \
   GIT_BINARY=/opt/homebrew/bin/git \
   ING002_LIVE_TOKEN_FILE="$HOME/.revfolio-live/token" \
   ING002_LIVE_REPOSITORY=<you>/revfolio-live-test \
   ING002_LIVE_DENIED_REPOSITORY=<you>/revfolio-live-denied \
   ING002_LIVE_EXPECTED_PRIVATE_COUNT=1 \
   ING002_LIVE_MAX_EXPIRY_DAYS=8 \
   npx vitest run tests/ing002-live.test.ts
   ```

   Expected result: `4 passed`. The output includes five JSON lines, with the `check` values `identity_and_expiry`, `rest_isolation`, `git_isolation`, `import_and_reimport` and `no_trace`. Send back only the pass and fail counts and these JSON lines. They contain no token material.

   Set `ING002_LIVE_EXPECTED_PRIVATE_COUNT` to the number of private repositories you granted, which is 1 if you followed step 2.
5. **Optional UI walkthrough on your development stack.** This changes your development database, so do it only if you choose to.
   - Apply the additive ING-002 migration with `pnpm db:migrate:deploy`.
   - Your storage marker must already be version 2 (`SETUP.md`), and `GIT_BINARY` must be set.
   - Start `pnpm dev`, run `pnpm auth:key` to print your access key locally, and unlock at `/unlock`.
   - In Settings, add the connection by pasting the token into the form. Then:
     - import `revfolio-live-test` under Repositories → Private;
     - confirm `revfolio-live-denied` is not offered;
     - re-import, try Replace token, Disconnect, then rebind.
6. **Clean up.**
   - Run `rm -P ~/.revfolio-live/token && rmdir ~/.revfolio-live`.
   - Revoke the token on GitHub (Fine-grained tokens → `revfolio-live-check` → Delete).
   - Optionally delete both test repositories.
   - If you used the UI, disconnect the connection in Settings.

### 9.1 Result (owner-run, 20 December 2026)

**Setup:** the owner ran the test, recording the token in no artifact. Repositories `Vruxak21/revfolio-live-test` (granted) and `Vruxak21/revfolio-live-denied` (private, not granted); a fine-grained token with Contents and Metadata read-only and a 7-day expiry; patched Git 2.56.1.

**Command** (one line; the token is read from the owner-only file):

`ING002_LIVE=1 GIT_BINARY=/opt/homebrew/bin/git ING002_LIVE_TOKEN_FILE="$HOME/.revfolio-live/token" ING002_LIVE_REPOSITORY=Vruxak21/revfolio-live-test ING002_LIVE_DENIED_REPOSITORY=Vruxak21/revfolio-live-denied ING002_LIVE_EXPECTED_PRIVATE_COUNT=1 ING002_LIVE_MAX_EXPIRY_DAYS=8 npx vitest run tests/ing002-live.test.ts`

**Result:** Test Files 1 passed. Tests **4 passed (4)**, 9.96 s. A first attempt did not run because a multi-line paste was garbled in Terminal ("command not found"); nothing executed.

| Check | Output | Conclusion |
|---|---|---|
| `identity_and_expiry` | `loginIsRepositoryOwner:true`, `expiryHeaderSent:true`, `expiresInDays:7` | **G10 confirmed:** GitHub sends the token expiry, and it matches the 7-day setting |
| `rest_isolation` | `privateRepositoriesListed:1`, `grantedListed:true`, `deniedListed:false`, `grantedLookup:"ok"`, `deniedLookup:"not_found_or_no_access"` | **G7 confirmed:** `/user/repos` lists only the granted private repository. The denied repository is absent from discovery (private and all) and refused by direct lookup |
| `git_isolation` | `anonymousGranted:"not_found_or_private"`, `bogusTokenGranted:"credential_invalid"`, `tokenDenied:"access_denied"`, `tokenGranted:"ok"`, `pushStatus:403` | **G2 confirmed:** the origin-scoped `extraHeader` authenticates with GitHub. Git isolation holds, a wrong token is rejected, and GitHub refuses the push endpoint (read-only) |
| `import_and_reimport` | `import:"succeeded"`, `files:1`, `visibility:"private"`, `reimport:"succeeded"`, `reimportUnchanged:true`, `credentialRequests:2` | Authenticated import published a private snapshot. The re-import resolved the credential again, checked the head with GitHub and found it unchanged |
| `no_trace` | `processArguments:false`, `storage:false`, `gitConfigHeader:false` | No token or Basic value in process arguments (sampled every 20 ms), stored files or Git config |

**Clean-up (owner):** delete `~/.revfolio-live/token` and revoke the token on GitHub (section 9, step 6).

## 10. Findings

No Critical, High or Medium findings. The owner approved remediation of T2-01 to T2-04 on 20 December 2026 (evidence in section 13), and of T2-05 and T2-06 later the same day (evidence in section 14). T2-07 and T2-08 were found while rerunning the checks for T2-05 and T2-06.

| ID | Severity | Area | Finding and evidence | Status |
|---|---|---|---|---|
| T2-01 | Low | Production, Git failure mapping (`packages/ingestion/src/git.ts`, `classifyGitFailure`) | Git's own message for an HTTP 404, ``fatal: repository '<url>/' not found``, matched no pattern. Without GitHub's `remote: Repository not found.`, an authenticated import failed as `internal` instead of `access_denied`, and an anonymous one as `internal` instead of `not_found_or_private`. Reproduced with a loopback server returning an empty 404 | **Resolved.** The bare-404 wording is matched in both modes, and "remote branch … not found" stays `ref_changed`. With the fix removed, the new unit and real-Git tests fail |
| T2-02 | Low | Test stability, pre-existing (`tests/api-lifecycle.test.ts`) | The hot-reload test ran under Vitest's default 5 s test timeout, but its own waits total up to 15 s. On a timeout it could leave the checkout's `apps/api/src/main.ts` edited (seen once, in the fresh copy) | **Resolved.** The workspace holds a **copy** of the API source (only `apps/api/node_modules` is linked) and the edit goes to that copy, never the checkout. The application's 5 s windows (start-up, restart after an edit, shutdown) are unchanged; the test's own limit is 20 s, covering all three |
| T2-03 | Low | Test stability, pre-existing (`tests/helpers/git-fixture.ts`) | In 1 of 11 integration runs, `execFileSync(git hash-object --stdin)` with piped input hung for over 14 minutes, and Vitest's timeouts cannot fire during a synchronous call | **Resolved.** Input goes through a temporary file descriptor (no synchronous pipe write), and every fixture Git command is bounded (60 s by default, SIGKILL on expiry, with a clear error). Regression tests cover 8 MiB input with no leftover files, and a stalled Git builtin stopped at a 300 ms bound |
| T2-04 | Low | Test coverage | (a) P12 did not scan every route for every 8-character window of the token; (b) P16 had no private-repository deletion test; (c) P09 had no Git-level 429 test | **Resolved.** (a) Every route Fastify registers (29) receives hostile requests and is scanned; a negative control that leaks a 10-character slice in a header is caught. (b) Deleting connected and disconnected private repositories on the real stack. (c) A 429 on a private clone is retried and succeeds, and the connection stays active |
| T2-05 | Low | Product behaviour, free-text fields | Found by T2-04(a). Connection labels, project names and repository owner and name are ordinary text. A token pasted into one of them by mistake is stored in plaintext and echoed: `POST /projects` and the batch import response returned it. This is not a leak of a stored credential (the API never returns a stored token), but a paste mistake next to the token field is plausible | **Resolved** (approved 20 December 2026, section 14). An app-wide `preValidation` guard refuses a recognizable GitHub credential (`github_pat_…`, `gh[pousr]_…`) in any body or query field other than `token` and `accessKey`, with `400 credential_in_text_field` and a fixed message, before validation, any handler, store call or log. The web forms refuse it before sending and clear the field. With the guard removed, 8 API tests fail; with the browser check removed, 3 UI tests fail |
| T2-06 | Info | Error mapping | Found by T2-04(c). A Git-level HTTP 429 is classified `network` (transient, so retried), not `rate_limited`. Behaviour is correct, but the user sees "GitHub could not be reached" instead of the rate-limit message | **Resolved** (approved 20 December 2026, section 14). `classifyGitFailure` maps `returned error: 429` to `rate_limited` in both access modes; `rate_limited` stays transient (same retries), its message is "GitHub rate-limited the request. The import will be retried.", and 5xx stays `network`. The integration test now requires `rate_limited` and a retry to success. With the fix removed, the unit test fails (`network` received) |
| T2-07 | Low (new) | Test stability (`tests/api-lifecycle.test.ts`), follow-up to T2-02 | Under the full unit suite, the hot-reload test failed in 2 of 6 runs: "API hot reload did not restart" within the application's 5 s restart window. In isolation it passed 8/8 ×3. The checkout's source was not touched (the test edits a copy). The test's limits were not changed | **Deferred (owner decision, 20 December 2026): non-blocking test-stability item, backlog ING2-T-07.** Not caused by T2-05 or T2-06 (unrelated code). Options: run the lifecycle file alone (a separate project or `--sequence`), or measure the restart time under load before deciding whether 5 s is the right requirement under contention. Not changed |
| T2-08 | Low (new, pre-existing) | Test isolation (`tests/ingestion-pipeline.test.ts`, F-03) | The ING-001 test "binds fresh repository storage to this database (F-03)" assumes it is the first to use the harness data directory. `tests/infrastructure.test.ts` starts real workers on the same `EI_DATA_DIR`, and a worker claims storage ownership at start-up (`apps/worker/src/repository-worker.ts:129-134`). When that suite runs first, F-03 sees `verified` instead of `claimed`. Seen once (section 14), in the run after a sleep-interrupted run had failed in `infrastructure.test.ts`. Vitest runs previously failed files first, which would put that suite first; the logs list only failing files, so the order is inferred, not observed | **Deferred (owner decision, 20 December 2026): non-blocking test-isolation item, backlog ING2-T-08.** Options: give F-03 (or the infrastructure suite) its own data directory, or assert "claimed or verified" with the marker contents. Not changed |

**Informational (not a finding).** ADR 0007 and `SECURITY.md` document that a process running as the same OS user can read the Git child's environment during a clone. This was measured: `ps -E` showed the Basic header in every pipeline run and in a few of each real-stack run's samples. `ps` arguments showed it in 0 samples throughout.

## 11. Changes made during this testing stage (tests and helpers only)

- **`tests/ing002-integration.test.ts`:**
  - each suite starts and ends with no stored connections, because the vault refuses mixed keys, by design;
  - projects created by the suite are tracked and removed in `afterAll`;
  - fixture URLs end in `.git`;
  - sessions are matched by token hash;
  - the absolute-expiry fixture also moves `created_at`;
  - the `pgboss` schema is created by starting a producer queue once before the payload scan.
- **`tests/ing002-pipeline.test.ts`** (written in this stage):
  - it uses its own temporary storage root instead of the harness data directory;
  - it clears connections before and after the suite;
  - its Git server answers missing repositories the way GitHub does.
- **`tests/helpers/git-http-fixture.ts`:** a `githubNotFound` option returns HTTP 404 `text/plain` "Repository not found." for repositories not in the project root.
- **`tests/helpers/fake-github-api.ts`** (new): a loopback fake of `/user`, `/user/repos` (with a `Link` header) and `/repos/:o/:r`. It supports bad tokens, rate limits and unknown repositories, and records only path and authorization outcome.
- **`tests/ing002-live.test.ts`** (new, opt-in): the owner live check in section 9. It is skipped unless `ING002_LIVE=1` and its file and repository variables are set.
- **`tests/e2e/ing-002-real.spec.ts`** (new, opt-in): the real-stack browser flow in section 6. It is skipped unless `ING002_E2E_REAL=1` with the driver's port, secrets file and control URL.
- **`tests/e2e/ing-002.spec.ts`:** scoped and exact locators. The access-key error now uses `#access-key-error`, and the dialog alert is scoped to the dialog; Next.js renders its own route-announcer alert.

**Remediation, 20 December 2026 (approved):**

- **Production code (one change):** `packages/ingestion/src/git.ts` classifies Git's bare-404 wording (T2-01).
- **`tests/ing002-credentials.test.ts`:** bare-404 classification in both modes, and the `ref_changed` guard (T2-01).
- **`tests/ing002-git-auth.test.ts`:** real Git against the fixture's bare 404 with an accepted token gives `access_denied` (T2-01).
- **`tests/api-lifecycle.test.ts`:** copied API source per workspace; the hot-reload edit goes only to the copy; test limit 20 s with the application windows unchanged (T2-02).
- **`tests/helpers/git-fixture.ts`:** input through a file descriptor; every command bounded, with a configurable `timeoutMs` (T2-03).
- **`tests/git-fixture.test.ts`** (new): large input with no leftover files; the bound stops a stalled builtin (T2-03).
- **`tests/ing002-api.test.ts`:**
  - a non-repeating test token;
  - `expectNoSecret` also scans every 8-character window;
  - a new test enumerates Fastify's route table, sends hostile requests to all 29 routes, and records echoing free-text fields (T2-04a, T2-05).
- **`tests/helpers/git-http-fixture.ts`:** a `failNext(count, status, headers)` control (T2-04c).
- **`tests/ing002-pipeline.test.ts`:** private-repository deletion, connected and disconnected (T2-04b), and a Git 429 retry (T2-04c).
- **`tests/ing002-live.test.ts`** (rewritten): identity and expiry; REST and Git isolation against a denied repository; read-only probe; import and re-import; no-trace checks (section 9).


## 12. Outstanding before formal code review

- **Owner clean-up after the live check:** delete the token file and revoke the token (section 9, step 6).
- **Owner decisions on T2-07 and T2-08** (test stability; neither changed). T2-05 and T2-06 are resolved (section 14).
- **Formal code review:** complete; findings in [`ING-002-review.md`](ING-002-review.md). None fixed.
- **Remediation and publication approval:** not given. Commit, push, merge and Phase 06 are not started.

## 13. Remediation verification (20 December 2026)

| Check | Command | Exit | Result |
|---|---|---|---|
| T2-01 fix proven | The new tests with the fix removed, then restored | 1, then 0 | 2 failed without the fix; all pass with it |
| T2-02 | `npx vitest run tests/api-lifecycle.test.ts` ×3 | 0 | 8/8 each. The checkout's `apps/api/src/main.ts` hash was unchanged across every run in this section |
| T2-03 | `npx vitest run tests/git-fixture.test.ts` ×3 | 0 | 2/2 each. No stray processes afterwards |
| T2-04a negative control | Temporarily added a header leaking 10 token characters | 1, then 0 | Caught; `github-routes.ts` restored byte for byte |
| Build | `pnpm build` | 0 | All routes built |
| Unit ×3 | `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test` | 0 | 506 passed + 5 skipped (the 4 live tests and the ING-001 live test), each |
| UI, formal | `pnpm test:ui`; `npx vitest run --config vitest.formal.config.ts` | 0 | 53/53; 9/9 |
| Static | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `git diff --check`, `python3 scripts/check_setup.py` | 0 | Clean |
| Audit | `pnpm audit --audit-level low` | 0 | "No known vulnerabilities found" |
| Integration, first 3 runs | `pnpm test:integration` | 1 | 80/81. The new 429 test checked the whole suite's log, which holds an earlier test's deliberate `credential_invalid`. Test defect, fixed by checking only its own lines |
| Integration ×3 | Same | 0 | 81/81 each (234–246 s). Git 429 recorded as `network`, retried to success. Private deletion: rows and storage removed, the connection and its token intact, no GitHub or Git calls for a disconnected repository |
| Real-stack browser E2E | Scratch driver, project `ei-real-e8529826` | 0 | Passed. 0 of 108 argument samples, `pg_dump`, logs, storage and Git config held a secret. 5 of 108 `ps -E` samples showed it (ADR 0007). API and worker exited 0. `down -v` 0 |
| Playwright ×2 | `pnpm test:e2e` | 0 | 21 passed, 2 opt-in skips, each |
| Condition C | Fresh copy, isolated project, 6 migrations, `pnpm test` | 0 | 505 passed + 6 skipped (outside a Git work tree, the publishable-tree test also skips). `down` 0 |
| Docker interruption | — | — | Docker stopped once during remediation. The owner restarted it, and the runs were repeated in full |

## 14. Remediation of T2-05 and T2-06, and reruns (20 December 2026)

**Changes (production):**

- **T2-05:**
  - `packages/ingestion/src/credentials.ts`: `containsGitHubCredential` (`github_pat_` with 20 or more characters, or `gh[pousr]_` with 30 or more) and the fixed `CREDENTIAL_IN_TEXT_FIELD` code and message.
  - `apps/api/src/credential-guard.ts` (new), registered in `apps/api/src/app.ts` after authentication: a `preValidation` hook that scans body and query values and keys, except the `token` and `accessKey` fields, and replies `400 credential_in_text_field`. It runs before schema validation and every handler, so nothing is stored, echoed or logged.
  - `apps/web/lib/credential-text.ts` (new) and the five forms (project name, public URL, private URL, connection label on add and on edit): refuse before sending, clear the field, and clear it again on the server's code.
- **T2-06:** `packages/ingestion/src/git.ts`: `returned error: 429` gives `rate_limited` (both access modes, still transient); 5xx stays `network`.

**Tests added or changed:**

- `tests/ing002-api.test.ts`:
  - the every-route test now requires refusal (400, the code, no echo, nothing logged) for the token-shaped label, project name and batch owner and name;
  - a new block sends each of six token kinds through every text field (7 requests each) and checks that no store, vault, GitHub client, queue or log is touched, a query-parameter case, accepted look-alikes (`ghp_test`, `github_pat_short`), and that authentication still runs first.
- `tests/ing002-credentials.test.ts`: detector positives and negatives; Git 429 to `rate_limited` in both modes, transient, with its message; 502 still `network`.
- `tests/ing002-pipeline.test.ts`: the Git 429 test requires `rate_limited` (it accepted `network` before) and a retry to success.
- `tests/web/repositories.test.tsx`: the browser refuses and clears a token in the project name and the public URL, clears the name when the server refuses it, and the web and API detectors agree.
- `tests/e2e/ing-002.spec.ts`: a token typed into the connection label is refused in the browser, the label is cleared, no request is sent, and the value is absent from storage and HTML.

**Results:**

| Check | Command | Exit | Result |
|---|---|---|---|
| T2-05 API fix proven | Guard registration removed, `npx vitest run tests/ing002-api.test.ts`, restored (`cmp` identical) | 1, then 0 | 8 failed without it (the every-route test, 6 token kinds, the query case); 41/41 with it |
| T2-05 web fix proven | Browser detector replaced by a never-matching pattern, `pnpm test:ui`, restored (`cmp` identical) | 1, then 0 | 3 failed without it; 57/57 with it |
| T2-06 fix proven | Old classification restored, `npx vitest run tests/ing002-credentials.test.ts`, then the fix restored (`cmp` identical) | 1, then 0 | 1 failed ("Expected rate_limited, Received network") |
| Build | `pnpm build` | 0 | — |
| Static | `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `git diff --check`, `python3 scripts/check_setup.py` | 0 | Clean |
| Audit | `pnpm audit` | 0 | "No known vulnerabilities found" |
| Unit ×6 | `pnpm test` | 0 ×4, 1 ×2 | 532 passed + 5 skipped in 4 runs. In 2 runs, 1 failure: the hot-reload lifecycle test (T2-07) |
| Lifecycle alone ×3 | `npx vitest run tests/api-lifecycle.test.ts` | 0 | 8/8 each |
| UI | `pnpm test:ui` | 0 | 57/57 |
| Formal | `npx vitest run --config vitest.formal.config.ts` | 0 | 9/9 |
| Integration, runs 1, 2 and 5 | `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm test:integration` | 0 | 81/81 each (221–231 s); the Git 429 test passed with `rate_limited` and a retry to success |
| Integration, run 3 | Same | 1 | Invalid: the Mac entered system sleep at 15:57:49 for 467 s (`pmset -g log`), and the `infrastructure.test.ts` drain test took 467,130 ms against a 15 s limit; a heartbeat assertion failed after it. Later runs used `caffeinate -i` |
| Integration, run 4 | Same, under `caffeinate -i` | 1 | 80/81: F-03 in `tests/ingestion-pipeline.test.ts` saw `verified` instead of `claimed` (T2-08). No sleep events in that window |
| Playwright ×2 | `pnpm test:e2e` | 0 | 21 passed, 2 opt-in skips, each |
| Real-stack browser E2E | Scratch driver, project `ei-real-7e4107d3` | 0 | Passed. 6 migrations; unauthenticated API 401; 0 of 109 argument samples, `pg_dump`, 21 log lines, 8 storage files and Git config held a secret. 3 of 109 `ps -E` samples showed it (ADR 0007). Key file `0600`, directory `0700`. API and worker exited 0; `down -v` 0 |
| gitleaks on changed and untracked files | `gitleaks dir` on a copy | 1 | The known commit-ID false positive only (`sourcegraph-access-token`, this report, line 4) |
| Owner resources | `shasum -a 256`, `stat` | — | `.local/secrets/access.key` unchanged (prefix `95d214da78e4abb2`, 19 Dec 14:01). No test containers left |

**Live check (P20):** not rerun. It passed 4/4 before these changes (section 9.1). T2-06 changes only how a 429 is classified, and the live run returned no 429. The owner may rerun the same one-line command (section 9.1) while the token is still valid; it reads the token from the owner-only file and never prints it.

## 15. Review remediation reruns (20 December 2026)

The approved remediation of review findings R-01 to R-16 and R-21 is reported in [`ING-002-remediation.md`](ING-002-remediation.md). After it:

| Suite | Result |
|---|---|
| Unit ×3 | 546 passed, 5 opt-in skipped |
| UI ×3 | 79 passed |
| Formal | 9 passed |
| Integration ×3 | 85/85 (4 new fence and consistency tests) |
| Playwright ×2 | 21 passed, 2 opt-in skipped |
| Real-stack E2E | Passed (`ei-real-6830ad39`) |

Every acceptance row P01 to P21 remains Met. P20, the owner's live GitHub check, was not rerun: token transport to GitHub and Git is unchanged by the remediation. T2-07 and T2-08 did not occur in these runs. At publication approval the owner deferred them as non-blocking test-stability items (backlog ING2-T-07 and ING2-T-08); neither is in production code.
