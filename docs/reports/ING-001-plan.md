# ING-001 plan: public GitHub repository import

- **Task:** `ING-001`, public repository import vertical slice (Phase 04, PRD module M01; security M17).
- **Stage:** research and planning only. No application code, dependency or schema change has been made.
- **Date:** 18 December 2026.
- **Baseline:** `main` = `origin/main` = `70f5ab2835d5213b00ed643483c7fbb3f261a6f3`.
- **Task branch:** `feat/ing-001-public-repo-import`, created from that SHA.
- **Approval:** **pending**. Implementation starts only after you approve this plan and decide the open questions in section 13.

## 1. Objective

A user pastes a public GitHub repository URL into the local web app, chooses a project, and gets a safely stored, immutable snapshot of the default branch.

The import records:

- the repository's metadata;
- the exact commit SHA;
- every file path with its blob SHA, size and inclusion or exclusion reason.

The import runs as a cancellable, retryable background job with visible progress. Repositories can be re-imported and deleted, including their storage. **No imported code is ever executed or checked out.**

This is the foundation that `IDX-001` (parsing and indexing) consumes. It reads blobs from the stored bare repository by the recorded SHA.

## 2. Scope

**In scope:**

| Area | Deliverable |
|---|---|
| URL validation | Strict canonicalizer for public `github.com` repository URLs |
| Data model | `Project`, `Repository`, `RepositorySnapshot`, `SnapshotFile`, `RepositoryImport` in the existing `app` schema, plus grants for `ei_app` |
| Git acquisition | Hardened, non-executing bare clone of the default branch into contained local storage |
| Metadata | Default branch and head SHA via `git ls-remote --symref`; optional GitHub REST metadata (section 13, Q1) |
| Discovery | File listing from the Git tree (no working tree), versioned exclusion rules, path safety |
| Jobs | pg-boss `repository.import` and `repository.delete` queues; progress, cancellation, classified retries, crash recovery |
| Management | List, detail, re-import, cancel, delete (storage and rows) |
| API | Fastify routes with JSON-schema validation and a sanitized error contract |
| Web | Server-only same-origin proxy routes, plus `/repositories` and `/repositories/[id]` pages built from existing components |
| Tests and docs | Unit, Git fixture, integration, Playwright, opt-in live GitHub; documentation and an ADR |

**Out of scope** (later tasks):

| Item | Task |
|---|---|
| Private repositories, tokens, GitHub App or OAuth | ING-002 |
| ZIP or local-folder import | ING-002 |
| Parsing, chunking, embeddings, search | IDX-001, RET-001 |
| Full history, other branches, ref selection | HIST-001 |
| Polling and incremental sync | SYNC-001 |
| Authentication and multi-user permissions | TEAM-001 (loopback single user stays the model) |
| Webhooks, OS-level sandbox profiles, content secret scanning of file bodies | later |

## 3. Current evidence

**Infrastructure to reuse:**

- PostgreSQL 17.12 with pgvector and separated roles. `ei_migrate` owns the `app` and `infra` schemas. `ei_app` has `USAGE` on `app` but **no default table privileges there yet**, so a migration must add them, mirroring `20261208190000_heartbeat_app_privileges`.
- Prisma 7.9.1 (`schemas = ["public","infra"]`; `app` must be added).
- pg-boss 12.41.0 with the `ei_queue` role and the `packages/queue` patterns: retry policy, `expireInSeconds`, graceful stop.
- `packages/storage`: a contained root under `EI_DATA_DIR`, symlink rejection, `0700` temporary directories.
- The worker's lifecycle and 4500 ms shutdown contract.
- The API's Fastify schema style.
- `packages/config` Zod environment validation.

**UI to reuse:**

- `AppShell` and the sidebar. "Repositories" is currently listed under "Coming next" in `apps/web/lib/navigation.ts`.
- `Card`, `Button`, `Badge`, `Alert`, `EmptyState`, `ErrorState`, `Skeleton` and `StatusIndicator`.
- `Sheet`, built on the already-installed `@radix-ui/react-dialog`, which also serves the delete-confirmation dialog.
- The server-only loopback adapter pattern in `apps/web/lib/api-client.ts`.

**Host:** Git 2.50.1 (Apple Git-155) at `/usr/bin/git`. The worker runs natively, so it uses the host Git.

