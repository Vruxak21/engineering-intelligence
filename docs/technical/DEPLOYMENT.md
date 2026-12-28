# Deployment
Local web app through Docker Compose (PostgreSQL 17.12 + pgvector 1.0.0 built from `infrastructure/postgres/Dockerfile`, native Next.js web, Fastify API, and worker processes) with native Ollama on Apple Silicon (`http://127.0.0.1:11434`). Local polling default; optional webhooks only for reachable endpoints. Users supply hardware; no central hosted backend. GitHub Pages static docs/demo with synthetic data, GitHub Releases distribution. Desktop Tauri optional after stable web app; signing may cost money. Team self-hosting requires authentication, TLS, access controls and resource limits.

## Database container and volume layout
- Image: `engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened` built reproducibly from `infrastructure/postgres/Dockerfile` using digest-pinned `postgres:17-alpine` (`sha256:cc4e2396...`) and `golang:1.27.5-alpine3.25` (`sha256:373193bc...`), compiling `pgvector` `v1.0.0` (`5ffa949c...`) and `tianon/gosu` `1.20` (`29b939aa...`).
- Development volume: `ei_postgres_alpine_data` (distinct from legacy Debian Trixie `ei_postgres_data`, preventing accidental glibc/musl collation mismatch on fresh or upgraded installs).
- Integration test volume: isolated invocation-scoped Compose project (`compose.yaml` + `compose.test.yaml`) using `ei_postgres_test_data` on dynamic loopback ports.
- Resource and network bounds: published on `127.0.0.1:<POSTGRES_PORT>` only, `mem_limit: 2g`, `shared_buffers=256MB`, `max_connections=40`, `TZ=UTC`.

## Maintenance, backup, migration, and rollback
- Backup (`pnpm infra:backup`): writes custom-format `pg_dump` archives (`0600`) under `.local/backups/` (excludes cluster-wide roles/ownership; run `20-infra-init.sh` + `pnpm db:migrate:deploy` on fresh targets before filtered restore).
- Isolated restore check (`pnpm infra:restore:test .local/backups/<file>.dump`): restores into a temporary random database and drops it in `finally`.
- Trixie-to-Alpine upgrade: never mount a Debian glibc `ei_postgres_data` volume directly into Alpine (`musl`). Back up first, stop the old container without `-v`, start Alpine on fresh `ei_postgres_alpine_data`, restore non-schema/non-extension objects (`--use-list`), and run `pnpm db:migrate:deploy`.
- Rollback: preserve `ei_postgres_data` untouched; revert `compose.yaml` to the prior pinned Trixie image/volume and run `pnpm infra:up`.
- Rebuild and rescan: see "Refresh the PostgreSQL image" below.

## Refresh the PostgreSQL image

The Dockerfile runs `apk upgrade` only when that step is really built. Docker's cache keeps the old result, so `docker compose build` and `pnpm infra:up` do not bring in new fixes. **Build with `--no-cache`.**

**When:** once a month, before a release, when the base image or a pinned commit changes, or when a scan of the *local* image shows a High or Critical vulnerability with a fix. The weekly hosted scan builds a new image, so it says nothing about the one on your computer:

```sh
trivy image --scanners vuln engineering-intelligence/postgres-pgvector:17.12-1.0.0-alpine-hardened
```

**How:** (example with evidence: [CI-001-postgres-image.md](../reports/CI-001-postgres-image.md))

1. Stop the application. Record versions, migrations, collations and the row counts of all tables.
2. Run `pnpm infra:backup` and `pnpm infra:restore:test <file>`. Stop the container with `docker stop -t 60`, check for "database system is shut down" in its log, and copy the volume with `cp -a`. Compare checksums. Give the old image a `rollback-<date>` tag.
3. Build and scan a candidate:
   ```sh
   docker build --no-cache -t engineering-intelligence/postgres-pgvector:candidate infrastructure/postgres
   ```
4. Start the candidate without a network on a **second** copy of the volume. Compare with step 1, and check every B-tree index with `amcheck` (`bt_index_check(index, heapallindexed => true)`). Never start a container on the rollback copy.
5. Give the candidate the normal tag and recreate only the database:
   ```sh
   docker compose -p engineering-intelligence --env-file .local/infra.env -f compose.yaml up -d --no-deps --no-build --force-recreate --wait postgres
   ```
6. Compare with step 1 again before the application starts. `pnpm dev:up` applies pending migrations; `--skip-migrate` prevents that.

**Rollback:** give the `rollback-<date>` image the normal tag and repeat step 5. This works while PostgreSQL's major version is the same. Never use `down -v`. In zsh, write `"${name}:tag"` with braces: `$name:r` and `$name:c` change the name.

## Remaining limitations
- Linux/AMD64 runs in hosted CI (ADR 0011), not as an installed product; Windows verification remain pending (local verification covers macOS ARM64 with `linux/arm64` containers).
- Hosted CI checks changes only. It does not deploy or publish anything.
- Container builds are not claimed bit-for-bit reproducible due to `apk upgrade --no-cache` during build; rescanning every built image is mandatory.
- Full cluster disaster recovery and final container redistribution licensing review remain outside INFRA-001.
