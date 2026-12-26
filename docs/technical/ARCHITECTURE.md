# Architecture
Agreed direction: TypeScript-first modular monolith, independent worker processes, optional Python transcription worker. Next.js web → Fastify API → domain modules → PostgreSQL/pgvector and pg-boss jobs → isolated Git/index/AI workers. Native Ollama on macOS, local filesystem volumes. No mandatory external cloud. Team mode requires authenticated network deployment and explicit authorization; local default binds loopback. Plain pnpm workspace (`apps/*`, `packages/*`).

## Current implemented boundaries (BOOT-001 / INFRA-001 / UI-001)
- Applications: `apps/web` (Revfolio Next.js App Router workspace shell, semantic OKLCH design system, `/`, `/status`, `/settings` pages, and server-only same-origin `GET /api/system/status` adapter querying fixed loopback API `/health` and `/ready`), `apps/api` (Fastify liveness `GET /health` and bounded `GET /ready` probe orchestration), and `apps/worker` (pg-boss `infra.smoke` consumer and PostgreSQL heartbeat/stale-cleanup loop).
- Shared infrastructure packages: `packages/config` (Zod env/port/URL validation), `packages/database` (`pg.Pool`, Prisma 7 `@prisma/adapter-pg`, `pgvector` smoke, heartbeat lease queries), `packages/queue` (`pg-boss` `infra.smoke` queue and readiness checker), `packages/storage` (contained local filesystem storage with `O_NOFOLLOW` and `0700` owned temporary directories), and `packages/ollama` (loopback-only optional adapter).
- Persistence: PostgreSQL 17.12 / pgvector 1.0.0 in Docker Compose (`compose.yaml`) with separated `ei_init`, `ei_migrate` (`app`/`infra` owner), `ei_app` (DML only), and `ei_queue` (`pgboss` owner) roles.
- Web status model (UI-001 Phase 03.6): the server-only adapter normalizes Fastify `/health` and `/ready` into one snapshot. `readiness` is non-null only when HTTP status, aggregate and required checks agree; required = database, pgvector, queue, storage; worker and local AI are optional and never gate core readiness. Every consumer (header, Overview, diagnostics, settings) renders through one `buildStatusView` presentation model. Snapshots expire after a 60 s lease (5 s future-skew tolerance) and are then shown as last-known.
- Shared infrastructure packages do not import UI or deployment-specific adapters. Domain modules (`apps/mcp`, parsing, retrieval, auth) remain deferred to later phases.

## Repository import (ING-001, under review)

See [ADR 0006](../decisions/0006-repository-import.md).

**Request path:** browser → same-origin Next.js route handlers under `/api/{projects,repositories,imports}`. These handlers apply the request guard in `apps/web/lib/backend-proxy.ts` and forward to the loopback Fastify routes in `apps/api/src/repository-routes.ts`, which sit behind the global request-security hook in `apps/api/src/request-security.ts`.

**Data:**

- The repository store `packages/database/src/repositories.ts` (raw SQL over a dedicated `pg` pool) holds the `app` schema tables: `projects`, `repositories`, `repository_imports`, `repository_snapshots`, `snapshot_files` and `snapshot_leases`.
- The API inserts the repository and its import in one transaction. It then sends a `repository.import` pg-boss job (`packages/queue/src/repository-jobs.ts`). If sending fails, the import stays queued and the worker's maintenance pass re-sends it.

**Worker** (`apps/worker/src/repository-worker.ts`):

- Runs `runRepositoryImport` from the `packages/ingestion` package:
  1. claim (compare-and-set);
  2. resolve the default branch with `ls-remote`, plus optional REST metadata;
  3. bare depth-1 clone into `repositories/tmp`, then tighten permissions;
  4. `ls-tree` and classification, with a content sniff through `cat-file --batch`;
  5. stage the snapshot and its file rows, rename the clone into `repositories/<storage_id>/<snapshot_id>.git`, and publish in one transaction.
