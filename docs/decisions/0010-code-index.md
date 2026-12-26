# ADR 0010 — IDX-001 code parsing and snapshot indexing

Status: accepted (plan approved 24 December 2026 with decisions Q1–Q10 and refinements A1–A10). Extended on 25 December 2026 after the independent review: uncertain symbols, unchanging results, versions and citations. Published in PR [#15](https://github.com/Vruxak21/engineering-intelligence/pull/15) (merge `2a57f81`). The owner applies the migrations.

## Context

Imported snapshots are Git object stores with a list of files. To browse code by symbol, and later to cite it, Revfolio needs declarations, imports and consecutive text ranges for each file, tied to the exact revision.

Imported code is hostile input. While planning, a 1 MiB C++ file made the parser use about 1.5 GB and crash. Parsing must therefore be contained, and nothing imported may ever run.

## Decision

### Parser (Q1, Q2)

- **Tree-sitter as WebAssembly:** `web-tree-sitter` 0.27.3 and the grammars in `@vscode/tree-sitter-wasm` 0.3.1. Both are MIT, without dependencies, native code or install scripts. No pnpm policy changed.
- The parser process checks the SHA-256 of the runtime and of each grammar before it compiles them, in addition to the lockfile.
- **Languages:** TypeScript, TSX, JavaScript, Python, Go and Java. Every other text file gets line chunks and no symbols.
- **Detection:** by file name, then by a `#!` line for names without an extension. Nothing is guessed from other content.

### Isolation (Q3, A1, A9)

Parsing runs in a separate process that the worker can kill (`parser-supervisor.ts`).

| Bound | Enforced by |
|---|---|
| WebAssembly memory, 256 MiB | The WebAssembly engine. V8's heap limit does not cover this memory |
| JavaScript heap, 256 MiB | V8 |
| Resident memory, 768 MiB | The worker, sampling every 200 ms while a file is parsed |
| Time, 5 s per file | The process itself, and the worker, which kills it one second later |
| Messages: one at a time; requests up to 16 MiB, answers up to 6 MiB and 100,000 objects and lists | Both sides, before memory is reserved; objects are counted before decoding |
| Life: 1,000 files or 64 MiB | The worker replaces the process |

- **Reach.** The environment is empty, and Node's permission mode refuses other files, all writes, child processes, workers and native addons. The process receives file content only: no path, credential or connection.
- **Residual risk: network.** Node 24's permission mode does **not** restrict network connections, and a test records this. The parser cannot open one because the WebAssembly sandbox gives it no such function. Code that escaped that sandbox could reach the network, including local ports, but would find no credentials in the process. If a later Node version offers this restriction, use it.
- **Residual risk: signals.** The permission mode does not restrict them either, and a test records this. Code that escaped WebAssembly could end other processes of the same user, such as the worker or a local database.
- **Answers are not trusted.** The worker checks types, lengths, ranges, parents and complete coverage before it uses one.
- **Python after a syntax error.** The grammar can lose a `class` line and turn its methods into functions. In a file with errors, classes and functions are therefore read from the lines themselves (`languages/python-outline.ts`): a declaration starts a logical line, and indentation gives its parent and its end. Up to three stray lines at a lower indentation, such as conflict markers, do not end a block. The same reader finds indentation that Python forbids but the grammar accepts; such a file counts as having errors. Healthy files use the syntax tree.
- **Failure is per file.** A file that defeats the parser gets line chunks and a recorded reason, and the run continues. A crash is tried once more in a new process before the file is blamed, because the result is stored.

### What is stored (Q4, Q9, A3, A5)

- **Symbols:** kind, name, qualified name, parent, signature, exported or not (only where the language defines it), byte range and lines. Signatures stop before bodies and before the values of constants.
- **Uncertain:** a flag on each symbol whose range contains or touches a syntax error, or whose place is a guess. Its range, parent, kind and export flag may be wrong. In a file with errors, a missing flag is no guarantee: a missing brace can also cut short a symbol that ends before it. NULL for results of versions before 3; the whole file counts then.
- **Chunk labels:** a chunk names the innermost symbol around it, or the one that covers more than half of it, or none.
- **Ranges** start at the declaration's own keyword and end at its last token. `export`, decorators and comments after it are not part of it. Java annotations are, but signatures start after them.
- **Exported** in TypeScript and JavaScript means the file's own top-level declaration, also when `export { a }` comes later. Local Go types and members of nameless Java classes are never exported.
- **Names** of methods in an object or nameless class that a field holds include the field: `A.handlers.click`.
- **Imports and exports** as written, not resolved to files.
- **Chunks:** consecutive ranges with a SHA-256. They cover every byte exactly once. A file has at most 5,000; for very large files the chunks grow instead, so nothing is dropped.
- **No source text.** It stays in the Git objects.
- **Cut lists say so.** A file with more than 5,000 symbols keeps the first 5,000 and the full count.
- **Reuse.** A result belongs to one repository, blob, grammar and indexer version, and is reused only when all four match. Raising `INDEXER_VERSION` re-indexes everything.
- **Results never change.** A content that is read again, after a raised limit or on request, gets a new row (`generation`). A published index therefore stays exactly as it was until its replacement is published.

### Jobs and consistency (A7)

- Publishing a snapshot queues its index in the same transaction. Indexing never delays or fails an import.
- Claims, fencing tokens, heartbeats, cancellation and hand-over at shutdown work as for imports.
- A result is in use exactly while an index links to it. Links are written in the transaction that stores or reuses the result, under a lock that clean-up respects.
- An index becomes visible in one transaction, and only if it covers every included file. A rebuild leaves the old index in use until then.
- **Versions:** a worker takes only runs of its own indexer version or an older one, and stores results under its own. Runs of a newer version wait for a worker that has it.
- **Failures** of the installation, such as an unsupported Git, are tried again after an hour while there is no index of the current version. The delay doubles each time, and ends after eight tries, or one if the worker died. A damaged snapshot or an owner's cancellation is not.
- Locks are taken in one order: repository, index, results.
- The job and the source view hold snapshot leases. Superseded snapshots can now be leased too, so pruning locks its candidates before it looks for leases.
- Current snapshots without an index, such as those imported before this feature, are queued by maintenance (Q6).

### Reading (Q5, A6, A8)

- Links contain the snapshot id. After a re-import, a link shows the old revision, marked as such, until that snapshot is pruned (about 15 minutes). After that it answers `410 snapshot_gone`. It never shows another revision.
- Excluded files are refused, and their content is never read by the API.
- Source is rendered as text. Invisible and bidirectional characters appear as escapes.
- Logs hold event names, codes and counts only.
- **No query may rely on statistics** for a snapshot, index or repository that was just written, because the planner takes it for tiny. Search goes from names to files, then reads the paths of one page. Stored results are looked up one by one through their unique key. Rows that go with a file refer to it by its id alone. Tests count the rows these queries read.
- Each answer is read in one database transaction, so it shows one index and never a mix.
- **Outdated:** an index of an older indexer version stays readable until the new one is ready, and is marked in every answer and on every page.
- **Approximate:** uncertain symbols are marked in search results, in the outline and beside the selected lines.
- Reads end when the browser has gone. Four run at a time, 32 wait, and more are refused with `503 source_busy`.

### Citations (for Phase 08)

- **A citation is a chunk:** snapshot, blob, byte and line range, and the SHA-256 of the text. Chunks cover every file exactly, whatever the parser made of it.
- **`listCitableChunks` is the only source of citations.** It gives chunks of the current snapshot, and only from an index of the caller's own indexer version. An outdated index is refused.
- **Symbols are hints, never the citation.** They may find or describe a chunk. An uncertain symbol's lines, parent or kind are not stated as fact.
- **Absence proves nothing** in a file marked partial: symbols may be missing there.

## Alternatives

Native Tree-sitter bindings, `@ast-grep/napi`, the TypeScript compiler, Babel, oxc, SCIP indexers, Ctags and regular expressions were compared in the [plan](../reports/IDX-001-plan.md), section 4. A worker thread instead of a process was rejected, because an aborted WebAssembly module or excessive memory would affect the worker.

## Consequences

- Three migrations. The second (`20261225120000_idx_001_review`) and third (`20261227120000_idx_001_symbol_file_key`) are separate because a database that already has the earlier ones would never see an edit of them. Six tables of derived data, which can be dropped and rebuilt. On a 222 MiB corpus with 539,891 symbols they took about 200 MiB. This is not part of the storage quota.
- The API now reads repository content, which it did not do before.
- The published TypeScript grammar does not know some newer syntax, such as variance annotations (`<out T>`). Files that use it are marked partial. They may lack symbols, and a few that remain can have a wrong range, parent or export flag. The same holds for new Go syntax, such as `new(expression)` (backlog IDX1-L-01).
- **`.gitattributes`** exclusions, deferred here by ADR 0006, are deferred again to the backlog (Q8).
- **Reversal:** remove the queue and routes, and drop the six tables. Snapshots are unaffected.