**Decisions and documents:**

- ADR 0002: native Git, PostgreSQL, pg-boss, no new infrastructure.
- ADR 0003: revision-aware, atomic publication.
- ADR 0005: roles, storage and shutdown contracts.
- `SECURITY.md`:
  - validate GitHub URLs and protocols;
  - reject unsafe transports, SSRF targets and redirects;
  - no hooks, submodules, build scripts or execution;
  - limit CPU, disk and time;
  - ignore secrets and generated or binary files by default.
- `DATA_API.md`: entities project, repository, ref, commit, blob, snapshot, file; content distinguished from snapshot paths.

**No new npm dependency is planned.**

## 4. Alternatives and chosen approach

| Decision | Options considered | Choice and reason |
|---|---|---|
| Git acquisition | (a) checkout clone; (b) **bare clone**; (c) GitHub tarball API; (d) `isomorphic-git` | **(b) bare, single-branch clone with the system Git.** No working tree means no checkout, no smudge or clean filters, no on-disk symlinks, no case-collision or path tricks, and nothing that could run. (c) loses Git objects that HIST-001 needs and adds an API dependency. (d) adds a dependency and is slower. |
| History depth | Full default-branch history vs `--depth 1` | **`--depth 1` default** (Q2). Smallest, fastest and bounded. HIST-001 can deepen with `fetch --deepen` or `--unshallow`. |
| Discovery | Walk a checkout vs `git ls-tree -r -z --full-tree -l <sha>` | **`ls-tree`** on the immutable commit. It is exact, reproducible and needs no working tree. Binary and LFS sniffing reads only small included blobs through `git cat-file --batch`. |
| Default branch and SHA | GitHub REST vs `git ls-remote --symref` | **`ls-remote` (authoritative, no API quota).** REST metadata (description, archived, size) is optional enrichment (Q1). |
| Job transport | Ad hoc DB polling vs **pg-boss** | **pg-boss**, already approved. DB rows hold the user-visible state; pg-boss holds delivery and retry. |
| Progress delivery | SSE/WebSocket vs **polling** | **Polling** `GET /imports/:id` every 1.5 s while active. Simple, works through the existing proxy pattern; SSE can come later. |
| Snapshot publication | Overwrite files in place vs **new snapshot plus pointer swap** | **New snapshot**, published by switching `repository.currentSnapshotId` in one transaction. Readers never see a half-imported state. The previous snapshot and Git directory are removed after the swap. |
| Deletion | Synchronous API delete vs **mark `deleting` + worker job** | **Worker job.** Disk removal can be large. The repository is hidden immediately and removal is retryable and idempotent. |
| Web → API | Browser calls Fastify directly vs **same-origin Next route handlers** | **Same-origin proxies**, keeping the UI-001 rule that browsers never learn the backend origin. |

## 5. Design

### 5.1 URL validation (`packages/ingestion/src/github-url.ts`, pure)

**Accepted inputs, after trimming:**

- `https://github.com/{owner}/{repo}`, with an optional `.git` and an optional trailing `/`;
- `http://github.com/...`, upgraded to https;
- `github.com/{owner}/{repo}`;
- `www.github.com`, normalized to `github.com`.

Output: `{ owner, repo, canonicalUrl: "https://github.com/{owner}/{repo}.git", displayName }`.

Matching is case-insensitive. Duplicate detection uses the lower-cased key, and the user's original casing is kept for display.

**Owner and repository rules:**

- Owner: `^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$`.
- Repository: `^[A-Za-z0-9._-]{1,100}$`, excluding `.` and `..`, a `.git` suffix stripped once, and the name must not end in `.git` afterwards.

**Rejected, each with a specific error code:**

- another host or subdomain (`gist.`, `raw.`, `api.`, enterprise hosts);
- IP literals or a port;
- user information or credentials;
- a query or fragment;
- extra path segments (`/tree/...`, `/blob/...`, `/pull/...`), with a hint to paste the repository root;
- `ssh:`, `git:`, `file:` and other schemes;
- IDN or Unicode hosts, control characters, whitespace inside the value;
- input longer than 2048 characters.

**SSRF:** the host is a constant (`github.com`) and never derived from the input.

### 5.2 Data model (Prisma, `app` schema, one forward migration)

