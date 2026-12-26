# IDX-001 formal testing: code parsing and snapshot indexing

**Date:** 25 December 2026.
**Branch:** `feat/idx-001-code-index`, local, from `main` at `0d7249a`. Nothing is committed, pushed or merged.
**Approval:** formal testing of IDX-001 (owner message of 25 December 2026).
**Remediation:** the findings were fixed or accepted afterwards; see [`IDX-001-remediation.md`](IDX-001-remediation.md), whose matrix replaces section 2.
**Stopped before:** remediation and independent code review. No product code or test was changed in the checkout. Phase 08 has not started.
**Verdict:** **not ready for publication.** 19 of 21 criteria pass and two are partly met (P02, P03). No High finding, no data loss, no leak and no isolation failure was found. One Medium defect must be fixed first: the integration harness never runs the IDX-001 pipeline suite.

## 1. Summary

- **Passes:**
  - incremental indexing equals a full rebuild in 120 of 120 random comparisons;
  - 186,901 stored chunks and 504,756 symbol ranges checked against the original bytes, with no error;
  - recovery from 10 kills of the worker or parser, each ending in an identical index;
  - search and outline far below 200 ms with 517,356 symbols, through the API and through the web proxy;
  - import duration unchanged against `main`;
  - the interface for GitHub, ZIP, local files and local Git, with no accessibility violation.
- **Does not fully pass:**
  - **P02:** Python has false extras in one of 1,842 standard library files (parser limitation, T-06).
  - **P03:** some ranges do not start or end exactly at the declaration (T-04, T-05).
- **Needs fixing:** T-01 (Medium) and T-02 to T-05 (Low). Section 6 has the recommended remediation.

## 2. Acceptance matrix

**Passed**: fully shown. **Partly met**: holds except as stated. *Reused* marks evidence from the implementation stage on the same code.

| ID | Criterion (short) | Status | Evidence |
|---|---|---|---|
| P01 | Labelled fixtures exact, six languages | **Passed** | Unit suites, macOS and Linux. T-03 is a wrong export flag that the fixtures do not cover |
| P02 | At least 99.5% found and no false extras: this repository, Python standard library | **Partly met** | Repository: 2,661 of 2,661, no extras. Python: 82,084 of 82,141 (99.93%), but 54 extras, all in one file (T-06) |
| P03 | Byte ranges exact, with emoji, CRLF, BOM, CJK | **Partly met** | No range splits a character or has a wrong start line (504,756 symbols). Exceptions: T-04, T-05 |
| P04 | Damaged files keep the rest and are `partial` | **Passed** | Fixtures; every file that lost a symbol was marked `partial` |
| C01 | Chunks cover everything once, within the limit | **Passed** | Unit suite with 1,000 generated files; 22,548 stored files with no uncovered text and no wrong SHA-256 |
| C02 | Fallback chunks with the right reason | **Passed** | Unit and pipeline suites |
| I01 | Unchanged content parses 0 files | **Passed** | Pipeline suite; on the real worker "Index again" reused every file |
| I02 | Only new contents parsed; equals a full rebuild | **Passed** | 120 comparisons, 108 of them after random edits: 0 differences. After edits, 241 of 4,375 files were parsed |
| I03 | Clean-up exact, also during jobs | **Passed** | Pipeline suite; no unused result left after the random edits; deletion during a hostile parse left 0 rows |
| J01 | Progress never goes back; cancel within 5 s | **Passed** | Cancel during a hostile parse: 0.13 to 0.90 s |
| J02 | Kill at any phase gives an equal index; shutdown uses no attempt | **Passed** | 10 of 10 equal; shutdown in 23 to 45 ms, attempt still 0 |
| J03 | No partial index visible | **Passed** | Pipeline suite; after a cancel, search answers `not_indexed` and the file list works |
| S01 | At least 30 hostile files; stall at most 250 ms | **Passed** | 37 files finished in 35 s on the real worker, with reasons. Longest stall 20 ms (*reused*) |
| S02 | Parser under 768 MiB, worker growth at most 128 MiB | **Passed** | 443 MiB and 48 MiB, hostile files on the real worker |
| S03 | Nothing imported runs; the parser process cannot read other files, write or start programs. Network connections are **not** prevented (A9) | **Passed** | Section 4; sandbox tests on macOS and Linux |
| S04 | Session, origin, host and input checks; no excluded or foreign file | **Passed** | Section 4 |
| M01 | 2,000 files, 20 MiB in 60 s; 1% change in 10 s | **Passed** | Real worker, 23 MiB: 4.1 s with 20,000 symbols, 15 s with 300,000. 1% change, import included: 2.4 s |
| M02 | Search and outline p95 at most 200 ms with 500,000 symbols | **Passed** | 517,356 symbols; section 3 |
| U01 | Keyboard and 0 axe violations, all providers | **Passed** | Section 5 |
| R01 | Existing suites pass; import at most 5% slower | **Passed** | 131 of 131; section 3 |
| R02 | Migration on an existing schema; earlier repositories indexed | **Passed** | Three repositories imported with `main`, upgraded in place: all rows unchanged, all indexed within 7 s |

