# IDX-001 remediation of testing and review findings

**Date:** 25 December 2026.
**Branch:** `feat/idx-001-code-index`, from `main` at `0d7249a`. Published on 27 December 2026; see part D.
**Approval:** remediation of the findings in [`IDX-001-testing.md`](IDX-001-testing.md) (owner message of 25 December 2026).
**Second round:** the findings of the independent review ([`IDX-001-review.md`](IDX-001-review.md)) were fixed on 25 and 26 December 2026; see **part B** below. Its acceptance matrix (B.5) is the current one and replaces section 5. **Part C** is the final review before publication.
**Status:** published. Phase 08 has not started.
**Verdict of the first round (part A):** T-01 to T-06 and T-09 are fixed. T-07, T-08 and T-10 are accepted as directed. **P02 now meets its original target.** P03 holds for every file that parses without errors, in all six languages. Read literally it is still not met for 98 ranges in third-party TypeScript and Go files marked `partial` (section 3); this needs the owner's decision.

# Part A: testing findings (first round)

## 1. What changed

| Finding | Result | Change |
|---|---|---|
| T-01 Harness skips the IDX-001 pipeline | **Fixed** | The suite is in `scripts/infra-integration.mjs`. A new unit test fails if any database suite is missing from the harness or the Vitest configuration |
| T-02 Tests that depend on speed | **Fixed** | `heldParser` stops a run before a chosen file until the test releases it. Used for a new snapshot, a lost lease, deletion, shutdown and progress. The real-worker shutdown test uses files that each need the full parse time. No timeout was raised |
| T-03 Wrong export flag | **Fixed** | `export { a }` marks only the file's own top-level declarations: not object methods, nor functions in blocks or function expressions |
| T-04 `const` starting at the name | **Fixed** | Declarators are counted, not comments |
| T-05 Trailing comments in ranges | **Fixed**, all languages | Ranges end at the last token (`trimComments` in `walk.ts`) |
| T-06 Python around syntax errors | **Fixed** in general | Section 2 |
| T-07 TypeScript grammar, T-08 Go and Java | **Accepted** | Backlog IDX1-L-01, extended. Every affected file is marked `partial` |
| T-09 Unsupported Git | **Fixed** | The worker logs `git_unsupported` after `ready`, with the version found and the ones accepted. The index page says what to install. The pipeline suite stops at once with the same facts |
| T-10 Parser outliving a killed worker | **Accepted** | Up to about 5 s, documented |

- **`INDEXER_VERSION` is 2.** It was raised once. Snapshots indexed with version 1 are indexed again by the worker, and version 1 results are never reused.
- **S03 wording corrected** here, in the testing report, the plan and `SECURITY.md`: process isolation does not prevent network connections.

## 2. T-06: Python in files with syntax errors

- **Cause.** After an error the grammar can drop a `class` line. Its methods then look like functions, and declarations can end too early.
- **Fix.** In a file with errors, classes and functions are read from the lines instead of the tree (`languages/python-outline.ts`). A declaration starts a logical line, and indentation gives its parent and end. Only strings, comments, brackets and joined lines are told apart. It takes linear time and respects the parse deadline. Healthy files still use the tree.
- **Not tied to the benchmark file.** Two independent checks:

| Check | Result |
|---|---|
| The line reader alone, on all 1,842 standard library files | 82,077 of 82,087 identical to `ast`. The 10 others are all in `test_fstring.py` |
| 700 files damaged at random places, `test_compile.py` left out: half with valid code the grammar rejects, half with 11 kinds of broken line | 38,355 of 38,355 with the right kind and parent, 0 extras, all files `partial`. 16 ranges end late |

- **Limits:**
  - An unclosed bracket or string takes the lines after it with it, so a range can end late (the 16 above).
  - Replacement fields of f-strings that span lines and contain comments or quotes can hide declarations, but only in a file that also has a syntax error.

## 3. P02 and P03 against their original targets

Exact comparison of kind, name, start and end byte, and export flag with each language's own parser:

