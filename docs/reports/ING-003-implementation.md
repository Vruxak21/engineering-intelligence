# ING-003 — ZIP and local project import: implementation report

**Status: implementation complete; formal testing not started.**

| | |
|---|---|
| Date | 21 December 2026 |
| Branch | `feat/ing-003-zip-local-import`, from `main` `34b66c9` |
| Committed | Nothing |
| Plan and decisions | [ING-003-plan.md](./ING-003-plan.md), approved with owner decisions Q1–Q15 and six security corrections (section 14) |
| Decision record | [ADR 0009](../decisions/0009-zip-and-local-import.md) |

## 1. Summary

Owners can now import:

- **A ZIP archive**, uploaded from the browser. It becomes a source snapshot without Git history.
- **A folder** under explicitly configured roots, in one of two modes:
  - files only (a source snapshot);
  - Git-backed (the latest commit of a local branch, with its real commit SHA).

Before importing, every source gets a metadata-only preview: counts by exclusion reason, examples and warnings. Exclusion patterns can be added and the preview recomputed.

Uploaded archives are deleted after their import, or after 24 hours unused. Nothing from a source is extracted, executed or used as configuration. Excluded content is never stored.

## 2. What changed

**Dependencies**
- `yauzl` 3.4.0 in `@local/ingestion`, and `@types/yauzl` 3.4.0 in the root dev dependencies. The lockfile adds `yauzl`, `pend` and `@types/yauzl`.
- No pnpm policy changed.

**Database**
- Migration `20261220120000_ing_003_local_sources` (see `DATA_API.md`).
- New `packages/database/src/import-sources.ts`; `repositories.ts` extended.

**Ingestion** (`packages/ingestion/src`)
- New modules:
  - `archive-reader.ts`: strict layer over `yauzl`;
  - `exclusion-patterns.ts`;
  - `object-store.ts`: tree planning and digests;
  - `local-source.ts`: roots, no-follow walk, read-time verification;
  - `local-git.ts`: `.git` inspection and the isolation probe;
  - `source-import.ts`: listing, preview and storing;
  - `source-inspection.ts`: the inspect job and maintenance.
- `import-job.ts` is refactored into three acquire steps with shared discovery and publication.
- `git.ts` gains the local clone and the object-store writers.
- `discovery.ts` gains source classification and Git-style `.git` name detection.
- `errors.ts` gains nine error codes; `progress.ts` gains the `reading` phase; `storage-ownership.ts` adds `uploads`.

**Config and queue**
- `packages/config`: seven `IMPORT_*` settings.
- `packages/queue`: the `source.inspect` queue (concurrency 1, singleton per source).

**Worker** (`apps/worker`)
- The inspect worker and source maintenance.
- Local access, with protected paths.
- The Git isolation probe at start-up.
- A `local_sources` start-up log line.

**API** (`apps/api`)
- `source-routes.ts`: the streaming upload, sources, local browsing, archive and local import, and pattern routes.
- `request-security.ts`: a per-route raw ZIP body type.
- `repository-routes.ts`: re-import accepts `sourceId`.
- `github-routes.ts` ignores non-GitHub repositories.

**Web** (`apps/web`)
- `lib/upload-proxy.ts`: the streaming proxy.
- Nine new route handlers.
- `backend-proxy.ts`: a per-route query-value length.
- `repository-client.ts`: types, `sourceClient`, and an XHR upload with progress and cancel.
- `components/repositories/source-import.tsx`: the ZIP and Local panels, preview, pattern editor and badges.
- The list and detail views: a four-way source switch, no GitHub link for other providers, nullable commit handling, archive re-import, pattern editing, and a "changed after preview" notice.

**Documentation**
- ADR 0009 and plan section 14.
- `ARCHITECTURE.md`, `DATA_API.md`, `SECURITY.md` (including the temporary-archive retention risk) and `SETUP.md`.
- `.env.example`.
- Project memory.

**Size, including documentation:** 40 tracked files changed (+2,436/−249) and 31 new files or folders (about 8,100 lines of new code and tests).

## 3. Required security corrections: where and how tested

| Correction | Implementation | Regression tests |
|---|---|---|
| 1. Symlink races and TOCTOU | `local-source.ts`. **Linux:** descriptor-relative opens through `/proc/self/fd` with `O_NOFOLLOW`, plus a real-path check. **macOS:** `O_NOFOLLOW_ANY`, with device and inode checks before and after each listing. Names that fail to open give `source_changed`. Files are re-verified when read (dev, ino, size, mtime, nlink). Hard links are excluded (Q13). | `ing003-folder-walk.test.ts` (9): links recorded and not followed; links out of the root refused; hard links and FIFOs excluded; a parent directory swapped for a link before a read gives `source_changed`; changed content or mtime gives `source_changed`; protected paths refused and never listed; entry limits. `ing003-source-import.test.ts`: folder import with no link following. |
| 2. Ambiguous archive paths | `archive-reader.ts`: traversal, absolute and drive names, backslash, empty segments, duplicates, NFC collisions, explicit and implicit file/directory conflicts, Unicode-path field mismatch, directory-mode mismatch. Disguised `.git` names in `discovery.ts`. | `ing003-archive.test.ts` (37 tests) and `ing003-source-import.test.ts` (hostile archive gives `archive_ambiguous`). |
| 3. Hostile local Git | `local-git.ts`: no links, `commondir`, `gitdir` or alternates; same device; dangerous configuration keys refused (config read with `--no-includes`). Clone over `file://` with `--no-local`, an isolated config and environment, and fsck. A start-up probe with a hostile repository; Git-backed mode is disabled if it fails. | `ing003-local-git.test.ts` (8): each hostile setting refused, and the probe shows that no marker command ran (it passed on this machine). |
| 4. Aggregate limits | One upload at a time; size, quota and free-disk checks before any byte is accepted; expanded-size, ratio, entry and path limits; per-file read bound; preview cap of 60 KB; inspect concurrency 1. | `ing003-api.test.ts` (size, quota, busy); `ing003-archive.test.ts` (ratio, overlap, limits). |
| 5. Temporary archives | Written `.part` with mode 0600 in the storage service directory and renamed only when complete; SHA-256 verified at import; deleted after terminal states or rejection; 24-hour expiry; orphaned `.part` files removed; maintenance runs only while storage ownership is verified. The retention risk is documented in `SECURITY.md` and `SETUP.md`. | `ing003-api.test.ts` (mode 0600; incomplete upload removed); `ing003-source-import.test.ts` (SHA mismatch gives `upload_missing`). **Release and expiry against a real database are not yet tested** (integration). |
| 6. Previews and exclusions before publication | Editing patterns resets the source and discards its preview; the API needs `ready`; the UI blocks Import while edits are unapplied or a preview is pending. The import recomputes the preview digest and records `preview_changed`; the unchanged short-cut compares the exclusions digest. | `ing003-source-import.test.ts` (unchanged versus `previewChanged`); `web/source-import.test.tsx` (Import blocked until patterns are applied and the new preview is ready); `ing003-api.test.ts` (pattern change re-inspects). |