| Table | Key fields |
|---|---|
| `projects` | `id` uuid, `name` (1–80, unique case-insensitive), `created_at`, `updated_at` |
| `repositories` | `id` uuid, `project_id` → projects (`RESTRICT`), `provider` (`github`), `owner`, `name`, `owner_key`/`name_key` (lower-cased), `canonical_url`, `default_branch`, `description?`, `archived?`, `remote_size_kb?`, `status` (`pending`, `importing`, `ready`, `failed`, `deleting`), `current_snapshot_id?`, `storage_id` (random uuid, never derived from input), `created_at`, `updated_at`. Unique (`project_id`, `provider`, `owner_key`, `name_key`) |
| `repository_snapshots` | `id`, `repository_id` (cascade), `commit_sha` (40 hex), `ref_name`, `rules_version`, `file_count`, `included_count`, `excluded_count`, `included_bytes`, `created_at`, `published_at?`. Unique (`repository_id`, `commit_sha`, `rules_version`) |
| `snapshot_files` | `snapshot_id` (cascade), `path` (UTF-8, ≤ 4096 bytes), `blob_sha`, `mode` (`100644`, `100755`, `120000`, `160000`), `size_bytes`, `included` bool, `exclusion_reason?` enum, `language?` (extension class). Primary key (`snapshot_id`, `path`) |
| `repository_imports` | `id`, `repository_id` (cascade), `status` (`queued`, `running`, `succeeded`, `failed`, `cancel_requested`, `cancelled`), `phase` (`queued`, `resolving`, `cloning`, `discovering`, `publishing`, `done`), `progress_percent` 0–100, `received_bytes`, `files_discovered`, `attempt`, `max_attempts`, `error_code?` (enum), `error_message?` (sanitized, ≤ 500 chars), `commit_sha?`, `boss_job_id?`, `requested_at`, `started_at?`, `heartbeat_at?`, `finished_at?` |

**Integrity:**

- At most one active import per repository, enforced by a partial unique index on `repository_id` where the status is `queued`, `running` or `cancel_requested`.
- Indexes on `repositories(project_id)`, `repository_imports(repository_id, requested_at desc)` and `snapshot_files(snapshot_id, included)`.

**Grants:**

- The migration grants `ei_app` `SELECT, INSERT, UPDATE, DELETE` on the new `app` tables.
- It sets `ALTER DEFAULT PRIVILEGES FOR ROLE ei_migrate IN SCHEMA app`.
- No DDL rights for `ei_app`.
- Prisma `schemas` gains `app`.

**Migration safety:**

- Additive only, with no change to existing tables.
- Tested on a disposable database.
- Rollback before release is a forward drop migration on a disposable database. Your development database is migrated only by your own `pnpm db:migrate:deploy`.

### 5.3 Storage layout

```
EI_DATA_DIR/repositories/<storage_id>/<snapshot_commit_sha>.git   (bare clone)
EI_DATA_DIR/repositories/tmp/<import_id>-<random>/                 (in-progress clone, 0700)
```

**Lifecycle:**

- Clones go to `tmp` on the same filesystem, then are renamed atomically into place after verification.
- Both the published path and the temporary path come only from server-generated UUIDs and SHAs, never from repository names.
- **Storage package extension:** contained directory operations, namely `reserveDirectory`, `promoteDirectory` and `removeDirectoryTree`.
- Every one of those operations revalidates `realpath` containment and refuses a symlinked root or component. Removal uses `rm` with `recursive: true` only on a verified contained path.
- **Startup sweep:** the worker removes `tmp` entries that belong to no active import and are older than 1 hour.

### 5.4 Safe Git execution (`packages/ingestion/src/git.ts`)

**Process:**

- `child_process.spawn` with an argument array, never a shell, and a fixed binary path resolved once at startup.
- **Version gate:** Git ≥ 2.50.1. Older Git fails the import with `git_unsupported` and names the version found.
- Detached process group. Cancellation and timeouts send SIGTERM to the group, then SIGKILL after 3 s.
- `nice` priority 10 where available.

**Environment** (allowlist, not inherited):

