# IDX-001 independent code review

**Date:** 25 December 2026.
**Branch:** `feat/idx-001-code-index`, local, from `main` at `0d7249a`. Nothing is committed, pushed or merged.
**Approval:** formal independent code review (owner message of 25 December 2026). No production or test code was changed.
**Later stage:** the findings were fixed on 25 and 26 December 2026; see [`IDX-001-remediation.md`](IDX-001-remediation.md), part B, whose matrix (B.5) replaces section 7. Section 10 lists the outcome.
**Verdict at the time of the review:** **not ready for publication.** No High finding, 11 Medium, 25 Low, 7 Info. Nine of the Medium findings block publication.

**How it was done**

- Three reviewers with fresh contexts, one each for parser (A), database and jobs (B), and API, interface and dependencies (C). They had the code, the plan and ADR 0010. They were asked to write down their findings before reading the earlier reports. The database reviewer searched those reports once by keyword before the list was complete.
- The author of the implementation then repeated all 11 Medium findings, and part of the others, with separate scripts or by rerunning the reviewers' probes. All of those were confirmed. The column "Repeated" shows which.
- All probes ran in a separate copy with isolated databases. Successful evidence from testing and remediation was reused where the code had not changed.

## 1. Publication blockers

| ID | Finding | Why it blocks |
|---|---|---|
| C-01 | Ranges from partial files look exact | The owner accepted the P03 exceptions only if the interface does not do this |
| B-01 | The completeness check at publication can become quadratic | Cancelling took 17 s at 50,000 files; J01 allows 5 s |
| B-02 | A stale worker can empty a published index | Breaks fencing (A7) and J03 |
| B-03 | A worker stores results under another indexer version | Breaks A3 |
| A-1 | Chunks carry the wrong symbol in healthy files | Wrong stored data, meant for citations |
| A-2 | One damaged line at column 0 turns Python methods into functions | The approved fix for T-06 does not cover it |
| A-3 | Nested f-strings stretch Python ranges | Same |
| C-02 | Symbol search shows results that do not match | The feature's main function gives wrong answers |
| C-03 | One line of hidden characters freezes the browser tab | Imported files must be harmless |

B-04 and C-04 are Medium too. They do not break an approved criterion, but should be fixed in the same pass.

## 2. Medium findings

