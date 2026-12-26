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

| Command                                                                                          | Purpose                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                                                                                       | Start all three development processes. Ctrl+C stops the group.                                                                                                   |
| `pnpm dev:web`, `pnpm dev:api`, `pnpm dev:worker`                                                | Start one process. The web page is at http://127.0.0.1:3000/ and GET http://127.0.0.1:3001/health returns {"status":"ok"}. The worker prints a JSON ready event. |
| `pnpm build`                                                                                     | Build the frontend and compile both Node services.                                                                                                               |
| `pnpm start:web`, `pnpm start:api`, `pnpm start:worker`                                          | Start each production build in its own terminal.                                                                                                                 |
| `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm test:ui`, `pnpm test:e2e` | Check types, lint, formatting, Node/API tests, React UI component tests and Playwright browser/accessibility tests, respectively.                                |

The defaults work without an environment file. For overrides, copy .env.example to .env at the repository root and edit WEB_PORT or API_PORT. Use an unused port from 1 through 65535. Shell values take precedence. The worker has no listening port. The frontend launcher disables Next telemetry.

The API development command uses Node watch mode behind a minimal launcher. Invalid configuration and initial bind failures stop the complete development command nonzero. Successful startup retains hot reload. A direct or process-group SIGINT/SIGTERM terminates owned API processes. The worker follows a separate lifecycle contract: source and compiled worker processes handle signals and exit zero after cleanup; pnpm wrappers may reflect the intentional process-group signal as a signal status.

## One command

`pnpm dev:up` brings the whole local stack up; `pnpm dev:down` stops what it started. The separate `pnpm dev`, `dev:*`, `infra:*` and `db:*` commands are unchanged.

`pnpm dev:up` runs these steps in order and stops at the first failure:

1. Preflight: Node 24, installed dependencies, valid `API_PORT` / `WEB_PORT` (shell, then `.env`, then `.local/infra.env`).
2. If a previous `dev:up` is still fully running, it prints the URLs and exits. Stale entries are pruned and only the missing apps start.
3. Docker: if `docker info` fails, it opens Docker Desktop and waits up to 180 s.
4. Ollama (optional): if it is not reachable, it opens the Ollama app (default port 11434) or, for any other loopback port in `OLLAMA_BASE_URL`, starts `ollama serve` on that port. A failure, or a missing chat or embedding model, only prints a warning with an `ollama pull` hint. Models are never pulled automatically. A non-loopback `OLLAMA_BASE_URL` is refused.
5. PostgreSQL: `node scripts/infra.mjs up` unless this checkout's Compose project already has its container running (see _Compose project_ below). If `POSTGRES_PORT` is taken by something else, it stops with a message and touches nothing.
6. Database: `pnpm db:generate` when the Prisma client is missing, then `pnpm db:migrate:deploy` (skip with `--skip-migrate`). A failed migration stops before any app starts. It never runs `migrate reset` or `migrate dev`.
7. Worker, API and web start in their own process groups. It waits for the worker's `ready` event, the API's `/health` and `/ready`, and the web page. If `API_PORT` or `WEB_PORT` is already taken, it stops with a message naming the port. An app that crashes during startup under `node --watch` fails the run at once, with the log path.

On failure it stops, in reverse order, only what that run started, and leaves Docker Desktop and the Ollama app running.