- `PATH` (minimal), `HOME` = an empty temporary directory, `LANG=C`;
- `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`;
- `GIT_TERMINAL_PROMPT=0`, `GIT_ASKPASS=/usr/bin/false` (or equivalent), `SSH_ASKPASS` unset;
- `GIT_ALLOW_PROTOCOL=https`, `GIT_LFS_SKIP_SMUDGE=1`, `GIT_NO_REPLACE_OBJECTS=1`;
- optional `HTTPS_PROXY`/`NO_PROXY` passed through only if you set them (Q6).

**Per-command `-c` settings:**

- `protocol.allow=never`, `protocol.https.allow=always`;
- `http.followRedirects=false`;
- `core.hooksPath=/dev/null`, `core.fsmonitor=false`;
- `transfer.fsckObjects=true`, `fetch.fsckObjects=true`;
- `submodule.recurse=false`, `core.symlinks=false`;
- `credential.helper=` (empty);
- `http.lowSpeedLimit=1000`, `http.lowSpeedTime=60`.

**Commands** (the only ones used):

```
git ls-remote --symref -- https://github.com/o/r.git HEAD
git clone --bare --single-branch --branch <default> --depth 1 --no-tags --progress -- <canonicalUrl> <tmpdir>
git -C <dir> rev-parse --verify <sha>^{commit}
git -C <dir> ls-tree -r -z --full-tree -l <sha>
git -C <dir> cat-file --batch            (bounded reads of small included blobs for binary/LFS sniff)
```

**Guarantees:**

- No `checkout`, `submodule`, `lfs`, `fetch` against other remotes, or `config` writes from repository content.
- A bare clone writes no working tree, and hooks are never transferred by Git.
- The clone is verified to have produced the SHA that `ls-remote` returned. A mismatch means a ref moved during the clone: retry once, then fail with `ref_changed`.

**Limits** (configurable; defaults proposed in Q3):

| Limit | Default |
|---|---|
| Clone wall time | 10 min |
| On-disk clone size, checked every 2 s by a bounded directory walk | 2 GiB |
| Minimum free disk headroom before starting | 5 GiB |
| Tree entries | 200,000 |
| Per-file inclusion size | 1 MiB |
| Path length | 4,096 bytes |

Exceeding a hard limit stops the job with a specific `error_code` and removes the temporary directory.

### 5.5 File discovery and exclusion rules (`packages/ingestion/src/discovery.ts`, pure, `RULES_VERSION = 1`)

Every tree entry is recorded with exactly one outcome. The first matching rule wins, in this order:

1. **Unsafe path:** `invalid_path`. Covers non-UTF-8 bytes (decoded with `fatal: true`), control characters, absolute paths, a `..` component, or a path longer than 4096 bytes. Git fsck already rejects `.git` components.
2. **`submodule`:** mode `160000`. Never fetched.
3. **`symlink`:** mode `120000`. The target is not stored.
4. **`sensitive`:**
   - `.env` and `.env.*`, except `.env.example`, `.env.sample` and `.env.template`;
   - `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.keystore`, `*.jks`;
   - `id_rsa*`, `id_ed25519*`, `.npmrc`, `.pypirc`, `.netrc`, `credentials*.json`, `secrets.*`.

   The file's content is never read or stored.
5. **`vendored_or_generated` directories:** `node_modules`, `vendor`, `bower_components`, `dist`, `build`, `out`, `target`, `.next`, `.nuxt`, `coverage`, `__pycache__`, `.venv`, `venv`, `.gradle`, `.terraform`, `Pods`.
6. **`lockfile_or_minified`:** `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `Cargo.lock`, `poetry.lock`, `composer.lock`, `Gemfile.lock`, `*.min.js`, `*.min.css`, `*.map`.
7. **`binary_extension`:** images, audio and video, archives, fonts, PDF and Office files, executables and libraries, `.class`, `.jar`, `.wasm`, `.pyc`, databases.
8. **`too_large`:** size over 1 MiB.
9. **`lfs_pointer`:** the content starts with `version https://git-lfs.github.com/spec/v1`.
10. **`binary_content`:** a NUL byte in the first 8 KiB.
11. Otherwise **included**, with an extension-based `language` class (no parsing).

Paths are matched component-wise and case-insensitively for directory and file rules. Rules 9 and 10 are the only ones that read content, and only for entries that survived rules 1–8. `.gitattributes` `linguist-generated` and `linguist-vendored` are deferred (Q5).