### Refinements

| # | Status | Evidence |
|---|---|---|
| A1 Isolation first | **Passed** | S01 to S03 |
| A2 All six languages validated | **Passed** | Section 3; limits in T-06 to T-08 |
| A3 Reuse only on blob, grammar and version | **Passed** | Pipeline suite, random edits |
| A4 Bounded fallback | **Passed** | C02, S01 |
| A5 Nothing silently discarded | **Passed** | C01 on 22,548 files |
| A6 Links tied to a revision | **Passed** | Old link shows the old lines after a re-import; after pruning it says the revision is gone |
| A7 Concurrency | **Passed** | J02, I03; two tests of it are unreliable (T-02) |
| A8 Inert source, boundaries, no logging | **Passed** | Section 4 |
| A9 Network risk documented | **Passed** | `SECURITY.md` states that Node 24 does not block connections |
| A10 Targets unchanged, measurements reported | **Passed** | This report |

## 3. Measurements

Apple silicon Mac, built services, isolated PostgreSQL. The latency, growth and R01 runs had the machine to themselves. The M01, cancel and R02 times were taken beside other test runs, so they are upper bounds.

### Extraction against each language's own parser

| Corpus | Files | Found | Same range, name and flags | Extras |
|---|---|---|---|---|
| This repository, TypeScript and TSX | 252 | 2,661 of 2,661 | 2,661 | 0 |
| npm TypeScript without `effect` | 632 | 7,666 of 7,666 | 7,664 | 0 |
| npm declaration files, parsed cleanly | 3,061 | 42,033 of 42,033 | 41,925 (1) | 0 |
| npm declaration files, `partial` | 156 | not separated | 5,387 of 5,900 | not checked |
| npm JavaScript | 3,460 | 56,343 of 56,343 | 56,328 | 0 (2) |
| Python standard library | 1,842 | 82,084 of 82,141 | 80,978 (3) | 54, one file |
| Go standard library and tools | 6,835 | 293,982 of 293,991 | 293,981 | 0 |
| Java, seven JDK areas | 4,563 | 90,331 of 90,331 | 90,331 | 0 |

1. The other 108 differ only in how my reference names the parent of a method inside a variable's type.
2. 33 apparent extras are real functions in `for (var f = function…)` headers, which my reference skipped.
3. Nearly all differences are trailing comments (T-05).

- With `effect` included, 198 of 994 npm TypeScript files are `partial` and keep 10,802 of 12,069 declarations (89.5%).
- **No silent loss:** no symbol was missing from a file marked as fully parsed, in any language.
- Import statements matched exactly: 13,426 in Python; in TypeScript and JavaScript, all 14,912 in cleanly parsed files.

### Latency with 517,356 symbols in 22,819 files (ms)

