# Engineering Intelligence Platform

Engineering Intelligence is an open-source, local-first project for connecting source code, history, requirements, documentation, decisions and meetings so users can obtain evidence-backed answers.

## Current implementation

BOOT-001 provides a development foundation, not the complete product:

- A Next.js App Router landing page.
- A Fastify API with `GET /health`.
- An independent Node.js worker process.
- A pnpm workspace with pinned runtime and dependency versions.
- Local loopback defaults and root `.env` configuration.
- Vitest lifecycle and environment regression coverage.
- No database, repository ingestion, authentication, AI provider, MCP server or paid service.

The full product direction is described in [the vision](docs/product/VISION.md), [PRD](docs/product/PRD.md) and [roadmap](docs/product/ROADMAP.md). Do not treat those documents as implemented functionality.

## Prerequisites

- Node.js 24.23.0 from `.node-version`.
- pnpm 12.26.0.
- macOS is currently the only runtime environment verified for BOOT-001.
- Linux and Windows behavior remains unverified.

Use `fnm use` or an equivalent runtime manager before running commands.

## Development

```sh
pnpm install --frozen-lockfile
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
pnpm build
python3 scripts/check_setup.py
pnpm audit
```

## CI and release status

The GitHub Actions quality workflow is intentionally stored as `.github/workflows/quality.yml.disabled`. Hosted CI remains inactive until free runner eligibility and activation are separately approved.

The Apache-2.0 license remains pending compatibility review.