| Corpus | Files | Declarations | Exact before | Exact now | Extras now |
|---|---|---|---|---|---|
| Python standard library | 1,842 | 82,141 | 80,978 | **82,141** | **0** (was 54) |
| This repository, TypeScript and TSX | 254 | 2,684 | all | **2,684** | **0** |
| Go standard library and tools | 6,835 | 293,991 | 293,981 | 293,981 | 0 |
| Java, seven JDK areas | 4,563 | 90,331 | 90,331 | 90,331 | 0 |
| npm TypeScript, parsed without errors | 796 | 8,945 | 8,943 | 8,945 | 0 |
| npm declaration files, without errors | 3,061 | 42,033 | 41,925 | 42,033 (1) | 0 |
| npm JavaScript | 3,460 | 56,376 | 15 differences | 56,376 (1) | 0 |

1. 61 and 3 names differ only in how the parent is written, for example `abort` against `AbortSignal.abort` for a method in the type of a `var`. Ranges, kinds and flags are equal.

The reference programs were corrected for gaps found in testing: variable types, `for` headers and top-level exports. Python constants are Revfolio's own convention and are covered by fixtures only.

- **P02 is met.** Target: at least 99.5% found and no false extras, on this repository and the Python standard library. Result: 100% and 0 on both.
- **P03:**
  - Every range is exact in every file that parses without errors, and in the Python library also in its three files with errors.
  - **Exact discrepancy:** 98 ranges end early in files marked `partial`: 97 in npm TypeScript and declaration files, 1 in Go (`encoding/json/v2/arshal_test.go`). The cause is the syntax of T-07 and T-08.
- **All other effects of T-07 and T-08**, only in files marked `partial`:

| Files | Declarations | Lost | Early end | Other parent | Export flag missing | Extra |
|---|---|---|---|---|---|---|
| 198 npm TypeScript, mostly `effect` | 12,069 | 1,199 | 7 | 55 | 5 | 161 |
| 156 npm declaration files | 5,900 | 402 | 90 | 9 | 11 | 7 |
| 7 Go | 479 | 9 | 1 | 0 | 0 | 0 |

No file in any corpus lost a symbol without being marked `partial`.

## 4. Test results

Final code, in a separate copy with its own frozen install:

| Check | Result |
|---|---|
| Build, typecheck, lint, format, setup check, `git diff --check` | exit 0 |
| Unit | 944 passed, 5 opt-in skipped |
| UI / Playwright | 114 passed / 26 passed, 3 opt-in skipped |
| Complete `pnpm test:integration`, 7 suites | 162 of 162 |
| T-02 tests, 20 repeats beside other load | macOS 20 of 20, Linux 20 of 20 |
| Linux arm64, Node 24.24.0, Git 2.56.1 | Unit 943 passed, 6 skipped. IDX-001 pipeline 31 of 31. No parser left behind |
| Linux with Debian's Git 2.47.3 | Refused at once, with the version found and the ones accepted |
| Extraction speed against version 1 | 1 to 2% slower on Python, Go, Java and TypeScript |
| gitleaks, trivy, `pnpm audit` | No leaks; 0 vulnerabilities, 0 secrets, the 4 known Dockerfile notes; none |

New tests: 18 for extraction, 1 for the suite lists, 1 for the Git report of the worker.

**Failures on the way, and their causes:**

- **First harness run, 155 of 162.** My first version of T-09 logged before `ready`, which the worker's contract forbids. Fixed.
- **Second harness run, 161 of 162.** The ING-001 test "binds fresh repository storage" (F-03) fails if the infrastructure suite runs before it, because both use one data folder. Vitest runs suites that failed last time first, so the first failure changed the order. Both suites are unchanged from `main`, and running only these two in that order reproduces it. Not fixed, because it is outside this approval (R-01).
- **First Linux unit run, 1 failure.** `pnpm dev:api rejects invalid API_PORT` reached its 5 s limit while the harness was running beside it. It passed on a quiet machine.

