# Editor and AI setup

1. Extract this archive into a new project directory (or inspect and merge into an existing one without overwriting files).
2. Open that folder as the workspace in VS Code. Install GitHub Copilot and/or official Codex extension; sign in using existing account access. Use local workspace sessions, not cloud agents, for local hardware testing.
3. Run `git init` only if not already a repository. Run `python3 scripts/check_setup.py` and inspect `git status --short`.
4. Review AGENTS.md, PRD, architecture, memory and ADRs. Confirm assistant discovery of AGENTS.md and skills in a fresh session. In VS Code use Chat: Open Customizations; in Codex inspect available skills. If discovery differs, explicitly reference skill file. Do not duplicate skills blindly.
5. Keep terminal approval prompts enabled; disable blanket auto-approval. Use restricted/workspace-only permissions where offered. No MCP servers required for initial setup. Do not share private imported code with external coding providers without authorization.
6. Follow the stage approvals in AGENTS.md when changing the project.

Optional after reviewing: commit the setup files yourself. Never commit secrets or user-imported data. The approved working product identity in the UI is **Revfolio** ("Understand the code. Discover the why."); finalize a compatible license before public release.

## Run the local workspace

From the repository root, select the Node version in `.node-version` for this shell (with fnm, `fnm use`). Verify `node --version` returns v24.24.0 and `pnpm --version` returns 12.26.0. Use `pnpm install --frozen-lockfile` after checkout. Internet access is needed to populate an empty dependency store.

