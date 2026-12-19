# Current task — ING-001 (Phase 04, review remediation complete; awaiting publication approval)

**ING-001 — public GitHub repository import: review remediation complete and verified (18 December 2026).** Branch `feat/ing-001-public-repo-import`, uncommitted.

Next, after owner approval:

- Publication at the approved checkpoint under `docs/technical/GIT_WORKFLOW.md`. Do not begin Phase 05 before that.
- Owner: rewrite the storage ownership marker of the existing development data directory as version 2 (`SETUP.md`, Repository storage ownership).
- Deferred Info items are in the backlog (ING-R-*).

[Remediation report](../docs/reports/ING-001-remediation.md) · [Review](../docs/reports/ING-001-review.md) · [Testing report](../docs/reports/ING-001-testing.md)

### Previous checkpoint (formal code review)

Formal code review complete: 0 Critical, 0 High, 8 Medium, 13 Low. All approved findings were remediated (see above).

### Previous checkpoint (remediation)

Remediation of T-01 and F-01 to F-04 complete; all verification complete after the Docker restart.

### Previous checkpoint (formal testing)

Formal testing complete; T-01 (High) and F-01 to F-04 were open. All were resolved in remediation.

### Previous checkpoint (implementation)

Implementation complete in the working tree; formal testing approved and run (see above).

### Previous checkpoint (planning)

Plan written and approved with owner decisions Q1–Q8 ([plan](../docs/reports/ING-001-plan.md)).

### Previous checkpoint

`UI-001` is complete and published on `main` (implementation `a2d319edb131e75269505663370a376f071502a5`, PR [#4](https://github.com/Vruxak21/engineering-intelligence/pull/4), squash merge `f291e6dfedc34e0cd947eebf80f75015b25ee47c`, 18 December 2026). Phase 03 is complete.

Next at the time: Phase 04 (`ING-001`), pending planning approval.

Carry-forward notes from UI-001:

- Prisma is pinned to trusted 7.9.1 with exact overrides `mysql2` 3.24.4 and `deepmerge-ts` 8.0.2; return to aligned upstream versions when a trusted Prisma 7 (or the adopted next major) CLI is published. Do not run `prisma studio` until then.
- Manual assistive-technology testing (VoiceOver, NVDA, JAWS, forced colours, touch) is an owner-accepted limitation, not a pass.
- `pnpm test:integration` needs `pnpm build` first.

[UI-001 final verification](../docs/reports/UI-001-final-verification.md) · [Backlog](./BACKLOG.md) · [Completed ledger](./COMPLETED.md)
