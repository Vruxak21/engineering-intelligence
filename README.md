# Engineering Intelligence Platform

Engineering Intelligence is an open-source, local-first project for connecting source code, history, requirements, documentation, decisions and meetings so users can obtain evidence-backed answers.

## Current implementation

The **Revfolio** workspace, its local infrastructure, repository import and the code index exist. This is not the complete product:

- **Revfolio web workspace (`apps/web`)**: Precision Neutral Slate + Cobalt-Indigo (`OKLCH`) design system (Light, Dark, and System default), responsive `AppShell` with collapsible desktop rail, accessible mobile drawer, collapsible non-navigating "Coming next" disclosure, and three active routes (`/`, `/status`, `/settings`).
- **Same-origin diagnostics adapter (`GET /api/system/status`)**: Server-only loopback proxy querying fixed `/health` and `/ready` endpoints on the local Fastify API without exposing backend URLs or credentials to browser clients.
- A Fastify API with `GET /health` and bounded `GET /ready`.
- An independent Node.js worker process with `pg-boss` queue and PostgreSQL heartbeat support.
- Containerized PostgreSQL 17.12 and pgvector 1.0.0 on Alpine Linux (`infrastructure/postgres/Dockerfile`) with separated roles and Prisma 7 migrations.
- Contained local filesystem storage (`@local/storage`) and optional loopback Ollama adapter (`@local/ollama`).
- A pnpm workspace with pinned runtime and dependency versions.
- Local loopback defaults, `.env.example`, and `.local/` isolation.
- Vitest unit, behavioral, UI component, Playwright accessibility, formal, and isolated Docker integration coverage.
- **Repository import** from public and private GitHub repositories, ZIP archives and local folders, behind a local access key.
- **Code index**: symbols, outlines and a source view for TypeScript, JavaScript, Python, Go and Java. Imported code is never run.
- No semantic search, AI chat, MCP server, or paid service yet.

The full product direction is described in [the vision](docs/product/VISION.md), [PRD](docs/product/PRD.md) and [roadmap](docs/product/ROADMAP.md). Do not treat those documents as implemented functionality.

## Prerequisites

- Node.js 24.24.0 from `.node-version`.
- pnpm 12.26.0.
- macOS is currently the only host runtime environment verified.
- Linux and Windows behavior remains unverified.

Use `fnm use` or an equivalent runtime manager before running commands.

## Development

One command for the whole local stack (Docker, PostgreSQL, migrations, optional Ollama, worker, API and web):

```sh
pnpm install --frozen-lockfile
pnpm dev:up        # add --detach to return once everything is ready
pnpm dev:status
pnpm dev:down      # stops only what dev:up started; volumes and data are kept
```

`dev:up` applies pending migrations to the configured database (skip with `--skip-migrate`). See [SETUP.md](SETUP.md#one-command) for options, second checkouts (`EI_COMPOSE_PROJECT`) and exactly what `dev:down` does and does not stop.

To run only the applications, with infrastructure you manage yourself:

```sh
pnpm dev
```

Individual applications:

```sh
pnpm dev:web
pnpm dev:api
pnpm dev:worker
```

- Web: `http://127.0.0.1:3000`
- API: `http://127.0.0.1:3001/health`
- Worker: JSON ready/stopped lifecycle events on stdout

Override `WEB_PORT` or `API_PORT` through a repository-root `.env` or shell environment. Shell values take precedence. See [SETUP.md](SETUP.md).

## Production builds

```sh
pnpm build
pnpm start:web
pnpm start:api
pnpm start:worker
```

## Verification

```sh
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:ui
pnpm test:e2e
pnpm build
python3 scripts/check_setup.py
pnpm audit
```

## Local infrastructure

Infrastructure is optional for the web and liveness API but required for database-backed readiness:

```sh
pnpm infra:up
pnpm infra:status
pnpm infra:logs
pnpm db:generate
pnpm db:migrate:deploy
pnpm infra:smoke
pnpm test:integration
pnpm infra:down
```

PostgreSQL and pgvector run only in Docker (built from `infrastructure/postgres/Dockerfile` on Alpine Linux with PostgreSQL 17.12 and pgvector 1.0.0) and publish on `127.0.0.1:5432` by default. Ollama remains native at `http://127.0.0.1:11434`. `GET /health` remains API liveness; `GET /ready` reports required database, pgvector, queue and storage readiness plus optional worker and Ollama capability.

## CI and release status

GitHub Actions checks every pull request and every change to `main` with the same commands as above. A weekly run looks for new vulnerabilities. See [TESTING.md](docs/technical/TESTING.md#hosted-checks-ci-001) and [ADR 0011](docs/decisions/0011-hosted-checks.md). Nothing is deployed.

The Apache-2.0 license remains pending compatibility review.