| Request | API p50 / p95 / max | Web proxy p50 / p95 / max |
|---|---|---|
| Search, 600 mixed | 2.8 / 4.7 / 10.2 | 3.2 / 5.9 / 12.5 |
| Outline, 200 files | 2.6 / 3.5 / 13.0 | 2.9 / 4.2 / 7.6 |
| Source content, 200 files | 8.7 / 10.2 / 36.0 | 10.4 / 12.0 / 17.2 |

One earlier run, with 427,025 symbols and before the database had gathered statistics, had a p95 of 40 ms for searches by kind only.

### Indexing and database growth

- 22,819 files in 58 to 60 s. The database grew by 166 MiB; symbols take 115 MiB, chunks 23 MiB and imports 16 MiB.
- Worker growth was at most 30 MiB in these runs.

### R01: import duration against `main`

The same 2,000 files (23 MiB), 16 imports per version and source, alternating order, built workers:

| Source | `main` median | Branch median | Change | 95% interval |
|---|---|---|---|---|
| Local folder | 501.5 ms | 497 ms | −0.9% | −3.0% to +1.9% |
| ZIP | 485 ms | 469.5 ms | −3.2% | −4.9% to +4.9% |

- Imports made while another repository was being indexed were not slower: median 469 ms, against 508 ms idle (8 each).
- Not measured: GitHub imports, where the network dominates.

## 4. Security

- **Nothing imported runs.** A repository with package scripts, a TypeScript plugin, `conftest.py`, `setup.py`, `go:generate`, a Makefile, a Git filter attribute and a Java static block was imported as ZIP, files and Git. No marker file appeared.
- **Access.** All six API routes answered 401 without a session, with a wrong one and without the binding, and 404 for an unknown repository or index id. The proxy answered 401 without a cookie and 403 for another origin.
- **Excluded files.** `.env` was refused with `file_excluded` for ZIP, files and Git.
- **Leakage.** A random value in the source did not appear in the API, worker or web logs, nor in the stored symbols, imports and index rows. Logs held no file or symbol names and no access key.
- **Display.** Markup stayed text and hidden direction characters were shown as codes.
- **Processes.** After a graceful stop no parser was left at the first check, 50 ms later. After `SIGKILL` of the worker during a hostile parse, the parser ended within 3.0 to 4.7 s (T-10).
- **Scans.** gitleaks: 98 changed files, no leaks. trivy: 0 vulnerabilities, 0 secrets, the 4 known Dockerfile notes. `pnpm audit`: none.

## 5. Suites and platforms

| Check | Result |
|---|---|
| Fresh frozen install, empty store, separate copy | exit 0, lockfile unchanged |
| Build, lint, format, typecheck, setup check, `git diff --check` | exit 0 |
| Unit | 925 passed, 5 opt-in skipped, three times |
| UI / formal / Playwright | 114 / 9 / 26 passed, 3 opt-in skipped |
| `pnpm test:integration` as delivered | 131 of 131, **without** the IDX-001 suite (T-01) |
| The same with the IDX-001 suite added in the copy | 160 of 161 (T-02) |
| IDX-001 pipeline suite alone | 5 of 5 runs passed, 30 tests each |
| Linux arm64, Node 24.24.0, own install and build | Unit: 924 passed, 6 skipped |
| Linux, IDX-001 pipeline, Git 2.56.1 | 29 of 30 (T-02); no parser left behind |

**Real-stack browser run:** public GitHub repository, ZIP, local files and local Git, through the built API, worker and web app. It covered import, search, opening a declaration, re-import, a pruned revision, unlocking back to a deep link, dark theme and 320 px width. axe found no violation on any page checked. My script counted one failure, the 401 that the browser logs while signed out; that is expected behaviour.

**Setup errors of mine, corrected and rerun:**

- proxy latency first measured refused requests;
- one R01 run stopped because the same folder was imported twice into one project;
- the first Linux runs had no Git repository or a Git version that Revfolio refuses.

## 6. Findings and recommended remediation

### Implementation and test defects

