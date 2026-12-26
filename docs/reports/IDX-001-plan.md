# IDX-001 plan: code parsing and snapshot indexing

- **Task:** `IDX-001`, parsing and revision-aware indexing (Phase 07; PRD module M02, with M17 security; roadmap v0.1 "parsing").
- **Stage:** research and planning only. No application code, dependency, schema or configuration change has been made.
- **Date:** 24 December 2026.
- **Baseline:** `main` = `origin/main` = `0d7249a`. ING-003 is merged (PR #13, records PR #14), Phase 06 is recorded as complete and the checkout was clean.
- **Task branch:** `feat/idx-001-code-index`, created locally from that commit. Nothing is committed.
- **Approval:** approved on 24 December 2026 with the recommended answers to Q1–Q10 and the refinements in section 14.

## 1. Objective

After an import, Revfolio reads the snapshot's included source files and records, for each one:

- its language, line count and parse quality;
- its functions, classes, methods, interfaces and other declarations;
- its imports and exports;
- its chunks: consecutive line ranges that follow the code's structure.

The owner can then browse a repository by file and by symbol, and open the exact lines in the exact snapshot. Every record is tied to an immutable snapshot, so later phases can cite path, lines and revision.

Everything runs on the owner's computer. Imported code is parsed as text and never executed.

## 2. Scope

**In scope**

- Language detection and parser selection.
- Symbols, imports, exports, file metadata and source ranges for the first languages (decision Q2).
- Structure-aware chunks, with a line-based fallback for every other text file.
- Database tables linked to snapshots, a background job with progress, cancellation and retry.
- Incremental indexing by file content, and removal of data no snapshot uses.
- Index status, a file outline, symbol search by name and a plain-text source view.
- Limits, isolation, tests, documentation and ADR 0010.

**Out of scope**

- Embeddings, semantic search, full-text search, ranking and AI answers (RET-001).
- Resolving a call or an import to its definition in another file, and any graph (M12). Imports are stored as written.
- History, branches and comparison (HIST-001), and automatic polling (SYNC-001).
- Type checking, building, installing dependencies or running a language server.
- Syntax highlighting, Monaco and editing.

## 3. Current evidence

Verified on `0d7249a`:

| Area | What exists | Consequence |
|---|---|---|
| Files | `snapshot_files` lists every path with its Git blob SHA, `included` and a `language` guessed from the extension | Indexing reads only `included` rows; excluded and sensitive files are never opened |
| Content | Every snapshot, also ZIP and local, is a bare Git object store | One reader (`git cat-file --batch`) serves all three sources. `classifyBlobs` reads only the first 8 KiB, so a bounded full-content reader is needed |
| Protection | `snapshot_leases` block pruning, but have no reader yet; ADR 0006 requires IDX-001 to use them | The indexer and the source view take leases. A renewal function is missing |
| Jobs | Imports have claims, fencing, heartbeats, cancellation, retry without cost on shutdown, and stale recovery | The same pattern is reused for index jobs |
| Lifecycle | A re-import publishes a new snapshot and prunes the old one after 15 minutes | Index data must outlive a snapshot when its content is still used, and go when it is not |
| Deletion | Repository deletion cascades through the `app` tables | New tables hang off the same cascade |
| Deferred here | ADR 0006 Q5 deferred `.gitattributes` exclusions to IDX-001 | Decision Q8 |

**Documentation conflict:** `README.md` still says there is no ingestion or authentication. That is outdated; correcting it is included in this phase's documentation step.

## 4. Parser evaluation

### 4.1 Options

| Option | Languages | Licence | Fit |
|---|---|---|---|
| **A. `web-tree-sitter` + `@vscode/tree-sitter-wasm`** (recommended) | 16 bundled grammars (13 for programming languages), one API | MIT | WebAssembly: no native code, no install scripts, no dependencies. Tolerates syntax errors. Matches the approved stack ("Tree-sitter") |
| B. `tree-sitter` native binding + grammar packages | Same | MIT | Faster, but each package has an install script (`node-gyp-build`), which needs new `allowBuilds` entries. A crash or memory fault is native |
| C. Official grammar packages for their `.wasm` files only | Same | MIT | Works, but brings unused native sources and install scripts for every language. The files are the same (4.2) |
| D. `@ast-grep/napi` | Many | MIT | Fast, prebuilt native binaries per platform. Tree-sitter underneath, with less control over memory |
| E. TypeScript compiler, Babel, oxc | JS and TS only | Apache-2.0 / MIT | Fast and exact, but a second engine is still needed for everything else |
| F. SCIP indexers, language servers | One tool per language | Mixed | Precise references, but they generally expect the project's dependencies and configuration. That conflicts with never running imported code |
| G. Universal Ctags | Many | GPL-2.0 | Separate program to install; no syntax tree for chunking |
| H. Regular expressions | Any | — | Rejected: wrong on strings, comments and nesting |

### 4.2 Measurements (this MacBook Air M4, 16 GB, Node 24.24.0)

The candidates were installed in a scratch folder with install scripts disabled. Nothing was added to the project.

**Speed**, on this repository's 208 TypeScript files (1.90 MiB), best of three:

| Parser | Throughput |
|---|---|
| **A, parse only** | 9.1 MiB/s |
| **A, parse and visit every node** | 6.7 MiB/s |
| D `@ast-grep/napi` | 16.9 MiB/s |
| E TypeScript / Babel / oxc | 27.6 / 38.0 / 83.3 MiB/s |

A is the slowest, and fast enough: 34.3 MiB of the Python standard library (1,841 files) took 5.0 s.

**Accuracy**, comparing name, kind and starting line with a reference parser:

| Corpus | Reference | Found | False extras |
|---|---|---|---|
| This repository, against the TypeScript compiler | 1,411 symbols | 1,411 | 0 |
| Python standard library, against Python's own `ast` | 82,087 definitions | 82,084 | 0 |

- The prototype extractor covered these two languages only. The others still have to be proven.
- Two valid TypeScript files (a bare `&` in JSX text, and `typeof import("…")` as a type argument) are reported with small error regions. Their symbols were still found.

**Hostile input**, 15 constructions of up to 1 MiB each:

| Result | Detail |
|---|---|
| 14 finished | In 28 ms to 2.3 s, with up to 1.1 GB of memory |
| **C++ template nesting crashed the parser** | After 3.5 s and about 1.5 GB. The WebAssembly module aborts and cannot be used again |
| Memory cap works | With the module's memory limited to 256 MiB the same file aborted after 0.4 s; the process peaked at about 600 MB |
| A stuck parse can be killed | `SIGKILL` ended the process in 9 ms; a new one starts in about 25 ms |
| Node's `--permission` mode | Blocks reading other files, writing files and starting programs. **It does not block network connections** in Node 24 |

**Supply chain**

- Both packages of option A install under the project's `pnpm-workspace.yaml` with no policy relaxed.
- The TypeScript, Python and JavaScript grammars in the bundle are byte-identical to those in the official packages (SHA-256).
- `web-tree-sitter` 0.27.3 (14 December 2026) is published with provenance. `@vscode/tree-sitter-wasm` 0.3.1 (7 April 2026, Microsoft) is not, which is a reason to check file hashes (S9).
- Tree-sitter's repository lists no security advisories. That is not proof that there are none.
- Its documentation calls WebAssembly in Node "considerably slower" than native bindings, and does not cover untrusted input. Our own limits have to provide the safety.

### 4.3 Recommendation

**Option A, always in a separate, disposable process.** It needs no native code or install scripts, covers every candidate language through one interface, and its speed is sufficient. The crash above would hit any Tree-sitter variant, so the isolation in section 5.4 is a requirement, not an extra.

## 5. Design

### 5.1 Components

| Part | Responsibility |
|---|---|
| New package `packages/indexing` | Language detection, grammar registry, extractors, chunker, parser process and its supervisor, index job |
| `packages/database/src/code-index.ts` | Store: claims, progress, batches, publication, queries, clean-up |
| `packages/queue` | One more queue, `snapshot.index` (payload: index id only) |
| `apps/worker` | Registers the queue, takes part in shutdown and maintenance |
| `apps/api`, `apps/web` | Routes behind the existing session, origin and request guards; UI |

Reused unchanged: sessions, request security, storage ownership checks, the Git runner, the process guard, pg-boss, the repository store.

### 5.2 Flow

1. Publishing a snapshot also creates its `queued` index row, in the same transaction. The import finishes as today; indexing never delays or fails it.
2. The worker claims the index, takes a snapshot lease and renews it with each heartbeat.
3. It lists the included files and finds which contents already have results for this repository and indexer version. Those are linked, not parsed.
4. It streams the remaining blobs from `git cat-file --batch` to the parser process, one at a time, and stores results in batches.
5. When every file has a result, one transaction marks the index `ready`. Until then readers see progress, never a partial symbol list.

### 5.3 Language detection and parser selection

1. The file name and extension decide first, as in `discovery.ts`. `.tsx`/`.jsx` use the TSX or JavaScript grammar, `.ts`/`.mts`/`.cts` the TypeScript one.
2. A file with no known extension is checked for a `#!` line (Python, Node, shell).
3. No content guessing beyond that: a wrong guess is worse than a plain fallback.
4. Languages with a tested extractor are parsed. All other text files get line-based chunks and no symbols, and are shown as "not analysed".

The import's `RULES_VERSION` and stored language are not changed. An `INDEXER_VERSION` covers grammars, extractors and chunking; raising it triggers re-indexing.

### 5.4 Isolation and limits

The parser runs in a child process that the worker starts, feeds and can kill:

- started with a fixed argument list, an empty environment and `--permission`, with read access only to its own code and the grammars;
- receives file content over a pipe; never gets paths outside it, database access, credentials or Git;
- WebAssembly memory capped; process memory sampled by the worker, which kills it over the limit;
- after a crash, kill or limit, the process is replaced, that file falls back to line-based chunks with a recorded reason, and the job continues;
- replaced regularly, so memory cannot creep up.

| Setting | Default | On reaching it |
|---|---|---|
| `INDEX_MAX_FILE_BYTES` | 1 MiB | Line chunks only (`too_large`) |
| `INDEX_PARSE_TIMEOUT_MS` | 5 s per file | `timeout` |
| WebAssembly memory | 256 MiB | `memory_limit` |
| `INDEX_MAX_PROCESS_BYTES` | 768 MiB | Process killed, `memory_limit` |
| Symbols / imports and exports / chunks per file | 5,000 / 5,000 / 5,000 | Rest dropped, file marked `truncated` |
| Nesting depth of recorded symbols | 64 | Deeper ones attach to the last parent |
| Symbols per snapshot | 1,000,000 | Further files get chunks only; the index says so |
| Consecutive parser crashes | 20 | Job fails (`parser_unstable`) rather than looping |
| Index jobs at a time | 1 | Queued |

### 5.5 What is extracted

| Record | Fields |
|---|---|
| **Symbol** | kind, name, qualified name (`Class.method`), parent, signature (first line, at most 300 characters), exported or not, range |
| **Import / export** | direction, module as written, imported or exported names, default, namespace, type-only, re-export, range |
| **File** | grammar, lines, bytes, parse status (`parsed`, `partial`, `fallback`), reason, counts |

- **Kinds:** `function`, `method`, `constructor`, `class`, `interface`, `type`, `enum`, `struct`, `module`, `constant` (top level only). A language maps its own words to these, for example a Go struct to `struct`. A function assigned to a constant counts as a function.
- **Exported** is stated only where the language defines it (JS/TS `export`, Go capital letters, Java `public`). Elsewhere it is unknown, not guessed.
- **Ranges** are stored as first and last line (from 1) and as byte offsets into the Git blob. The parser reports UTF-16 positions, so they are converted and checked. Lines end at `\n`, as in Git.
- A file that is not valid UTF-8 is not parsed. It gets line chunks and the reason `not_utf8`.

### 5.6 Chunking

- Chunks follow declarations. Small neighbours are merged, and large ones are split at inner blocks, then at lines.
- Target at most 2,000 characters. In this repository the median symbol is 298 characters and 90% are under 1,541.
- Chunks never overlap and together cover every byte of the file, so nothing can go missing. Overlap for retrieval can be added at query time.
- The fallback groups whole lines to the same size. A single longer line is split at a character boundary.
- Each chunk records its range, its symbol if it has one, and the SHA-256 of its text. **The text itself is not copied into the database** (decision Q4).

### 5.7 Data model (one additive migration)

| Table | Purpose | Main constraints and indexes |
|---|---|---|
| `snapshot_indexes` | One indexing run: status, phase, progress, counts, attempt, worker, heartbeat, error, versions | FK to snapshot and repository (cascade); one active and one `ready` index per snapshot (partial unique) |
| `code_files` | The result for one content: (repository, blob SHA, grammar, indexer version) | Unique on those four; FK to repository (cascade) |
| `snapshot_index_files` | Which file of the snapshot uses which result | PK (index, file ordinal); index on the result |
| `code_symbols` | Symbols of a `code_files` row | PK (file, ordinal); parent in the same file; index on (repository, lower-case name) for prefix search |
| `code_module_refs` | Imports and exports | PK (file, ordinal); index on (repository, module) |
| `code_chunks` | Chunk ranges and hashes | PK (file, ordinal) |

- **Scope:** results are shared between snapshots of the same repository, never between repositories. Deletion and access rules stay simple.
- **Access:** every query starts from a repository's current snapshot and its `ready` index, so results cannot come from another repository or revision.
- **Grants** follow the schema's default privileges, as for ING-002 and ING-003.
- **Rollback:** the tables hold only derived data and can be dropped and rebuilt.
- **Size:** about 7 symbols per file here. Real table size is measured in testing, before a default limit is confirmed.

### 5.8 Jobs, progress, cancellation and retry

- States: `queued → running → ready`, or `failed`, `cancelled`, `superseded`. The claim, fencing token, heartbeat and stale recovery work as for imports.
- Progress counts files done of files to do, plus how many were reused.
- **Cancel** stops within 5 seconds, also during a parse, by killing the parser process. Finished results are kept for the next run.
- **Retry:** up to 3 attempts for infrastructure errors. A bad source file never fails the job. A retry continues, because stored results are found again.
- **Shutdown:** the job is handed on first, without using an attempt (the ING-003 lesson).
- A new snapshot, or deletion of the repository, stops the old snapshot's index.
- Maintenance queues an index for any current snapshot that lacks one for this indexer version. This also covers repositories imported before this phase (decision Q6).

### 5.9 Incremental updates and removal

- **Changed files** have a new blob SHA and are parsed. **Unchanged, moved or renamed files** keep theirs and are only linked again.
- **Removed files** are absent from the new snapshot's links, so they vanish from results when the new index is `ready`.
- Maintenance deletes results that no index links to and no running job is using, in small batches. Pruning a snapshot removes its index and links by cascade.

### 5.10 API and UI

| Route | Result |
|---|---|
| `GET /repositories/:id/index` | Status, progress, counts per language and parse status |
| `POST /repositories/:id/index`, `POST /indexes/:id/cancel` | Rebuild or retry; cancel |
| `GET /repositories/:id/symbols?q&kind&language&cursor` | Exact and prefix name search, paged |
| `GET /repositories/:id/files/:ordinal/outline` | Metadata, symbols, imports and exports of a file |
| `GET /repositories/:id/files/:ordinal/content?from&to` | Lines of an **included** file, at most 2,000 lines and 512 KiB per request |

- Cursors are bound to the snapshot, like the file list (`409 snapshot_changed`).
- The content route reads the blob through the existing Git runner under a lease. Excluded files are refused (`404`), so secrets stay unreadable. This is the first time the API reads repository content, hence decision Q5.
- **Repository page:** an index card with progress, cancel, retry and rebuild; a Symbols view with search and filters; file names that open a file view with outline and numbered source lines. A link can point to lines (`#L10-L20`) and shows the snapshot it belongs to.
- Source is shown as text only, with invisible and bidirectional characters made visible. Keyboard use and WCAG 2.2 AA as in earlier phases.

## 6. Files (planned)

- **New:** `packages/indexing/**`, `packages/database/src/code-index.ts`, one migration, `apps/api/src/index-routes.ts`, web route handlers, `components/repositories/{index-status,symbol-browser,file-view}.tsx`, `docs/decisions/0010-code-index.md`, tests and fixtures.
- **Changed:** `packages/ingestion/src/git.ts` (bounded content reader), `packages/database/src/repositories.ts` (queue row at publication, lease renewal), `packages/queue`, `packages/config`, the worker, API and web shell wiring, `vitest.integration.config.ts`.
- **Documentation:** `ARCHITECTURE.md`, `DATA_API.md`, `SECURITY.md`, `TECH_STACK.md`, `SETUP.md`, `.env.example`, `README.md`, memory and task records.

## 7. Risks

| ID | Risk | Control | What remains |
|---|---|---|---|
| S1 | A file exhausts memory or time | Section 5.4: size, time and memory limits, separate process | Up to 768 MiB for a short time |
| S2 | A flaw in a grammar is exploited | WebAssembly sandbox, empty environment, permission mode, no credentials | The process could still open network connections if it escaped WebAssembly |
| S3 | Imported code is executed | Parsed as text only; no build, install, plugin or project configuration is read | — |
| S4 | Extractor is slow on large or deep files | Iterative walks, no recursion, linear cost; tests at two sizes | — |
| S5 | Wrong or foreign citation | Snapshot-bound queries, byte offsets verified against the blob | — |
| S6 | Secrets shown in the source view | Only included files, session required, nothing logged | Secrets inside ordinary source files are visible to the owner |
| S7 | Spoofed or active content in the UI | Text only, characters escaped, no HTML | — |
| S8 | Database growth | Reuse, limits, clean-up; text not stored | Not part of the 50 GiB storage quota; shown in counts |
| S9 | Tampered grammar file | Exact versions, lockfile hashes, plus our own SHA-256 list checked at start | Trust in the reviewed version |
| S10 | Errors reveal content | Error codes only; no source text in logs | — |

**Cost and licences:** two MIT packages, no paid service, no network use at run time. Notices for the grammars are added to the documentation.

## 8. Acceptance criteria

| ID | Criterion |
|---|---|
| P01 | For each first-phase language, a labelled fixture set gives exactly the expected symbols, imports and exports, with kinds and lines |
| P02 | At least 99.5% of definitions found, and no false extras, against the TypeScript compiler on this repository and Python's `ast` on its standard library |
| P03 | Every stored byte range, read back from the Git blob, starts and ends at the declaration, including emoji, CRLF, a BOM and CJK text |
| P04 | A file with syntax errors keeps the symbols outside the damaged part and is marked `partial` |
| C01 | Chunks of every fixture and of 1,000 generated files cover all bytes once, in order, within the size limit |
| C02 | Unsupported languages, non-UTF-8 and over-size files get line chunks and the right reason |
| I01 | Re-importing unchanged content parses 0 files |
| I02 | Changing, adding, renaming and deleting files parses only new contents; results equal a full rebuild |
| I03 | After pruning, no result remains that no snapshot uses; no result in use is removed, also while a job runs |
| J01 | Progress never goes back within an attempt. Cancel completes within 5 s, also during a hostile parse |
| J02 | Killing the worker or the parser at any phase ends in a complete index equal to an undisturbed one. A shutdown uses no attempt |
| J03 | Readers never see a partial index; a failed index leaves the import and file list usable |
| S01 | A hostile corpus of at least 30 files, including the C++ case, finishes with recorded reasons. The worker stays responsive (no stall over 250 ms) |
| S02 | The parser process stays under 768 MiB as sampled, and the worker grows by at most 128 MiB |
| S03 | Sentinel tests show that no imported code, hook or project configuration runs. The parser process cannot read files outside its folder, write files or start programs. This does not include the network: process isolation does not prevent connections (A9; wording corrected on 25 December 2026) |
| S04 | Every new route passes the session, origin, host and input checks. Excluded files and other repositories' files are never returned |
| M01 | On this Mac, a 2,000-file, 20 MiB repository is indexed in at most 60 s, and a re-import that changes 1% of the files in at most 10 s |
| M02 | Name search and outline answer within 200 ms (95th percentile) with 500,000 symbols |
| U01 | Status, search, outline and source view work by keyboard, with 0 axe violations, for GitHub, ZIP and local repositories |
| R01 | All existing suites pass, with pnpm policies unchanged. Import duration grows by at most 5% |
| R02 | The migration applies to a copy of an existing schema, and repositories imported earlier get indexed |

M01 and M02 are targets, not measurements. If one cannot be met, that is reported with the numbers, and the target is not changed without approval.

## 9. Test strategy

- **Unit:** extractors with labelled fixtures per language, detection, position conversion, chunk properties with generated input, limits.
- **Parser process:** crash, hang, memory, garbage output and kill, with the real grammars.
- **Integration** (isolated PostgreSQL): job life cycle, crash points, incremental against full rebuild, clean-up races, deletion, upgrade.
- **Security:** hostile corpus, route matrix, sentinel files, permission checks.
- **UI and end to end:** component tests, then import, index, search and open lines on the real stack.
- **Measurements:** time, memory and table size on the owner's hardware, recorded with the corpus used.
- **Linux:** unit and parser suites in the same kind of container as ING-003.

All databases are isolated. The development database is not touched.

## 10. Implementation sequence

1. Dependencies, grammar registry with hashes, parser process and supervisor, hostile corpus.
2. Detection, extractors and chunker, language by language.
3. Migration, store, content reader and leases.
4. Index job, queue, progress, cancellation, shutdown, maintenance.
5. API routes, then UI.
6. Measurements, documentation and ADR 0010.

The isolation comes first, because the measurements show it carries the main risk. The diff is inspected and reported after steps 2 and 4.

## 11. Approval gates

As in `AGENTS.md`: stop after this plan, before testing, before review, and before fixes or publication. The migration is applied to the development database only with separate approval. Hosted CI stays inactive. RET-001 is not started.

## 12. Open technical points

To be settled during implementation and reported:

- extraction quality for Go and Java, which the prototype did not cover;
- the best WebAssembly cap: 256 MiB handled a 440 KB ordinary C++ file, and larger ordinary files need testing;
- actual table sizes and query plans.

## 13. Decisions needed

| # | Question | Recommendation | Alternative |
|---|---|---|---|
| Q1 | Parser | `web-tree-sitter` 0.27.3 and `@vscode/tree-sitter-wasm` 0.3.1, pinned, with file hashes checked | Native binding: faster, but needs install scripts allowed |
| Q2 | First languages | TypeScript, TSX, JavaScript, Python, Go, Java. The rest use the fallback and are added later, each with its own tests | Add Rust, C#, C/C++, Ruby, PHP now: more fixtures and review, and C++ is the grammar that crashed |
| Q3 | Isolation | Separate process with memory, time and permission limits | Worker thread: simpler, but a parser crash or memory growth affects the worker |
| Q4 | Chunk text | Store ranges and hashes only, and read text from Git. RET-001 decides whether search needs a copy | Store text now: simpler search later, but a second copy of the code in the database and its backups |
| Q5 | Source view | Include a plain-text view of included files, read by the API | Outline and line numbers only, with no content route |
| Q6 | Repositories imported before this phase | Index them automatically, one at a time, after the migration | Only on request |
| Q7 | Default limits | As in section 5.4 | Lower memory limit: safer for other apps, more files fall back |
| Q8 | `.gitattributes` (deferred here by ADR 0006) | Defer again to the backlog; owners can already use exclusion patterns | Honour `linguist-generated` and `linguist-vendored` now |
| Q9 | Imports and exports | Store as written, no resolving to files | Resolve relative paths for JS/TS and Python now |
| Q10 | Delivery | One task and one PR, with two internal checkpoints | Two PRs: engine first, then API and UI |

## 14. Approval and required refinements (24 December 2026)

The owner approved the plan and the recommended answers to Q1–Q10, with these refinements. Where they differ from the text above, they apply.

| # | Refinement |
|---|---|
| A1 | Parser isolation, memory limits, deadlines and bounded communication come before any extraction. |
| A2 | All six languages, Go and Java in particular, are validated before support is claimed. |
| A3 | Indexed content is reused only when blob, grammar and indexer version all match. |
| A4 | Oversized and malformed files get bounded fallback processing. |
| A5 | Chunk-count limits must agree with complete byte coverage. Content is never silently discarded. |
| A6 | Source links stay tied to their revision, also after a re-import. |
| A7 | Leases, cancellation, shutdown recovery, atomic publication and clean-up are verified under concurrent operations. |
| A8 | Source is shown as inert text, repository and snapshot boundaries are enforced, and source content is never logged. |
| A9 | The parser's remaining network risk is documented accurately. |
| A10 | Performance targets stay as approved, and actual measurements are reported. |

Implementation follows section 10, with internal reviews after steps 2 and 4. It stops before formal testing. No migration of the development database, commit, push or Phase 08.
