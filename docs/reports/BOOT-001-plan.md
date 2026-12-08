# BOOT-001 · Project initialization and monorepo plan

**Decision requested · implementation approval pending · 8 December 2026**

## 1. Executive summary

Bootstrap three independently runnable TypeScript processes in one private pnpm workspace. A static Next.js landing page, a Fastify liveness endpoint and an idle worker establish build, lifecycle and verification conventions. A contributor with Node and pnpm should be able to exercise all three with no account, credentials, containers or models. This plan follows templates/PLAN.md and the four requested project skills.

## 2. Repository and requirements

The initial `git status --short` exited 0 with empty output. The tree contains the product, design, technical and memory specifications, three ADRs, task ledgers, report templates, a local Python checker, Copilot instructions and agent profiles, Codex-compatible skills, VS Code settings, ignore rules and a historical project report. There is no application manifest, lockfile, app source, CI workflow, database or project license file.

The PRD and VISION establish local, evidence-backed engineering intelligence. ADR 0001 governs distribution and licensing direction, 0002 the modular monolith and workers, and 0003 revision-aware polling. The roadmap describes release scope. BOOT-001 delivers only its foundation. DATA_API is preliminary. UI_UX and AI_ARCHITECTURE guide future vertical slices.

**Status at approval review.** Phase 00 is complete by owner confirmation. BOOT-001 planning is complete, approval is pending and implementation has not started. Phase 02 is pending and INFRA-001 has not started. The authoritative checkout at 44a61a0 contains the untracked plan and no implementation evidence.

**Proposed handoff corrections.** CURRENT_TASK should identify BOOT-001 at implementation approval. BACKLOG should close SETUP-001, distinguish completed BOOT planning from pending approval, narrow its Compose wording to documentation and add the missing INFRA-001 entry once. COMPLETED should record Phase 00 only. STATE and HANDOFF should point to this plan, the observed setup evidence and the implementation gate. Preserve the distinction between owner confirmation and independently verified editor behavior.

## 3. Setup evidence

| Read-only probe | Observed result |
|---|---|
| `python3 scripts/check_setup.py` | Exit 0. 14 skills, no missing required files or invalid checked headers. The four requested skills were discoverable in Codex and read. Copilot discovery, editor sign-in and approval preferences were not independently exercised. |
| `sw_vers`, `uname -m` | macOS 26.6.2 (25G83), arm64 |
| `sysctl -n hw.memsize`, `vm_stat`, `df -h .` | 16 GiB installed. At sampling, 78,487 free 16 KiB pages (about 1.2 GiB, excluding reclaimable memory). 201 GiB available on a 460 GiB filesystem. |
| Git and gh version probes | Apple Git 2.50.1, GitHub CLI 2.99.0. Authentication and remotes unnecessary for bootstrap verification. |
| `node --version`, `pnpm --version` | Initial planning shell v24.15.0 and 12.26.0. Approval-review shell v26.14.0 and 12.26.0. |
| `docker --version`, `docker compose version`, `docker info` (server version only) | CLI 29.10.1, Compose v5.8.1. The earlier probe found the socket absent. At approval review the sandbox denied the probe, then an authorized read-only query returned server 29.10.1. BOOT-001 requires no running daemon. Image compatibility belongs to Phase 02. |
| Ollama client and loopback `ollama list` | Client 0.40.21. The sandbox blocked the initial loopback request. The approved local retry returned qwen2.5-coder:7b (4.7 GB) and nomic-embed-text:latest (274 MB). No inference, download or benchmark. |
| Python, uv, rg version probes | Python 3.14.5, uv 0.13.13, ripgrep 15.2.0 |

No missing mandatory bootstrap executable surfaced. Successful installation, platform binaries, app startup, tests and production builds remain implementation acceptance checks.

## 4. Recommended architecture and draft decision

**Proposed refinement of ADR 0002.** Use pnpm's workspace discovery, package filtering, parallel development scripts and topological recursive builds. Keep a single lockfile. The three apps share root tooling. Keep runtime modules local until a second real consumer establishes a contract. No initial shared runtime package is needed for a static landing page. When needed, extract a private package under packages/ with explicit exports and workspace:* references.