## 5. Acceptance matrix after remediation

It replaces section 2 of the testing report. *Testing* means the evidence there still applies, because the code behind it did not change.

| ID | Status | Evidence |
|---|---|---|
| P01 Fixtures | **Passed** | Unit suites, with new cases for export flags and comments |
| P02 Accuracy | **Passed** | Section 3 |
| P03 Byte ranges | **Met without syntax errors; 98 exceptions in `partial` files** | Section 3; owner decision |
| P04 Damaged files | **Passed** | Unit suites; 700 damaged Python files |
| C01, C02 Chunks, fallback | **Passed** | Unit and pipeline suites |
| I01, I02, I03 Reuse, rebuild, clean-up | **Passed** | Pipeline suite; random edits: *testing*, version 1 |
| J01, J02, J03 Progress, recovery, no partial index | **Passed** | Pipeline suite; kills on the real worker: *testing* |
| S01, S02 Hostile files, memory | **Passed** | Unit suites; real-worker figures: *testing* |
| S03 Nothing imported runs; the process cannot read other files, write or start programs. **It does not prevent network connections** | **Passed** | Sandbox tests on macOS and Linux; sentinel repository: *testing* |
| S04 Access checks | **Passed** | API suite; running stack: *testing* |
| M01, M02 Speed | **Passed** | *Testing*; extraction is 1 to 2% slower, far from the limits |
| U01 Interface | **Passed** | UI and Playwright suites; real stack: *testing* |
| R01 Existing suites, import duration | **Passed** | Section 4; duration: *testing* |
| R02 Migration, earlier repositories | **Passed** | Pipeline suite; upgrade in place: *testing* |
| A1 to A10 | **Passed** | *Testing*; A3 with the version change, A7 with deterministic tests, A9 with the corrected wording |

## 6. New observations

| ID | Severity | Observation | Recommendation |
|---|---|---|---|
| R-01 | Low, older than IDX-001 | The integration harness depends on suite order through a shared data folder. One failed run can cause a false failure in the next | Give the ING-001 suite its own data folder. Backlog IDX1-R-01 |
| R-02 | Info, parser limitation | The Python grammar takes quadratic time over long runs of comment lines: 8,000 lines took 2.6 s. Beyond roughly 11,000 the 5 s limit applies, and the file gets line chunks with the reason `timeout` | None; the limit works as designed |

## 7. Not repeated

The real-stack browser run, the 517,356-symbol latency run, the import-duration comparison and the kill tests on the built worker were not run again. The code behind them did not change, apart from the extraction rules and the worker's start-up check of the Git version.

## 8. Owner resources

- The development database was not started, used or migrated. Both volumes, the access key, `.env` and the installed dependencies are unchanged.
- Docker Desktop had stopped and was started again for this work.
- All databases were isolated Compose projects and were removed afterwards.
- When this branch's worker first runs against an existing index, it rebuilds it in the background. The old index stays readable until then.

# Part B: review findings (second round)

**Approval:** owner message of 25 December 2026: all 11 Medium findings, the listed Low ones, the flag per symbol and one increase of `INDEXER_VERSION`, now **3**.
**Verdict of the second round:** every approved finding is fixed and has a regression test. A focused independent review of the fixes found four more Medium gaps and measuring found a fifth; all are fixed. The final review (part C) then found five more blockers, which are fixed too.

## B.1 What changed