### 5.6 Jobs, progress, cancellation and retries

**Queues:**

- `repository.import`: `localConcurrency` `IMPORT_CONCURRENCY` (default 1), `retryLimit: 2`, exponential backoff starting at 30 s, `expireInSeconds` = clone timeout + 300, `singletonKey` = repository id.
- `repository.delete`: `retryLimit: 5`, idempotent.

**Import state machine:**

```
queued → running(resolving → cloning → discovering → publishing) → succeeded
       ↘ cancel_requested → cancelled
running → failed (permanent) | queued (transient, attempts remain) | failed (retries exhausted)
```

**Progress:**

- Git `--progress` stderr is parsed for `Receiving objects: N%` and `Resolving deltas: N%`. Cloning is mapped to 5–70 %, discovery to 70–95 % (by entries processed) and publishing to 95–100 %.
- DB updates are throttled to at most one per second. Raw Git output is never stored or sent to the client.

**Cancellation:**

- `POST /imports/:id/cancel` sets `cancel_requested`.
- The worker checks the database every second (and between discovery batches). On cancellation it kills the process group, removes the temporary directory, marks the import `cancelled` and leaves the previously published snapshot intact.
- A queued job is cancelled through pg-boss before it starts.

**Error classes:**

| Class | `error_code` values |
|---|---|
| Permanent, no retry | `invalid_url`, `not_found_or_private`, `git_unsupported`, `too_large`, `too_many_files`, `disk_space`, `integrity_failed`, `cancelled` |
| Transient, retry | `network`, `timeout`, `ref_changed` (once), `rate_limited` (REST only) |

Messages are fixed strings mapped from codes. Raw stderr, URLs with credentials and stack traces never reach the API.

**Crash recovery:**

- A `running` import whose `heartbeat_at` is older than 2 minutes, with no live pg-boss job, is reset by the worker's startup reconciler: to `queued` if attempts remain, otherwise to `failed`.
- Temporary directories are swept as described in section 5.3.

**Deletion:**

- `DELETE /repositories/:id` sets `deleting`, cancels any active import and enqueues `repository.delete`.
- The worker removes `repositories/<storage_id>` and then the rows (the cascade covers snapshots, files and imports). The operation is idempotent if repeated.
- Deleting a project is allowed only when it has no repositories (`409` otherwise).

### 5.7 API (Fastify, loopback, schema-validated)

| Method and path | Result |
|---|---|
| `GET /projects` | List with repository counts |
| `POST /projects` `{name}` | `201`; `409` on duplicate name |
| `DELETE /projects/:id` | `204`; `409` if not empty |
| `GET /projects/:id/repositories` | List with status and latest import summary |
| `POST /projects/:id/repositories` `{url}` | `202` `{repository, import}`; `400 invalid_url` with a specific reason; `409 duplicate` with the existing id |
| `GET /repositories/:id` | Metadata, current snapshot summary, latest import |
| `GET /repositories/:id/files?cursor&limit≤500&filter=included\|excluded\|all` | Keyset-paginated current-snapshot files with reasons |
| `POST /repositories/:id/imports` | `202` re-import; `409` if an import is already active |
| `GET /imports/:id` | Status, phase, percent, counts, error code and message |
| `POST /imports/:id/cancel` | `202`; `409` if already finished |
| `DELETE /repositories/:id` | `202` |

**Common rules:**

- UUID path validation.
- `additionalProperties: false` on bodies.
- Body limit of 16 KiB.
- Errors use one shape, `{error: {code, message}}`.
- No database or file-system paths in responses.

The API keeps its existing loopback binding.

### 5.8 Web

**Same-origin route handlers** under `apps/web/app/api/projects/**`, `api/repositories/**` and `api/imports/**`:

- They are `server-only` and reuse the UI-001 loopback origin resolution and limits: no redirects, timeouts and bounded bodies.
- **Mutating requests require all of:**
  - `Content-Type: application/json`;
  - an `Origin` header (or `Sec-Fetch-Site: same-origin`) that matches the request host;
  - a `Host` header on the loopback allowlist.

  This blocks cross-site and DNS-rebinding requests against the local server. Responses are `no-store`.

**Pages:**

