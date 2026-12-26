# IDX-001 — Code parsing and snapshot indexing: implementation report

**Status: implementation complete; formal testing not started.**

| | |
|---|---|
| Date | 25 December 2026 |
| Branch | `feat/idx-001-code-index`, from `main` `0d7249a` |
| Committed | Nothing |
| Plan and decisions | [IDX-001-plan.md](./IDX-001-plan.md), sections 13 and 14 |
| Decision record | [ADR 0010](../decisions/0010-code-index.md) |

## 1. Summary

After an import, Revfolio indexes the snapshot in the background. The owner can then:

- follow, cancel and repeat indexing on the repository page;
- search functions, classes, types and other declarations by name;
- open an included file with its outline and numbered source, and link to exact lines of that exact revision.

TypeScript, TSX, JavaScript, Python, Go and Java are analysed. Other files are listed as not analysed and get line-based chunks. Embeddings, semantic or full-text search and AI answers are not part of this.

## 2. What changed

| Area | Change |
|---|---|
| New package `packages/indexing` | Grammar registry with hashes, message framing, parser process and supervisor, answer checks, language rules, chunkers, detection, index job |
| Database | Migration `20261224190000_idx_001_code_index` (six tables); `code-index.ts`; `publishSnapshot` queues the index; deletion and re-import end running indexes; lease renewal; pruning locks before it looks for leases |
| Ingestion | `git.ts`: `streamBlobs`, now also used by `classifyBlobs`. `resolveGitBinary` moved here from the worker, so the API can use it |
| Queue, worker | Queue `snapshot.index`, one job at a time; hand-over at shutdown; maintenance for missing, stale and unused data |
| API | `index-routes.ts`, `source-reader.ts` |
| Web | Six proxy handlers, index card, symbol search, file view, links in the file list. A link to source lines survives unlocking |
| Settings | `INDEX_MAX_FILE_BYTES`, `INDEX_PARSE_TIMEOUT_MS`, `INDEX_MAX_PARSER_BYTES`, `INDEX_MAX_PROCESS_BYTES`, `INDEX_MAX_SYMBOLS`, `INDEX_MAX_ATTEMPTS` |

**Dependencies:** `web-tree-sitter` 0.27.3 and `@vscode/tree-sitter-wasm` 0.3.1. The lockfile gains exactly these two. The supply-chain policies are unchanged, and `pnpm audit` reports nothing.

## 3. Refinements

| # | How it is met | Checked by |
|---|---|---|
| A1 | The process, its limits and its messages were built and tested before any extraction | `idx001-parser-process` (36 tests) |
| A2 | Each language compared with its own parser (section 4) | `idx001-extraction`, `verification/idx-001` |
| A3 | Reuse needs the same repository, blob, grammar and version | Pipeline: "never reuses a result of another…" |
| A4 | A streaming line chunker with constant memory; a reason per file | `idx001-chunks` (24 MiB inputs), pipeline |
| A5 | Chunks grow for very large files; coverage is checked in the worker and by the tests; cut lists report the full count | `idx001-chunks` (1,000 generated files) |
| A6 | The snapshot id is part of every link and route; `410` once it is pruned | API, UI, browser and pipeline tests |
| A7 | Killed at several moments, shut down, cancelled, re-imported, deleted, pruned and cleaned up during runs | `idx001-pipeline` (30 tests) |
| A8 | Text only; hidden characters escaped; other repositories, snapshots and excluded files refused; log lines searched for names and text | API, UI, browser and pipeline tests |
| A9 | ADR 0010 and `SECURITY.md` state it. A test shows that a connection is allowed | `idx001-parser-process` |
| A10 | Section 5 | — |

## 4. Accuracy

Declarations were compared by kind, name and first line, and for Go and Java also by whether they are exported.

| Language | Reference | Files | Declarations | Found | False extras | Imports found |
|---|---|---|---|---|---|---|
| Go | `go/parser`, Go 1.27.5 standard library | 6,837 | 293,991 | 293,982 | 0 | 27,193 of 27,193 |
| Java | `javac`, JDK 21 sources (selected modules) | 4,563 | 90,331 | 90,331 | 0 | 28,614 of 28,614 |
| Python | `ast`, Python 3.14 standard library | 1,842 | 84,736 | 84,679 | 55 | 13,426 of 13,426 |
| JavaScript | TypeScript compiler, npm packages | 4,304 | 62,844 | 62,844 | 0 | 13,973 of 13,974 |
| TypeScript, this repository | TypeScript compiler | 179 | 2,000 | 2,000 | 0 | 774 of 774 |
| TSX, this repository | TypeScript compiler | 47 | 299 | 299 | 0 | 269 of 269 |
| **TypeScript, npm packages** | TypeScript compiler | 3,798 | 55,543 | **54,005 (97.2%)** | 127 | 8,367 of 8,367 |