## 4. Checks run during implementation (essential checks only, not formal testing)

All of these were run on 21 December 2026 with Node 24.24.0, from the repository root:

| Command | Result |
|---|---|
| `pnpm typecheck` | exit 0 |
| `pnpm lint` | exit 0 |
| `pnpm format:check` | exit 0, after `prettier --write` on the 24 files this task changed |
| `python3 scripts/check_setup.py` | exit 0 |
| `TEST_GIT_BINARY=/opt/homebrew/bin/git pnpm exec vitest run` (full unit) | exit 1: 705 passed, 5 skipped, **1 failed**. The failure was `tests/api-lifecycle.test.ts` › "pnpm dev:api starts hot reload…", a 5 s restart timeout under parallel load. Run alone twice, it passed 8/8 both times. This is recorded as a load-sensitive timing test, not a regression; formal testing should confirm it. |
| `pnpm test:ui` | exit 0: 89 passed. One existing keyboard test (`github-ui.test.tsx`, R-14) was updated for four sources instead of two. |
| Focused re-run after formatting: `vitest run tests/ing003-*.test.ts tests/web-upload-proxy.test.ts tests/web-repository-proxy.test.ts tests/repository-api.test.ts tests/ing002-api.test.ts tests/ingestion-import-job.test.ts` | exit 0: 235 passed |
| After adding the two folder-walk tests: `vitest run tests/ing003-folder-walk.test.ts`, then `eslint` and `tsc -p tsconfig.tools.json` | exit 0: 9 passed; lint and types clean |

**Not run:**
- integration tests (no database has had the migration applied);
- Playwright;
- `pnpm build`;
- `pnpm audit`.

No development data, volume or container was touched.

**Defect found and fixed while writing tests:** the upload proxy accepted an empty `content-length` header, because `Number("")` is 0. It now requires 1–16 digits and a value above 0.

## 5. Deviations from the plan

- **Q1:** `yauzl` plus a strict layer replaces the proposed own reader (owner decision).
- **Folder listing on macOS** is path-based with identity checks; it cannot be descriptor-relative, because `/dev/fd/N` cannot list directories. On Linux it is descriptor-relative.
- **Never-read entries:** snapshot rows for entries that are never read (links, pruned directories, special files) may have a NULL `object_sha`.
- **Pruned directories** are recorded as one `tree` row (mode `040000`) instead of one row per file inside them.

## 6. Known limitations (to confirm or accept in review)

1. **macOS walk.** Not descriptor-relative (see section 5). A race is detected (`source_changed`) rather than structurally impossible.
2. **Local `.git` inspection.** Uses path-based `lstat` walking before the clone. The clone itself is isolated, and the probe proves the configuration overrides work.
3. **`.gitignore`.** Not honoured in files-only mode. Owners can add patterns.
4. **Unchanged content.** Inspection does not detect content identical to the current snapshot; the import's unchanged short-cut does. *Remediation (T3-13) added a preview warning for an archive whose SHA-256 matches another repository's current snapshot.*
5. **Snapshot directories** are not made read-only (`chmod`), as the plan mentioned. *Superseded by remediation: snapshots are sealed read-only (see [ING-003-remediation.md](ING-003-remediation.md)).*
6. **Storage quota** (`IMPORT_MAX_STORAGE_BYTES`) is checked when an upload starts, not before each local-folder import. Local imports are still bounded by the expanded-size and free-disk limits. *Superseded by remediation (T3-02): the quota is enforced for every source, existing snapshots and concurrent jobs.*
7. **Upload size.** Uploads need a declared `content-length`, and chunked uploads are refused. Browsers always declare it for a `File`. *Correction (testing finding T3-08): when this was written the API accepted chunked uploads; only the web proxy refused them. Remediation made the API refuse them with `411 length_required`.*
8. **Git-backed local import** depends on the start-up probe. On a Git build where any hostile setting runs, only files-only mode is offered.

## 7. Next steps (need approval)

1. **Formal testing** on isolated infrastructure:
   - integration tests for the migration constraints, `import-sources` store, `attachSource`, release and expiry, and the inspect queue;
   - the full unit and UI suites;
   - Playwright;
   - build;
   - audit;
   - the hostile corpus on Linux, if a Linux runner is available.
2. **Formal review.**
3. **Owner approval** to apply the migration to the development database.
4. **Publication**, under `GIT_WORKFLOW.md`.

Do not commit, push, merge or begin Phase 07 before approval.