- **`/repositories`:**
  - a project selector, with a "Create project" dialog;
  - an import form (URL field, inline validation mirroring the server rules, submit);
  - a repository list showing status badges and active progress;
  - an empty state.
- **`/repositories/[id]`:**
  - metadata (owner/name, link to GitHub, default branch, short and full commit SHA, imported time);
  - an import progress panel with phase, an accessible `progressbar`, live-region updates, and Cancel;
  - an import history;
  - a file table, included or excluded, with reasons, paginated;
  - Re-import;
  - Delete, behind a confirmation dialog that requires typing `owner/name`.

**Navigation:** "Repositories" moves from "Coming next" to the primary navigation. The Overview empty state links to the import.

**Accessibility:** WCAG 2.2 AA, consistent with UI-001:

- labels, error association and focus management;
- keyboard operation and reduced motion;
- polling paused while the tab is hidden.

## 6. Files (planned)

| Area | Files |
|---|---|
| New package | `packages/ingestion/` (`github-url.ts`, `git.ts`, `discovery.ts`, `progress.ts`, `errors.ts`, `import-job.ts`, `delete-job.ts`, `index.ts`, `package.json`, `tsconfig.json`) |
| Database | `packages/database/prisma/schema.prisma` (add `app` schema and models); `migrations/<ts>_ing_001_repository_import/migration.sql`; `src/index.ts` (repository data-access functions) |
| Queue | `packages/queue/src/index.ts` (import and delete queues, send, cancel, work registration) |
| Storage | `packages/storage/src/index.ts` (contained directory operations) |
| Config | `packages/config/src/index.ts` (`IMPORT_*` limits, `GIT_BINARY` optional, `IMPORT_CONCURRENCY`) |
| API | `apps/api/src/app.ts` and new `apps/api/src/routes/{projects,repositories,imports}.ts`; `main.ts` wiring |
| Worker | `apps/worker/src/main.ts` (register handlers, reconciler, temp sweep) |
| Web | `apps/web/app/repositories/{page.tsx,[id]/page.tsx}`, `apps/web/app/api/{projects,repositories,imports}/**/route.ts`, `apps/web/lib/backend-proxy.ts` (shared, from `api-client.ts`), `apps/web/components/repositories/*`, `apps/web/lib/navigation.ts`, `apps/web/app/page.tsx` (empty-state link) |
| Tests | `tests/ingestion-url.test.ts`, `tests/ingestion-discovery.test.ts`, `tests/ingestion-git.test.ts` (local fixture repositories), `tests/repository-api.test.ts`, `tests/web-repository-proxy.test.ts`, `tests/web/repositories.test.tsx`, `tests/e2e/ing-001.spec.ts`, `tests/infrastructure.test.ts` additions (or `tests/ingestion-integration.test.ts`), `tests/ingestion-live-github.test.ts` (opt-in) |
| Docs | `docs/decisions/0006-repository-import.md`, `DATA_API.md`, `SECURITY.md`, `ARCHITECTURE.md`, `TESTING.md`, `SETUP.md`, `.env.example`, task and memory files, `docs/reports/ING-001-*.md` |

## 7. Security, privacy, resource and licence risks

| Risk | Mitigation | Verified by |
|---|---|---|
| Code execution from repository content (hooks, filters, LFS, submodules, `core.fsmonitor`, checkout) | Bare clone, no checkout, isolated config and environment, hooks path `/dev/null`, LFS smudge off, no submodule recursion | A fixture with a `.gitattributes` filter, plus a hostile `GIT_CONFIG_GLOBAL` and system config that would write a marker file. Test asserts no marker. |
| Known Git client CVEs | Version gate ≥ 2.50.1; fsck on transfer | Version-gate unit test |
| SSRF and redirects | Constant host, https only, `http.followRedirects=false`, `GIT_ALLOW_PROTOCOL=https`, no user-controlled host or port | URL table tests; argument and environment snapshot test |
| Path traversal and storage escape | Server-generated directory names, contained-directory API, realpath and symlink checks | Storage tests with symlinked components |
| Disk exhaustion or slow-loris remote | Size polling, wall-clock and low-speed limits, free-space precheck, concurrency 1 | Fixture tests with a reduced limit |
| Secrets inside imported repositories | Sensitive-path rule; such content is never read; nothing logged | Discovery tests |
| Credential leakage | Public only; credential helper empty; URLs with user information rejected; sanitized errors | Tests; log review |
| Local CSRF and DNS rebinding against the mutating API | JSON-only, Origin/Sec-Fetch-Site and Host checks in the Next proxies; Fastify loopback-only; no CORS | Proxy tests for cross-origin, wrong host, form content type |
| Untrusted metadata rendered in the UI (description, paths) | React text rendering only, no HTML or Markdown rendering in ING-001 | Component test with HTML-like names |
| External data transfer | Only the public repository identifier goes to `github.com` over Git (and REST if Q1 = yes). No telemetry. | Code review; environment test |
| Zero cost | GitHub public anonymous access only; no paid service; no new dependency | Dependency diff |

