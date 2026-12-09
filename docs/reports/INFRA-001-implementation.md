# INFRA-001 implementation report

Task / stage / date / baseline:
- Task: INFRA-001
- Stage: Implementation complete, formal testing pending
- Date: 8 December 2026
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`
- Branch: `feat/infra-001-local-infrastructure`

## 1. Executive summary

INFRA-001 implemented the approved local infrastructure foundation:
- Docker Compose PostgreSQL 17 with pgvector.
- Prisma 7 database package and migration.
- pg-boss queue package and infrastructure smoke job.
- Secure local filesystem storage.
- Optional native Ollama detection.
- `/ready` infrastructure reporting while preserving `/health`.
- Isolated Docker Compose integration tests.
- Synthetic backup and isolated restore-test commands.

No domain tables, product ingestion, embedding generation, chat, MCP or authentication features were added.

## 2. Approved scope

Implementation stayed within the approved INFRA-001 plan and this implementation prompt.

## 3. Actual Git baseline

- Branch: `feat/infra-001-local-infrastructure`.
- Baseline: `006db321401b8fdf5b8bd422824a16471dd8a351`.
- Working changes are implementation and directly related documentation only.
- No commit, push, PR or merge was created.

## 4. Environment verification

- macOS arm64.
- 16 GiB memory.
- Docker CLI 29.10.1.
- Docker Compose 5.8.1.
- Docker daemon started and serving ARM64 containers.
- Ollama CLI 0.40.21.
- Ollama API available at `127.0.0.1:11434`.
- Node 24.23.0.
- pnpm 12.26.0.
- Existing models remained present.

## 5. Runtime security status

The authoritative Node 24 release directory lists 24.23.0; no confirmed newer Node 24 patch was used.

Pnpm audit initially found `effect <=3.22.0` through Prisma config. A targeted same-major override to `effect 3.22.1` was applied. Final audit reported no known vulnerabilities.

## 6. Exact dependency versions

- Prisma CLI/Client/adapter: 7.10.1.
- pg: 8.23.1.
- pg-boss: 12.41.0.
- Zod: 4.6.7.
- effect override: 3.22.1.
- PostgreSQL 17.12 in pgvector image.
- pgvector image: `pgvector/pgvector:1.0.0-pg17-trixie`.
- Exact image digest: `sha256:5b07d56d9dff59b4dcfa6bb385f1870c9c4a2f30389bab4444e8d361e0739061`.
- Image manifest contains AMD64 and ARM64 platform variants.

## 7. Docker Compose implementation

`compose.yaml` provides one PostgreSQL/pgvector service:
- Loopback host publication.
- Configurable `POSTGRES_PORT`.
- Named development volume.
- 2 GiB memory limit.
- 256 MiB shared buffers.
- UTC timezone.
- `pg_isready` healthcheck.
- `unless-stopped` restart policy.
- No application container, Redis, Ollama container or Docker socket mount.

The development container remains project-owned and running. Existing unrelated containers were not changed.

## 8. Database initialization

`infrastructure/postgres/init/20-infra-init.sh` creates:
- Initialization administrator.
- `ei_migrate` migration role.
- `ei_app` runtime role.
- `ei_queue` queue role.
- `app`, `infra` and `pgboss` schemas.
- pgvector extension.
- Isolated shadow database.

Initialization is idempotent and does not reset an existing database.

## 9. Database roles and grants

- Migration role: database `CONNECT/TEMP/CREATE`, public and infra schema migration ownership.
- Application role: database `CONNECT/TEMP`, app/infra usage and infrastructure table DML.
- Queue role: database `CONNECT/TEMP/CREATE`, pg-boss schema ownership.
- Runtime API/worker do not use initialization credentials.

## 10. Prisma configuration

Prisma 7.10.1 uses:
- `packages/database/prisma7.config.ts`.
- ESM `prisma-client` generator.
- Generated client under `packages/database/generated/prisma`.
- Migration URL and shadow database URL in config.
- PostgreSQL driver adapter.
- Minimal `InfrastructureHeartbeat` model in `infra`.

## 11. Shadow database strategy

The init script creates `engineering_intelligence_shadow` and grants migration ownership. `migrate dev` uses the configured shadow URL. The normal runtime uses the application connection only.

## 12. Migration ownership

Prisma owns only the infrastructure heartbeat migration. pg-boss owns and migrates its own `pgboss` schema. No application domain migration is present.

## 13. pgvector implementation

The vector smoke creates a temporary three-dimensional table, inserts synthetic vectors, performs a parameterized similarity query and removes the table.

## 14. Queue architecture

`packages/queue` initializes pg-boss in the dedicated `pgboss` schema. It provides:
- Type-safe infrastructure smoke payload validation.
- Three total attempts.
- Controlled retry delay.
- Completion, retry and terminal-failure observation.
- Bounded graceful shutdown.

## 15. Job retry and timeout semantics

- Smoke jobs: 3 total attempts initially.
- Retry delay: 1 second.
- Expiration: 300 seconds.
- Completed job retention: 3600 seconds.
- Worker timeout: 30000 ms.

## 16. Worker lifecycle

The existing worker retains BOOT-001 readiness and stopped events. In infrastructure mode it initializes database and pg-boss, registers the smoke handler, publishes a heartbeat and closes queue/database resources on SIGINT/SIGTERM.

## 17. Heartbeat and lease

- Instance UUID.
- 5-second heartbeat interval.
- 15-second lease.
- Database-generated or application-updated timestamps.
- Stale heartbeat detection by lease duration.
- Heartbeat table in `infra`.

## 18. Storage implementation

`packages/storage` provides create, read, write, list, delete and temporary-directory operations beneath `.local/data`.

Security controls include:
- Absolute and traversal rejection.
- Symbolic-link rejection.
- Root normalization and realpath containment.
- 0600 temporary files.
- Atomic rename writes.
- Configurable 64 MiB smoke limit.
- Cleanup.

## 19. Storage security guarantees

The implementation prevents ordinary lexical traversal and symlink escape. It cannot guarantee races on every external filesystem implementation and does not expose arbitrary filesystem paths.

## 20. Ollama adapter

The adapter validates loopback HTTP(S) configuration, uses `/api/version` and `/api/tags`, applies a 3-second timeout, and returns availability/model capability separately.

No model download or inference occurs.

## 21. Configuration and logging

Root `.env.example` documents all infrastructure variables. Generated `.local/infra.env` and test env files are ignored and 0600. Secrets are not logged.

Pino is not introduced as a direct dependency; existing Fastify and console JSON logging remain the implementation baseline.

## 22. Liveness/readiness contracts

`GET /health` remains HTTP 200 `{"status":"ok"}` and is not infrastructure-dependent.

`GET /ready` returns 200 when database, pgvector, queue and storage are ready; otherwise 503. Worker, Ollama and model availability are separate capability fields.

## 23. Development commands

Added:
- `infra:up`
- `infra:down`
- `infra:status`
- `infra:logs`
- `db:generate`
- `db:migrate:dev`
- `db:migrate:deploy`
- `infra:smoke`
- `test:integration`
- `infra:backup`
- `infra:restore:test`

## 24. Integration test architecture

`test:integration` starts `engineering-intelligence-test`, uses port 55432, a test database and test-owned volume, runs migrations and executes isolated Vitest tests, then removes the test project and volume.

## 25. Backup and recovery implementation

`infra:backup` creates a 0600 custom `pg_dump`.

`infra:restore:test <dump>` creates a named test database, refuses an existing test database, restores with `--no-owner --no-privileges`, verifies the heartbeat table and drops only the test database.

It never restores into the development database.

## 26. Files created and modified

Major additions:
- `compose.yaml`
- `compose.test.yaml`
- `infrastructure/postgres/init/20-infra-init.sh`
- `packages/config`
- `packages/database`
- `packages/queue`
- `packages/storage`
- `packages/ollama`
- `scripts/infra.mjs`
- `scripts/infra-smoke.mjs`
- `scripts/infra-integration.mjs`
- `tests/infrastructure.test.ts`
- `vitest.integration.config.ts`

Direct application integration was added to Fastify and the worker.

## 27. Commands actually executed

- Docker daemon startup and Docker image pull.
- Docker manifest inspection.
- Prisma generation and migration deployment.
- `pnpm infra:up`.
- `pnpm infra:smoke`.
- `pnpm test:integration`.
- `pnpm infra:backup`.
- `pnpm infra:restore:test`.
- Worker and API development smoke.
- `pnpm typecheck`.
- `pnpm lint`.
- `pnpm format:check`.
- `pnpm test`.
- `pnpm build`.
- `pnpm audit`.
- `python3 scripts/check_setup.py`.

## 28. Immediate verification evidence

- PostgreSQL 17.12 healthy on loopback.
- pgvector extension available.
- Prisma migration applied.
- Vector smoke returned `[1,2,3]`.
- pg-boss infra smoke job completed.
- Storage create/read/list/delete passed.
- Ollama version 0.40.21 detected.
- API `/health` returned 200 `{"status":"ok"}`.
- API `/ready` returned 200 all required/optional capability fields ready.
- Worker ready/stopped behavior preserved.
- 30 unit tests passed.
- 8 isolated infrastructure tests passed.
- Production builds passed.
- Audit found no known vulnerabilities after the effect 3.22.1 override.
- Setup check passed.

## 29. Resource configuration

- PostgreSQL container memory limit: 2 GiB.
- Shared buffers: 256 MiB.
- Worker concurrency: 2.
- Application pool: 5 connections.
- Queue pool: 5 connections.
- API pool: 5 connections.
- Isolated integration project: one at a time.
- Storage smoke limit: 64 MiB.

## 30. Security considerations

- Loopback-only host database and API bindings.
- Separate migration/application/queue roles.
- Parameterized SQL.
- Local-only Ollama endpoint.
- Secret-safe logs.
- 0600 generated environment and backup files.
- No Docker socket mounts or privileged containers.
- Test isolation.
- Scoped pnpm Prisma engine script approval and effect security override.

## 31. Zero-cost compliance

No paid API, managed database, cloud storage, commercial queue or hosted inference was introduced. Docker Desktop may use owner license terms; existing hardware, PostgreSQL, pgvector, Prisma, pg-boss and Ollama are open-source/local.

## 32. Deviations from the plan

- Pino was not added directly because Fastify and existing JSON console logging are sufficient.
- Testcontainers was not installed.
- The Prisma `effect` transitive dependency was pinned to the security-patched 3.22.1 line.
- Docker image digest verified and used.

## 33. Remaining issues

- Formal acceptance suite has not been approved or executed.
- Independent review has not been run for this implementation.
- Hosted CI remains inactive.
- Cross-platform Linux/Windows behavior remains unverified.

## 34. Formal testing tasks

Separate approval is required for:
- Complete 35-item acceptance suite.
- Formal test report.
- Independent implementation review.
- Security review.
- Final publication and merge.

## 35. Publication blockers

No implementation blocker was found. Formal testing, review and approval gates remain.

## 36. Recommended next stage

Stop at the implementation gate and wait for formal INFRA-001 testing authorization.
