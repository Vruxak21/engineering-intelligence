# Architecture
Agreed direction: TypeScript-first modular monolith, independent worker processes, optional Python transcription worker. Next.js web → Fastify API → domain modules → PostgreSQL/pgvector and pg-boss jobs → isolated Git/index/AI workers. Native Ollama on macOS, local filesystem volumes. No mandatory external cloud. Team mode requires authenticated network deployment and explicit authorization; local default binds loopback. Plain pnpm workspace (`apps/*`, `packages/*`).

## Current implemented boundaries (BOOT-001 / INFRA-001)
- Applications: `apps/web` (Next.js landing foundation), `apps/api` (Fastify liveness `GET /health` and bounded `GET /ready` probe orchestration), and `apps/worker` (pg-boss `infra.smoke` consumer and PostgreSQL heartbeat/stale-cleanup loop).
- Shared infrastructure packages: `packages/config` (Zod env/port/URL validation), `packages/database` (`pg.Pool`, Prisma 7 `@prisma/adapter-pg`, `pgvector` smoke, heartbeat lease queries), `packages/queue` (`pg-boss` `infra.smoke` queue and readiness checker), `packages/storage` (contained local filesystem storage with `O_NOFOLLOW` and `0700` owned temporary directories), and `packages/ollama` (loopback-only optional adapter).
- Persistence: PostgreSQL 17.12 / pgvector 1.0.0 in Docker Compose (`compose.yaml`) with separated `ei_init`, `ei_migrate` (`app`/`infra` owner), `ei_app` (DML only), and `ei_queue` (`pgboss` owner) roles.
- Shared infrastructure packages do not import UI or deployment-specific adapters. Domain modules (`apps/mcp`, ingestion, parsing, retrieval, auth) remain deferred to later phases.

## Planned data flows (Phase 03+)
Import validates source, authenticates with least privilege, fetches Git objects without executing project code, parses supported files, stores content-addressed chunks and revision mappings, builds indexes, then publishes ready revision. Poll refs with backoff; compare old/new SHA; update changed/deleted files, preserve history per policy, publish atomically. Chat authorizes sources before hybrid search; query planner uses keyword/vector/Git/graph tools as needed; cite immutable SHA/path/line or transcript time. Local model default; optional external provider only with informed authorization.

## Pending design decisions
Exact domain schema/API, supported language set, model benchmarks, Git auth for local installation, polling limits, deletion policy, graph edge confidence and desktop packaging. Resolve through ADRs and task plans, not implicit changes.
