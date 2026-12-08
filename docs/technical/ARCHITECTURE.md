# Architecture
Agreed direction: TypeScript-first modular monolith, independent worker processes, optional Python transcription worker. Next.js web → Fastify API → domain modules → PostgreSQL/pgvector and pg-boss jobs → isolated Git/index/AI workers. Native Ollama on macOS, local filesystem volumes. No mandatory external cloud. Team mode requires authenticated network deployment and explicit authorization; local default binds loopback. Prefer pnpm workspace; Turborepo only if beneficial.

## Boundaries
apps/web, apps/api, apps/worker, apps/mcp, optional apps/transcription-worker; shared packages for database, auth, git, ingestion, parsing, retrieval, providers and domain logic. Do not create empty packages just to match a diagram. Shared domain logic must not import UI or deployment-specific adapters.

## Data flows
Import validates source, authenticates with least privilege, fetches Git objects without executing project code, parses supported files, stores content-addressed chunks and revision mappings, builds indexes, then publishes ready revision. Poll refs with backoff; compare old/new SHA; update changed/deleted files, preserve history per policy, publish atomically. Chat authorizes sources before hybrid search; query planner uses keyword/vector/Git/graph tools as needed; cite immutable SHA/path/line or transcript time. Local model default; optional external provider only with informed authorization.

## Pending design decisions
Exact schema/API, supported language set, model benchmarks, Git auth for local installation, polling limits, storage paths, deletion policy, graph edge confidence and desktop packaging. Resolve through ADRs and task plans, not implicit changes.
