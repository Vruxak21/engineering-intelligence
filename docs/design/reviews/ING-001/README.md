# ING-001 review screenshots

Captured on 18 December 2026 from the production build (`pnpm build`, `next start`), at 1440 × 900 unless the name says 375, with reduced motion. Light or dark follows the emulated system colour scheme.

**Real stack (01–11).** Browser → Next.js → built Fastify API → isolated PostgreSQL (its own compose project, removed afterwards) → pg-boss → built worker → patched Git → GitHub. The repository is the public `octocat/Hello-World`, imported for real. Screenshot 11 opens a random UUID.

**Synthetic API responses (12–16, marked `synthetic`).** The same pages and stack, but Playwright replaced the repository, imports and files API responses with fixtures. These show transient or rare states on demand:

- 12: an import in progress;
- 13: polling failing ("Live updates paused");
- 14: a failed re-import of a ready repository;
- 15 and 16: a file table with every exclusion reason, including a non-UTF-8 path and a submodule.

The rendering is the application's own; only the data is synthetic.

| File | State |
|---|---|
| 01-first-use-light | No projects yet |
| 02-create-project-dialog-light | Create project dialog |
| 03-import-url-error-light | Client-side URL validation error; empty project |
| 04-repositories-ready-light | Imported repository, Ready |
| 05-repositories-ready-dark | The same, dark |
| 06-repository-detail-light | Repository detail with snapshot and files |
| 07-repository-detail-dark | The same, dark |
| 08-delete-confirmation-light | Typed delete confirmation (incomplete name, button disabled) |
| 09-repositories-mobile-375 | Repositories, 375 px |
| 10-repository-detail-mobile-375 | Repository detail, 375 px |
| 11-repository-not-found-light | Unknown repository id |
| 12-import-in-progress-light-synthetic | Cloning at 42 %, cancel available |
| 13-live-updates-paused-light-synthetic | Polling error warning |
| 14-reimport-failed-light-synthetic | Failed re-import; previous snapshot still served |
| 15-file-exclusions-light-synthetic | All exclusion reasons |
| 16-file-exclusions-dark-synthetic | The same, dark |