- Also runs repository deletion (`repository.delete`) and a 60 s maintenance pass that handles reconciliation, re-sending, clean-up of its own temporary and staging directories, and pruning. Directories the database does not reference are reported, never deleted.

**Web:**

- `/repositories` offers project selection and creation, the import form, and the list with progress.
- `/repositories/[id]` shows metadata, progress with cancel, re-import, import history, the paginated file table, and deletion with typed confirmation.

## Private repositories and local access (ING-002)

See [ADR 0007](../decisions/0007-private-github-access.md).

**Access:**

- `apps/api/src/local-auth.ts` registers a fail-closed `onRequest` session check, plus the session routes, backed by `packages/database/src/local-sessions.ts`.
- Sessions have two halves (review R-01). `apps/web/lib/backend-proxy.ts` forwards the `revfolio_session` cookie half(s) as `x-revfolio-session` together with the binding half the page sends as `x-revfolio-binding`, and forwards no session without both.
- `apps/web/lib/session-proxy.ts` sets and clears the HttpOnly cookie and hands the binding half to the page; `apps/web/lib/repository-client.ts` keeps it in `localStorage` and sends it on every API call. `/unlock` collects the access key.

**Credentials:**

- `packages/storage/src/secret-file.ts` loads the owner-only key files.
- `packages/ingestion/src/credentials.ts` holds token format checks, AES-256-GCM and the Git Basic header.
- `packages/ingestion/src/credential-vault.ts` decrypts against `packages/database/src/github-connections.ts`.
- `packages/ingestion/src/github-api.ts` is the bounded REST client (user, repository list with `Link` paging, repository access).
- `apps/api/src/github-routes.ts` exposes connections, discovery, batch import and rebinding.

**Imports:**

- `claimImport` returns the repository's access mode.
- For `connection` repositories, `runRepositoryImport` resolves the credential through the worker's vault before `ls-remote`, then passes it to `ls-remote`, metadata and `clone`.
- A rejected token marks the connection invalid.

**Web:**

- Settings has GitHub connections and Session cards.
- `/repositories` has a Public/Private source switch, a connection picker, URL import, and a discovery dialog with batch selection.
- Repository pages show Private and Disconnected badges and a rebind panel.

## ZIP archives and local folders (ING-003)

See [ADR 0009](../decisions/0009-zip-and-local-import.md). Repositories now have a `provider`: `github`, `archive` or `local`.

**Sources and previews:**

- An *import source* (`app.import_sources`, `packages/database/src/import-sources.ts`) is an uploaded archive or a selected folder awaiting import. It moves through `receiving → received → inspecting → ready | rejected → consumed | expired`.
- `apps/api/src/source-routes.ts` streams uploads to `<storage>/repositories/uploads/<id>.zip`, creates local sources, and serves previews. `apps/web/lib/upload-proxy.ts` streams the upload body from Next.js through `upload-transport.ts` (`node:http` with `Expect: 100-continue`, so early refusals arrive intact); every other route uses the JSON proxy. `upload-deadline.ts` sets one deadline across API, proxy, Next.js server and browser; `instrumentation.ts` applies it to the Next.js server.
- The worker's `source.inspect` queue (`packages/ingestion/src/source-inspection.ts`) reads names and sizes only and stores a bounded preview with its digest. Archives are released (`releaseSourceArchives`) right after an import ends, an inspection rejects, or a repository is deleted; the API deletes an abandoned archive itself. Maintenance repeats the release, sweeps orphaned upload files, expires unused uploads, and backfills `stored_bytes`.
- Upload bodies are read by `apps/api/src/upload-receiver.ts` (flow control, idle and total timeouts, answer-then-drain refusals); `apps/api/src/gc.ts` provides the young-generation collection that bounds chunk garbage. `apps/api/src/credential-guard.ts` searches only parsed request data, never an upload's request stream.

**Reading:**

