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
| DevOps | Docker Compose, GitHub Actions on free standard runners (ADR 0011) |
| Tests | Vitest, Playwright, Testcontainers, labeled AI evals |
| Docs | Markdown, GitHub Pages, optional Docusaurus |

No mandatory paid API, hosting, vector DB or subscription. Pin compatible versions after reviewing official docs. Models depend on RAM, performance and license. Existing hardware, electricity, disk and internet are not free resources. Optional BYOK costs belong to user and require opt-in.

## Pinned foundation versions (BOOT-001 / INFRA-001 / UI-001)

- Runtime and package manager: Node.js `24.24.0` (`.node-version`, engine `>=24 <25`), pnpm `12.26.0` (`packageManager`), TypeScript `5.9.3`.
- Web and API: Next.js `16.5.1`, React `19.3.1`, Tailwind CSS `4.3.5`, `clsx` `2.1.1`, `tailwind-merge` `3.7.3`, `class-variance-authority` `0.7.1`, `lucide-react` `1.85.0`, `next-themes` `0.4.6`, scoped `@radix-ui/react-{dialog,dropdown-menu,separator,slot,tooltip}`, Fastify `5.12.8`, Zod `4.6.7`.
- Database and queue: PostgreSQL `17.12` on Alpine Linux `3.25.0` (`infrastructure/postgres/Dockerfile`), `pgvector` `1.0.0`, Prisma / `@prisma/client` / `@prisma/adapter-pg` `7.9.1` (7.10.1 was replaced because its CLI failed the trust policy; see [the resolution](../reports/UI-001-prisma-trust-recommendation.md)), `pg` `8.23.1`, `pg-boss` `12.41.0` (overrides: `effect` `3.22.1`, `mysql2` `3.24.4`, `deepmerge-ts` `8.0.2`).
- Testing and quality: Vitest `4.1.12`, `@testing-library/react` `16.3.3`, `@testing-library/dom` `10.4.2`, `@testing-library/jest-dom` `6.9.1`, `jsdom` `31.0.1`, `@playwright/test` `1.65.2`, `@axe-core/playwright` `4.14.1`, ESLint `10.16.0`, Prettier `3.10.2`.
- Code index (IDX-001): `web-tree-sitter` `0.27.3` and `@vscode/tree-sitter-wasm` `0.3.1` (both MIT, WebAssembly, no install scripts), used only in the parser process. Their notices are in [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md).