| Finding | Fix |
|---|---|
| A-1 Wrong chunk labels | A chunk names the innermost symbol around it, or the one that covers more than half of it, or none |
| A-2, A-3 Python around errors | Up to three stray lines at a lower indentation do not end a class. f-strings are read with their fields, nested strings and comments. A block header without its colon keeps its own content |
| Found while verifying A-2 | The grammar accepts some lines that Python forbids, such as `{{ macro() }}` between two methods. The file counted as healthy and its methods as functions. Such a file is now `partial` and read correctly |
| A-4 Body text in signatures | Without a colon, the signature ends at the header's line |
| A-5 Signals | Documented in ADR 0010 and `SECURITY.md`; the sandbox test records it |
| A-6 Large answers | At most 6 MiB and 100,000 objects and lists, counted before decoding |
| A-7, A-9 Parser start and close | No crash without file descriptors; closing ends a process that is still starting |
| A-8 Owners, flags, signatures | Fields, nameless classes and local declarations are scopes of their own; Go types are kept whole; Java signatures start after annotations |
| B-01 Slow publication | The check no longer depends on statistics: about 10 ms instead of 3 s for 20,000 files |
| B-02 Stale worker | Claiming and clearing are one transaction |
| B-03 Mixed versions | A worker leaves runs of a newer version, and brings older ones up to its own. An older Revfolio cannot replace a newer index |
| B-04 Failed rebuilds | Tried again after 1 h, then with growing delays, at most 8 times (once if the worker died). The page says that an index is outdated |
| B-05 Published results | Stored results never change; content that is read again gets a new row |
| B-06, B-09 Reads and search | One read transaction per answer; PostgreSQL folds the search text |
| C-01 Approximate ranges | Marked in search, in the outline and beside selected lines. In a partial file no symbol's lines are presented as guaranteed |
| C-02 to C-10 Interface | Search rows, hidden characters, retry, polling, linked lines, cut lines, focus, UTF-8 message |
| C-11 Abandoned reads | End at once; 32 may wait, more get `503 source_busy` |
| C-13 Licences | [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md), including the Unicode notice that Tree-sitter needs |
| R-01, R-03, R-04 Tests | The ING-001 suite has its own data folder; the integration suite removes its queued imports; every fix has a test |

**Architecture**

- **Uncertain flag:** `code_symbols.uncertain` marks a symbol with a syntax error inside, or whose place is a guess.
- **Citations:** chunks of the current snapshot are the only source ([ADR 0010](../decisions/0010-code-index.md)). `listCitableChunks` refuses an outdated index. Nothing uses it yet.
- **Second migration** (a third one followed in part C): `20261225120000_idx_001_review`. The review had suggested editing the first one. A database that already has the first would never have seen the edit, and that happened to one of my test databases.

## B.2 Focused review of the fixes

Two reviewers with fresh contexts got the diff and the finding list. They confirmed every original case as fixed and found:

| Finding | Severity | Fixed |
|---|---|---|
| After `if x` without its colon, the class before was opened again (new fault) | Medium | Yes |
| The uncertain flag misses symbols that an error outside their range cuts short, such as after a missing brace | Medium | More cases are marked in Python. For the rest, no range in a partial file is presented as guaranteed |
| Text that keeps changing its direction still froze the page (31 s) | Medium | Yes, with a browser test. A remaining case was closed in the final review (part C) |
| A line shortened because of its escapes was not announced | Medium | Yes |
| 18 Low findings: retry limits, missing labels, lost clicks, wrong line count and others | Low | Yes |
| Three regression tests (A-3, B-01, B-06) passed without their fix | Low | Yes. Each now fails when the fault is put back |

**Found by measuring:** right after an index was replaced, searches took 120 to 220 ms, because the database had no statistics for the new one. They now take 1 to 5 ms, and at most about 23 ms for a language without files. One of my own fixes had made indexing about 35% slower; that is corrected (section B.4).

The fixes to these findings had a review of their own before publication (part C).

**One mistake to report:** a reviewer searched the whole disk for Java sample files instead of the allowed folders. It printed three file names from another project of yours and opened none of them.

## B.3 Extraction accuracy

Exact comparison with each language's own parser. In files without syntax errors, every range and kind is exact in all six languages.

| Corpus | Declarations | Same kind and range | Extras |
|---|---|---|---|
| Python standard library | 82,141 | 82,141 | 0 |
| This repository, TypeScript and TSX | 2,784 | 2,784 | 0 |
| Go standard library and tools | 293,991 | 293,981 | 0 |
| Java, seven JDK areas | 90,331 | 90,331 | 0 |
| npm TypeScript, declaration files and JavaScript, without errors | 106,259 | 106,259 | 0 |