**Residual risk:** no OS-level sandbox (seatbelt or namespaces) around Git; recorded as a limitation and future hardening. The licences of imported repositories are not evaluated, because the content is stored locally for the user's own analysis.

## 8. Acceptance criteria (measurable)

| ID | Criterion | Measure |
|---|---|---|
| I01 | URL validator accepts the documented forms and rejects every listed unsafe form with its specific code | ≥ 60-case table test, 100 % pass |
| I02 | Migration is additive; `ei_app` has DML but no DDL on new tables; existing heartbeat tables unaffected | Integration test on a disposable database; `migrate deploy` from `main` and from empty |
| I03 | Import of a fixture repository produces exactly one published snapshot whose commit SHA equals `ls-remote`, and whose file rows equal `git ls-tree` (count and every path/blob/mode/size) | Fixture test, exact comparison |
| I04 | No imported code executes and no working tree exists | Hostile-config and filter fixture: marker absent; clone directory is bare (`core.bare=true`, no work tree) |
| I05 | Exclusion rules: each of the 11 outcomes appears for the designed fixture entries, with exactly one reason per file | Fixture plus unit tables, 100 % |
| I06 | Progress reaches 100 on success, is monotonic, and DB updates are at most 1 per second | Progress-parser unit tests; integration observation |
| I07 | Cancellation during cloning stops the Git process group, removes the temporary directory, marks `cancelled`, and keeps any prior snapshot | Integration: ≤ 5 s from request to process exit; temporary directory absent |
| I08 | Transient failure retries up to the limit with backoff; permanent failures do not retry | Injected-failure tests counting attempts |
| I09 | Limits enforced: size, entries, time and file size each stop with the documented code and clean up | Fixture tests with reduced limits |
| I10 | Crash recovery: a stale running import is reconciled; orphan temporary directories are swept | Integration test killing the worker mid-import |
| I11 | Re-import publishes atomically: readers see the old snapshot until the swap, never a mix | Concurrent-read integration test |
| I12 | Deletion removes storage and all rows (repository, snapshots, files, imports) and is idempotent | Integration: path absent, row counts 0, repeat succeeds |
| I13 | Duplicates return `409` with the existing id; one active import per repository is enforced by the DB | API and DB tests |
| I14 | API: all endpoints schema-validated, unified errors, no internal paths, URLs or stack traces in any response | API tests; response-body scan |
| I15 | Web proxies reject cross-origin, wrong-host and non-JSON mutations and never expose the backend origin to the client bundle | Proxy tests; sentinel build 0 hits |
| I16 | UI: import, progress, cancel, re-import, file list, delete with confirmation all work end to end | Playwright against the real stack with a local fixture remote seam (test-only) |
| I17 | Accessibility: axe 0 violations on new pages and states; keyboard-only flow; progress announced | Playwright plus axe; component tests |
| I18 | Real public GitHub import works | Opt-in live test (`ING_LIVE_GITHUB=1`) on a tiny public repository, e.g. `octocat/Hello-World`; run during the testing stage with your approval |
| I19 | Regression: existing suites stay green (unit 119, UI 31, formal 9, Playwright 17, integration 20) plus the new tests; build, typecheck, lint, format, audit, setup pass; frozen install passes all pnpm policies | Full run in a fresh copy |
| I20 | Security review: no High findings open; secret scan clean except documented false positives | Review report |
| I21 | Documentation: ADR 0006, `DATA_API`, `SECURITY`, `TESTING`, `SETUP`, `.env.example` updated; memory current | Review |