- `archive-reader.ts`: `yauzl` plus a strict validation layer (ambiguity, header consistency, overlap, ratio, limits, CRC).
- `local-source.ts`: root confinement and a no-follow walk (descriptor-relative on Linux, `O_NOFOLLOW_ANY` plus identity checks on macOS), with read-time re-verification.
- `local-git.ts`: `.git` inspection and the start-up isolation probe. `git.ts` gains `cloneLocalBare` (`file://`, `--no-local`) and the object-store writers.
- `exclusion-patterns.ts`: add-only patterns with a bounded matcher. `discovery.ts` classifies source entries.

**Imports (`import-job.ts`):**

- One job, three acquire steps: `acquireGitHub` (ING-001/002), `acquireLocalGit` (Git-backed local folders: a real commit) and `acquireSource` (archives and files-only folders). Discovery and publication are shared.
- Source-only content goes through `source-import.ts` → `object-store.ts`: included blobs via `git fast-import`, trees verified with `git mktree`, and `refs/revfolio/snapshot` pointing at the root tree. Snapshots have `history = 'none'` and no commit.
- Publication records `stored_bytes` and `preview_changed`, and seals the snapshot read-only (directories `0500`, files `0400`); `packages/storage` restores write permission only to delete a tree.
- Storage quota: one usage definition and one advisory lock (`packages/database/src/import-sources.ts`) shared by upload completion and snapshot publication; the job caps clone and read sizes at the quota left.
- Worker shutdown hands interrupted imports over with a fresh job before the queue closes (`stopWorkers`, then `close`).

**Web:**

- `/repositories` has a four-way source switch: Public, Private, ZIP and Local (`components/repositories/source-import.tsx`). The ZIP and Local panels show the preview, a pattern editor that forces a new preview, a branch picker and the history mode.
- Repository pages show source badges ("Source snapshot · no Git history"). They hide GitHub links for other providers, edit patterns for the next import, and re-import an archive from a new upload.

## Code index (IDX-001)

See [ADR 0010](../decisions/0010-code-index.md).

**Flow:** publishing a snapshot queues a row in `app.snapshot_indexes` → the worker's `snapshot.index` job claims it, takes a snapshot lease, and links files whose content is already known → the rest is streamed from the Git object store to the parser process → results are stored in batches → one transaction makes the index visible.

- `packages/indexing`:
  - `parser-supervisor.ts` starts, limits and kills the parser process (`parser-process.ts`), and `result-check.ts` checks its answers;
  - `languages/*.ts` hold the rules per language, `walk.ts` the single pass over a tree;
  - `chunks.ts` splits files, by structure or by lines; `file-index.ts` builds what is stored;
  - `index-job.ts` runs one index.
- `packages/database/src/code-index.ts`: claims, batches, publication, clean-up, search and file lookups.
- `apps/api/src/index-routes.ts` serves status, symbols and outlines. `source-reader.ts` reads lines of a blob through the Git runner, under a lease.
- `apps/web/components/repositories/`: `index-status.tsx`, `symbol-browser.tsx`, `file-view.tsx`. `lib/source-text.ts` makes hidden characters visible and builds links that contain the snapshot id.

## Planned data flows (Phase 04+)
Import validates source, authenticates with least privilege, fetches Git objects without executing project code, parses supported files, stores content-addressed chunks and revision mappings, builds indexes, then publishes ready revision. Poll refs with backoff; compare old/new SHA; update changed/deleted files, preserve history per policy, publish atomically. Chat authorizes sources before hybrid search; query planner uses keyword/vector/Git/graph tools as needed; cite immutable SHA/path/line or transcript time. Local model default; optional external provider only with informed authorization.

## Pending design decisions
Exact domain schema/API, supported language set, model benchmarks, Git auth for local installation, polling limits, deletion policy, graph edge confidence and desktop packaging. Resolve through ADRs and task plans, not implicit changes.
