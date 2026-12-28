# Handoff

**CI-001 hosted checks on GitHub Actions: complete and published (28 December 2026).**

- **Pull request:** [#17](https://github.com/Vruxak21/engineering-intelligence/pull/17), merge `dfb3fc3`. [Report](../reports/CI-001-implementation.md), ADR 0011.
- **`main` is protected:** pull request, green `gate` and an up-to-date branch are required, without a bypass. A green `gate` replaces the manual final run and the fresh-clone check, except for the macOS checks in `GIT_WORKFLOW.md`.
- **Backlog:** CI1-V-01 (tests that depend on speed), CI1-V-02 (local PostgreSQL image rebuilt and verified; the application checks wait for the pending migration `20261227120000_idx_001_symbol_file_key`, which needs owner approval).
- **Next:** Phase 08 (RET-001) has not started and needs separate planning approval.

### Previous checkpoint (IDX-001 complete)

**IDX-001 (Phase 07) code parsing and snapshot indexing: complete and published (27 December 2026). Phase 07 is complete.**

| | |
|---|---|
| Pull request | [#15](https://github.com/Vruxak21/engineering-intelligence/pull/15), squash-merged |
| Implementation / merge | `b4dceb6` / `2a57f81` (trees identical) |
| Remediation report | [`IDX-001-remediation.md`](../reports/IDX-001-remediation.md), part B: fixes and current acceptance matrix (B.5); part C: final review and results; part D: publication |
| Earlier | [`IDX-001-review.md`](../reports/IDX-001-review.md), [`IDX-001-testing.md`](../reports/IDX-001-testing.md), [`IDX-001-plan.md`](../reports/IDX-001-plan.md), ADR 0010 |

- **Fixed:** all Medium findings, the approved Low ones, and what the focused review and the measurements found. No known blocker is left.
- **Owner decision of 25 December 2026:** 98 range exceptions in partial files are accepted, because the interface marks such ranges as approximate or not guaranteed.
- **Citations (Phase 08):** chunks through `listCitableChunks` only, never symbols, and never an outdated index (ADR 0010).
- **`INDEXER_VERSION` is 3.** There are three migrations: `20261224190000_idx_001_code_index`, `20261225120000_idx_001_review` and `20261227120000_idx_001_symbol_file_key`.
- **Backlog:** IDX1-V-01 to V-19, IDX1-L-01 to L-06.
- **Next:** Phase 08 (RET-001) has not started and needs separate planning approval.
- **Development database:** `pnpm dev:up` applies the IDX-001 migrations. If it was used on this branch before 27 December 2026, only the third one is missing.
- **Still open (owner):** revoke the live-check token on GitHub if that has not been done. Its local file is gone.

### Previous checkpoint (ING-003 complete)

**ING-003 (Phase 06) ZIP and local project import: complete and published (24 December 2026). Phase 06 is complete.**

| | |
|---|---|
| Pull request | [#13](https://github.com/Vruxak21/engineering-intelligence/pull/13), squash-merged |
| Implementation / merge | `5c97ccc` / `c636788` (trees identical) |
| Report | [`ING-003-remediation.md`](../reports/ING-003-remediation.md), sections 10 and 11 |

- **Verified on a fresh remote clone:** frozen install from an empty store, build, quality checks, unit 799, UI 102, formal 9, Playwright 21, integration harness 131/131.
- **Accepted limitations and open items:** `tasks/BACKLOG.md` (ING3-*). Linux is verified by unit suites only.
- **Owner actions:**
  - run `pnpm db:migrate:deploy` on the development database (it applies any outstanding ING-002 migration and the ING-003 one), then restart the API, worker and web app;
  - unlock once;
  - delete `~/.revfolio-live/token` and revoke the live-check token.
- **Next:** Phase 07 (IDX-001) needs separate planning approval. Do not start it.

### Previous checkpoint (ING-003 formal review)

**ING-003 (Phase 06) ZIP and local project import: formal code review complete; NOT ready for publication (24 December 2026).**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Review report | [`ING-003-review.md`](../reports/ING-003-review.md) (blockers in section 2, decisions in section 7) |
| Remediation report | [`ING-003-remediation.md`](../reports/ING-003-remediation.md) |

- **Blockers:**
  - ZIP-1 (High): a deep-path archive blocks the worker for minutes, because the parent check is quadratic and depth and length are not enforced in the reader.
  - ZIP-2: display escaping excludes emoji, joiner and bidirectional names, including for GitHub imports; `RULES_VERSION` unchanged.
  - LOC-1: subfolders of protected folders (such as `.local/data`) are selectable.
  - API-1: the upload file name bypasses the credential guard, a regression from the T3-04 guard change.
  - UI-1: early API refusals reach browser users as 502 through the proxy.
- **Fix in the same pass:** DB-1 (patterns cannot fix a released rejected archive), ZIP-3 (lone surrogate breaks the preview JSON), and LOC-3 (the `-c` upload-pack rationale in code, the ADR and `SECURITY.md` is wrong).
- **Assessed as acceptable limitations:**
  - Next.js upload memory: a bounded 55–115 MiB constant;
  - the private GitHub quota pre-check: a UX gap only;
  - Linux: unverified, fails closed; publication needs a "macOS only" note;
  - the ING-001 intermittent test failure: likely test pollution, not established.
- **Next:** owner approval for remediation of the review findings. Do not commit, push, merge, apply the migration to the development database, or begin Phase 07.
- **Still outstanding from ING-002:** run `pnpm db:migrate:deploy`, unlock once, delete `~/.revfolio-live/token` and revoke the live-check token.

### Previous checkpoint (ING-003 remediation)

**ING-003 (Phase 06) ZIP and local project import: testing findings remediated and retested; awaiting formal code review approval (22 December 2026).**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Remediation report | [`ING-003-remediation.md`](../reports/ING-003-remediation.md) (acceptance matrix in section 9) |
| Testing report | [`ING-003-testing.md`](../reports/ING-003-testing.md) |
| Implementation | [`ING-003-implementation.md`](../reports/ING-003-implementation.md) · [ADR 0009](../decisions/0009-zip-and-local-import.md) |

- **Remediated:**
  - T3-01 to T3-14;
  - case-fold archive collisions (now rejected as `archive_ambiguous`);
  - read-only published snapshots (files 0400, directories 0500);
  - `mysql2` override 3.25.0 (audit clean).
- **Not met in testing, now passed:** Z02, Z03, Z05 (API), C01, C02, C03, C05, U02, R01 and R03. All seven `it.fails` tests are now ordinary tests.
- **Key causes found:**
  - **Upload memory:** the ING-002 credential guard walked the upload request stream. It now searches only parsed data; API RSS growth is +0.5 to +19 MiB per 1 GiB.
  - **Worker restart:** pg-boss `stop()` does not wait for handlers. Fixed with `offWork({ wait: true })` plus an import handover; the new worker claims the import in about 0.18 s.
- **Final results:**
  - unit: 721 passed;
  - UI: 89;
  - integration harness: 126/126 in runs 2, 3 and 4;
  - ING-003 pipeline: 41/41 ×3;
  - real-stack E2E with a 1 GiB upload: passed;
  - hot-reload: 40/40 under load;
  - fresh frozen install: conditions A/B/C ×3, 720 passed;
  - isolated `dev:up`/`dev:down`: passed;
  - audit, trivy and gitleaks: known false positives only.
- **Limitations (backlog ING3-L-01/02):**
  - the Next.js upload proxy grows by about 107 MiB per 1 GiB;
  - the GitHub batch and private imports rely on the worker's quota check.
- **Next:** formal code review approval. Do not commit, push, merge, apply the migration to the development database, or begin Phase 07.
- **Still outstanding from ING-002:** run `pnpm db:migrate:deploy`, unlock once, delete `~/.revfolio-live/token` and revoke the live-check token.

### Previous checkpoint (ING-003 formal testing)

**ING-003 (Phase 06) ZIP and local project import: formal testing complete, NOT ready for review sign-off (22 December 2026).**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Testing report | [`ING-003-testing.md`](../reports/ING-003-testing.md) |
| Implementation | [`ING-003-implementation.md`](../reports/ING-003-implementation.md) · [ADR 0009](../decisions/0009-zip-and-local-import.md) |

- **Passed:**
  - Archive validation: Z01, Z04, Z06 (snapshot stores) and Z07; 48-case corpus with 47 as planned; 10,000 fuzz mutants with no hang.
  - Local folders: L01–L06.
  - C04, U01 (axe 0 at 3 real-stack states), R02 (isolated `dev:up`/`dev:down`).
  - Migration upgrade and grants.
  - Real-stack browser E2E ×5.
  - Fresh frozen install; conditions A/B/C ×3 (707 passed); UI 89; formal 9; Playwright 21.
- **Not met:**
  - Z02: case-fold duplicates.
  - Z03: `archive_invalid` instead of `archive_bomb`.
  - Z05: real-stack 1 GiB upload grew API RSS +120–130 MiB; refused uploads get a socket reset.
  - C02: intermittent restart retry delay, root cause open.
  - C03: orphaned upload archives after deletion (T3-01, High).
  - C05: quota checked at upload only (T3-02).
  - R01: B-4 integration test fails (T3-11); `pnpm audit` fails on `mysql2` GHSA-f763-mv98-7rv9, also on `main` (T3-12).
- **Partly met:** C01, U02, R03.
- **Also:** plan 5.7 read-only snapshots not met; the cross-repository duplicate warning is not implemented; S9 timeouts are missing (T3-03).
- **Hot-reload test (T3-14):** a missed file-watch event under load (4/40 runs on the branch, 1/40 on `main`), not slowness. Timeouts unchanged.
- **Test-only changes:**
  - `tests/ing003-pipeline.test.ts` and the opt-in `tests/e2e/ing-003-real.spec.ts`;
  - the integration harness lists the new suite;
  - the unit config excludes it.
- **Next:** formal code review approval, then owner decisions or fixes for T3-01 to T3-13. Do not commit, push, merge, apply the migration to the development database, or begin Phase 07.
- **Still outstanding from ING-002:** run `pnpm db:migrate:deploy`, unlock once, delete `~/.revfolio-live/token` and revoke the live-check token.

### Previous checkpoint (ING-003 implementation)

**ING-003 (Phase 06) ZIP and local project import: implementation complete, awaiting formal-testing approval (21 December 2026).**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Plan | Approved with Q1–Q15 and six security corrections |
| Report | [`ING-003-implementation.md`](../reports/ING-003-implementation.md) |
| Decision | [ADR 0009](../decisions/0009-zip-and-local-import.md) |

- **Built:**
  - ZIP upload (streaming, mode 0600, deleted after import or after 24 h unused);
  - `yauzl` 3.4.0 with a strict validation layer;
  - source-only snapshots in Git object storage, with no fabricated commits;
  - local folders under `IMPORT_LOCAL_ROOTS` (off by default), in files-only or Git-backed mode;
  - metadata-only previews;
  - add-only exclusion patterns;
  - web ZIP and Local panels.
- **Checks:**
  - typecheck, lint, format and setup check pass;
  - unit 705 passed, 5 skipped, 1 load-timing failure (`api-lifecycle` hot reload; passes alone);
  - UI 89 passed;
  - focused ING-003 and API suites pass.
- **Not run:** integration, Playwright, build, audit.
- **Migration** `20261220120000_ing_003_local_sources` is not applied anywhere. The development database needs separate approval (Q14).
- **Still outstanding from ING-002:** run `pnpm db:migrate:deploy`, unlock once, delete `~/.revfolio-live/token` and revoke the live-check token.
- **Next:** formal testing approval. Do not commit, push, merge or begin Phase 07.

### Previous checkpoint (DEV-001 complete)

**DEV-001 dev orchestrator complete and published (20 December 2026).** PR [#11](https://github.com/Vruxak21/engineering-intelligence/pull/11), implementation `57cce9d16bdab452db91adef5077a937383ee84d`, merge `89e4fb081022b519c4bd988ffc26b087c10bd653` (tree identical). Fresh remote clone: frozen install, typecheck, lint, format, unit (614 passed, 5 skipped), UI 81, build, audit, setup check and integration 85/85 all passed. Local `main` = `origin/main` = `89e4fb0`. Separate from ING-002 and Phase 06. `pnpm dev:up` / `dev:down` / `dev:status` / `dev:logs`; report [`DEV-001-orchestrator.md`](../reports/DEV-001-orchestrator.md), decision [ADR 0008](../decisions/0008-dev-orchestrator.md).

- **Tested** on isolated resources only (project `engineering-intelligence-devtest`, port 55432): detached and foreground start/stop, repeat runs, occupied port, startup crash, SIGHUP, forced stop, recorded ports, infrastructure restore. The owner's development database was not used.
- **Review:** M1, M3, M4 and L1–L2, L4–L11 fixed with tests; M2 not reproducible with pnpm 12 (documented); L3 and the late port check deferred (DEV-R-01, DEV-R-02).
- **Caution:** `pnpm dev:up` in the main checkout applies pending migrations (ING-002's is pending on the development database). Use `--skip-migrate` until `pnpm db:migrate:deploy` has been run deliberately.
- **Still outstanding from ING-002:** run `pnpm db:migrate:deploy`, unlock once, delete `~/.revfolio-live/token` and revoke the live-check token.
- **Next:** Phase 06 (ING-003) needs separate approval. Not started.

### Previous checkpoint (ING-002 complete)

**ING-002 complete and published (20 December 2026); Phase 05 complete.** PR [#9](https://github.com/Vruxak21/engineering-intelligence/pull/9), implementation `ae9c26eefe3ac8b92e88c0fc1d2e786fe170112a`, merge `9a88ba35407caa2fbf4a3802630aacee3a7a3c68` (tree identical). Fresh remote clone: every suite passed (unit ×3, UI, formal, Playwright, integration 85/85). Local `main` = `origin/main` = `9a88ba3`.

- **Upgrade:** run `pnpm db:migrate:deploy` on the development database, then unlock once (`pnpm auth:key`). Existing sessions do not carry over.
- **Owner actions:** delete `~/.revfolio-live/token` and revoke the live-check token on GitHub.
- **Deferred:** ING2-R-*, ING2-C-* and ING2-T-* (T2-07, T2-08) in `tasks/BACKLOG.md`.
- **Separate work:** the dev orchestrator (`chore/dev-orchestrator`, own worktree); see DEV-001 above.
- **Next:** Phase 06 (ING-003, ZIP and local folders) needs separate approval. Not started.

### Previous checkpoint (ING-002 publication approved)

**ING-002: publication approved; final verification done (20 December 2026).** Visuals were approved by the owner, including the `/unlock` breadcrumb and "expiry unknown" fixes. T2-07 and T2-08 were deferred as non-blocking (backlog ING2-T-07, ING2-T-08). The gitleaks matches are confirmed to be the `main` commit ID. Re-authentication after the upgrade and the residual limitations are documented in `SETUP.md`. Publication record: `ING-002-remediation.md`, section 9 once published.

### Previous checkpoint (ING-002 review remediation)

**ING-002: review findings R-01 to R-16 and R-21 remediated and verified, the corrections reviewed, R-25 documented; awaiting publication approval (20 December 2026).**

- **Report:** [`ING-002-remediation.md`](../reports/ING-002-remediation.md); status per finding also in section 8 of [`ING-002-review.md`](../reports/ING-002-review.md).
- **R-01 (owner decision):** the session is split.
  - The cookie half stays in the HttpOnly cookie.
  - The binding half lives in Revfolio's `localStorage` and is sent as `x-revfolio-binding`.
  - Fastify and Next.js both require both halves.
  - Next.js forwards the last four same-name cookies.
  - **Existing sessions must unlock again once.**
- **Other fixes:**
  - R-02: `autocomplete="off"` with honest wording.
  - R-03: UTC formatting of owner-entered dates.
  - R-04, R-05: token-version fencing.
  - R-06: test mode only with `NODE_ENV=test` from the source entry points.
  - R-07, R-08: the correct key is always accepted, and failures are counted synchronously.
  - R-09 to R-16: UI, accessibility and atomic `updateConnection`.
  - R-21: a refused revival answers `409 connection_changed`.
- **Focused review of the corrections:** two fresh reviewers. Gaps found in R-01, R-02, R-06, R-15, R-16(a) and R-21 were fixed. Info items are in the backlog as `ING2-C-*`.
- **Checks:**
  - unit 546 + 5 skipped ×3;
  - UI 79 ×3; formal 9;
  - integration 85/85 ×3;
  - Playwright 21 + 2 skipped ×2;
  - real-stack E2E passed;
  - static checks, audit and setup clean; gitleaks: the known false positive only;
  - negative controls fail with each fix removed.
- **Live check (P20):** not rerun. GitHub and Git token transport is unchanged.
- **Open:** T2-07 and T2-08 (test stability) and the backlog Info items.
- **Owner actions:**
  - approve publication, or ask for more changes;
  - delete `~/.revfolio-live/token` and revoke the live-check token.
- **Separate work:** the `pnpm dev:up` / `dev:down` orchestrator is implemented in its own worktree (`chore/dev-orchestrator`). Testing it with real runs needs separate approval.
- **Next:** publication approval. Do not commit, push, merge or start Phase 06.

### Previous checkpoint (ING-002 formal review)

**ING-002: T2-05 and T2-06 remediated and verified, and the formal code review is complete; awaiting remediation and publication decisions (20 December 2026).**

- **T2-05:** recognizable GitHub tokens in non-credential fields (project name, URLs, connection label, batch owner and name, query) are refused with `400 credential_in_text_field` by an app-wide `preValidation` guard (`apps/api/src/credential-guard.ts`), and refused and cleared in the browser. Nothing is stored, echoed or logged.
- **T2-06:** Git's HTTP 429 is classified `rate_limited` (still retried).
- **Checks:**
  - integration 81/81 ×3;
  - unit 532 + 5 skipped in 4 of 6 runs; the other 2 hit T2-07;
  - UI 57; formal 9; Playwright ×2; real-stack E2E passed;
  - static checks and audit clean.
  - One integration run was invalid (system sleep). One hit T2-08.
- **Formal code review** ([`ING-002-review.md`](../reports/ING-002-review.md)): no Critical or High findings; 3 Medium, 13 Low and 10 Info. The Medium findings:
  - R-01: the session cookie reaches other localhost ports;
  - R-02: password managers may save the token;
  - R-03: owner-entered expiry dates show a day early west of UTC.
  - Nothing fixed.
- **New testing findings:** T2-07 (hot-reload test under load) and T2-08 (F-03 suite-order dependence). Both are open.
- **Owner actions:**
  - decide on the review findings, T2-07 and T2-08;
  - delete the live-check token file and revoke the token (the live check may optionally be rerun first);
  - a separate request for `pnpm dev:up` / `dev:down` is at the planning stage, for its own branch.
- **Next:** remediation or publication approval. Do not commit, push, merge or start Phase 06.

### Previous checkpoint (ING-002 live check)

**ING-002 formally tested and fully verified, including the owner's live GitHub check (4/4); awaiting formal code review approval (20 December 2026).**

- **Live check (P20):** passed against github.com with a read-only fine-grained token. It confirmed:
  - G2: the Git `extraHeader` authenticates with GitHub;
  - G7: discovery lists only the granted repository, and the denied repository is refused by REST and by Git;
  - G10: GitHub sends the expiry header;
  - the push endpoint returns 403;
  - import and an unchanged re-import succeed, with no trace in process arguments, storage or Git config.
- **Open owner decisions:** T2-05 (a pasted token in free-text fields) and T2-06 (Git 429 reported as `network`).
- **Next:** formal code review approval. Do not commit, push, merge or start Phase 06.

### Previous checkpoint (ING-002 remediation)

**ING-002 remediation of T2-01 to T2-04 complete; live GitHub check pending; awaiting formal code review approval (20 December 2026).**

- **Branch:** `feat/ing-002-private-github-import`, uncommitted. The one production change in remediation: `classifyGitFailure` recognizes Git's bare-404 wording (T2-01).
- **Resolved:**
  - T2-02: the lifecycle test edits a copied source, never the checkout;
  - T2-03: fixture Git calls take file-descriptor input and are bounded;
  - T2-04: every-route 8-character leak scan; private-repository deletion; Git 429 retry.
- **Results after remediation:**
  - integration 81/81 ×3;
  - unit 506 + 5 skipped ×3; UI 53; formal 9;
  - real-stack E2E passed; Playwright 21 + 2 skipped ×2; condition C passed;
  - audit clean.
- **New findings needing owner decisions:**
  - T2-05 (Low): a token pasted into a free-text field (label, project or repository name) is stored and echoed in plaintext;
  - T2-06 (Info): a Git-level 429 is reported as `network`.
- **Live check:** completed later the same day (4/4); see the checkpoint above.
- **Next:** formal code review approval. Do not commit, push, merge or start Phase 06.

[Testing report](../reports/ING-002-testing.md)

### Previous checkpoint (ING-002 formal testing)

**ING-002 formal testing complete; awaiting formal code review approval (20 December 2026).**

- **Branch:** `feat/ing-002-private-github-import`, uncommitted, from `ef82374`. No production code changed during testing.
- **Results, on isolated infrastructure only:**
  - integration 79/79 ×4 after test-only fixes;
  - real-stack browser E2E ×2;
  - migration upgrade from `main` with a custom app role (DML-only grants, no `app` access for `ei_queue`);
  - condition C ×3 (501 + 4 skipped);
  - conditions A ×3 and B ×3 (one known intermittent failure);
  - fresh frozen install;
  - unit 502 + 3 skipped; UI 53; formal 9; Playwright 21 + 2 opt-in skips ×2;
  - audit, gitleaks and trivy clean.
- **Leak scans:** logs, `pg_dump`, storage, Git config, `ps` arguments, browser storage and job payloads: 0 hits. `ps -E` shows the Basic header to the same OS user, as documented in ADR 0007.
- **Findings:** no Critical, High or Medium.
  - Low T2-01: Git's bare 404 text is unclassified and becomes `internal` (production; GitHub's own text maps correctly).
  - Low T2-02: the pre-existing `api-lifecycle` hot-reload timeout can leave `apps/api/src/main.ts` modified.
  - Low T2-03: the pre-existing synchronous `hash-object` fixture hang.
  - Low T2-04: coverage gaps (P12, P16, P09).
- **Pending, owner:** the live GitHub check P20 (`docs/reports/ING-002-testing.md`, section 9). Decisions on T2-01 to T2-04.
- **Next:** formal code review approval. Do not commit, push, merge or start Phase 06.

[Testing report](../reports/ING-002-testing.md)

### Previous checkpoint (ING-002 implemented)

**ING-002 implemented; awaiting formal testing approval (19 December 2026).**

- **What was built:** private GitHub repository import on branch `feat/ing-002-private-github-import` (uncommitted, from `ef82374`).
  - Fine-grained PATs encrypted with AES-256-GCM, using an owner-only key file.
  - Local access through an access-key file and HttpOnly sessions, covering the whole app except status.
  - Multiple connections, paginated discovery, and batch import of up to 20.
  - Disconnected repositories kept, with verified rebinding.
  - Race-safe rotation and disconnect.
  - Manual revocation instructions (Q6 deferred).
- **Design record:** [ADR 0007](../decisions/0007-private-github-access.md).
- **Checks:** typecheck, lint and format pass; unit 502 + 1 skipped; UI 53.
- **Not run yet:** integration, Playwright and the owner's live check (G2, Git `extraHeader` with GitHub).
- **Note:** an early wiring bug created `.local/secrets/access.key` in the checkout during a unit run. It is fixed, and the file was kept (it is a valid key).
- **Next:** formal testing approval. Phase 06 (ING-003, ZIP and local folders) not started.

### Previous checkpoint (Phase 04 complete)

**ING-001 complete and published (19 December 2026); Phase 04 complete.** Implementation `d3e002aa026b2eb50d3af0415235c5ba01e1a0be` on `feat/ing-001-public-repo-import`, PR [#6](https://github.com/Vruxak21/engineering-intelligence/pull/6) squash-merged as `2c8cb45d208fcaecdbef3b15bf767a2c29cdac08`; local and remote `main` synchronized at that SHA (tree identical to the implementation commit). Fresh remote-clone verification of `d3e002a` passed: cache-free frozen install, build, typecheck, lint, format, setup, audit (no known vulnerabilities), unit 414 passed + 1 skipped ×3, UI 53/53, formal 9/9, Playwright 19/19, integration 51/51 with patched Git 2.56.1 (first integration attempt interrupted by a session end, rerun passed). Staged secret scan: one known commit-ID false positive only. Owner approved the visuals. 0 Critical/High/Medium findings open; deferred Info/Low items ING-R-* are in the backlog. Owner setup actions: rewrite the storage ownership marker as version 2 (`SETUP.md`), set `GIT_BINARY` to a patched Git, apply the three ING-001 migrations with `pnpm db:migrate:deploy`. Phase 05 not started; needs planning approval.

### Previous checkpoint (publication readiness)

**ING-001 review remediation complete and verified (18 December 2026). Stopped before publication approval.**

- All 8 Medium review findings (A-1 to A-4, C-1 to C-4) and the approved Low findings (A-5, A-7, B-1 to B-7, C-5 to C-10) are resolved, with regression tests.
- A fresh-context review of the corrections found 1 High (FR-1: non-UTF-8 path escaping retained 448 MiB for 8 MiB of paths; now 4.3 MiB) and 9 Low/Info items; all are fixed except Info items deferred to the backlog (ING-R-*).
- New migration `20261218140000_ing_001_app_role_grants` (B-2), verified on upgrade from `main` with the default and a custom app role.
- Results: unit 414 (+1 opt-in skip) ×3, UI 52, formal 9, Playwright 19 (+1 skip), integration 51/51 ×6, real-stack E2E ×3, fresh frozen copy (build, A/B/C ×3), audit clean, gitleaks only the known false positive.
- **Owner action:** the existing development data directory needs its storage marker rewritten as version 2 (`SETUP.md`); until then the worker reports `marker_outdated` or `storage_not_empty` and imports are disabled.
- Branch `feat/ing-001-public-repo-import`, uncommitted. Nothing committed, pushed or merged; Phase 05 and ING-002 not started.

[Remediation report, section 8](../reports/ING-001-remediation.md) · [Review](../reports/ING-001-review.md)

### Previous checkpoint (formal code review)

**ING-001 formal code review complete (18 December 2026). Not ready for publication: 8 Medium findings need owner decisions. No Critical or High findings.**

- All remediation verification is complete: real-stack E2E ×3 (`claimed` then `verified`), condition C ×3, upgrade from `main` with both migrations, and the publishable tree.
- Medium findings:
  - A-2: the process guard fails open for non-ASCII storage paths;
  - A-3: an ambiguous publication commit failure deletes the published snapshot directory, and an unchanged re-import never repairs it;
  - A-1: a restored or copied database keeps the same installation id;
  - A-4: discovery memory is not bounded;
  - C-1 to C-4: UI stale responses, hidden polling errors, and no live announcements.
- 13 Low findings. Recommended before publication: A-1 to A-3 and C-1 to C-4; for A-4, fix it or lower `IMPORT_MAX_TREE_ENTRIES`.
- Branch `feat/ing-001-public-repo-import`, uncommitted. Nothing committed, pushed or merged; Phase 05 and ING-002 not started.

[Review](../reports/ING-001-review.md) · [Remediation report](../reports/ING-001-remediation.md)

### Previous checkpoint (remediation)

**ING-001 remediation complete in the working tree (18 December 2026). T-01 and F-01 to F-04 are resolved, with regression tests. Three Docker-dependent re-verifications are pending because the Docker daemon stopped. Formal code review not started.**

**State:**

- Branch `feat/ing-001-public-repo-import` from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`. Uncommitted; nothing staged, committed or pushed.
- Patched Git 2.56.1 at `/opt/homebrew/bin/git`; `/usr/bin/git` 2.50.1 preserved. Set `GIT_BINARY=/opt/homebrew/bin/git` for real imports.
- New migration `20261218130000_ing_001_storage_ownership` (`app.installation`). The owner's existing data directory will not be claimed automatically if it holds repository data: imports and cleanup stay disabled until the marker is written (`SETUP.md`, Repository storage ownership).

**Fixes:**

- T-01: `.gitignore` `/imports/`; `tests/publishable-tree.test.ts` guards against recurrence.
- F-01: unknown body fields, unknown or repeated query parameters and bodies on GET or DELETE → 400 at Fastify and Next.js.
- F-02: process-table guard (fresh snapshot per signal, Git only, non-Git blocks, fail closed) and a 15 s quiet period. Residual risk: PID recycling within one snapshot-to-signal gap.
- F-03: storage marker bound to `app.installation`; no destructive step on unverified ownership; non-empty storage never claimed.
- F-04: final counters flushed; received bytes from the pack files.
- The raw SQL data layer and the other documented deviations are approved, subject to formal review.

**Results:** typecheck, lint, format, unit 391 (+1 opt-in skip) ×3, UI 38, formal 9, Playwright 19 (+1 skip), integration 46/46 ×2 (run 1 failed and was fixed; run 4 was interrupted), fresh frozen install with build, A ×3 and B ×3, audit clean, gitleaks only a known false positive.

**Pending (needs Docker):** real-stack E2E ×3, condition C ×3, the upgrade-from-`main` migration check with both migrations.

[Remediation report](../reports/ING-001-remediation.md) · [Testing report](../reports/ING-001-testing.md) · [Implementation report](../reports/ING-001-implementation.md) · [ADR 0006](../decisions/0006-repository-import.md)

### Previous checkpoint (formal testing)

**ING-001 formal testing complete (18 December 2026). Not ready for publication: High finding T-01 is open. Awaiting owner decisions and approval for formal code review.**

**State:**

- Branch `feat/ing-001-public-repo-import` from `main` at `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`. Uncommitted; nothing staged, committed or pushed.
- Patched Git 2.56.1 is installed at `/opt/homebrew/bin/git` (Homebrew, owner-authorized). `/usr/bin/git` 2.50.1 is preserved. Set `GIT_BINARY=/opt/homebrew/bin/git` for real imports.

**Results:**

- Git advisory verified against official sources. The gate's version list is correct. The release date (2026-10-26) and the CVE-2026-111760 scope (not recursive-only) were corrected in the documents.
- Migrations: additive from empty and from `main`; least-privilege grants; no Prisma drift.
- Isolated pipeline (real PostgreSQL, pg-boss, patched Git): 44/44 ×4. Measured: cancel to Git exit ≤ 1,041 ms; retry; crash recovery; atomic publication; lease-blocked deletion.
- Real browser E2E against PostgreSQL, API, worker, Git and GitHub ×3; live GitHub test ×3.
- Unit 371 (+1 opt-in skip) ×12, including conditions A, B and C ×3 each in a fresh frozen install. UI 38, formal 9, Playwright 19 (+1 opt-in skip).
- Audit clean; gitleaks only the known false positives; Trivy 0 vulnerabilities and 0 secrets.

**Open findings:**

- **T-01 (High):** the unanchored `.gitignore` rule `imports/` hides 3 import route handlers from Git. Proposed fix: anchor it as `/imports/`. Needs approval.
- F-03 (Medium): orphan-storage sweep risk if `EI_DATA_DIR` is shared across databases.
- F-01 (Low): unknown body fields are stripped, not rejected.
- F-02 (Low): an orphaned Git process runs about 6 s after a worker SIGKILL.
- F-04 (Low): final progress counters are not written for fast imports.

**Fixed this stage:** test isolation in the integration config (`fileParallelism: false`). Test maintenance for the intended UI changes.

[Testing report](../reports/ING-001-testing.md) · [Implementation report](../reports/ING-001-implementation.md) · [Plan](../reports/ING-001-plan.md) · [ADR 0006](../decisions/0006-repository-import.md)

### Previous checkpoint (implementation)

**ING-001 implementation complete in the working tree (18 December 2026).** All four plan corrections were implemented with regression tests. Deviations are listed in the implementation report (raw SQL instead of Prisma models, snapshot directories named by snapshot ID, derived repository status, and others).

### Previous checkpoint

**UI-001 complete and published (18 December 2026); Phase 03 complete.** Implementation `a2d319edb131e75269505663370a376f071502a5` on `feat/ui-001-design-system`, PR [#4](https://github.com/Vruxak21/engineering-intelligence/pull/4) squash-merged as `f291e6dfedc34e0cd947eebf80f75015b25ee47c`; local and remote `main` synchronized at that SHA. Fresh remote-clone verification of `a2d319e` passed (frozen install with policies, build, typecheck, lint, format, setup, audit, unit 119/119, UI 31/31, formal 9/9, Playwright 17/17; history secret scan: 13 commit-ID false positives only). Accepted limitation: manual assistive technology (A20). Phase 04 not started; needs planning approval.

### Previous checkpoint (publication readiness)

**UI-001 ready for publication (18 December 2026).** Owner approved the visuals (A16), waived manual assistive-technology testing as an accepted limitation (A20), confirmed Prisma 7.9.1 + overrides, and authorized publication. Branch `feat/ui-001-design-system` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`, 53 uncommitted paths, nothing staged. Prisma trust blocker resolved without any exception: pinned trusted Prisma 7.9.1 (CLI, client, adapter) with exact overrides `mysql2: "3.24.4"` and `deepmerge-ts: "8.0.2"` (the versions 7.10.1 ships); audit clean; do not run `prisma studio` until the next trusted upgrade ([resolution](../reports/UI-001-prisma-trust-recommendation.md)). Final revision, fresh cache-free frozen install (PASS): conditions A, B, C 119/119 ×3 each, integration 20/20 (needs `pnpm build` first), live healthy/outage/recovery, UI 31/31, formal 9/9, Playwright 17/17, build/typecheck/lint/format/setup/audit pass. Acceptance: 35 PASS, A20 accepted limitation, A36 at the publication checkpoint. `@pnpm/exe` lockfile entry kept. Not started: Phase 04. [Final verification](../reports/UI-001-final-verification.md) · [Owner checklist](../design/reviews/UI-001/phase-03.6/OWNER-REVIEW-CHECKLIST.md)

### Previous checkpoint (final verification before blocker resolution)

**UI-001 final verification (18 December 2026, superseded) — NOT READY at the time.** Branch `feat/ui-001-design-system` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`, uncommitted, nothing staged. Next.js release age now passes. The frozen install still fails: `prisma@7.10.1` (CLI) fails `trustPolicy: no-downgrade` because it was published by a token account without the provenance earlier releases had. No compliant alternative exists (7.9.1 reintroduces High `mysql2` and `deepmerge-ts` advisories), so the exact-version exception is proposed, not applied: [recommendation](../reports/UI-001-prisma-trust-recommendation.md). Fixes this stage: API lifecycle launcher isolation (the F-001 analogue), worker build hook deadline, cancellation semantics, dark `--input` contrast 3.42:1, review fixes (E2E `API_ORIGIN`, theme Tab stop). Final tree: unit 119/119 ×2 with unreachable `infra.env`, UI 31/31, Playwright 17/17, formal 9/9; condition A/B 119/119 ×3 in a policy-passing diagnostic copy. Condition C, integration and live reruns NOT RUN on the final revision. Acceptance: 32 PASS, 1 FAIL (A02), 1 BLOCKED (A16), 3 NOT RUN (A07, A20, A36). [Final verification](../reports/UI-001-final-verification.md) · [Owner checklist](../design/reviews/UI-001/phase-03.6/OWNER-REVIEW-CHECKLIST.md)

### Previous checkpoint (Phase 03.6 remediation)

**Phase 03.6 remediation — complete in working tree; publication NOT READY, awaiting owner decisions and publication authorization.** Branch `feat/ui-001-design-system` at base `834e0311fc9d15d7fef2dd14356a374b629d90d5`, uncommitted. F-001–F-007 RESOLVED with regression tests, plus safeguards: strict timestamps, `server-only` adapter, 64 KiB upstream body limit, 60 s status lease. Clean copy: Node 116/116 (no infrastructure), UI 29/29, Playwright 17/17, formal 9/9, process 5/5, integration 20/20, live Next → Fastify → PostgreSQL scenarios passed; 522 contrast pairs, 0 failures; axe 0 violations. Acceptance: 33 PASS, 1 FAIL (A02: frozen install fails pnpm release-age/trust policy on `next@16.5.1` and `prisma@7.10.1` lockfile entries from `main`), 1 BLOCKED (A16 owner visual approval), 2 NOT RUN (A20 manual assistive technology, A36 publication-only). `tests/api-lifecycle.test.ts` times out intermittently while pnpm's per-run policy check runs. Owner decisions are listed in the report. Do not start Phase 04. [Remediation report](../reports/UI-001-remediation.md) · [Phase 03.6 screenshots](../design/reviews/UI-001/phase-03.6/README.md)

### Previous review checkpoint (Phase 03.5)

**Phase 03.5 review — remediation approval pending.** Reviewed `feat/ui-001-design-system` at `834e0311fc9d15d7fef2dd14356a374b629d90d5`. Confirmed F-001–F-006 and new F-007 (contradictory degraded response shown healthy). Two High, four Medium, one Low. Live Alpine regression 20/20, reachable-config Node 63/63, formal 9/9, process 5/5. Worker-only classification, desktop modal lock, worker fixture, contrast and portable documentation require correction. Local screenshots reviewed; owner visual approval pending. 26 PASS, 7 FAIL, 1 BLOCKED, 3 NOT RUN. Publication blocked. [Independent review and Phase 03.6 plan](../reports/UI-001-review.md).

### Previous formal testing checkpoint

Phase 03.4 formal verification on `feat/ui-001-design-system` is **FAIL**. Clean Node suite 63/63; synthetic unreachable infra.env 62/63 (worker wrapper loads DB config). Components 8/8, Chromium 6/8, formal infrastructure 9/9 and process scenarios 5/5. Docker integration and real database-backed browser verification are blocked by the unavailable daemon. Findings include optional worker misclassification, desktop overlay after resizing, eight low-contrast labels and a broken color measurement helper. All 30 responsive combinations had zero document overflow. Owner screenshot approval and explicit independent review approval are pending. No publication. Acceptance groups: 21 PASS, 4 NOT RUN, 6 FAIL, 5 BLOCKED. [Testing report](../reports/UI-001-testing.md) · [Screenshot manifest](../design/reviews/UI-001/phase-03.4/README.md)

## Historical implementation handoff

Phase 03 · `UI-001` implementation is complete on branch `feat/ui-001-design-system` (baseline `834e0311fc9d15d7fef2dd14356a374b629d90d5`), stopped at the formal browser/accessibility testing and independent review approval gate.

- **Implemented deliverables:** Centralized Revfolio brand config (`apps/web/lib/brand.ts`), geometric SVG mark and favicon (`apps/web/components/brand/revfolio-mark.tsx`, `apps/web/app/icon.svg`, `apps/web/app/favicon.ico/route.ts`), Direction A OKLCH design system (`apps/web/app/globals.css`), UI primitives (`apps/web/components/ui/*`), shared `StatusProvider` and `AppShell` (`apps/web/components/shell/*`), routes (`/`, `/status`, `/settings`, `error.tsx`, `not-found.tsx`), and server-only same-origin loopback adapter (`GET /api/system/status`, `apps/web/lib/api-client.ts`).
- **Tests and review artifacts added:** `tests/web-api-adapter.test.ts` (11/11), `tests/web/components.test.tsx` (6/6 via `pnpm test:ui`), `tests/e2e/ui-001.spec.ts` (5/5 Playwright + `@axe-core/playwright` via `pnpm test:e2e`), and 11 inspected screenshots in `docs/design/reviews/UI-001/`.
- **Environment condition noted:** Docker Desktop daemon was offline after host restart during final re-run, leaving `.local/infra.env` active without a PostgreSQL listener (causing 1/59 env-dependent worker test failure in `tests/lifecycle.test.ts` while Docker is stopped; 59/59 passed earlier with PostgreSQL up). Start Docker Desktop (`pnpm infra:up`) before formal live-API + PostgreSQL verification.
- **Infrastructure preserved:** Alpine PostgreSQL volume `engineering-intelligence_ei_postgres_alpine_data` and Trixie rollback volume `engineering-intelligence_ei_postgres_data` untouched.

[UI-001 implementation report](../reports/UI-001-implementation.md) · [UI-001 plan](../reports/UI-001-plan.md) · [Visual design proposal](../design/UI-001-DESIGN-PROPOSAL.md)