**Performance targets** (measured, not promised; recorded in the testing report):

- Discovery of a 10,000-file fixture in ≤ 30 s.
- Cancellation latency ≤ 5 s.
- `GET /imports/:id` p95 ≤ 50 ms locally.

## 9. Test strategy

**Unit (no infrastructure):**

- URL table, discovery rules, progress parser, error classification.
- Git argument and environment construction (snapshot), version gate.
- Storage directory operations, API handlers with a fake data layer, proxy guards.

**Git fixtures:**

- Built at test time with the local Git in temporary directories: a normal repository, symlinks, a gitlink, an LFS pointer, large and binary files, secrets, vendored directories, non-UTF-8 and HTML-like names, and a filter attribute.
- Cloned through a **test-only remote seam** that accepts `file://` fixture paths. The seam is constructed only by tests, and is unreachable from the API or the validator (which still only accepts github.com).
- Hostile `GIT_CONFIG_GLOBAL` and system-config fixtures prove isolation.

**Integration (isolated Compose, existing harness):**

- Migration and grants, then the full import job through pg-boss.
- Cancel, retry, crash recovery, atomic re-import, deletion, the duplicate and active-import constraints.

**Web:** component tests for the form, progress, file table and dialog; Playwright for the full flow and axe.

**Live (opt-in):** one real public GitHub import, run only with your approval during testing.

**Conditions A, B and C** for the ordinary suite, and fresh frozen install verification, as in UI-001.

**Rollback:** the work is on a branch with additive code. The migration is reversible on disposable databases. The feature can be hidden by removing the navigation entry and not registering queues. No existing data changes.

## 10. Implementation sequence (within the approved scope)

1. `packages/ingestion` pure modules (URL, rules, progress, errors) with unit tests.
2. Storage directory operations, then the safe Git runner and fixtures.
3. Schema, migration and grants, then the data-access layer.
4. Queues and worker handlers (import, delete, reconciler, sweep).
5. API routes.
6. Web proxies and pages.
7. Documentation and ADR.
8. Stop and report: the diff, plus the essential checks run during implementation.

## 11. Workflow and approval gates

As in `AGENTS.md`:

1. **Plan approval (now).**
2. Implement and report the diff → **STOP**.
3. Testing stage with exact commands and results → **STOP**.
4. Review: correctness, security, privacy, performance → **STOP**.
5. Fixes, if approved.
6. Documentation and memory.
7. Publication under `GIT_WORKFLOW.md` at the approved checkpoint: feature PR, then a completion-record PR.

Owner visual approval of the new pages is part of acceptance, with screenshots provided.

## 12. Estimated size

About 2,500–3,500 lines including tests, mostly new files. No new dependencies. One additive migration.

## 13. Open questions (owner decisions)

| # | Question | Recommendation |
|---|---|---|
| Q1 | Use the anonymous GitHub REST API (`GET /repos/{o}/{r}`, 60 requests/hour per IP) for description, archived flag and a pre-clone size check? | **Yes, optional.** On rate limit or failure, continue with `ls-remote` only and enforce size during the clone. |
| Q2 | Clone depth for ING-001 | **`--depth 1`** (latest default-branch commit); HIST-001 deepens. |
| Q3 | Limits: clone timeout 10 min, clone size 2 GiB, free headroom 5 GiB, 200,000 entries, 1 MiB per file, import concurrency 1 | **Accept these defaults**; all configurable in `.local/infra.env`. |
| Q4 | Projects in the UI: explicit project create and select, or one auto-created "Default project" | **Explicit, minimal**: selector plus create dialog, auto-selecting the only project. Deleting a project requires it to be empty. |
| Q5 | Honour `.gitattributes` `linguist-generated` and `linguist-vendored` in rules v1? | **Defer** to IDX-001; keep v1 path-based and deterministic. |
| Q6 | Pass `HTTPS_PROXY`/`NO_PROXY` through to Git when set? | **Yes**, pass through if present; never log the values. |
| Q7 | Minimum Git version | **2.50.1** (matches the host; covers the 2024–2025 clone-time CVEs). Older Git fails with a clear message. |
| Q8 | Keep the previous snapshot's Git directory after a successful re-import? | **No.** Delete it after the atomic swap (history comes in HIST-001). |
