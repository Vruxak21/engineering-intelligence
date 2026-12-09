# Approved stack direction
| Layer | Choice |
|---|---|
| Web | Next.js, TypeScript, Tailwind, shadcn/ui |
| API/auth | Node.js, Fastify, Better Auth, Zod |
| Database | PostgreSQL, pgvector, Prisma (raw SQL for vector needs where appropriate) |
| Jobs | pg-boss; no Redis mandatory |
| Code | native Git, ripgrep, Tree-sitter, optional SCIP/LSP |
| AI | Ollama, provider abstraction, Vercel AI SDK subject to compatibility; Nomic/BGE embeddings candidate; Qwen Coder candidate |
| Media | Python, faster-whisper or MLX Whisper, FFmpeg later |
| UI tools | Monaco, React Flow, Mermaid, TanStack Query as needed |
| MCP | Official SDK; read-only initially |
| Storage | Local volumes/filesystem |
| DevOps | Docker Compose, GitHub Actions within free allowances |
| Tests | Vitest, Playwright, Testcontainers, labeled AI evals |
| Docs | Markdown, GitHub Pages, optional Docusaurus |

No mandatory paid API, hosting, vector DB or subscription. Pin compatible versions after reviewing official docs. Models depend on RAM, performance and license. Existing hardware, electricity, disk and internet are not free resources. Optional BYOK costs belong to user and require opt-in.

## Pinned foundation versions (BOOT-001 / INFRA-001)

- Runtime and package manager: Node.js `24.24.0` (`.node-version`, engine `>=24 <25`), pnpm `12.26.0` (`packageManager`), TypeScript `5.9.3`.
- Web and API: Next.js `16.5.1`, React `19.3.1`, Fastify `5.12.8`, Zod `4.6.7`.
- Database and queue: PostgreSQL `17.12` on Alpine Linux `3.25.0` (`infrastructure/postgres/Dockerfile`), `pgvector` `1.0.0`, Prisma / `@prisma/adapter-pg` `7.10.1`, `pg` `8.23.1`, `pg-boss` `12.41.0` (`effect` override `3.22.1`).
- Testing and quality: Vitest `4.1.12`, ESLint `10.16.0`, Prettier `3.10.2`.
