# INFRA-001 implementation plan

Task / stage / date / baseline:
- Task: INFRA-001 - Local infrastructure and database foundation
- Stage: Research and implementation planning
- Date: 8 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`
- Status: Implementation complete; formal testing approval pending

## 1. Executive summary

INFRA-001 should add a local PostgreSQL foundation, pgvector, Prisma, pg-boss, local storage, optional Ollama connectivity and evidence-based readiness. It should not add users, workspaces, repositories, indexing, embeddings, chat, MCP or other product-domain behavior.

Recommended implementation:
- PostgreSQL 17 and pgvector run in Docker Compose on ARM64 and Linux-compatible images.
- Existing Next.js, Fastify API and worker remain native Node processes.
- Ollama remains native on macOS and is optional to application readiness.
- Prisma uses the ESM client, Prisma 7 configuration and the PostgreSQL driver adapter.
- pg-boss runs in PostgreSQL and is integrated into the existing worker.
- Filesystem storage is provider-neutral and application-owned.
- Docker Compose integration tests use isolated test-owned databases and volumes.

Implementation is not authorized by this plan.

## 2. BOOT-001 completion verification

Verified against `main` and origin:
- Implementation commit `7e107426471f8cc396aea1fa35d72d9add64f7cc` is in local and remote history.
- Merge commit `775ae3230426d738e6b66dc004121fd77fad0047` is in history.
- PR #1 is merged.
- Local and remote `main` are aligned at `006db321401b8fdf5b8bd422824a16471dd8a351`.
- Working tree was clean before branch creation.
- BOOT-001 final acceptance evidence: 22 PASS, 0 FAIL, 0 BLOCKED, 1 NOT RUN.
- Fresh remote-clone verification passed after publication.
- Hosted CI remains intentionally inactive.

## 3. Git baseline and task branch

The task branch is `feat/infra-001-local-infrastructure`, created from verified `main` at `006db321401b8fdf5b8bd422824a16471dd8a351`. No commit, push or PR is authorized during planning.

## 4. Completion-documentation discrepancy resolution

The stale pre-publication wording in `docs/reports/BOOT-001-completion.md` was corrected:
- Executive matrix: 22 PASS, 0 FAIL, 0 BLOCKED, 1 NOT RUN.
- Fresh remote-clone verification: PASS after publication.
- Deferred limitations: the clone is no longer pending publication.
- Known limitations: the clone is no longer listed as unverified.

The historical testing and remediation reports are unchanged.

## 5. Existing source and configuration assessment

Current workspace:
- Private pnpm root with `apps/*` and `packages/*`.
- Three applications: `@local/web`, `@local/api`, `@local/worker`.
- Next.js 16.5.1, React 19.3.1, Fastify 5.12.8, Zod 4.6.7.
- Node 24.23.0, pnpm 12.26.0.
- Root `.env` support is implemented in web/API launch conventions.
- API liveness remains `GET /health` with `{"status":"ok"}`.
- API and worker bind or operate locally; worker has a readied lifecycle event.
- There is no database, queue, storage or provider package yet.

## 6. Development environment assessment

Verified on 8 December 2026:
- macOS arm64.
- 16 GiB unified memory.
- Disk: approximately 201 GiB available in the reported volume view.
- Node 24.23.0.
- pnpm 12.26.0.
- Docker CLI 29.10.1.
- Docker Compose 5.8.1.
- Docker daemon: unavailable; socket not connected.
- Ollama CLI 0.40.21.
- Ollama API: available at `127.0.0.1:11434`, returning version `0.40.21`.
- Ollama model files: `qwen2.5-coder:7b` and `nomic-embed-text:latest` are present.
- Python 3.14.5.
- uv 0.13.13.
- ripgrep 16.0.0.

No Docker daemon was started, no container was changed and no image or model was downloaded.

## 7. Runtime security status

The authoritative Node 24 release directory still lists 24.23.0. The 24.x December 9 security release was announced but is dated after the current review date. No newer patch is confirmed for this runtime.

Recommendation: retain Node 24.23.0 and pnpm 12.26.0 for planning. Recheck the official Node release directory before implementation approval or publication.

## 8. Recommended infrastructure architecture

Development topology:
- Docker Compose runs PostgreSQL and pgvector only.
- Next.js, Fastify and worker run natively through pnpm.
- Ollama runs natively on macOS.
- Web and API remain loopback-bound.
- PostgreSQL publishes only `127.0.0.1:<port>`.
- Internal containers use the Compose network.
- Application containers are not introduced in this phase.

This is the simplest model and avoids Dockerizing all application processes before their runtime behavior is stable.

## 9. Alternatives considered

### Full Docker Compose application stack
Rejected for INFRA-001: it adds image building, container networking and lifecycle complexity without enabling a domain requirement. Native BOOT applications are already verified.

### Testcontainers as the default integration environment
Deferred: Testcontainers 12.2.2 is compatible but adds dependency and test-runner lifecycle complexity. An isolated Docker Compose test project is simpler and exercises the same image/configuration users will run.

### Redis-backed queue
Rejected: PostgreSQL/pg-boss is the approved stack and no concrete Redis requirement exists.

### Managed PostgreSQL or cloud storage
Rejected: incompatible with local-first and zero-budget constraints.

## 10. Proposed workspace and package structure

Add packages only where behavior is reusable:

- `packages/database/`: Prisma client, migrations, connection lifecycle, database and pgvector health.
- `packages/queue/`: pg-boss client, queue initialization, type-safe job definitions and infrastructure handlers.
- `packages/storage/`: provider-neutral local filesystem implementation.
- `packages/ollama/`: base URL, timeout, availability and model discovery.

Do not add empty infrastructure packages or domain packages. Configuration remains in root environment conventions and application-owned Zod schemas. A separate logging package is not necessary: Fastify can reuse Pino and the worker can use a Pino-compatible structured logger.

## 11. Dependency compatibility and licensing matrix

| Dependency | Candidate | Purpose | Node/PostgreSQL compatibility | License | Cost |
|---|---|---|---|---|---|
| Node.js | 24.23.0 | Existing runtime | Retain | MIT + notices | Free |
| pnpm | 12.26.0 | Existing package manager | Retain | MIT | Free |
| PostgreSQL image | pg17 | Relational database | ARM64/AMD64 image | PostgreSQL | Free |
| pgvector image | 1.0.0-pg17-trixie | pgvector extension | ARM64/AMD64 image | PostgreSQL + extension terms | Free |
| Prisma CLI | 7.10.1 | Migrations and client generation | Node 20.19/22.12/24+ | Apache-2.0 | Free |
| @prisma/client | 7.10.1 | Typed database client | Matches Prisma CLI | Apache-2.0 | Free |
| @prisma/adapter-pg | 7.10.1 | PostgreSQL driver adapter | Prisma 7 convention | Apache-2.0 | Free |
| pg | 8.23.1 | node-postgres driver | Node >=16 | MIT | Free |
| pg-boss | 12.41.0 | PostgreSQL-backed queue | Node >=22.12, PostgreSQL >=13 | MIT | Free |
| Zod | 4.6.7 | Existing validation | Existing | MIT | Free |
| Pino | 10.4.0 | Structured logging candidate | No registry engine constraint found | MIT | Free |
| testcontainers | 12.2.2 | Optional isolated integration package | Node >=22.22 | MIT | Free |

The exact release matrix should be frozen in the implementation manifest and lockfile under strict peers and minimum-release-age safeguards.

## 12. Docker Compose design

One `compose.yaml` service is sufficient:
- Service: `postgres`
- Image: `pgvector/pgvector:1.0.0-pg17-trixie@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab444e8d361e0739061`
- Host port: `127.0.0.1:${POSTGRES_PORT:-5432}:5432`
- Named volume: `ei_postgres_data:/var/lib/postgresql/data`
- Restart: `unless-stopped`
- Memory limit: 2 GiB initially.
- Healthcheck: `pg_isready` with the configured database and migration role.
- No additional Redis or application container.

Compose should expose a test project override:
- Database name `engineering_intelligence_test`.
- Test port on an isolated loopback port or a Docker-assigned port.
- Test-owned named volume.
- No real `.env` credentials.
- No routine destructive volume deletion.

Image digest and tag must be rechecked after implementation approval. The digest is evidence from Docker Hub at planning time, not a guarantee of future mirror availability.

## 13. PostgreSQL configuration

Initial PostgreSQL settings:
- 256 MiB `shared_buffers`.
- 64 MiB `work_mem` maximum only if benchmarks justify it.
- At most 20 application connections.
- Development log verbosity without SQL values or secret parameters.
- No remote listener; PostgreSQL listens on the container network and loopback host publication.
- Time zone UTC.

Initialize:
- Application database.
- pgvector extension.
- Migration role.
- Runtime application role.
- Queue role.
- pg-boss schema owner policy.

No domain table is created for users, repositories, chunks or embeddings.

## 14. Database role and permission strategy

Use three roles:
- Migration role: migration and pgvector extension setup; broad only in controlled migration.
- Application role: read/write application tables and infrastructure capability views; no DDL.
- Queue role: ownership or explicit administration of the pg-boss schema and queue operations.

Development `POSTGRES_USER` can remain an initialization-only superuser. Runtime `DATABASE_URL` must use `ei_app` or `ei_queue`, never the initialization credential. Queue schema ownership should not be granted to the application role.

Prisma and pg-boss both run migrations in development. Migration responsibility should be explicit:
- Prisma owns application schema migrations.
- pg-boss owns only its own queue schema or documented bootstrap function.
- Both share a migration role only when bootstrapping a disposable database.

## 15. Prisma configuration and migration strategy

Prisma 7.10.1 conventions:
- Schema location: `packages/database/prisma/schema.prisma`.
- Configuration: `packages/database/prisma7.config.ts`, compatible with Prisma 7.10+.
- ESM-first `prisma-client` generator with an explicit generated package under `packages/database/generated/prisma`.
- PostgreSQL datasource with no Prisma 6-era URL fields.
- Runtime client creation with `@prisma/adapter-pg` and `pg.Pool`.

Example package responsibilities:
- Export typed client creation and disposal.
- Apply migration commands externally through Prisma CLI scripts.
- Validate `DATABASE_URL` with Zod.
- Run readiness queries.
- Keep raw SQL parameterized.
- Do not expose pool internals or connection strings.

Development migrations should use the migration role. Deployment migrations should remain a separate explicit command and privilege boundary.

## 16. pgvector verification strategy

INFRA-001 should verify a small synthetic vector with dimension 3:
- CREATE EXTENSION only in infrastructure initialization.
- Create a disposable verification table or temporary table.
- Insert vectors in a transaction.
- Query cosine, L2 or dot-product ordering using parameterized SQL.
- Compare known expected order.
- Roll back or delete synthetic rows.
- Report extension and vector support in readiness.

This dimension is test-only and must not determine the future embedding model dimension.

Prisma 7 support for pgvector is not assumed. Use the verified PostgreSQL/pg driver for smoke queries and parameterized raw SQL. If a Prisma unsupported vector column is introduced later, preserve `Unsupported("vector(...)")` and migration SQL explicitly.

## 17. pg-boss architecture and schema ownership

`packages/queue` will own:
- Boss initialization and shutdown.
- Queue name constants.
- Job payload schemas.
- Submission and consumption APIs.
- Retry, timeout and failure policies.
- Structured queue logging.
- Capability reporting.

Recommended connection role: dedicated queue role. pg-boss schema creation and upgrades require the queue owner at bootstrap. Runtime worker operations use only queue-owned privileges.

Existing worker should:
1. Load configuration.
2. Initialize database/queue clients.
3. Register the infrastructure smoke-job handler.
4. Emit `ready` with queue and worker evidence.
5. Update an infrastructure heartbeat.
6. Stop accepting work.
7. Drain active jobs or stop within the BOOT-001 five-second shutdown target.
8. Close pg-boss and database pools idempotently.
9. Emit `stopped`.

Do not modify the existing worker just to normalize pnpm wrapper status.

## 18. Worker lifecycle and job processing

Job definitions:
- `infra.smoke`
- Payload: job ID, submitted timestamp, optional synthetic text only.
- Handler verifies payload, records completion and no external effects.
- Submission can demonstrate submit, process, complete and observe.
- Retry test uses a synthetic retry counter and then succeeds or fails in controlled test mode.
- No repository, AI or file operation is included.

Worker concurrency starts at 2 for the 16 GiB development machine. Increase only after measured need.

Retry defaults should be bounded, for example 3 attempts and exponential backoff. Per-job timeout remains separate and is measured in implementation testing.

## 19. Local storage interface and security controls

Provider-neutral interface:
- Create
- Read
- Write
- List
- Delete application-owned objects
- Check availability
- Create temporary files

Implementation:
- Configurable application-owned root `EI_DATA_DIR`, default `.local/data` or the existing local root convention.
- Absolute paths rejected.
- Backslash and POSIX traversal normalized and rejected.
- Symlinks rejected or resolved beneath the storage root.
- Root and object permissions restricted.
- Atomic writes to a temporary sibling file followed by rename.
- Temporary cleanup at operation completion and startup.
- Disk-space and per-file limits.
- No arbitrary absolute API.

No repository ingestion or upload endpoint is added.

## 20. Ollama connectivity design

Minimal adapter:
- Base URL default `http://127.0.0.1:11434`.
- Timeout from configuration.
- `/api/version` and `/api/tags` availability methods.
- Optional model discovery for chat and embedding names.
- Configured model check uses synthetic model names only for unit tests.
- No request forwarding or arbitrary URL proxy.

Models:
- Chat candidate: `qwen2.5-coder:7b`.
- Embedding candidate: `nomic-embed-text:latest`.

These names are reported only as existing local models. No download or inference is performed during planning or as a mandatory runtime prerequisite.

Ollama absence must not prevent API, database, queue or storage readiness. A separate capability reports `ollama: unavailable`.

## 21. Configuration and logging

Existing root `.env` loading remains authoritative. Candidate variables:
- `POSTGRES_PORT`
- `POSTGRES_DB`
- `POSTGRES_USER`
- `POSTGRES_PASSWORD`
- `POSTGRES_APP_USER`
- `POSTGRES_APP_PASSWORD`
- `POSTGRES_QUEUE_USER`
- `POSTGRES_QUEUE_PASSWORD`
- `DATABASE_URL`
- `OLLAMA_BASE_URL`
- `OLLAMA_CHAT_MODEL`
- `OLLAMA_EMBED_MODEL`
- `EI_DATA_DIR`
- `WORKER_CONCURRENT_JOBS`
- `JOB_TIMEOUT_MS`
- `LOG_LEVEL`
- Existing `WEB_PORT`, `API_PORT`

Zod validates values before startup. Shell variables retain precedence. Empty database/password values fail clearly. Diagnostics never print passwords or full connection URLs.

Fastify logging reuses Pino. Worker logging uses Pino-compatible structured JSON. Pino 10.4.0 is a candidate only if a direct package is needed. Request/job correlation identifiers should be added without exposing private paths or model prompts.

## 22. Health and readiness contracts

Existing `GET /health` remains unchanged:
- HTTP 200
- `{"status":"ok"}`
- API liveness only.

Add `GET /ready` or a clearly named `/infrastructure/ready` endpoint:
- 200 required infrastructure is ready.
- 503 required infrastructure is unavailable.
- Response contains capability names, not connection strings or filesystem paths.

Required readiness:
- Database connectivity.
- pgvector availability.
- Queue initialization.
- Storage availability.

Optional capability:
- Ollama availability.
- Configured Ollama models.

Worker availability should use evidence:
- The worker updates an infrastructure heartbeat lease at a short interval.
- Readiness considers the worker alive only if the last heartbeat is within a bounded lease.
- Queue initialization alone is insufficient.
- API does not claim worker availability without database heartbeat evidence.

The exact endpoint name should be owner-approved before implementation.

## 23. Development commands

Preserve existing BOOT commands and add focused scripts:
- `infra:up`: start the loopback-bound Compose database.
- `infra:down`: stop it without volume deletion.
- `infra:status`: show Compose and service health.
- `infra:logs`: show database logs.
- `db:generate`: generate Prisma client.
- `db:migrate:dev`: apply development migrations.
- `db:migrate:deploy`: apply explicit deployment migrations.
- `infra:smoke`: run pgvector, queue and storage smoke checks.
- `test:integration`: run isolated infrastructure tests.
- `infra:backup`: create a synthetic/test backup dump.
- `infra:restore:test`: restore into an isolated test database.

Final command names require a small owner decision but should avoid conflicting with existing scripts.

## 24. Testing and isolation strategy

Recommended:
- Unit tests remain independent and require no Docker or Ollama.
- Integration tests start or use an isolated Docker Compose test project.
- Database names and ports are test-owned.
- Testcontainers is optional and not required for first implementation.
- Synthetic vectors, payloads and files only.
- Cleanup executes after assertion failure.

Required verification:
1. Compose config validity.
2. ARM64 image availability.
3. PostgreSQL startup and health.
4. Fresh initialization.
5. Reproducible migrations.
6. pgvector availability.
7. Vector insert/similarity ordering.
8. Prisma connectivity.
9. Disconnection handling.
10. Queue initialization.
11. Smoke job submission.
12. Processing and completion.
13. Retry behavior.
14. Failure behavior.
15. Worker graceful shutdown.
16. Queue persistence across restart.
17. Database persistence across restart.
18. Storage create/read/write/list/delete.
19. Traversal rejection.
20. Symlink escape rejection.
21. Storage error handling.
22. Environment validation.
23. Secret-safe logs.
24. Existing `/health`.
25. Infrastructure readiness.
26. Required-service 503 behavior.
27. Ollama availability.
28. Ollama unavailable.
29. Model detection.
30. Development/test isolation.
31. Synthetic backup/restore.
32. Existing BOOT-001 regressions.

Pass conditions use readiness events, HTTP status, row/status evidence and bounded cleanup. No model inference is mandatory.

## 25. Resource considerations

Starting limits:
- Docker memory: 2 GiB for PostgreSQL.
- PostgreSQL `shared_buffers`: 256 MiB.
- Application database pool: 5-10 connections.
- Worker concurrency: 2.
- Queue retry attempts: 3.
- Job timeout: bounded and explicitly configured.
- Test integration concurrency: 1 Compose project at a time.
- Storage root: 16 GiB development disk with implementation-defined warning limits.

Do not invent benchmark results. Implementation should measure startup, first migration, queue round-trip, vector smoke and worker shutdown.

## 26. Exact files to create or modify

Likely additions:
- `compose.yaml`
- `.env.example`
- `infrastructure/postgres/init/*.sql` or `.sh`
- `packages/database/`
- `packages/queue/`
- `packages/storage/`
- `packages/ollama/`
- `apps/api/src/ready.ts` or a focused route in `app.ts`
- `apps/worker/src/main.ts`
- `tests/infrastructure/`
- `scripts/infra.mjs`
- `SETUP.md`
- `README.md`
- `docs/reports/INFRA-001-plan.md`
- `docs/memory/STATE.md`
- `docs/memory/HANDOFF.md`
- `tasks/CURRENT_TASK.md`

Exact paths require implementation approval.

No permanent domain schema is planned.

## 27. Ordered implementation sequence

1. Add configuration schemas and Docker Compose.
2. Add PostgreSQL roles and pgvector initialization.
3. Add the database package and Prisma 7 configuration.
4. Add infrastructure migrations and synthetic pgvector verification.
5. Add pg-boss queue package and smoke job.
6. Integrate queue worker lifecycle.
7. Add local storage package and path protections.
8. Add Ollama adapter and optional capability reporting.
9. Add readiness endpoint and structured logs.
10. Add isolated integration tests and root commands.
11. Add backup/restore smoke procedures.
12. Run the complete formal test suite.
13. Independently review and update documentation.
14. Stop at implementation approval for publication.

## 28. Measurable acceptance criteria

- Docker Compose validates and PostgreSQL reaches healthy status.
- Host publication is loopback-only.
- Fresh database migration is reproducible.
- pgvector extension and parameterized vector ordering pass.
- Prisma connects and disconnects cleanly.
- Queue submits, processes, completes and retries controlled jobs.
- Worker shutdown remains within five seconds and releases resources.
- Queue persists across worker restart.
- Database and test volumes remain separate.
- Storage rejects traversal and symlink escape.
- Storage creates, reads, writes, lists and deletes only beneath its root.
- `/health` remains backward-compatible.
- `/ready` returns 200 only for required readiness and 503 otherwise.
- Ollama outage does not break non-AI functionality.
- Existing 30 BOOT tests continue passing.
- No real credentials or private paths enter logs.
- No unrelated container or process is changed.

## 29. Security and privacy considerations

- Loopback database publication.
- Migration, application and queue role separation.
- Secret-safe environment validation.
- Parameterized SQL.
- Restricted storage root and symlink defenses.
- Atomic writes and temporary cleanup.
- Explicit Ollama base URL and timeout.
- No arbitrary network proxy.
- No plaintext passwords in logs or public docs.
- No privileged containers.
- No Docker socket mounting.
- Dependency and image advisory review.
- Synthetic test data only.

## 30. Zero-cost compliance

INFRA-001 requires no paid account or service. Docker Desktop may use the owner machine under applicable local terms. PostgreSQL, pgvector, Prisma, pg-boss and Ollama remain open-source/local. No cloud database, storage, Redis, queue or hosted model service is required.

## 31. Backup and recovery

Development:
- Named volume preserves database state across container restart.
- `pg_dump` creates a synthetic/test backup.
- Restore occurs only into a test database or explicitly selected development database.
- No routine `down -v` or volume deletion.

Recovery:
- Stop Compose through a non-destructive command.
- Restart PostgreSQL and wait for health.
- Re-run migrations only when migration state is understood.
- Restore synthetic test backup.
- Record restore evidence.

## 32. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Docker daemon unavailable | Report prerequisite; owner starts Docker Desktop separately before implementation. |
| Ollama unavailable | Keep optional; implement availability reporting and continue non-AI operation. |
| Prisma 7 configuration drift | Pin 7.10.1 and verify official config in implementation setup. |
| pg-boss and Prisma migration conflict | Separate schema ownership and explicit migration roles. |
| Vector dimensions become premature | Use only synthetic dimension 3; no domain embedding dimension decision. |
| Storage symlink race | Resolve beneath root and reject symlinks; test race-practical cases. |
| Resource exhaustion | 2 GiB PostgreSQL limit, 2 worker jobs, 1 test project. |
| Secret exposure | Zod redaction, secret-safe logs and ignored `.env`. |
| Superseding Node security | Recheck official 24.x releases before implementation approval. |

## 33. Rollback strategy

Implementation changes should remain on the task branch and be reviewed before commit. Rollback should:
- Stop test infrastructure safely.
- Remove newly added package source and scripts only through a scoped commit revert.
- Preserve named development data unless migration is destructive.
- Never delete volumes as a routine rollback.
- Preserve BOOT-001 health and worker behavior.
- No force push or published-history rewrite.

## 34. Decisions requiring owner approval

1. Approve PostgreSQL 17 + pgvector `1.0.0-pg17-trixie@sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab444e8d361e0739061`.
2. Approve Prisma 7.10.1, `@prisma/adapter-pg` 7.10.1 and `pg` 8.23.1.
3. Approve pg-boss 12.41.0.
4. Approve isolated Compose integration tests rather than Testcontainers for first implementation.
5. Approve `/ready` or `/infrastructure/ready` as the readiness endpoint name and response contract.
6. Approve migration/application/queue role separation.
7. Approve worker heartbeat plus bounded lease as worker-availability evidence.
8. Approve no Node runtime update while 24.23.0 remains the latest confirmed release.
9. Approve the local `.local/data` storage default.

## 35. Explicitly excluded functionality

Excluded:
- Authentication and users.
- Workspaces and permissions.
- Repository/GitHub/ZIP ingestion.
- Git history, parsing and indexing.
- Embedding generation or vector search product behavior.
- Hybrid retrieval, RAG and AI chat.
- MCP.
- Meeting transcription.
- Requirements traceability.
- Billing.
- Full application containerization.
- Deployment or public release.
- Redis or commercial infrastructure.

## 36. Remaining blockers

Planning blockers: none.

Implementation prerequisites:
- Docker Desktop or an equivalent Engine must be running.
- Docker and Ollama smoke checks require owner authorization to start local services.
- No model or image download is authorized during planning.

No implementation dependency installation is planned until explicit approval.
