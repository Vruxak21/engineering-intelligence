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

No mandatory paid API, hosting, vector DB or subscription. Pin compatible versions after reviewing official docs; no versions selected in this starter. Models depend on RAM, performance and license. Existing hardware, electricity, disk and internet are not free resources. Optional BYOK costs belong to user and require opt-in.