| ID | Where | Reproduction and result | Scoped fix | Repeated |
|---|---|---|---|---|
| **C-01** | `code-index.ts` `searchSymbols`; symbols route; `symbol-browser.tsx`; `file-view.tsx:463`; `index-status.tsx:302` | In a partial file, `second() { return <out T>(x) => { ; }` gets lines 3-4 and takes in the next method, which is missing. The search API and page do not say that the file is partial. The file view selects the range as exact and only says "Symbols may be missing" | Return the file's status with each search result and mark it "approximate lines". Say in both notices, and beside a selected range, that lines, parents and export flags may be wrong. Document it in `DATA_API.md` | Yes |
| **B-01** | `code-index.ts:678-682` | "Index again" on 20,000 unchanged files: publishing took 2.8 to 6.3 s, against 22 ms the first time. 50,000 files: 18 s. 160,000 files: the statement timed out after 120 s and the run was repeated. The repository stays locked and heartbeats stop meanwhile. The planner has no statistics for the new index | Compare with `EXCEPT`, which took 16 ms on the same 50,000 files. Add a test that rebuilds an analysed snapshot | Yes, 20,000 files |
| **B-02** | `claimIndex`, `code-index.ts:396-418` | Worker A claims and stalls before its second statement. B takes over and publishes. A's `DELETE` then removes all links: the index stays `ready` with 17 symbols recorded and 0 found, and nothing repairs it. Needs two workers and a stall of over 60 s | Claim and delete in one transaction | Yes |
| **B-03** | `claimIndex`; `index-job.ts:205` | A version 2 worker ran a job queued for version 3 and stored its results as version 3. They are then reused for good | Do not claim runs of a higher version; raise the version of a lower one when claiming | Yes |
| **B-04** | `queueMissingIndexes`, `code-index.ts:792-803`; `index-status.tsx` | After a version change, three infrastructure errors or a cancel leave the old index in use for good, and the page does not say that it is old | Say that an older indexer made the results. Try infrastructure failures again after a long delay | Yes; page from code |
| **A-1** | `file-index.ts:131-145` | A chunk that begins inside one symbol and contains the start of another gets the second one's name. In this repository 16 of 1,703 chunks have a symbol that covers less than half of them. Example: `errors.ts` lines 80-110 are labelled `isTransientImportError`, which is 88 of 1,985 bytes | No symbol, or the one that covers most of the chunk | Yes |
| **A-2** | `python-outline.ts:97-98` | `<<<<<<< HEAD` or `{% if x %}` at column 0 inside a class: the methods after it become functions without a parent | An indented line after such a line, without a block header, shows that it is damage: keep the class open | Yes |
| **A-3** | `python-outline.ts:56-81` | `f"{sep.join("(" for _ in x)}"` is read as ending at the second quote. In a file with a syntax error anywhere, `A` and `A.g` then take in unrelated code. 15,000 generated programs without such strings had no difference | Track `{}` in f- and t-strings | Yes |
| **C-02** | `symbol-browser.tsx:179` | Two equal declarations on one line, as in minified code, have the same React key. After searching `g` and clearing twice, the page shows `f, f, f, f, g` instead of `f, f, g` | Use the symbol's ordinal in the key | Yes |
| **C-03** | `source-text.ts:12`; `SourceText` in `file-view.tsx` | A line with 100,000 zero-width characters takes 22 to 24 s to show. With 170,000 (510 KB, inside the default import limit) the page stops responding for over 30 s | Join neighbouring hidden characters and limit what is shown per line | Yes |
| **C-04** | `file-view.tsx:117` | If the file request fails and the content arrives later, the error disappears and "Loading file…" stays for ever | Separate error states, and a "Try again" button | Yes |

## 3. Low findings

| ID | Finding | Fix | Repeated |
|---|---|---|---|
| A-4 | Python: a header without a colon puts body text into the stored signature, for example `password = "hunter2"` | End it at the header's line | Yes |
| A-5 | Not documented: code that escaped WebAssembly could send signals to any process of the same user, such as the worker or a database | Document beside the network risk; add to the sandbox test | Yes |
| A-6 | A crafted answer from a compromised parser makes the worker use about 1 GiB more and stall 331 ms | Lower the size limit; count brackets before parsing | No |
| A-7 | Running out of file descriptors while starting a parser can end the worker | Attach the `error` handler first; handle missing pipes | No |
| A-8 | Wrong owner, flag or signature on valid code: methods of anonymous Java classes and of objects in class fields belong to the outer class; `static constructor()`; `export { a as default }` without the default flag; Go `type M map[string]int` as `M map[`; local Go types marked exported | Treat such bodies as a boundary; use the full Go type | Yes, 6 of 8 |
| A-9 | `close()` while a parser starts waits up to 6 s | Keep a reference to the starting process | No |
| A-10 | Exhausted JavaScript memory is reported as a crash and tried twice | Report `memory_limit` | No |
| A-11 | Quadratic work for `A=A=A=…` and nested computed names; bounded by the 5 s limit | Pass the level down; cut names first | Yes, the first |
| B-05 | A cancelled rebuild can already have changed results that the published index uses | Store a new row, or correct ADR 0010 | No |
| B-06 | Search and outline use several statements; a publication in between can give an empty answer | One read-only transaction per answer | No |
| B-07 | Cancelled and failed rebuilds keep their links until a later success: 10 rebuilds left 1,130 links beside 113 in use | Keep only the newest unsuccessful run | No |
| B-08 | Clean-up can remove an interrupted run's results before it continues; they are parsed again | Replace the links later, under the fence | No |
| B-09 | `ΟΔΟΣ` and `İstanbul` are not found by their own names (also reported as C-12) | Lower-case the search text in PostgreSQL | Yes |
| B-10 | 100,000 symbols of one name: 134 to 199 ms per page, close to the M02 limit. Normal searches are not affected | Extend the sort order and index | No |
| C-05 | The index card does not recover if its first request fails | Keep polling, or offer a retry | Yes |
| C-06 | Variation selectors, U+2800 and some others are shown raw, although the page says that hidden characters are escaped | One shared list based on Unicode | Yes |
| C-07 | A link to a line can miss it without a message, after very long lines or past the end | Load from the target line; show the message | Yes |
| C-08 | The note about a cut line disappears after "Load more lines" | Put the note on the line | Yes |
| C-09 | Keyboard focus is lost after "Load more". axe does not detect this | `aria-disabled`, and move the focus | Yes |
| C-10 | Valid UTF-8 can be reported as not valid when a long line is cut | Ignore an unfinished last character | Yes |
| C-11 | Reads go on after the browser has gone, and the queue has no limit: 60 abandoned 1 MiB reads delay the next by 2 s | Pass on the abort; limit the queue | No |
| C-13 | The plan promised licence notices for the grammars; there are none | Add a third-party notice before any distribution | No |
| R-01 | The integration harness depends on suite order | Section 5 | Yes |
| R-03 | `tests/ingestion-integration.test.ts` leaves queued imports of invented GitHub addresses. A worker of a later suite could try to clone them. Older than IDX-001 | Delete its projects in `afterAll`, as `ing002-integration.test.ts` does | No |
| R-04 | No tests cover B-01 to B-05, B-09, or chunk symbols (A-1) | Add them with the fixes | By reading |