The web process owns rendering. Future server-side web requests cross a versioned HTTP boundary to the API. The API owns request validation and application use cases. Workers own execution and cancellation of background work. Apps never import another app's source. Future domain modules depend on interfaces and immutable revision identifiers. Composition roots inject storage, Git, Tree-sitter and model adapters. Domain code stays independent of Fastify, Next, Prisma and model SDKs.

Future Compose boundary: a private network with a pinned PostgreSQL image containing pgvector, a named database volume and a health check. API and worker use separate least-privilege roles, with pg-boss sharing the database under its own schema. Host development may publish a loopback-only DB port. Container listeners can use container interfaces while published host ports remain loopback-only. Keep native Ollama on macOS, configure a verified host route only when integrating it. Never broaden its bind implicitly. Give ingestion workers scoped volumes and resource limits. A future MCP app calls authorized read use cases. A Python transcription process receives bounded local media jobs. Create these only with their first approved feature.

## 5. Alternatives

Plain pnpm covers three processes and one dependency graph. Turborepo adds a second task graph and cache input/output configuration. Reconsider if measured repeated CI builds dominate time or multiple shared compiled packages require selective rebuilding. Remote caching would require a separate data-transfer decision. A single Next server would couple the API lifecycle to rendering and diverge from ADR 0002. Up-front domain packages and a queue-backed starter would create migration and operational obligations before the first use case.

## 6. Proposed tree

    package.json                 pnpm-workspace.yaml       pnpm-lock.yaml
    .node-version                tsconfig.base.json        eslint.config.mjs
    .prettierrc.json             .prettierignore           vitest.config.ts
    .env.example                 scripts/web.mjs
    apps/web/                    package.json, tsconfig.json, next-env.d.ts,
                                 postcss.config.mjs, app/{layout.tsx,page.tsx,globals.css}
    apps/api/                    package.json, tsconfig.json, src/{app,env,main}.ts
    apps/worker/                 package.json, tsconfig.json, src/main.ts
    tests/                       health.test.ts, env.test.ts, lifecycle.test.ts
    .github/workflows/           quality.yml