- **P02 is met**, and **P03 is met with the accepted exceptions**: 98 early ends in partial files, all marked uncertain in the TypeScript measurement of the review.
- Some export flags and names differ from the reference on purpose (A-8): local Go types, nameless Java classes, and objects in fields.
- **Damaged Python:** 2,100 files damaged at random places (valid code the grammar rejects, broken lines, stray lines at column 0, missing colons). All 113,805 classes and functions kept kind and parent, with no extras; 16 ranges end late after an unclosed bracket.
- **Chunks:** 42,050 in 4,359 files. No wrong label, no gap.

## B.4 Test results

Final code, in a separate copy with its own frozen install:

| Check | Result |
|---|---|
| Complete `pnpm test:integration`, 7 suites | 172 of 172 |
| Unit | 978 passed, 5 opt-in skipped |
| UI | 126 passed |
| Playwright | 31 passed, 3 opt-in skipped |
| Linux arm64, own install, Git 2.56.1 | Unit 977 passed, 6 skipped. IDX-001 pipeline 41 of 41. No parser left behind |
| Build, typecheck, lint, format, setup check, `git diff --check` | exit 0 |
| gitleaks on the changed files | No leaks |
| trivy, `pnpm audit` | 0 vulnerabilities, 0 secrets, the 4 known Dockerfile notes; none |

**Measurements** on the built services:

| Measurement | Result | Limit |
|---|---|---|
| Search, 517,358 symbols, right after re-indexing (p95) | 5.3 ms; 6.0 ms through the web proxy | 200 ms |
| Outline (p95) | 3.9 ms; 5.2 ms through the web proxy | 200 ms |
| 2,000 files, 23 MiB | 4.2 s | 60 s |
| 1% changed, import included | 3.0 s | 10 s |
| Import duration against `main` | −0.8% for a folder, −0.8% for a ZIP | +5% |
| Cancel during a hostile parse | At most 0.92 s | 5 s |
| 37 hostile files | 453 MiB parser peak, 20 MiB worker growth | 768 / 128 MiB |
| Killed worker or parser | 6 of 6 recovered to an equal index | Equal |
| 22,819 files | 61 s, before the fixes 59 s | – |
| The same again, unchanged | 2.1 s | – |
| Database growth for them | 187 MiB, before 168 MiB; the difference is the index for kinds | – |

**Real stack:** GitHub, ZIP, local files and local Git through the built API, worker and web app: 39 checks passed. My script counts one failure, the 401 that the browser logs while signed out; that is expected.

**Upgrade:** from `main` and from the state before the fixes, all rows were kept. An index of version 2 was marked outdated at once, stayed readable and was rebuilt within 7 s. Old results were then removed.

**Failures on the way:**

- One harness run failed in an ING-003 test, because macOS services created folders in the shared temporary directory, which that test watches. Fixed in part C (IDX1-R-02).
- On Linux, a test with a 5 s limit (`dev:api` start) failed while other suites ran beside it, and passed on a quiet machine.
- A restart of the tools stopped one measurement. It was repeated from the start.

## B.5 Acceptance matrix (current)