**Info:** A-12, a compromised parser can falsify later files of the same process. A-13, `checkParsedFile` accepts some inconsistent answers, such as unsorted symbols. B-11, waiting runs get a new queue job every 5 minutes. C-14, the badge "Current import" can be out of date. C-15, a needless "Load more" at exactly 1,000 lines. C-16, `language` in search results can differ from the filter. R-02, the slow Python grammar for long comment runs, known from remediation.

## 4. Are partial files reliable enough for retrieval and AI citations?

**The text is. The symbols are, once uncertain ones are marked.** Today they are not marked.

- **Chunks:** their bytes, lines and SHA-256 are exact in every file, also in partial ones. They are the safe unit for a citation, together with the snapshot. Their symbol labels are not reliable until A-1 is fixed.
- **Symbols in partial files**, measured against the TypeScript compiler on 354 partial npm files with 16,536 stored symbols:

| Stored symbol | Right in kind, name, parent, flag and range |
|---|---|
| No syntax error inside its range | 13,293 of 13,351 (99.6%) |
| A syntax error inside its range | 2,898 of 3,185 (91.0%) |

- All 97 ranges that end early are in the second group.
- In 230 of the 354 files every stored symbol is right.
- Missing symbols remain: 1,601 of 17,969 (8.9%). "Not found" in a partial file does not mean that something does not exist.

**Recommendation for Phase 08**

1. Cite chunk ranges with the snapshot, never a symbol's range alone.
2. Store one flag per symbol, "a syntax error lies inside". It caught every early end and 287 of the 345 wrong symbols (83%). The IDX-001 migration is not published, and the development database does not have it, so the column can still be added to that migration.
3. In partial files, do not state a flagged symbol's parent or extent as fact, and do not conclude that something is missing.
4. Use only results of the current indexer version (B-04).

The flag also gives the interface a precise way to meet C-01. The file's status alone is the smaller fix and is enough for the owner's condition. The figures are for TypeScript; flagged symbols were not measured for the other languages.

## 5. R-01: harness isolation

**Cause:** `infrastructure.test.ts` starts a real worker that claims the shared `EI_DATA_DIR`. The ING-001 test F-03 expects to claim it first. Vitest runs the files that failed last time first, then the slowest, so the order changes between runs. The order in the harness command has no effect.

**Recommended fix**, in `tests/ingestion-pipeline.test.ts` only:

1. Line 91: give the suite its own temporary data folder. Keep the check of `EI_DATA_DIR` at line 64, which protects the target.
2. `afterAll`: remove that folder with the existing `removeTree` helper.
3. Correct the comments at lines 43 and 404, and at line 107 of `ing002-pipeline.test.ts`.