| Option                                          | Effect                                                                                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev:up`                                   | Foreground. Output is prefixed `[api]`, `[worker]`, `[web]`. Ctrl+C stops it; a second Ctrl+C forces it.                                                                                               |
| `pnpm dev:up --detach`                          | Returns once everything is ready. Output goes only to the log files.                                                                                                                                   |
| `--skip-migrate`                                | Do not apply migrations.                                                                                                                                                                               |
| `--exit-on-crash`                               | Stop everything if one app exits. By default the others keep running.                                                                                                                                  |
| `pnpm dev:status`                               | State of Docker, Ollama, PostgreSQL and each app.                                                                                                                                                      |
| `pnpm dev:logs [api\|worker\|web\|ollama] [-f]` | Show (or follow) the logs.                                                                                                                                                                             |
| `pnpm dev:down`                                 | Stop the apps, `ollama serve` if `dev:up` started it, and PostgreSQL if `dev:up` started it.                                                                                                           |
| `pnpm dev:down --infra`                         | Also stop PostgreSQL when it was already running before `dev:up`.                                                                                                                                      |
| `--quit-ollama`, `--quit-docker`                | Also ask the Ollama app or Docker Desktop to quit, only if `dev:up` opened them. If the app declines (the Ollama app can refuse a scripted quit), it prints a warning; quit it from its menu bar icon. |

Logs are in `.local/dev/logs/` (owner-only, rotated at 10 MB). State is in `.local/dev/state.json`; it records the Compose project and the web and API ports, so `dev:status` and `dev:down` act on the session that is actually running, and a repeated `dev:up` reuses its ports.

### Compose project and second checkouts

Every `docker compose` call uses `-p <project>`. The project is `engineering-intelligence` unless `EI_COMPOSE_PROJECT` names another one matching `engineering-intelligence-<suffix>` (lowercase letters, digits, hyphens). When `.local/infra.env` is first generated it records `EI_COMPOSE_PROJECT=…`, and from then on that checkout always uses the recorded project: an `EI_COMPOSE_PROJECT` in the shell that contradicts it is refused.

A second checkout (for example a Git worktree) has no `.local/infra.env`. If the selected project already has containers, which belong to another checkout, `dev:up` and `infra:up` refuse to generate new credentials rather than attach to that database. Give the second checkout its own project and port:

```sh
EI_COMPOSE_PROJECT=engineering-intelligence-wt POSTGRES_PORT=55432 WEB_PORT=3210 API_PORT=3211 pnpm dev:up
```

Each project has its own container and volume. Removing a second checkout's test database is a manual step (`docker compose -p <project> --env-file .local/infra.env -f compose.yaml down -v`); the scripts never remove volumes.

Ctrl+C or closing the terminal (SIGHUP) stops a foreground session the same way. A second Ctrl+C forces it: the apps are killed, and PostgreSQL or `ollama serve` started by `dev:up` stay recorded, so `pnpm dev:down` stops them later. During startup, a second Ctrl+C also abandons a slow rollback the same way. `pnpm dev:down` on a foreground session asks it to stop and waits up to 150 s for its own cleanup; it never stops things alongside it.

If `dev:up` reports that another run holds the lock but none is running, the message names the lock file to remove.

`pnpm dev:down` does **not**: quit Docker Desktop or the Ollama app (unless asked), stop PostgreSQL that was already running, remove containers or volumes (`compose stop` only, never `down -v`), reset the database, or stop any process it did not start. Before signalling a recorded process it checks that the pid still belongs to the same program, so a reused pid is never signalled. It never stops anything by port or by name.

Platforms: macOS is the verified target. On Linux it starts Docker Desktop only through `systemctl --user start docker-desktop`; for Docker Engine it tells you to run `sudo systemctl start docker` and never calls sudo itself. On Windows it starts `Docker Desktop.exe` and stops apps with `taskkill /T`; this is best effort. With a non-default `DOCKER_HOST` or Docker context (OrbStack, Colima), start the engine yourself.

## Troubleshooting

- If `pnpm dev:api` exits nonzero, verify `API_PORT` is a decimal integer from 1 through 65535 and that the selected port is not owned by another process.
- If a development listener does not appear, inspect the startup JSON event and ensure no `.env` value conflicts with the shell environment.
- Browser favicon requests are served locally through the Next icon and `/favicon.ico` route; no external icon asset is required.
- The web UI queries `/api/system/status` over same-origin HTTP; that Next.js route validates `API_PORT` / optional `API_ORIGIN` strictly for loopback destinations before probing local Fastify `/health` and `/ready`.
- Core readiness requires PostgreSQL, pgvector, queue and storage only. A missing worker heartbeat shows "Core ready · Worker inactive"; offline Ollama shows "Core ready · AI offline". A status older than 60 s is shown as last-known until a refresh succeeds.

- Repository import (Repositories page) needs the worker running and a Git with the 2026-10-26 security fixes (2.56.1+, or 2.55.1/2.54.1/2.53.1/2.52.1/2.51.3/2.50.2). macOS's Apple Git 2.50.1 is refused and imports fail with "Git version not supported". Install a patched Git (for example `brew install git`) and set `GIT_BINARY` to its absolute path (such as `/opt/homebrew/bin/git`) in `.env`. Import limits and the optional `IMPORT_HTTPS_PROXY` are documented in `.env.example`. Imported repositories are stored as bare clones under `EI_DATA_DIR/repositories` with owner-only permissions; they include files that the file list marks as excluded.
- With another Git, the worker logs `git_unsupported` at the start, with the version it found (`found`) and the ones it accepts (`required`). Imports and code indexing fail until `GIT_BINARY` names a supported one and the worker is restarted.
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
- Published snapshots are read-only (directories `0500`, files `0400`), so a plain `rm -rf` of a data directory fails with "Permission denied". When you have decided to remove one by hand, restore write permission first: `chmod -R u+w <directory>`.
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

### Local access and private GitHub repositories (ING-002)

**Apply the migration.** Run `pnpm db:migrate:deploy` once. It applies `20261219120000_ing_002_private_github`.

**Unlock the app.**

- The API creates the access key `.local/secrets/access.key` on its first start with a database. Run `pnpm auth:key` to print it, then enter it on the `/unlock` page.
- The browser stays unlocked for up to 7 days, or 12 hours without use.
- The session has two parts: an HttpOnly cookie, and a value Revfolio's page keeps in this site's browser storage (`revfolio.sessionBinding`). Other programs on other local ports can receive the cookie, but not the stored value, so they cannot use your session. Clearing site data for Revfolio signs the browser out. Another local program can still sign you out by overwriting the cookie, but it cannot use your session. Stop the API whenever the web app is stopped: otherwise another program, possibly another account's, could take over the web port and run its own page at Revfolio's address. On a shared machine, prefer an uncommon `WEB_PORT`.
- **Re-authentication after upgrading.** The session format changed in the ING-002 review remediation (a cookie half and a browser-storage half). Sessions from earlier versions no longer match, so every browser goes to `/unlock` once and needs the access key again (`pnpm auth:key` prints it). Nothing else is lost: connections, tokens and repositories are unchanged.
- If your browser offers to save the access key or a GitHub token, choose **Never**. Revfolio marks these fields with hints that some third-party password managers honour, but browsers' built-in managers may ignore them and still offer to save, and a saved value would sit outside Revfolio's protection.
- **Settings → Session** signs this browser out, or every browser.
- Replacing the key file (stop the API, delete the file, start the API) ends every session.

**Key files.**

- Both keys are 64 hex characters in owner-only files (`0600`) inside an owner-only directory (`0700`).
- Symbolic links and other owners are refused.
- Set `EI_ACCESS_KEY_FILE` or `EI_CREDENTIAL_KEY_FILE` to move them. Relative paths resolve from the project folder.
- The credential key `.local/secrets/credentials.key` is created when you add the first connection.
- **Back it up separately from database backups.** Without it, saved tokens cannot be decrypted, and Revfolio never replaces it automatically while tokens exist. If it is lost, disconnect every connection and add them again.

**Recovering a damaged key file.** Revfolio refuses a key file that is empty, malformed, a symbolic link, owned by another user or readable by others, and never overwrites it. An empty or partial file can be left behind if the process stopped while creating it (review R-25). Settings shows `credential_unavailable`, or the unlock page `access_key_unavailable`.

1. Stop the API and the worker.
2. Check the file: `ls -l .local/secrets/`. A correct file is `-rw-------`, owned by you, 64 bytes.
3. **Access key (`access.key`):** delete it. The API creates a new one on its next start, and every browser unlocks again with the new key from `pnpm auth:key`.
4. **Credential key (`credentials.key`):**
   - If it is only too open (for example `-rw-r--r--`), restore owner-only permissions with `chmod 600 .local/secrets/credentials.key` and `chmod 700 .local/secrets`.
   - If you have a backup of the original, put it back with the permissions above.
   - Otherwise, the saved tokens cannot be decrypted. Delete the file, start the API, then in **Settings → GitHub connections** disconnect each connection and add its token again. Revfolio creates the new key when the first connection is added. Repositories keep their imported files and can be rebound.
5. Start the API and the worker.

**Add a connection.**

1. On GitHub, open **Settings → Developer settings → Personal access tokens → Fine-grained tokens** and create a token.
   - Choose the repositories it may read.
   - Grant **Contents: Read-only** and **Metadata: Read-only**.
   - Set an expiry.
   - Classic tokens are refused.
2. In Revfolio, open **Settings → GitHub connections → Add connection** and paste the token. Revfolio checks it with GitHub, encrypts it, and never shows it again. If GitHub does not report an expiry, you can enter the date yourself; Revfolio warns seven days before it.
3. On **Repositories**, choose **Private**, pick the connection, then paste a repository URL or use **Browse repositories** (up to 20 at once).

**Replace or remove a token.**

- **Replace token** needs a token for the same GitHub account, and works only while no import of its repositories is running.
- **Disconnect** deletes the encrypted token. Repositories keep their imported files and are shown as _Disconnected_ until you choose another connection that can read them.

**Revocation.** Revfolio does not revoke tokens on GitHub. After disconnecting, delete the token on GitHub under **Settings → Developer settings → Personal access tokens → Fine-grained tokens**, select the token, then **Delete**.

**Test mode.** `EI_TEST_MODE=1` and the `EI_TEST_*_ORIGIN` variables are for automated tests only. The API and worker honour it only when `NODE_ENV=test`, which only the test runners set; `pnpm dev`, `pnpm start:*` and the built entry points refuse to start while it is set (`startup_failed`, reason `test_mode_refused`). Remove it from `.env` if you see that message.

**Residual security limitations.** These are accepted for the single-owner local model (ADR 0007):

- **Same-user programs.** Programs running as your own OS user can read the key files and the database credentials. During a clone, they can also read the Git process's environment. Use full-disk encryption, and avoid running untrusted software under the same account.
- **Backups.** Database backups hold only ciphertext, which is safe only while `credentials.key` is stored apart from them.
- **Password managers.** Browsers' built-in managers may still offer to save the access key or a token; choose Never.
- **Cookie overwrite.** Another local program can overwrite the session cookie and sign you out. It cannot use your session.
- **Port takeover.** While the web app is stopped, another program can bind its port and run a page at Revfolio's address. Stop the API with the web app; on a shared machine, use an uncommon `WEB_PORT`.
- **Unlock limit.** The failed-attempt limit is per API process and resets on restart. It never blocks the correct key.
- **Token revocation.** Revfolio does not revoke tokens on GitHub. Revoke them yourself when you disconnect.

### ZIP archives and local folders (ING-003)

**Apply the migration** (after owner approval for the development database): `pnpm db:migrate:deploy` applies `20261220120000_ing_003_local_sources`. Restart the API and the worker afterwards. The worker creates `repositories/uploads/` in the verified storage directory.

**ZIP archives.**

- On **Repositories**, choose **ZIP**, then select a `.zip` file. Revfolio uploads it, checks it without extracting anything, and shows what will be imported and what will be excluded.
- Add exclusion patterns if needed, apply them (the preview is computed again), name the repository, and import.
- The snapshot has no Git history.
- To update the repository later, open it, choose **Re-import**, and upload the new archive.

**Uploaded archives are kept until their import finishes.** An archive is a full copy of your code, including any secrets in it. It is stored unencrypted with owner-only permissions in `<storage>/repositories/uploads/` until:

- its import finishes, fails or is cancelled;
- it is rejected;
- its repository is deleted, or the source is abandoned through the API (`DELETE /api/sources/:id`; the UI has no button for this yet); or
- it expires unused after 24 hours (`IMPORT_UPLOAD_TTL_MS`).

It is deleted as soon as one of these happens (an expired archive at the worker's next maintenance pass). Keep the storage folder on an encrypted disk, and leave `repositories/uploads/` out of backups.

An upload that stops sending for a minute, or takes longer than 30 minutes, is stopped and must be started again (`IMPORT_UPLOAD_IDLE_TIMEOUT_MS`, `IMPORT_UPLOAD_TOTAL_TIMEOUT_MS`). The web server reads the total as well, so restart both the API and the web app after changing it.

**Local folders (off by default).**

1. Add the folders Revfolio may read to `.env`, as absolute paths separated by `:`: `IMPORT_LOCAL_ROOTS=/Users/me/code:/Users/me/work`. Revfolio never reads outside them, never follows symbolic links, and never changes your files. Its own storage and `.local` folders are always refused, with everything inside them. A root that is `/`, or that is or contains a home directory, is ignored: list a folder such as `/Users/me/code`, not `/Users/me`. The worker logs ignored roots as `refused_roots`.
2. Restart the API and the worker. The worker log shows `local_sources` with whether local import is supported here, and whether Git-backed import passed its safety check.
3. On **Repositories**, choose **Local**, browse to a folder and choose **Preview folder**.
   - **Git-backed** imports the latest commit of a branch, with its real commit id. Uncommitted changes are not included.
   - **Files only** imports the folder as it is now, without history.
4. Git-backed import is offered only when the folder's `.git` is a plain directory with no links, alternates or command-running configuration (hooks, fsmonitor, filters, helpers), and only when the start-up safety check passed. Otherwise use Files only.
5. If files change while Revfolio reads them, the import retries automatically.

**Limits** (all optional, in `.env`):

| Variable                         | Default                | Meaning                                                |
| -------------------------------- | ---------------------- | ------------------------------------------------------ |
| `IMPORT_MAX_UPLOAD_BYTES`        | 1 GiB (at most 8 GiB)  | Largest archive accepted.                              |
| `IMPORT_MAX_EXPANDED_BYTES`      | 4 GiB (at most 32 GiB) | Largest total expanded size of an archive or folder.   |
| `IMPORT_MAX_STORAGE_BYTES`       | 50 GiB                 | Uploads plus stored snapshots.                         |
| `IMPORT_MAX_ARCHIVE_RATIO`       | 200                    | Largest compression ratio per entry (from 1 MiB).      |
| `IMPORT_UPLOAD_TTL_MS`           | 86400000               | How long an unused upload is kept.                     |
| `IMPORT_INSPECT_TIMEOUT_MS`      | 120000                 | Longest preview inspection.                            |
| `IMPORT_UPLOAD_IDLE_TIMEOUT_MS`  | 60000 (5 s to 10 min)  | An upload that sends nothing for this long is stopped. |
| `IMPORT_UPLOAD_TOTAL_TIMEOUT_MS` | 1800000 (1 min to 6 h) | Longest time one upload may take.                      |
| `IMPORT_LOCAL_ROOTS`             | empty (off)            | Folders Revfolio may read.                             |

The GitHub Actions workflow is stored as `.github/workflows/quality.yml.disabled`. After the owner verifies free runner eligibility and approves activation, rename it to `quality.yml`. Its push and pull request triggers then take effect on GitHub. Local quality commands use the same tools.

### Code index (IDX-001)

**Apply the migration** (after owner approval for the development database): `pnpm db:migrate:deploy` applies `20261224190000_idx_001_code_index`. Restart the API, the worker and the web app afterwards.

The worker then indexes every imported repository by itself, one at a time, and each new import after it is published. The repository page shows the progress. TypeScript, JavaScript, Python, Go and Java are analysed; other files are listed without symbols. Code is read as text and never run.

- **Index again** repeats the work for the current import. Files that have not changed are reused, and files the parser gave up on are tried again.
- A link to source lines belongs to one import. After a re-import it shows the earlier version for about 15 minutes, then says that it is no longer stored.
- The index is kept in PostgreSQL. Allow roughly as much space as the source code itself takes.

**Limits** (all optional, in `.env`):

| Variable                  | Default   | Meaning                                                                                       |
| ------------------------- | --------- | --------------------------------------------------------------------------------------------- |
| `INDEX_MAX_FILE_BYTES`    | 1 MiB     | Larger files get no symbols (at most 16 MiB).                                                 |
| `INDEX_PARSE_TIMEOUT_MS`  | 5000      | Time one file may take.                                                                       |
| `INDEX_MAX_PARSER_BYTES`  | 256 MiB   | Memory of the parser itself.                                                                  |
| `INDEX_MAX_PROCESS_BYTES` | 768 MiB   | The parser process is stopped above this (256 MiB more than the parser's own limit at least). |
| `INDEX_MAX_SYMBOLS`       | 1,000,000 | Symbols stored per import; further files get none.                                            |
| `INDEX_MAX_ATTEMPTS`      | 3         | Tries after an unexpected error.                                                              |