- **Python:** every difference is in one file that is marked partial. Its class was not recognised, so 55 methods appear as functions.
- **TypeScript in npm packages is below 99.5%.** The published grammar does not know variance annotations (`<out A>`) and some `import("…")` types. 317 of the 3,798 files contained errors; `effect` alone accounts for about half. They are marked partial. Criterion P02 names this repository, where the result is 100%, but users can meet the gap.
- Go skipped two files with more than 5,000 symbols, which the index cuts by design.
- Go, Java and Python can be repeated with `verification/idx-001/`. The TypeScript comparison for this repository is part of the unit suite.

## 5. Measurements

MacBook Air M4, 16 GB, PostgreSQL in Docker Desktop, real source code from the corpora above.

| Criterion | Target | Measured |
|---|---|---|
| M01 full index, 2,000 files, 20 MiB | 60 s | **4.8–4.9 s** (49,100 symbols) |
| M01 re-import with 1% changed | 10 s | **0.3 s**, 20 files parsed |
| I01 unchanged re-import | 0 parsed | **0 parsed**, 0.1 s |
| M02 name search, 95th percentile, 539,891 symbols | 200 ms | **2.0–2.3 ms**; slowest filter combination 140 ms |
| M02 outline, 95th percentile | 200 ms | **2.0 ms** (database part) |
| S01 worker stall, 37 hostile files | 250 ms | **20 ms** |
| S02 parser process, highest sample | 768 MiB | **365 MiB** (1 MiB hostile files) |
| S02 worker growth | 128 MiB | **20 MiB** for M01; **85 MiB** for 222 MiB of source |
| 19,216 files, 222 MiB, 539,891 symbols | — | 55 s; index tables about 200 MiB |

- The first version grew the worker by up to 165 MiB on the large corpus. Smaller batches brought that to 85 MiB, for about 9% more time.
- M02 was measured in the store. The browser adds the API and the proxy.

## 6. Problems found on the way

| Found by | Problem | Fix |
|---|---|---|
| Pipeline test | Deadlock between storing results and deleting a repository | The repository row is always locked first; tested at 12 moments |
| Internal review after step 2 | A parser that died for an outside reason would have marked an innocent file for good | One retry in a new process |
| Reference comparison | Constructors of unnamed JavaScript classes were methods; Python's `type(x).y = z` was a type alias; chained constants were missed | Fixed, with tests |
| Measuring batch sizes | With a raised size limit, a file above the read batch would have been treated as too large | Fixed, with a test |

The internal review after step 4 covered lock order, fencing, clean-up and logging, and found nothing further.

## 7. Differences from the plan

- **File routes include the snapshot:** `/repositories/:id/snapshots/:snapshotId/files/:ordinal[/content]` (refinement A6).
- **Twenty crashes in a row** no longer fail the job outright. The parser is checked with a trivial file; only if that fails too does the job stop. Otherwise twenty hostile files could prevent an index.
- **No database index on imported modules:** nothing queries them yet.
- **Three more settings** than the plan listed: parser memory, symbols per snapshot and attempts.

## 8. Checks run

| Check | Result |
|---|---|
| Build, typecheck, lint, format, setup check, `git diff --check` | exit 0 |
| Unit | 925 passed, 5 opt-in skipped |
| UI / formal / Playwright | 114 / 9 / 26 passed, 3 opt-in skipped |
| `idx001-pipeline`, isolated PostgreSQL | 30 of 30 |
| ING-001 and ING-002 pipelines, with the new worker | 21 of 21, run together with the IDX-001 suite |
| ING-003 pipeline, with the new worker | 46 of 46, before the last changes to `packages/indexing` |
| `pnpm audit`, trivy | 0 vulnerabilities, 0 secrets; the 4 known Dockerfile notes |
| gitleaks, 98 changed files | No leaks |
| Linux arm64 container (Node 24, own install) | IDX-001 unit suites: 128 of 128 |
| Migration on a filled database | Applied; all 167 snapshots and 142,556 file rows unchanged |

All databases were isolated Compose projects. The development database was not used, and the reference toolchains ran in containers without network access.

## 9. Not done, and limits

- **Formal testing and independent review** have not started. The complete integration harness in one run, the opt-in real-stack browser tests and a fresh install on macOS belong there.
- **R01, import duration (at most 5% more)** has not been measured.
- **Linux:** unit suites only. The pipeline was not run there.
- **A killed worker** leaves its parser process running until the current file is finished, at most about 5 seconds.
- **Source view:** a line longer than about 512 KB is cut, and says so.
- **Retrying** files the parser gave up on happens only with "Index again".
- **Screen readers** were not tried. Automated accessibility checks pass in both themes.
- **Docker Desktop stopped twice** during this work without being asked to by me. The affected test run was repeated.