| ID | Status | Evidence |
|---|---|---|
| P01 Fixtures | **Passed** | Unit suites |
| P02 Accuracy | **Passed** | B.3 |
| P03 Byte ranges | **Passed with the exceptions the owner accepted**; the condition (C-01) is met | B.3; UI and browser tests |
| P04 Damaged files | **Passed** | 2,100 damaged Python files; unit suites |
| C01, C02 Chunks, fallback | **Passed** | B.3; unit and pipeline suites |
| I01, I02, I03 Reuse, rebuild, clean-up | **Passed** | Pipeline suite; upgrade |
| J01 Progress and cancel | **Passed** | At most 0.92 s; publication no longer blocks it |
| J02, J03 Recovery, no partial index | **Passed** | Kill tests; stalled-worker and one-state tests |
| S01, S02 Hostile files, memory | **Passed** | B.4 |
| S03 Nothing imported runs; no other files, writes or programs. **Network connections and signals are not prevented** | **Passed** | Sandbox tests on both systems; sentinel repository |
| S04 Access checks | **Passed** | API suite; six routes on the running stack |
| M01, M02 Speed | **Passed** | B.4 |
| U01 Interface | **Passed** | UI and browser suites, 0 axe violations; real stack |
| R01 Existing suites, import duration | **Passed** | B.4 |
| R02 Migration, earlier repositories | **Passed** | Upgrade from two versions |
| A1 to A10 | **Passed** | As above; A3 and A7 with mixed-version and stall tests, A8 with the new character rules, A9 with signals added |

## B.6 Remaining limitations

They are in the [backlog](../../tasks/BACKLOG.md) with severity, reason and acceptance criteria.

- Grammar gaps for new TypeScript, Go and Java syntax (accepted).
- Network connections and signals after an escape from WebAssembly (documented).
- In partial files, symbols may be missing and unmarked ones can be wrong. Citations use chunks.
- Not tested: Linux on x86-64, browsers other than Chromium, screen readers.

## B.7 Owner resources

The development database was not started or migrated. Both volumes, the access key, `.env` and the installed dependencies are unchanged. No paid or cloud service was added; the two packages are the same as before.

# Part C: final review before publication

**Approval:** owner message of 26 December 2026: publication, subject to an independent review of the latest corrections and the checks below.
**Result:** **no publication blocker is left.** Both reviewers cleared the final code.

## C.1 Review of the latest corrections

Two reviewers with fresh contexts, one for the parser and one for database, API and interface. They could read only the checkout and the scratch folder. They found five blockers and small faults, and checked the fixes themselves until none was left.

| Finding | Severity | Outcome |
|---|---|---|
| Right-to-left text split by hidden characters still froze the page for 10 to 15 s (rest of C-03) | Medium, **blocker** | Fixed: the whole line decides, not its parts. 0.26 s, with a browser test |
| A search in one language took 1 to 24 s right after an import, because one join still relied on statistics | Medium, **blocker** | Fixed: the page is found first, then its files are read. The test counts rows: 7.1 million with the fault, under 60,000 without |
| Finding stored results again on a re-import read all results of the repository for every file, while the database had no statistics for it: 13 s for 8,000 files, 81 s for 20,000 (new through the B-05 fix) | Medium, **blocker** | Fixed: one look-up per content, 0.2 and 0.4 s. The test counts rows: 3.7 million with the fault, under 100,000 without |
| Deleting a repository, and cleaning up old results, read all symbols of the repository for every file in the same situation: 13 s for 3,000 files, and with 30,000 results it stopped at the time limit | Medium, **blocker** | Fixed by a third migration: symbols refer to their file alone. 1.0 s for the 30,000 results |
| Two Arabic presentation characters were missing from the rule for right-to-left text, so a line of them froze the page for 12 s | Medium, **blocker** | Fixed: 0.36 s, with a browser test |
| Java signatures lost modifiers before a type annotation: `public @Nullable String foo()` became `String foo()` (new) | Low | Fixed |
| A line with only a backslash made a valid Python file partial (new) | Low | Fixed |
| Members of local Go and Java types in some places were marked exported | Low | Fixed |
| A chunk label was missing when a decorator with methods stands before a nameless default class | Low | Fixed |
| Lines of imports and exports in partial files had no notice | Low | Fixed: "Lines not guaranteed" |
| Search in a language that makes up nearly the whole index read every symbol (85 to 400 ms) | Low | Fixed: such a search goes by name, 2 ms |
| "Try again" could undo a later navigation | Low | Fixed |
| The notices did not name Emscripten, and said too much about pinned hashes | Info | Fixed |
| Rare cases listed in the backlog | Low, Info | IDX1-V-12 to V-19 |

