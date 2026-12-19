# Current task — none active (Phase 04 complete)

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
