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

## Planned data flows (Phase 04+)
Import validates source, authenticates with least privilege, fetches Git objects without executing project code, parses supported files, stores content-addressed chunks and revision mappings, builds indexes, then publishes ready revision. Poll refs with backoff; compare old/new SHA; update changed/deleted files, preserve history per policy, publish atomically. Chat authorizes sources before hybrid search; query planner uses keyword/vector/Git/graph tools as needed; cite immutable SHA/path/line or transcript time. Local model default; optional external provider only with informed authorization.

## Pending design decisions
Exact domain schema/API, supported language set, model benchmarks, Git auth for local installation, polling limits, deletion policy, graph edge confidence and desktop packaging. Resolve through ADRs and task plans, not implicit changes.