A scratch copy with step 1 passed 9 of 9 with the shared folder already claimed. Fixing the order instead would hide the dependency. R-03 is a separate small fix and belongs in the same change.

## 6. Checked and found sound

| Area | Evidence |
|---|---|
| Hostile input | 35 new files of about 1 MiB in five languages: all ended within 6.1 s, longest worker stall 7 ms |
| Unicode, chunks | 48,216 mutated files in six languages: no cut character, wrong line, gap or overlap. 60,000 random chunk layouts |
| Concurrency | 45 s with 4 workers, cancels, shutdowns, pruning and mixed versions: 193 published indexes, 2,019 checks, 0 wrong, 0 deadlocks, 0 leftovers |
| Version change | Rebuilds are queued by themselves; the old index stays readable; old results go after publication. Exceptions: B-03, B-04 |
| Speed with 600,000 symbols | Name search median under 2 ms; outline p95 1.1 ms; clean-up of 25,000 results 1.7 s; deleting the repository 3.1 s |
| Access | No way found to read an excluded file, another repository's file or a pruned snapshot. About 80 malformed API and proxy requests were refused or harmless |
| Historical links | Old commit, lines and outline after a re-import; 410 after pruning; no pruning during a read |
| Database rights | The application role cannot truncate; the queue role cannot read results |
| Dependencies and cost | Two pinned MIT packages without install scripts or dependencies. All seven WebAssembly hashes match. No advisories, paid service, telemetry or outgoing request |

## 7. Acceptance status after review

These replace the status in [`IDX-001-remediation.md`](IDX-001-remediation.md), section 5. Everything else stays as recorded there.

| ID | Status | Reason |
|---|---|---|
| P01 | Met for the fixtures | A-8 shows valid code outside them that is wrong |
| P02 | **Met** | Unchanged |
| P03 | Met with the accepted exceptions, **on a condition not met yet** | C-01 |
| J01 | **Not met** for very large repositories | B-01 |
| J03, A7 | **Not met** in a rare case | B-02; B-06 |
| A3 | **Not met** with mixed versions | B-03 |
| A8 | Partly met | C-03, C-06, A-4 |
| U01 | Partly met | C-02, C-04, C-09 |
| T-06 | Partly fixed | A-2, A-3. The 700 damaged files of the remediation had only indented damage |

## 8. Remaining limitations

- **Accepted:** grammar gaps (IDX1-L-01), the parser outliving a killed worker (IDX1-L-06), and network access after a WebAssembly escape (IDX1-L-05).
- **Not checked in this review:** Linux, screen readers, browsers other than Chromium, the upstream build of the grammars, and the full existing test suites. Their last results are in the remediation report.
- The browser probes used a fake store behind the real API and web build.

## 9. Recommended remediation

1. **Blockers:** C-01, B-01, B-02, B-03, A-1, A-2, A-3, C-02, C-03, each with a regression test (R-04).
2. **Same pass:** B-04, C-04; R-01 and R-03 in the tests; and the small ones in the same code: A-4, A-5, A-7, A-8, B-06, B-09, C-05 to C-10.
3. **Optional, recommended before Phase 08:** the flag per symbol from section 4.
4. **Backlog:** A-6, A-9 to A-11, B-05, B-07, B-08, B-10, C-11, the Info items, and C-13 (before any distribution).

A-1 to A-4 and A-8 change stored results. They need one more increase of `INDEXER_VERSION`, to 3.

## 10. Outcome (26 December 2026)

| Findings | Outcome |
|---|---|
| A-1 to A-3, B-01 to B-04, C-01 to C-04 | Fixed, each with a regression test |
| A-4 to A-9, B-05, B-06, B-09, C-05 to C-11, C-13, C-14 | Fixed |
| R-01, R-03, R-04 | Fixed |
| Section 4: flag per symbol, chunks as the source of citations, current indexer version only | Done |
| A-10, A-11, A-12, A-13, B-07, B-08, B-10, B-11, C-15, C-16, R-02 | Backlog (IDX1-V-\*) |

A focused review of the fixes by two reviewers with fresh contexts followed. Its findings and their outcome are in the remediation report, section B.2.
