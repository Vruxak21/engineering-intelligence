# Current task — CI-001 hosted checks on GitHub Actions

**CI-001 hosted checks on GitHub Actions: complete and published (28 December 2026).**

- **Pull request:** [#17](https://github.com/Vruxak21/engineering-intelligence/pull/17), merge `dfb3fc3`. [Report](../docs/reports/CI-001-implementation.md), ADR 0011.
- **`main` is protected:** pull request, green `gate` and an up-to-date branch are required, without a bypass. A green `gate` replaces the manual final run and the fresh-clone check, except for the macOS checks in `GIT_WORKFLOW.md`.
- **Backlog:** CI1-V-01 (tests that depend on speed), CI1-V-02 (local PostgreSQL image rebuilt and verified; the application checks wait for the pending migration `20261227120000_idx_001_symbol_file_key`, which needs owner approval).
- **Next:** Phase 08 (RET-001) has not started and needs separate planning approval.

### Previous checkpoint (IDX-001 complete)

**IDX-001 (Phase 07) code parsing and snapshot indexing: complete and published (27 December 2026). Phase 07 is complete.**

| | |
|---|---|
| Pull request | [#15](https://github.com/Vruxak21/engineering-intelligence/pull/15), squash-merged |
| Implementation / merge | `b4dceb6` / `2a57f81` (trees identical) |
| Remediation report | [`IDX-001-remediation.md`](../docs/reports/IDX-001-remediation.md), part B: fixes and current acceptance matrix (B.5); part C: final review and results; part D: publication |
| Earlier | [`IDX-001-review.md`](../docs/reports/IDX-001-review.md), [`IDX-001-testing.md`](../docs/reports/IDX-001-testing.md), [`IDX-001-plan.md`](../docs/reports/IDX-001-plan.md), ADR 0010 |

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
| Report | [`ING-003-remediation.md`](../docs/reports/ING-003-remediation.md), sections 10 and 11 |

- **Verified on a fresh remote clone:** frozen install from an empty store, build, quality checks, unit 799, UI 102, formal 9, Playwright 21, integration harness 131/131.
- **Accepted limitations and open items:** [BACKLOG.md](./BACKLOG.md) (ING3-*). Linux is verified by unit suites only.
- **Owner actions:**
  - run `pnpm db:migrate:deploy` on the development database (it applies any outstanding ING-002 migration and the ING-003 one), then restart the API, worker and web app;
  - unlock once;
  - delete `~/.revfolio-live/token` and revoke the live-check token.
- **Next:** Phase 07 (IDX-001) needs separate planning approval. Do not start it.

### Previous checkpoint (ING-003 formal review)

**ING-003: formal code review complete (24 December 2026); NOT ready for publication.**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Review report | [ING-003-review.md](../docs/reports/ING-003-review.md) |

- **Blockers:** ZIP-1 (High), ZIP-2, LOC-1, API-1 and UI-1; also fix DB-1, ZIP-3 and LOC-3 in the same pass (section 7 of the report).
- **Next:** owner approval for remediation of the review findings, and owner decisions on the Medium findings and limitations.
- **Do not** commit, push, merge, apply the migration to the development database, or begin Phase 07.

### Previous checkpoint (ING-003 remediation)

**ING-003: testing findings remediated and retested (22 December 2026); awaiting formal code review approval.**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Remediation report | [ING-003-remediation.md](../docs/reports/ING-003-remediation.md) (changes in section 2, results in section 6, acceptance matrix in section 9) |

- **Status:** T3-01 to T3-14, the case-fold collisions, read-only snapshots and `mysql2` 3.25.0 are remediated, with regression tests. Every criterion that testing marked unmet now passes; the limitations are in the report's section 8.
- **Next:** owner approval for formal code review.
- **Do not** commit, push, merge, apply the migration to the development database, or begin Phase 07.

### Previous checkpoint (ING-003 formal testing)

**ING-003: formal testing complete (22 December 2026); not ready for review sign-off.**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Testing report | [ING-003-testing.md](../docs/reports/ING-003-testing.md) (acceptance matrix in section 2, findings in section 10, blockers in section 13) |

- **Unmet:** Z02, Z03, Z05, C02 (intermittent), C03, C05 and R01. One High finding (T3-01, orphaned upload archives) and four Medium findings (T3-02 to T3-05).
- **Next:** owner approval for formal code review; decisions or fixes for the findings.
- **Do not** commit, push, merge, apply the migration to the development database, or begin Phase 07.

### Previous checkpoint (ING-003 implementation)

**ING-003: implementation complete (21 December 2026); awaiting formal-testing approval.**

| | |
|---|---|
| Branch | `feat/ing-003-zip-local-import`, from `34b66c9` |
| Committed | Nothing |
| Plan | [ING-003-plan.md](../docs/reports/ING-003-plan.md), approved with Q1–Q15 and six security corrections (section 14) |
| Report | [ING-003-implementation.md](../docs/reports/ING-003-implementation.md) |
| Decision | [ADR 0009](../docs/decisions/0009-zip-and-local-import.md) |

- **Next:** owner approval for formal testing (integration on isolated databases, full unit, UI, Playwright, build, audit).
- **Do not** commit, push, merge, apply the migration to the development database, or begin Phase 07.
- **Owner actions (ING-002):** run `pnpm db:migrate:deploy`, unlock once, delete the live-check token file and revoke the token.

### Previous checkpoint (ING-003 plan)

**ING-003: research and plan complete (20 December 2026).** Approved on 21 December 2026 with owner decisions Q1–Q15.

### Previous checkpoint (DEV-001 complete)

**DEV-001 complete and published (20 December 2026).** PR [#11](https://github.com/Vruxak21/engineering-intelligence/pull/11), implementation `57cce9d16bdab452db91adef5077a937383ee84d`, merge `89e4fb081022b519c4bd988ffc26b087c10bd653` (tree identical). Separate from ING-002 and Phase 06. See [DEV-001-orchestrator.md](../docs/reports/DEV-001-orchestrator.md).

- **Owner actions (ING-002):** run `pnpm db:migrate:deploy`, unlock once, delete the live-check token file and revoke the token.
- **Next:** Phase 06 (ING-003) needs separate planning approval. Do not start it.

### Previous checkpoint (ING-002 complete)

**ING-002 complete and published (20 December 2026).** PR [#9](https://github.com/Vruxak21/engineering-intelligence/pull/9), merge `9a88ba3`. See [ING-002-remediation.md](../docs/reports/ING-002-remediation.md), section 9.

- **Owner actions:** run `pnpm db:migrate:deploy`, unlock once, delete the live-check token file and revoke the token.
- **Next:** Phase 06 (ING-003) needs separate planning approval. Do not start it.

### Previous checkpoint (ING-002 publication approved)

**ING-002: publication approved and final verification done (20 December 2026).**

- **Visuals:** approved by the owner. T2-07 and T2-08 are deferred (backlog).
- **Publication:** follow `docs/technical/GIT_WORKFLOW.md` (commit, PR, fresh remote clone, merge, completion records, sync `main`). The dev orchestrator stays on its own branch.
- **Next after publication:** Phase 06 needs separate approval. Do not start it.

### Previous checkpoint (ING-002 review remediation)


**ING-002: review findings R-01 to R-16 and R-21 remediated and verified; corrections reviewed (20 December 2026).**

- **Report:** [`ING-002-remediation.md`](../docs/reports/ING-002-remediation.md).
- **Upgrade note:** the session secret changed format (split session, R-01). Existing sessions must unlock again once.
- **Owner actions:**
  - approve publication, or ask for more changes;
  - delete the live-check token file and revoke the token.
- **Open:** T2-07 and T2-08, and the Info items in `tasks/BACKLOG.md`.
- **Next:** publication approval. Do not commit, push, merge or start Phase 06 (ING-003).

### Previous checkpoint (ING-002 formal review)

**ING-002: T2-05 and T2-06 remediated and verified; formal code review complete (20 December 2026).**

- **Review:** [`ING-002-review.md`](../docs/reports/ING-002-review.md). No Critical or High; 3 Medium (R-01 to R-03), 13 Low and 10 Info. Nothing fixed.
- **Testing:** [`ING-002-testing.md`](../docs/reports/ING-002-testing.md), section 14. T2-07 and T2-08 are new open test-stability findings.
- **Owner actions:**
  - decide which review findings, and whether T2-07 and T2-08, to remediate;
  - delete the live-check token file and revoke the token.
- **Next:** remediation or publication approval. Do not commit, push, merge or start Phase 06 (ING-003).

### Previous checkpoint (ING-002 live check)

**ING-002: remediation of T2-01 to T2-04 complete and verified (20 December 2026).**

- **Live check (P20):** passed, 4/4, on 20 December 2026 ([testing report, section 9.1](../docs/reports/ING-002-testing.md#91-result-owner-run-20-december-2026)).
- **Owner actions:**
  - delete the token file and revoke the live-check token;
  - decide on T2-05 and T2-06.
- **Next:** formal code review approval. Do not commit, push, merge or start Phase 06 (ING-003).

[Testing report](../docs/reports/ING-002-testing.md)

### Previous checkpoint (ING-002 formal testing)

**ING-002 — private GitHub repository import: formal testing complete (20 December 2026).**

- **Status:** all approved test areas pass on isolated infrastructure. No production code changed in testing. No Critical, High or Medium findings; four Low findings, T2-01 to T2-04.
- **Owner actions:**
  - run the live GitHub check ([testing report, section 9](../docs/reports/ING-002-testing.md#9-owner-operated-live-github-verification-p20-q7));
  - decide on T2-01 to T2-04.
- **Next:** formal code review approval. Do not commit, push, merge or start Phase 06 (ING-003).

[Testing report](../docs/reports/ING-002-testing.md)

### Previous checkpoint (ING-002 implemented)

**ING-002 — private GitHub repository import: implementation complete (19 December 2026).**

- **Branch and approvals:** branch `feat/ing-002-private-github-import`, from `ef8237401b8b41cbdac42d5cfd9d2df5e32548e7`, uncommitted. The plan was approved with Q1–Q13, and local access (access-key file plus sessions, covering the whole app except status) had its own focused approval.
- **Checks run:** typecheck, lint and format pass; unit and UI tests pass. Integration, Playwright and the owner's live GitHub check (Q7) have not been run yet.
- **Next:** formal testing approval. Do not commit, push, merge or start Phase 06 (ING-003).
- **Owner setup after approval:** run `pnpm db:migrate:deploy` (migration `20261219120000_ing_002_private_github`), restart the API (it creates `.local/secrets/access.key` if it is missing), then run `pnpm auth:key` and unlock at `/unlock`.

[Plan](../docs/reports/ING-002-plan.md) · [Implementation](../docs/reports/ING-002-implementation.md) · [ADR 0007](../docs/decisions/0007-private-github-access.md)

### Previous checkpoint (ING-002 planning)

ING-002 plan written on 19 December 2026 and approved the same day.

### Previous checkpoint (Phase 04 complete)


`ING-001` is complete and published on `main` (implementation `d3e002aa026b2eb50d3af0415235c5ba01e1a0be`, PR [#6](https://github.com/Vruxak21/engineering-intelligence/pull/6), squash merge `2c8cb45d208fcaecdbef3b15bf767a2c29cdac08`, 19 December 2026). Phase 04 is complete.

Next: Phase 05 is **not started** and needs separate planning approval (see the [backlog](./BACKLOG.md)).

Owner setup actions for the existing development environment (not performed by the agent; development data untouched):

- Apply the three ING-001 migrations: `pnpm db:migrate:deploy`.
- Rewrite the repository storage ownership marker as version 2 (`SETUP.md`, Repository storage ownership). Until then the worker reports `marker_outdated` (or `storage_not_empty`) and imports and cleanup stay disabled.
- Set `GIT_BINARY` to a Git release with the required security fixes (for example Homebrew `/opt/homebrew/bin/git`), as described in `SETUP.md`.

Carry-forward notes:

- Deferred ING-001 review items (ING-R-*) are in the backlog.
- Prisma stays pinned to trusted 7.9.1 with exact overrides `mysql2` 3.24.4 and `deepmerge-ts` 8.0.2; do not run `prisma studio`.
- `pnpm test:integration` needs `pnpm build` first and Docker running.

[ING-001 remediation and publication record](../docs/reports/ING-001-remediation.md) · [Backlog](./BACKLOG.md) · [Completed ledger](./COMPLETED.md)