| ID | Severity | Finding | Recommendation |
|---|---|---|---|
| T-01 | **Medium** | `scripts/infra-integration.mjs` lists its test files and leaves out `tests/idx001-pipeline.test.ts`. `pnpm test:integration` passes without testing reuse, crashes, leases or clean-up, although `TESTING.md` says it does | Add the file, or use the list in the Vitest configuration only |
| T-02 | Low | Two pipeline tests fail at times: "stops when a new snapshot is published" and "ends a run whose lease ran out". They need a run longer than the 1 s progress interval. With 800 files 4 of 12 failed, with 6,000 files 0 of 12. The product behaved correctly | Hold the run at a fixed point instead of relying on its length. Do not raise timeouts |
| T-03 | Low | In TypeScript and JavaScript, a method of an object literal is marked as exported if the file exports something else with the same name (`finish` in `languages/ecmascript.ts`) | Mark only top-level declarations; add a fixture |
| T-04 | Low | A `const` with a comment inside its declaration starts at the name instead of `const`: 10 cases in the npm corpora | Count declarators, not all children; add a fixture |
| T-05 | Low | A range can include a comment that follows the declaration: about 1.3% of Python declarations and two in TypeScript and JavaScript. The parser reports it so, but the rules can trim it. No code is missing | Trim trailing comments; add fixtures |

T-03 to T-05 change stored results, so the indexer version must be raised. Existing indexes are then rebuilt.

### Parser limitations

| ID | Severity | Finding | Recommendation |
|---|---|---|---|
| T-06 | Low | Python: a line that ends in `a.` inside brackets and continues with less indentation than its block breaks the parse. In `test_compile.py` a class was lost, 57 declarations were missed and 54 methods were reported as functions. The file is marked `partial` | Accept and record it as an exception to P02, or drop symbols near such damage. **Owner decision** |
| T-07 | Medium, known (IDX1-L-01) | TypeScript: `import("a").B<string>` and `f<typeof import("a")>()` lose the next declaration. `<out A>`, `import defer` and `export type * from` only mark the file `partial` | Keep in the backlog until the grammar is updated |
| T-08 | Info | Go: `new(expression)` and generic methods mark 7 files `partial`; 9 declarations missed. Java: module imports and statements before `super()` mark a file `partial`, nothing lost | Add to IDX1-L-01 |

### Notes

| ID | Severity | Finding |
|---|---|---|
| T-09 | Info | Debian 13's Git 2.47.3 is refused by design. The IDX-001 pipeline suite then only reports "Timed out waiting"; the ING suites name the cause |
| T-10 | Info | A killed worker leaves its parser for up to 4.7 s, within the documented limit of about 5 s |

**Recommended order:** T-01 and T-02 first, so that the harness proves the rest; then T-03 to T-05 with one version change; then the decision on T-06.

## 7. Not tested

- ING-002 and ING-003 pipeline suites on Linux: they identify their database through Docker, which the container did not have.
- Linux on x86-64, browsers other than Chromium, and screen readers.
- The opt-in browser suites for ING-001 to ING-003, and a private GitHub repository. The real-stack run above covered a public one.
- `dev:up` and `dev:down`: not run again in this stage.

## 8. Commands and environment

- All work ran in copies outside the checkout, each with its own install: the working tree, and `main` at `0d7249a`.
- Suites: `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm test`, `pnpm test:ui`, `pnpm test:e2e`, `TEST_GIT_BINARY=<patched git> pnpm test:integration`.
- The comparison, fuzz, crash, latency and import-duration scripts were temporary and are not in the repository. `verification/idx-001/` has the reference programs they started from.
- Every database was an isolated Compose project, removed afterwards.
- **Owner resources:** the 533 files of the checkout and its installed dependencies were unchanged before this report was written. The access key and both database volumes are intact. The development database was not used or migrated.
- The container `engineering-intelligence-postgres-1` no longer exists. No command of this stage stopped or removed it, and a backup was written at 01:00:50, before testing was approved. `pnpm infra:up` creates it again from the volume.