| Command                                                         | Purpose                                                                                                                                                          |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                                      | Start all three development processes. Ctrl+C stops the group.                                                                                                   |
| `pnpm dev:web`, `pnpm dev:api`, `pnpm dev:worker`               | Start one process. The web page is at http://127.0.0.1:3000/ and GET http://127.0.0.1:3001/health returns {"status":"ok"}. The worker prints a JSON ready event. |
| `pnpm build`                                                    | Build the frontend and compile both Node services.                                                                                                               |
| `pnpm start:web`, `pnpm start:api`, `pnpm start:worker`         | Start each production build in its own terminal.                                                                                                                 |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:ui`, `pnpm test:e2e` | Check types, lint, formatting, Node/API tests, React UI component tests and Playwright browser/accessibility tests, respectively. |

The defaults work without an environment file. For overrides, copy .env.example to .env at the repository root and edit WEB_PORT or API_PORT. Use an unused port from 1 through 65535. Shell values take precedence. The worker has no listening port. The frontend launcher disables Next telemetry.

The API development command uses Node watch mode behind a minimal launcher. Invalid configuration and initial bind failures stop the complete development command nonzero. Successful startup retains hot reload. A direct or process-group SIGINT/SIGTERM terminates owned API processes. The worker follows a separate lifecycle contract: source and compiled worker processes handle signals and exit zero after cleanup; pnpm wrappers may reflect the intentional process-group signal as a signal status.

## Troubleshooting

- If `pnpm dev:api` exits nonzero, verify `API_PORT` is a decimal integer from 1 through 65535 and that the selected port is not owned by another process.
- If a development listener does not appear, inspect the startup JSON event and ensure no `.env` value conflicts with the shell environment.
- Browser favicon requests are served locally through the Next icon and `/favicon.ico` route; no external icon asset is required.
- The web UI queries `/api/system/status` over same-origin HTTP; that Next.js route validates `API_PORT` / optional `API_ORIGIN` strictly for loopback destinations before probing local Fastify `/health` and `/ready`.
- Core readiness requires PostgreSQL, pgvector, queue and storage only. A missing worker heartbeat shows "Core ready · Worker inactive"; offline Ollama shows "Core ready · AI offline". A status older than 60 s is shown as last-known until a refresh succeeds.

- Repository import (Repositories page) needs the worker running and a Git with the 2026-10-26 security fixes (2.56.1+, or 2.55.1/2.54.1/2.53.1/2.52.1/2.51.3/2.50.2). macOS's Apple Git 2.50.1 is refused and imports fail with "Git version not supported". Install a patched Git (for example `brew install git`) and set `GIT_BINARY` to its absolute path (such as `/opt/homebrew/bin/git`) in `.env`. Import limits and the optional `IMPORT_HTTPS_PROXY` are documented in `.env.example`. Imported repositories are stored as bare clones under `EI_DATA_DIR/repositories` with owner-only permissions; they include files that the file list marks as excluded.
- After pulling ING-001, apply its three new migrations with `pnpm db:migrate:deploy`, then rewrite the storage ownership marker (below).

- Hosted CI is intentionally inactive; run root quality commands locally until activation is approved.

## Infrastructure setup

Docker Desktop or another Docker Engine must be running. `pnpm infra:up` builds/starts the project-owned Alpine PostgreSQL 17.12 / pgvector 1.0.0 container defined in `compose.yaml` and `infrastructure/postgres/Dockerfile` using the `ei_postgres_alpine_data` volume and generates `.local/infra.env` with 0600 permissions. It preserves the named volume on `pnpm infra:down`. Never mount a legacy Debian Trixie `ei_postgres_data` volume directly into Alpine; back up first with `pnpm infra:backup`, initialize `ei_postgres_alpine_data`, and restore via filtered `pg_restore` + `pnpm db:migrate:deploy` while keeping `ei_postgres_data` intact for rollback.

```sh
pnpm infra:up
pnpm db:generate
pnpm db:migrate:deploy
pnpm infra:smoke
pnpm build              # integration starts the compiled worker
pnpm test:integration
pnpm infra:down
```

The development database is published only on `127.0.0.1:<POSTGRES_PORT>`. Application, migration and queue roles use separate credentials. The worker and API require `DATABASE_URL`, `MIGRATION_DATABASE_URL` and `QUEUE_DATABASE_URL` for infrastructure readiness.

Create a backup with `pnpm infra:backup`. Restore a custom dump only into the isolated restore-test database:

```sh
pnpm infra:restore:test .local/backups/<backup-name>.dump
```

Never restore into the development database with the restore-test command. The test database is created and removed by the command.

### Repository storage ownership

Imported clones live under `EI_DATA_DIR/repositories`. That directory is bound to one database by the marker `repositories/.ownership.json` (version 2). The marker holds three values, and all three must match:

- the `app.installation` id, created by migration `20261218130000_ing_001_storage_ownership`;
- the database's OID, which differs for a copy made with `CREATE DATABASE … TEMPLATE` or a restore into a new database;
- the PostgreSQL cluster's system identifier, which differs for a restore into another cluster.

- The worker claims the directory automatically only when it holds nothing but `git-home` and an empty `tmp`. It never claims a directory that already holds repository data.
- If the marker is missing on non-empty storage, belongs to another database, or cannot be read, the worker logs `storage_ownership` with `state: "unverified"` and a reason, and runs no destructive storage step. Imports fail with `storage_unverified`, deletions wait and retry, and maintenance removes nothing on disk.
- A version 1 marker (written before the review remediation) reports the reason `marker_outdated`. It is never upgraded automatically; rewrite it with the procedure below.
- Maintenance never deletes a directory that this database does not reference: unknown storage, unknown snapshots, or temporary clones of unknown imports. It counts them as `unreferenced` in its `maintenance` log line. Inspect them yourself; remove one only if you know no other database uses it.
- To fix an `unverified` state, first decide whether this data directory really belongs to this database. Pointing a new or restored database at an old data directory (or the reverse) is the case the marker exists to stop.
  - If the directory is not this database's, point `EI_DATA_DIR` at the right directory, or at a new empty one.
  - If it is (for example, after restoring the same database), stop the worker. Connect as the application role (`DATABASE_URL`) and run:

    ```sql
    SELECT json_build_object(
      'version', 2,
      'installationId', i.id,
      'databaseOid', d.oid::text,
      'clusterId', (SELECT system_identifier::text FROM pg_control_system())
    )
    FROM app.installation i
    JOIN pg_database d ON d.datname = current_database();
    ```

    Write the single JSON value it returns to `repositories/.ownership.json` with `0600` permissions. Then start the worker and check that it logs `storage_ownership` with `verified`.

The GitHub Actions workflow is stored as `.github/workflows/quality.yml.disabled`. After the owner verifies free runner eligibility and approves activation, rename it to `quality.yml`. Its push and pull request triggers then take effect on GitHub. Local quality commands use the same tools.