After the last fix, the parser reviewer had no blocking finding left, and the other reviewer confirmed all blockers fixed and measured. The parser code did not change after its review, apart from one test.

## C.2 Other checks

- **Version and migrations:** `INDEXER_VERSION` is 3. There are three migrations. They apply to an empty database and to databases that have the first one, or the first two, with 50,000 symbols; row counts and checksums stayed equal and the application role kept its rights. Results of versions 1 and 2 were never reused, were marked outdated, and were refused for citations.
- **Older workers:** a worker of the version before cannot overwrite results. Its statement no longer fits the unique key and fails.
- **The whole life cycle without statistics:** 20,000 files, first run, re-run, 1% changed, new indexer version, maintenance and deletion. No statement took over 0.5 s.
- **Citations:** every chunk of valid, broken, Unicode, binary, empty and duplicate files matched the blob in bytes, lines and SHA-256. Excluded files are refused.
- **Licences:** the notices cover the runtime, the bundle, six grammars, Unicode (ICU) and Emscripten. Versions and hashes match the installed packages.
- **IDX1-R-02:** the ING-003 suite has a temporary directory of its own. It passed while other folders kept appearing in the system's, and it still fails when a folder "escapes" into its own.
- **Accuracy after the last changes:** Python 82,141 of 82,141 exact. In TypeScript, JavaScript, Go and Java every range is exact in files without errors. No chunk label is wrong in 42,061 chunks.

- **Errors in development mode:** while browsing the development server, the owner saw "signal is aborted without reason" at several places where requests are cancelled on purpose. In a clean Chromium, none appeared in normal use, with slow answers, or when pages were left midway. With another script wrapping the page's `fetch`, as browser extensions do, the same message appeared 28 times. No code was changed. A check without extensions in the owner's browser is still open.

## C.3 Final results

Run on the final code, in a separate copy with its own frozen install:

| Check | Result |
|---|---|
| Complete `pnpm test:integration`, 7 suites | 174 of 174 |
| `pnpm test` / `test:ui` | 982 passed, 5 opt-in skipped / 128 passed |
| `pnpm test:e2e` | 33 passed, 3 opt-in skipped |
| Linux arm64 (container, own install, Git 2.56.1) | Unit 981 passed, 6 skipped; IDX-001 pipeline 43 of 43 |
| Real stack in a browser: GitHub, ZIP, local files, local Git | 39 checks passed |
| Typecheck, lint, format, build, setup, `git diff --check` | exit 0 |
| `pnpm audit`, trivy, gitleaks | No vulnerabilities, no leaks; the 4 known Dockerfile notes |

- My real-stack script counts one more item as failed, the 401 that the browser logs while signed out. That is expected.
- **Linux:** in a new container, the very first start of `pnpm` in the API start tests twice ran into their 5 s limit, once also in the worker test. Later runs pass, at about 60 ms each. The tests and the scripts they start are the same as on `main`. The cause was found later: `pnpm` asked the npm registry about its own version (CI-001).

# Part D: publication (27 December 2026)

| Item | Value |
|---|---|
| Branch | `feat/idx-001-code-index` |
| Implementation commit | `b4dceb6` |
| Pull request | [#15](https://github.com/Vruxak21/engineering-intelligence/pull/15), squash-merged with `--match-head-commit` |
| Merge commit | `2a57f81`; its tree is identical to the implementation commit's |
| Protections | `main` unprotected; squash merge allowed; no hosted workflow active |
| Secret scan of the staged diff | No leaks |
| Fresh remote clone (head `b4dceb6`) | Frozen install from an empty store, build, typecheck, lint, format, setup and audit pass; unit 982 passed, 5 skipped; UI 128; Playwright 33 passed, 3 skipped; integration 174/174; tree clean |
| Synchronization | Local `main` fast-forwarded to `origin/main` at `2a57f81` |

I did not apply the migrations to the development database; that is the owner's action.