Reserve packages/* as a discovery glob. Shared configuration lives in the root today.

## 7. Dependency and compatibility matrix

**Runtime decision.** On 8 December 2026, Node 24 is Maintenance LTS through April 2028 and Node 26 is Active LTS. pnpm 12 supports both. Retain the proposed 24.x project baseline to match its service runtime, type declarations and dependency review. Before the first install, select a security-current 24.x patch for this project shell, verify the exact version, record it in .node-version and use that file in CI. Set engines.node to ">=24 <25" and packageManager to "pnpm@12.26.0". The observed Node 26 installation can coexist with the project runtime. A global runtime change or pnpm upgrade is unnecessary. [Node release schedule](https://github.com/nodejs/Release/blob/main/schedule.json) · [pnpm support matrix](https://pnpm.io/installation)

Candidates describe release lines. At implementation resolve exact stable patches within approved lines, check advisories, declared engines and strict peer resolution, then pin direct versions and lock transitives. Keep the same pins in local development and CI. Each row permits local use with zero mandatory subscription. Licenses listed are upstream direct-component licenses. Binary distributions and bundled notices need separate review.

| Component | Proposed line and purpose | Compatibility rationale | License and source |
|---|---|---|---|
| Node.js | Supported patched 24.x LTS, ESM runtime | Maintenance LTS, common denominator across Next, ESLint and future Prisma. Record exact patch in .node-version. | MIT plus bundled notices · [releases](https://nodejs.org/en/about/previous-releases) |
| pnpm | 12.26.0, workspace installer | Installed version, native macOS arm64 and Linux support. Root packageManager exact, engines.node restricted to 24.x. | MIT · [compatibility](https://pnpm.io/installation) |
| Next.js | 16.x App Router | Node ≥20.9, TS ≥5.1. Check security fixes for selected patch and React server components together. | MIT · [installation](https://nextjs.org/docs/app/getting-started/installation) |
| React and react-dom | Matching 19.3.1 patches, rendering | Match Next's peer range and keep DOM and core identical. | MIT · [React releases](https://react.dev/versions) |
| TypeScript | 5.9.x compiler | Satisfies Next and Prisma 7. Strict common base, NodeNext for services, bundler resolution and preserved JSX settings required by the selected Next version for web. | Apache-2.0 · [release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-9.html) |
| @types/node, @types/react, @types/react-dom | 24.x, 19.x, 19.x | Match runtime majors and lock against compiler. | MIT · [DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) |
| Fastify | 5.x HTTP server | Node ≥20. Factory separated from listen for injection tests. | MIT · [LTS policy](https://fastify.dev/docs/latest/Reference/LTS/) |
| Zod | 4.x environment parsing | TS 5.5+ with strict mode. Parse only owned variables. | MIT · [requirements](https://zod.dev/) |
| Tailwind CSS, @tailwindcss/postcss, postcss | Matching 4.x core/plugin, PostCSS 8.x | Official Next integration. Check native CSS binary on both target platforms. | MIT each · [setup](https://tailwindcss.com/docs/installation/framework-guides/nextjs) |
| ESLint, typescript-eslint | 10.x and compatible 8.x, flat TS rules | Node 24 supported. Select parser/plugin release declaring ESLint 10 and TS 5.9 support. Use CLI independently of next build. | MIT · [ESLint migration](https://eslint.org/docs/latest/use/migrate-to-10.0.0), [peer support](https://typescript-eslint.io/users/dependency-versions/) |
| Prettier | 3.x formatter | Standalone pinned CLI, scope checks to owned bootstrap files. | MIT · [installation](https://prettier.io/docs/install) |
| Vitest | 4.x unit/lifecycle tests | Node 20+ and compatible Vite 6+ on the v4 line. Resolve the precise Vite constraint from selected manifest. Node test environment suffices. | MIT (including Vite) · [v4 guide](https://v4.vitest.dev/guide/) |
| PostgreSQL and pgvector, future | PostgreSQL 17.x plus extension 0.8.x | Supported PG line through 2029. Match extension image to server major, architecture and digest before use. | PostgreSQL License each · [maintenance](https://www.postgresql.org/support/versioning/), [extension](https://github.com/pgvector/pgvector) |
| Prisma ORM, future | 7.x CLI, client and PG adapter pinned together | Node 24 supported. Plan ESM, explicit PG driver and parameterized SQL for vector columns represented as Unsupported. | Apache-2.0 for Prisma, MIT for node-postgres · [requirements](https://docs.prisma.io/docs/orm/reference/system-requirements), [extensions](https://docs.prisma.io/docs/postgres/database/postgres-extensions) |
| pg-boss, future | 12.x persistent jobs | Node ≥22.12, PostgreSQL ≥13. Check schema version and migration privileges on integration. | MIT · [requirements](https://github.com/timgit/pg-boss/blob/master/docs/index.md) |
| Docker Compose, future | Compose Specification, installed v5 plugin candidate | Use docker compose syntax. Validate config and actual arm64/Linux image against a running compatible Engine later. | Apache-2.0 plugin · [Compose](https://github.com/docker/compose) |

**Registry evidence.** Public npm manifests returned these candidate patches dated on or before the planning date: React and react-dom 19.3.1, TypeScript 5.9.3, Fastify 5.12.8, Tailwind and its PostCSS plugin 4.3.5, PostCSS 8.5.34, ESLint 10.16.0, typescript-eslint 8.75.0, Prettier 3.10.2, Vitest 4.1.12, Zod 4.6.7 and declaration packages for Node 24.19.4, React 19.3.3 and React DOM 19.3.0. Future candidates include Prisma 7.10.1 and pg-boss 12.41.0. Vitest declares Vite 6, 7 or 8. The typescript-eslint manifest covers ESLint 10 and TypeScript 5.9. Retain installed pnpm 12.26.0 despite a newer 12.x patch appearing in the registry. The full Next registry response timed out. Its official installation guide was accessible; confirm the exact maintained 16.x patch and its React peer before locking. These observations establish metadata compatibility, with integration and advisory checks still pending. [Vitest manifest](https://registry.npmjs.org/vitest/4.1.12) · [typescript-eslint manifest](https://registry.npmjs.org/typescript-eslint/8.75.0) · [React DOM manifest](https://registry.npmjs.org/react-dom/19.3.1)

## 8. License and cost

Keep workspace packages private. Apache-2.0 remains a candidate. Before public distribution, inventory resolved direct, transitive and bundled binary licenses, preserve notices and review incompatible or ambiguous terms. Review model weights and container layers separately at adoption. Docker Desktop has separate subscription terms. Local bootstrap requires neither Desktop nor a paid service. Future deployment must support an open-source Engine/Compose route. Hardware, storage and network remain owner-supplied. [Docker Desktop terms](https://docs.docker.com/subscription/desktop-license/)

## 9. Files affected

Create the files in section 6 and the lockfile only during approved implementation. Update README.md and SETUP.md with prerequisites, scoped commands, expected output and recovery instructions. Propose a narrow AGENTS.md Commands update after verification, retaining its policy text. Extend .gitignore only for generated TS metadata if required. Scope formatting to avoid rewriting foundation files. Keep the existing checker, editor configuration, skills and memory. Reconcile task and handoff records separately at the approved documentation gate. No schema or persisted user data changes.

## 10. Implementation sequence and gates

1. Recheck status and record baseline paths. Resolve and inspect candidate manifests, peer requirements, notices and advisories. Escalate incompatible majors for decision. Select the project runtime before dependency resolution.
2. Add root scripts, workspace globs, exact tool pins and common strict TS options. Write the three package manifests before generating the lockfile. Install with the pinned toolchain, inspect the lockfile and report the command as implementation evidence. Put output, module resolution and JSX settings in the owning package.
3. Add web shell with semantic main heading and local CSS/system fonts. Add Fastify factory, loopback start, response schema and signal shutdown. Add idle worker with one interruptible keep-alive handle, single readiness message and idempotent cleanup on SIGINT/SIGTERM.
4. Wire formatting, lint, tests and a single quality workflow. Document standalone commands and clean startup/shutdown. Inspect diff, disclose essential checks and stop for test approval.
5. Run the approved verification table, log exact commands, exits and failures, then stop for review approval. Review correctness, security, privacy and performance; seek approval before fixes, release or handoff. Commit and push require explicit permission.

## 11. Proposed command interface

These scripts do not exist yet. Root `pnpm dev` runs the three filtered dev scripts in parallel with visible process labels. Expose `pnpm dev:web`, `pnpm dev:api`, `pnpm dev:worker` for isolation. Use Node 24 watch/type stripping with erasable TS syntax and explicit .ts imports for service development; enable TS rewriteRelativeImportExtensions for emitted ESM. Production uses `pnpm build` (recursive dependency order, next build and service tsc emits), then `pnpm start:web`, `pnpm start:api`, `pnpm start:worker` independently. Web typecheck runs next typegen before tsc --noEmit so a fresh checkout works. Root quality scripts are `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test` (vitest run). SETUP will document frozen install, platform prerequisites and signal handling.

## 12. Environment contract

Use defaults for a zero-config checkout. Supply an ignored root .env as an optional local override. Launchers explicitly load that path with Node's optional env-file support before starting services, independent of package cwd. Shell variables take precedence. .env.example contains only public defaults.

| Input | Consumer and validation |
|---|---|
| WEB_PORT=3000, API_PORT=3001 | Each process validates its own decimal integer in 1–65535 before binding. Empty, nonnumeric and out-of-range values fail. Port conflicts fail visibly. |
| Bind address | Fixed 127.0.0.1 for web (explicit next dev/start hostname) and Fastify. Worker opens no socket. No team-mode override. |
| NEXT_TELEMETRY_DISABLED=1 | Web launcher sets for dev, build and start, including CI. No remote fonts, analytics or public API key variables. |
| NODE_ENV | Framework-controlled development, test or production. No database URL, queue, model credentials or API token needed. |

For invalid inputs report variable name and expected format, omit raw value and environment dumps. Keep shared TS types minimal; HTTP response and tests derive from the health contract owned by the API.

## 13. Security and privacy

GET /health returns HTTP 200 JSON {"status":"ok"} when the API can answer. Its schema permits only this field. It reveals no paths, versions, dependency state or credentials. The landing page states its local purpose and makes no claim about API readiness. Service failures affect only their process; callers can restart them independently. Startup logs contain process name, port and lifecycle state. No imports, uploads, stored records, secret-bearing endpoints or external inference. Future features must enforce workspace authorization before retrieval, pin immutable evidence, handle deletion/revocation and treat Git, archives, transcripts and tool content as untrusted. No third-party repository execution.

Use strict dependency peers, review install-script allowances individually, never grant blanket build permissions. Use synthetic inputs only in CI, read-only workflow token, full-SHA-pinned actions, no deployment, secrets, fork write tokens or external cache. Development and production smoke checks should work offline after dependencies are installed.

## 14–15. Verification strategy and acceptance criteria

All checks below are proposed. Record actual command, platform, exit code, relevant output and unrun checks during the approved test phase.

| Check | Procedure and pass condition |
|---|---|
| Workspace and install | From a fresh authorized checkout run pinned Node/pnpm, pnpm install --frozen-lockfile and pnpm -r list --depth -1. Exactly web, api and worker discovered among child packages, no peer errors, no lockfile diff. Before a commit exists use a clean temporary copy of the intended patch and identify this limitation. Repeat against the actual clone when available. |
| Development servers | Run each dev script and combined pnpm dev. GET http://127.0.0.1:3000/ returns 200 and expected heading. curl -fsS http://127.0.0.1:3001/health returns the exact JSON contract and JSON content type. Inspect listening sockets for both PIDs. Only loopback binds pass. |
| Worker lifecycle | Spawn child, await readiness with timeout, send SIGTERM, assert exit 0 within five seconds of signal delivery and no remaining child. Repeat for SIGINT. Stop combined dev process, confirm ports released and restart succeeds. |
| Quality | Run all four quality scripts individually. Require exit 0, tests discovered, health response/schema, both shutdown signals, invalid port failures and safe diagnostics covered. No existing doc reformatting. |
| Environment | Start with defaults, then custom valid ports; test empty, nonnumeric, 0 and 65536 and a port already in use. Invalid configuration exits nonzero without echoing a sentinel secret. |
| Production | pnpm build from clean outputs, start each built process and repeat HTTP/lifecycle smoke checks without Docker, Ollama or outbound runtime connections. |
| CI and cost | One standard Ubuntu job, 15-minute timeout, cancel superseded runs, no paid runners, artifacts or deploy steps. Use public-repo standard runner eligibility or verify private-account remaining allowance and enforced zero-overage spending control before enabling automatic runs. Until eligibility is confirmed, use local checks and leave hosted execution inactive. Manual hosted runs consume the same allowance. Owner account billing state unverified. Compare local and workflow commands. [GitHub billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions) |
| Preservation and repeatability | Run python3 scripts/check_setup.py, compare protected instruction/skill/editor files against baseline; separately review any approved Commands-only edit. Inspect manifests, lockfile, links, runtime configuration and startup network activity for mandatory paid integrations. A second contributor/clean CI checkout must reproduce install, build and checks using documented prerequisites alone. |

## 16. Risks and mitigations

Native Next/Tailwind binaries and pnpm build-script restrictions can yield platform-specific failures. Test macOS arm64 and standard Linux before declaring portability. Pin the working pair and review required build hooks. Keep a single CI job to bound runner cost and build concurrency on a 16 GiB host. Exact patches can age between approval and installation; recheck upstream security notices and stop if the supported intersection changes. An occupied port, missing Docker daemon or sleeping model server must never produce a false readiness claim. Separate verification of these future integrations from HTTP liveness.

## 17. Rollback

Start from a recorded clean baseline and maintain a path inventory. If bootstrap fails, stop only its processes, retain diagnostics and present the scoped diff. With approval revert only bootstrap edits and remove only identified newly generated files. Preserve user changes, skills, task memory, model files and Docker volumes. No database migration rollback is required. No destructive cleanup, reset, commit or push is authorized here.

## 18. Decisions requested

Approve the three-app workspace, root shared tooling, static web landing, exact health contract and worker lifecycle. Approve the dependency lines and patch-selection policy in section 7, including project-local selection of a patched Node 24 runtime. Confirm the account-allowance gate before activating hosted CI. The owner has resolved the status discrepancy. Apply ledger corrections only at the authorized documentation gate. License selection, container image digest and model suitability can stay open without delaying bootstrap.

## 19. Out of scope

Phase 02 owns functional Compose infrastructure, PostgreSQL and pgvector, Prisma and migrations, pg-boss integration, persistent local storage, Ollama connectivity, infrastructure readiness and integration tests. Future infrastructure rows in section 7 are research references only. Other deferred work includes authentication, ingestion, Git or Tree-sitter execution, AI inference or embeddings, MCP, transcription, dashboards, billing, hosted deployment and public release are later work. A production build here proves compilation and local startup only. No application verification result is claimed by this planning report.
