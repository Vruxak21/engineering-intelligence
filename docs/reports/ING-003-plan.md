# ING-003 plan: ZIP and local project import

- **Task:** `ING-003`, ZIP and local project import (Phase 06; PRD modules M01 ingestion, M17 security). Moved here from ING-002 by owner decision Q10.
- **Stage:** research and planning only. No application code, dependency, schema or configuration change has been made.
- **Date:** 20 December 2026.
- **Baseline:** `main` = `origin/main` = `34b66c9ec3be9eefcad7c1eb99cb336a4d6635a1`. ING-002 (PR #9, records #10) and DEV-001 (PR #11, records #12) are merged, no pull request is open, and the main checkout was clean.
- **Task branch:** `feat/ing-003-zip-local-import`, created from that SHA.
- **Approval:** pending. IDX-001 (parsing and indexing) is not part of this task and is not started.

## 1. Objective

A user imports source code that is not on GitHub, in two ways:

- **ZIP archive:** uploads a `.zip` file.
- **Local project:** selects a folder on this computer, under a root the owner has allowed.

Each import produces an immutable snapshot with the same file list, progress, cancellation, re-import and deletion as GitHub imports.

Every snapshot states honestly where it came from:

- **Git-backed:** a real commit read from a local repository.
- **Source-only:** files with no history. No commit is ever invented for an archive or a plain folder.

Imported code is never executed. Original files are never modified. Nothing leaves the machine.

## 2. Scope

**In scope**

- ZIP upload, streamed to disk with limits; validation and safe reading of the archive.
- Local project selection under owner-configured roots, with and without Git metadata.
- An import preview with counts, warnings and exclusions before anything is stored; configurable exclusion patterns.
- Content hashing (SHA-256 per file, snapshot content digest, archive digest); duplicate detection; immutable snapshots.
- Background jobs with progress, cancellation, retries, crash recovery, re-import and safe deletion.
- Limits on file count, file size, archive size, expanded size and disk use.
- Protection against ZIP bombs, path traversal, symlinks, special files and malicious content.
- An import UI with four sources (Public GitHub, Private GitHub, ZIP, Local project), plus source-aware repository pages.
- Display-path hardening for control and bidirectional characters, for every source.
- Tests, documentation, a decision record (ADR 0009) and memory.

**Out of scope**

- Parsing, chunking and indexing (IDX-001).
- History beyond one commit (M04), branches comparison (M05), sync and polling (M06).
- Other archive formats (`.tar`, `.tar.gz`, `.7z`, `.rar`); nested-archive expansion.
- Browser folder upload (section 4.3, option C), OS-native dialogs, multi-user access control (TEAM-001).
- Malware scanning (no free local engine is bundled; content is never executed or served).

## 3. Current evidence (verified on `34b66c9`)

**Data model** (migration `20261218120000_ing_001_repository_import`, plus ING-002):

- `repositories.provider` is constrained to `'github'`.
- `owner`, `canonical_url` (must match `https://github.com/%.git`) and the unique key `(project_id, provider, owner_key, name_key)` assume GitHub.
- `repository_snapshots.commit_sha` and `ref_name` are `NOT NULL`. `snapshot_files.object_sha` is `NOT NULL`, and `mode` allows only Git modes.
- The exclusion reasons are a fixed list of 10.
- Source-only snapshots therefore need one forward migration.

**Pipeline** (`packages/ingestion/src/import-job.ts`):

- `runRepositoryImport` gets a commit through `ls-remote`, clones, then runs `ls-tree` and content classification (`cat-file --batch`) and publishes.
- Claiming, fencing, progress, cancellation, requeue, the unchanged-content short-circuit, publication, supersede/prune, deletion, ownership marker and maintenance are all source-independent and reusable.
- `TreeParser`, `classifyByMetadata`, `classifyByContent` and `finalizeFile` (`discovery.ts`) can classify entries from any source.

**Git runner** (`git.ts`): an allowlisted environment, `GIT_ALLOW_PROTOCOL=https`, and `file` only behind a test-only option. Git-backed local imports need a deliberate, scoped production path for `file`.

**Upload path** (findings from reading the web and API code):

- The Next.js proxy (`apps/web/lib/backend-proxy.ts`) is a buffer-and-reparse proxy. It allows JSON only (415 otherwise), at most 16 KiB (413), with a 10 s timeout, and always sends JSON upstream.
- Fastify (`apps/api/src/app.ts`, `request-security.ts`) has a global `bodyLimit` of 16 KiB and refuses non-JSON POST bodies with 415. Tests pin both behaviours (`tests/web-repository-proxy.test.ts`, `tests/repository-api.test.ts`).
- An upload therefore needs one dedicated streaming route on each side. The guards stay as they are for every other route.

**UI and client:**

- `repositories-view.tsx` has a two-value source switch (`SOURCES = ["public", "private"]`).
- `repository-client.ts` always sends JSON.
- Repository pages assume GitHub: the "View on GitHub" link, `owner/name`, a non-null `snapshot.commitSha` and the default branch.

**Display:** `decodeTreePath` escapes invalid UTF-8 bytes but not valid control or bidirectional characters (for example U+202E). These can spoof file names, and archives make that easy.

**Prototype checks with Git 2.56.1** (scratch directory, not in the repository):

1. A bare repository can hold blobs written by `git fast-import` plus trees from `git mktree`, with a ref pointing at the tree and no commit.
   - `ls-tree -r -z -l`, `cat-file --batch` and `fsck --strict` all work on it.
   - `mktree` rejects `../x` but accepts an entry named `.git`, so the importer must validate names itself.
2. `git clone --bare --no-local --depth 1 --single-branch file://<repo>`, run with the runner's environment, copied exactly one real commit. The source repository had `core.fsmonitor`, `uploadpack.packObjectsHook`, `core.sshCommand` and a hook set to create sentinel files, and none of them ran.
   - This is a single check, not a proof. Section 9 turns it into a test suite.

**Lockfile:** no ZIP library is present. `ignore@7.0.17`, `picomatch` and `minimatch` exist only as transitive development dependencies.

**Environment:** the patched Git `/opt/homebrew/bin/git` (2.56.1) is available. The system Git is 2.50.1, which is refused by the existing version gate.

## 4. Alternatives and recommended approach

### 4.1 Reading ZIP archives

| Option | For | Against |
|---|---|---|
| **A. Own minimal reader on `node:zlib` (recommended, Q1)** | No dependency. Strict by design: authoritative central directory, local-header cross-check, overlap detection, duplicate names, ZIP64 bounds. Only Stored and Deflate are needed | About 600 lines of security-critical parsing to write; needs a hostile-archive corpus and property tests |
| B. `yauzl` 3.x (MIT; adds `yauzl`, `buffer-crc32`, `pend`) | Mature, streaming, ZIP64, rejects absolute and `..` names | New dependencies under the pnpm trust, age and license policy. Does not detect overlapping entries or local/central mismatches, so a strict layer is still needed |
| C. System `unzip` or `bsdtar` | Nothing to write | Varies by version and platform; writes to the filesystem (symlinks, traversal); hard to bound; another external process attack surface |
| D. Parse the upload as a stream (local headers only) | No temporary file | Not authoritative (data descriptors, central directory overrides); allows mismatch attacks |

**Recommendation: A.**

**Never extract to the filesystem.** Each accepted entry is inflated in a stream, with byte caps that ignore the declared sizes. It is hashed and sniffed, then written straight into the snapshot's object store. No path taken from the archive is ever used as a filesystem path. Path traversal and archive symlinks then cannot touch the disk by construction. Names are still validated for the record.

### 4.2 Storing source-only content

| Option | For | Against |
|---|---|---|
| **A. Git object store without commits (recommended, Q2)** | Same `<snapshot_id>.git` layout, permissions, deletion, prune and storage guards as today. IDX-001 has one reader (`cat-file --batch`) for every source. Content-addressed and deduplicated. Verified by prototype | Object IDs are SHA-1 (Git's own). Needs the patched-Git gate for ZIP imports too |
| B. A plain SHA-256 file store (`objects/ab/cdef…`) | No Git for ZIP imports; SHA-256 IDs | A second layout, reader, prune and deletion path. Schema needs 64-hex IDs |

**Recommendation: A**, with SHA-256 kept alongside as the content hash.

A source-only snapshot is a bare repository with:

- one blob per stored file, written through `git fast-import` (blobs and marks only);
- trees from `git mktree`;
- `refs/revfolio/snapshot` pointing at the root tree, so objects stay reachable (`gc.auto=0`).

It contains **no commit, author, date or message**. The snapshot row records `history = 'none'`, `commit_sha = NULL`, the `tree_sha` and a content digest.

### 4.3 Selecting a local project

| Option | For | Against |
|---|---|---|
| **A. Server-side folder under owner-allowed roots (recommended, Q3)** | Reads the folder in place: no copy through the browser, and Git metadata usable. Bounded walk. The worker already runs natively under `dev:up` | The server reads local paths, so roots must be explicit. Unavailable in a containerised deployment without a bind mount |
| B. A typed path with no roots | Simplest | Violates "never access unrelated local directories" |
| C. Browser folder upload (`webkitdirectory`) | Works with no server path access | Sends every file through HTTP, including `.git` and `node_modules`. Git history would come from an untrusted uploaded `.git`. The page can filter but cannot bound the work |
| D. Native dialog through a helper (`osascript`) | Familiar | macOS-only, pops up from the API process, untestable |

**Recommendation: A.**

- `IMPORT_LOCAL_ROOTS` in `.env` is a list of absolute directories. When it is empty, local import is disabled.
- The UI shows the roots read-only, offers a bounded directory browser (directory names only) and accepts a pasted path.
- Every path is resolved with `realpath` and must stay inside a root.

### 4.4 Local Git repositories

| Option | For | Against |
|---|---|---|
| **A. Git-backed: clone the selected branch from `file://` (bare, depth 1); plus a files-only mode (recommended, Q4)** | Reuses the GitHub pipeline unchanged after the clone. The commit is real. Never touches the index or working tree (no `git status`, so no `core.fsmonitor`). Verified by prototype | Uncommitted changes are not in a Git-backed snapshot (the preview says so; files-only mode covers them) |
| B. Run `ls-tree`/`cat-file` directly against the user's `.git` | No copy | Runs Git inside the user's repository with its full local config (`include.path`, alternates). Snapshot not self-contained |
| C. Copy `.git` and treat it as trusted | — | An untrusted `.git` is a known attack vector (CVE-2024-32004 class) |

**Recommendation: A**, with these controls:

- Allow `GIT_ALLOW_PROTOCOL=file` only for this import kind, only with a resolved path inside a root.
- Refuse `objects/info/alternates`, and any `.git` *file* (worktree or submodule pointer), that leads outside the selected folder.
- List branches through `ls-remote file://…`, not `for-each-ref`.
- A `.git` directory inside a ZIP is never interpreted: it is recorded as excluded (`vcs_metadata`), so archives are always source-only.

### 4.5 Uploads through the existing guards

**Recommended (Q11).** Add one raw-body upload route on each side; every other route keeps its JSON-only, 16 KiB rules.

- **Request:** the body is `application/zip`. A `Content-Length` is required.
- **Next.js handler:** applies the same Host, Origin, `Sec-Fetch-Site` and session checks, then streams `request.body` to Fastify (`duplex: "half"`). It counts bytes and enforces its own cap. Its timeouts are a 60 s idle and a 30 min total.
- **Fastify route:**
  - It has its own content-type parser that leaves the stream unbuffered, plus a per-route `bodyLimit`. The no-`Origin` rule is kept.
  - It writes to `repositories/uploads/<upload_id>.zip` (`0600`, `O_EXCL`).
  - Before accepting, it checks the length against limits and free disk.
  - It verifies the magic bytes and removes the partial file on abort.
- **Browser:** uses `XMLHttpRequest` for upload progress and cancel.
- **Rejected alternative:** multipart. It needs a parser dependency or more code for no benefit, since there is only one file.

## 5. Design

### 5.1 Import kinds

| Kind | Provider | History | Content stored |
|---|---|---|---|
| GitHub public or private (unchanged) | `github` | `git` | Bare clone, all blobs (ING-001) |
| ZIP archive | `archive` | `none` | Included files only (Q5) |
| Local folder, Git-backed | `local` | `git` | Bare clone of the selected branch, depth 1 |
| Local folder, files only | `local` | `none` | Included files only (Q5) |

### 5.2 Data model (one forward raw-SQL migration, `app` schema)

**`repositories`:**

- `provider IN ('github','archive','local')`.
- `owner`, `owner_key` and `canonical_url` become nullable, with a check: GitHub needs all three plus the URL pattern; the others need them NULL.
- New columns:
  - `display_name`;
  - `local_path` and `local_path_key` (realpath, NFC and case-folded key; unique per project);
  - `local_mode IN ('git','files')`;
  - `exclusion_patterns TEXT[]` (at most 100 patterns of 200 characters).
- The existing GitHub unique key becomes a partial index for `provider = 'github'`.

**`repository_snapshots`:**

- `commit_sha` and `ref_name` become nullable.
- New columns:
  - `history IN ('git','none')`, with a check: `git` requires a commit and a ref; `none` forbids both;
  - `tree_sha`;
  - `content_digest BYTEA(32)`;
  - `source_sha256 BYTEA(32)` (archives);
  - `exclusions_digest BYTEA(32)`.

**`snapshot_files`:**

- `object_sha` becomes nullable, but only for excluded entries of source-only snapshots.
- New columns: `content_sha256` (included files); `object_type` and `mode` gain `tree`/`040000` for pruned directories.
- New exclusion reasons (`RULES_VERSION` 2):
  - `user_excluded`, `vcs_metadata`, `special_file`, `encrypted`, `unsupported_compression`;
  - `duplicate_path`, `unreadable`, `outside_root`.

**`repository_imports`:**

- New phases: `inspecting` and `reading`.
- New column: `source_upload_id`.

**New table `import_sources`:**

- Columns:
  - `id`, `project_id`, `repository_id NULL`, `kind IN ('archive','local')`;
  - `status IN ('receiving','received','inspecting','ready','rejected','consumed','expired')`;
  - `byte_size`, `sha256`, `original_name` (display only), `local_path`;
  - `preview JSONB` (bounded to 64 KiB);
  - `created_at`, `expires_at`.
- An upload file is referenced by its row. Maintenance removes expired uploads it has rows for. Files without rows are reported, never removed (as today).

**Unchanged:** `ei_app` keeps DML only. Prisma's `schemas` list is unchanged.

### 5.3 Flow

**ZIP:**

1. Upload: stream to disk; hash; `received`.
2. `source.inspect` job (worker):
   - parse the central directory under limits;
   - classify by metadata;
   - compute the preview: counts, sizes, ratio, top-level folders, warnings, would-be exclusions;
   - check whether the archive or content matches an existing snapshot;
   - set the source `ready` or `rejected`.
3. The user reviews the preview and edits the name and exclusion patterns. Import creates the repository and import (or a re-import into an existing archive repository).
4. `repository.import` (worker, `reading` phase):
   - each included entry is inflated with caps and checked (CRC, sniff, SHA-256), then fed to `fast-import`;
   - excluded entries become metadata rows only;
   - then trees, ref, digest, staging rows and publication, all on existing code.
5. On a terminal state, the upload file is removed (Q8).

**Local, files only:**

1. Inspect: a bounded walk.
   - Uses `lstat` and never follows links.
   - Excluded directories such as `node_modules` and `.git` are pruned and recorded as one row each.
   - Applies to the preview.
2. Import: the walk is repeated, and each included regular file is opened `O_RDONLY | O_NOFOLLOW | O_NONBLOCK`.
   - After opening, `fstat` must match the `lstat` device, inode and size.
   - The file is read up to its recorded size, hashed and written.
   - A change mid-read fails the import with the retryable `source_changed` (Q12).
3. Nothing is ever written under the selected folder.

**Local, Git-backed:**

1. Inspect: `ls-remote` the folder to list branches and `HEAD`, plus the alternates and `.git`-file checks.
2. Import: the existing pipeline with `remoteUrlFor` = `file://<realpath>`, the selected branch and depth 1.
3. The preview states that uncommitted changes are not included.

### 5.4 Limits (configurable, validated in `packages/config`; defaults proposed in Q7)

| Setting | Default | Hard maximum |
|---|---|---|
| `IMPORT_MAX_UPLOAD_BYTES` (compressed archive) | 1 GiB | 8 GiB |
| `IMPORT_MAX_EXPANDED_BYTES` (sum of inflated included files) | 4 GiB | 32 GiB |
| `IMPORT_MAX_TREE_ENTRIES` (archive entries or walked entries; existing) | 200,000 | 1,000,000 |
| `IMPORT_MAX_TREE_PATH_BYTES` (existing) | 64 MiB | — |
| Path length, depth | 4,096 bytes, 64 levels | — |
| `IMPORT_MAX_FILE_BYTES` (larger files are excluded as `too_large`; existing) | 1 MiB | 64 MiB |
| Per-entry ratio (inflated ÷ compressed) for entries over 1 MiB | 200:1 | — |
| Central directory size | 128 MiB | — |
| `IMPORT_MIN_FREE_BYTES` (existing; checked before upload, inspection and import, and during) | 5 GiB | — |
| `IMPORT_MAX_STORAGE_BYTES` (all repository storage) | 50 GiB | — |
| Inspection timeout / import timeout | 2 min / 30 min | — |
| Upload retention if never imported | 24 h | — |
| Concurrent uploads per installation | 1 | — |

Exceeding a limit fails the inspection or import with a specific code (`too_large`, `too_many_files`, `archive_bomb`, `disk_space`, `storage_quota`). Nothing partial is published.

### 5.5 Archive validation rules (strict reader)

**Rejected outright** (code `archive_invalid` or `archive_bomb`):

- Format and structure:
  - not a ZIP (magic bytes); missing or corrupt end of central directory;
  - multi-disk archives;
  - ZIP64 fields out of bounds;
  - central directory larger than the limit;
  - entry count over the limit.
- Entry layout:
  - overlapping entry data (the "non-recursive bomb" construction);
  - a central entry whose local header disagrees (name, method, sizes, flags);
  - data running past the archive;
  - prepended data that the offsets do not account for.
- Content:
  - inflated bytes exceeding the declared size or any cap;
  - per-entry or total ratio over the limit;
  - CRC mismatch.

**Recorded and excluded, never stored:**

- encrypted entries (`encrypted`);
- methods other than Stored and Deflate (`unsupported_compression`);
- symlink, device, FIFO and socket modes in the external attributes (`symlink`, `special_file`);
- names that are absolute, contain `..`, `.`, empty segments, backslashes, drive letters, NUL or control characters, or exceed length or depth limits (`invalid_path`);
- exact, Unicode-normalisation (NFC) or case-fold duplicates of an earlier name (`duplicate_path`);
- any `.git` path segment (`vcs_metadata`);
- nested archives (`binary_extension`; never expanded);
- every ING-001 rule (sensitive, vendored, lockfile, binary, LFS, too large);
- user patterns (`user_excluded`).

**Rules that cannot be overridden:** user patterns can only add exclusions. Nothing re-includes `sensitive`, `special_file`, `symlink`, `invalid_path` or `vcs_metadata`.

### 5.6 Local folder rules

**Roots (`IMPORT_LOCAL_ROOTS`):**

- Must be absolute and existing directories, and not `/` or a home directory itself.
- Validated at worker and API start.

**Selected path:**

- `realpath` must be inside a root after `realpath` of the root.
- A symlinked selection is resolved and must still be inside.

**Never walked**, checked by device and inode:

- `EI_DATA_DIR`;
- `.local/secrets`;
- the credential key file;
- the Revfolio checkout's `.local`.

Any of these inside a selected folder is pruned as `outside_root`.

**Entries:**

- Symlinks are recorded, never followed. FIFOs, sockets and devices are never opened.
- Regular files with more than one hard link are excluded as `special_file` (Q13).
- Permission-denied entries are recorded as `unreadable`.

**Bounds:** the walk is iterative, bounded by entries, depth, time and the cancellation signal.

### 5.7 Duplicate detection and immutability

**Within a snapshot:** duplicate names (exact, NFC, case-fold) are excluded. The first occurrence wins and the rest are listed.

**Across imports:** the snapshot `content_digest` is SHA-256 over the sorted `(path_sha256, content_sha256, mode)` of included files plus the exclusions digest and `RULES_VERSION`.

- On a re-import with an equal digest whose stored content is present, the import is marked `unchanged` and no new snapshot is created (as ING-001 does with commit SHAs).
- An identical archive with a different file name is also recognised.

**Across repositories:** the preview warns when the same archive SHA-256 or content digest is already the current snapshot of another repository in the project. Importing is still allowed.

**Immutability:**

- A published snapshot's rows are never updated except for its state (supersede/prune).
- Object directories are made read-only (`0500`/`0400`) after publication. Integration tests confirm that the API has no write path.
- Snapshot management uses the existing model: current, superseded, then pruned after the grace period (Q10), with an import history per repository.

### 5.8 Jobs, progress, cancellation, retries, recovery

- **New queue:** `source.inspect` (payload: source id only).
- **Imports reuse `repository.import`:** the worker dispatches on provider and mode. Claim, fence, heartbeat, `cancel_requested`, requeue on shutdown and attempt counting are all unchanged.
- **Progress:**
  - archive: bytes inflated and entries processed against the central directory totals;
  - folder: entries walked against the preview totals;
  - Git-backed: as today.
- **Transient errors:** `source_changed`, `disk_space` while other imports run, and `internal`.
- **Permanent errors:** `archive_invalid`, `archive_bomb`, `source_missing` (folder removed or outside roots), `upload_missing`.
- **Maintenance:** adds expiry of `import_sources`. A source referenced by a running or queued import is never removed. Temporary object stores live under `repositories/tmp` and use the existing guards.

### 5.9 API (Fastify, loopback, session required; mirrored by Next.js handlers)

**Uploads:**

- `POST /projects/:id/uploads`: streaming `application/zip`; header `x-revfolio-filename` (display only, validated). Returns the source id.
- `GET /sources/:id`: status and preview.
- `DELETE /sources/:id`: abandon an upload.

**Local sources:**

- `GET /local/roots`.
- `GET /local/browse?root=&path=`: directory names only, at most 500, no hidden entries except a "has .git" flag.
- `POST /projects/:id/local-sources` `{path}`: starts an inspection.

**Imports:**

- `POST /projects/:id/repositories/archive` `{sourceId, name, exclusionPatterns}`.
- `POST /projects/:id/repositories/local` `{sourceId, name, mode, branch?, exclusionPatterns}`.
- `POST /repositories/:id/imports` gains an optional `{sourceId}` (archive re-import) and re-reads folders.
- `PUT /repositories/:id/exclusions` `{patterns}` applies from the next import.

**Response changes:** `provider`, `history`, `source` (archive name and short SHA-256, or local path), `webUrl` only for GitHub, and `commitSha` nullable on snapshots. Existing response fields keep their meaning.

### 5.10 Web

- **Source switch:** four options (Public GitHub, Private GitHub, ZIP archive, Local project), with the same keyboard behaviour and accessible names.
- **ZIP panel:**
  - drop zone and file input (`.zip`), with upload progress and cancel;
  - a preview card: entries, expanded size, ratio, warnings, exclusions by reason with examples;
  - an editable pattern list, a repository name, and Import.
- **Local panel:**
  - roots, a folder browser and a path field;
  - a preview including Git detection, a branch picker and the history note;
  - Git-backed versus files-only choice, patterns, and Import.
  - When no roots are configured, it explains how to set `IMPORT_LOCAL_ROOTS`.
- **List and detail:**
  - source badges ("Git · `abc1234…`" versus "Source snapshot · no Git history");
  - "View on GitHub" only for GitHub;
  - a source line (archive name and digest, or path);
  - re-import (upload a new archive or re-read the folder);
  - deletion text: "Removes Revfolio's copy. Your files are not touched."
- **Display paths:** control and bidirectional characters are shown escaped, for every source.

### 5.11 `dev:up` / `dev:down` and zero cost

- The migration is applied by `dev:up` through `db:migrate:deploy`. Running it on the owner's development database needs separate approval at the testing stage (Q14).
- The new variables are documented in `.env.example` and `SETUP.md`. The worker runs natively, so local roots are readable.
- No new service, container, port or paid component. Ollama is untouched.

## 6. Files (planned)

**Database:**

- `packages/database/prisma/migrations/2026122xxxxxxx_ing_003_local_sources/migration.sql`
- `packages/database/src/repositories.ts`
- `packages/database/src/import-sources.ts` (new)

**Ingestion:**

- New: `packages/ingestion/src/zip-reader.ts`, `archive-import.ts`, `folder-walk.ts`, `folder-import.ts`, `local-roots.ts`, `object-store.ts` (fast-import/mktree), `exclusion-patterns.ts`.
- Changed: `discovery.ts` (rules v2, display escaping), `errors.ts`, `import-job.ts` (dispatch), `git.ts` (scoped `file` protocol, `fast-import`/`mktree`), `maintenance.ts`, `storage-ownership.ts` (service directory `uploads`).

**Queue, config and storage:**

- `packages/queue/src/repository-jobs.ts`
- `packages/config/src/*` (limits, roots)
- `packages/storage/src/index.ts` (exclusive file create for uploads)

**API:**

- `apps/api/src/app.ts`, `request-security.ts` (one route exception)
- `upload-routes.ts` and `local-routes.ts` (new)
- `repository-routes.ts`

**Worker:**

- `apps/worker/src/repository-worker.ts`
- `source-worker.ts` (new)

**Web:**

- `apps/web/app/api/projects/[id]/uploads/route.ts` (streaming), plus local and source handlers
- `apps/web/lib/backend-proxy.ts` (shared guard export only), `repository-client.ts`
- `components/repositories/*`; `zip-import.tsx` and `local-import.tsx` (new)

**Tests:**

- `tests/ing003-*.test.ts`; `tests/helpers/zip-fixture.ts` (archive builder, including hostile constructions); `tests/web/ing003-ui.test.tsx`; `tests/e2e/ing-003.spec.ts`

**Docs:**

- `docs/decisions/0009-zip-and-local-import.md`
- `ARCHITECTURE.md`, `DATA_API.md`, `SECURITY.md`, `SETUP.md`, `.env.example`, README, reports and memory

## 7. Security, privacy and resource risks

| ID | Risk | Mitigation | Residual |
|---|---|---|---|
| S1 | Decompression bombs (ratio, overlap, quine) | Caps on inflated bytes that ignore declared sizes, ratio limits, overlap detection, no recursion, entry and size limits | — |
| S2 | Path traversal or absolute names | No extraction to the filesystem; names validated and excluded | — |
| S3 | Symlinks and special files (archive or folder) | Archive: never materialised. Folder: `lstat`, `O_NOFOLLOW`, no FIFOs or devices, `realpath` containment | — |
| S4 | Reading unrelated directories | Owner-set roots; `realpath` containment; Revfolio data and secrets pruned by inode | Everything inside a root is readable by the import; the owner chooses the roots |
| S5 | Executing project code | Nothing executed; Git never touches a working tree or index; hostile-config tests | Git itself parses untrusted data: the patched-Git gate stays mandatory |
| S6 | Modifying the original folder | Read-only opens; no writes under roots; before/after tree hash (excluding atime) | Access times change |
| S7 | Hostile `.git` (alternates, gitfile, config) | `file://` clone only; alternates and outside gitfiles refused; ZIP `.git` ignored | — |
| S8 | Secrets at rest | Source-only: excluded files' content is never stored (Q5). Git-backed: as ING-001 (bare clone holds all blobs) | Full-disk encryption recommended |
| S9 | Upload abuse (size, slow body, disk fill) | Length required; streaming cap; idle and total timeouts; one concurrent upload; free-disk and quota checks; partial removal | A local caller holding a session can fill up to the limits |
| S10 | Spoofed names in the UI | Escaped control and bidirectional characters; names never rendered as HTML | — |
| S11 | TOCTOU in folders | `fstat` after open; size-bounded read; `source_changed` | A file changed and changed back during the read is not detected |
| S12 | Memory exhaustion | Streaming everywhere; bounded prefixes; batched rows; caps on central directory and preview | — |

Licensing: no new dependency under the recommendations (Q1 A, Q6 B). Zero cost: everything is local.

## 8. Acceptance criteria (measurable)

| ID | Criterion | Evidence |
|---|---|---|
| Z01 | A valid archive of a 1,000-file fixture imports. Included and excluded counts and every file's SHA-256 match the generator's manifest | Integration |
| Z02 | Each hostile archive in the corpus (section 9; at least 40 constructions) is rejected or excluded with its expected code. No file outside the snapshot store is created (filesystem diff of `EI_DATA_DIR` and `/tmp`) | Integration |
| Z03 | A 10 GiB-expanding bomb is stopped with `archive_bomb` within 2× the cap of inflated bytes. Peak worker RSS growth stays at or below 128 MiB | Integration with RSS sampling |
| Z04 | An overlapping-entries archive and a local/central mismatch are both rejected | Unit |
| Z05 | Upload of a 1 GiB archive: API RSS growth at or below 64 MiB. Over-length, lying length, wrong type, missing session and cross-origin requests are refused (413/400/415/401/403). An aborted upload leaves no file | API and integration |
| Z06 | Sensitive and excluded files from archives and folders are absent from the object store (sentinel scan of storage: 0 matches) | Integration |
| Z07 | A ZIP containing `.git/` (with hooks and a hostile config) imports as source-only. Its `.git` entries are `vcs_metadata`, and no sentinel command runs | Integration |
| L01 | Paths outside the roots, `..`, a symlink escaping a root, and a root containing `EI_DATA_DIR` are refused or pruned as specified | Integration |
| L02 | FIFO, socket, device, hard link, unreadable file and symlink loop are recorded with their reasons. The import never blocks (finishes within 30 s on the fixture) | Integration |
| L03 | The source folder, including `.git`, has an identical content hash and file list before and after preview, import, re-import and deletion | Integration |
| L04 | Git-backed import of a fixture repository records the real HEAD commit SHA and branch. The hostile-config fixture (fsmonitor, hooks, packObjectsHook, sshCommand, alternates outside) runs nothing and refuses alternates | Integration |
| L05 | Files-only import of a folder with `.git` records `history = none` and no commit SHA. No snapshot without `.git` ever shows a commit (database check and UI test) | Integration and UI |
| L06 | A file modified during the read fails the attempt with `source_changed`, then succeeds on retry | Integration |
| C01 | Re-importing an identical archive or an unchanged folder marks the import unchanged and creates no snapshot. Any content or pattern change creates a new snapshot that supersedes the old | Integration |
| C02 | Cancel during inspection and during reading stops within 5 s. Worker restart mid-import requeues without using an attempt. Maintenance removes expired uploads and never unreferenced files | Integration |
| C03 | Deleting archive and local repositories removes rows, object stores and uploads. The local source folder is untouched (L03) | Integration |
| C04 | User exclusion patterns exclude as `user_excluded` and cannot re-include protected reasons | Unit |
| C05 | Limits: entry count, path bytes, depth, expanded bytes, storage quota and minimum free disk each fail with their code at limit + 1 | Unit and integration |
| U01 | The four-source switch, ZIP and local panels, preview, badges and history note render. Keyboard-only operation works and axe reports 0 violations | UI and Playwright |
| U02 | GitHub imports, pages and the "View on GitHub" link behave exactly as before | Existing suites |
| D01 | Control and bidirectional characters in names are shown escaped in the file table | Unit and UI |
| R01 | All existing suites pass unchanged (unit, UI, formal, integration, E2E). Build, typecheck, lint, format, audit and setup checks pass. pnpm policies unchanged; no new dependency unless approved | Command output |
| R02 | `dev:up` applies the migration and starts with the new queue on an isolated database; `dev:down` unchanged | Isolated run |
| R03 | ADR 0009, `SETUP.md`, `DATA_API.md`, `SECURITY.md`, `.env.example` and memory updated; gitleaks clean | Review |

## 9. Security test strategy

**Hostile archive corpus.** Archives are generated in tests by `tests/helpers/zip-fixture.ts`, never downloaded.

- **Bombs:** ratio bomb (zeros); overlapping-entry bomb (Fifield construction); quine-style self-reference; deeply nested ZIP-in-ZIP (not expanded); many tiny entries; lying sizes in the local header, central directory and data descriptor; CRC mismatch.
- **Names:** `../x`, `/abs`, `C:\x`, `a\..\b`, `a/./b`, `a//b`, trailing slash on files, NUL, control characters, U+202E, overlong UTF-8, non-UTF-8 bytes; NFC/NFD duplicates, case duplicates, exact duplicates; 4,097-byte names, 65-level depth.
- **Entry types:** Unix symlink, device, FIFO and socket modes; directory entries with data; encrypted (traditional and AES flags); methods 9, 12, 14, 93, 95, 99.
- **Structure:** multi-disk; ZIP64 valid, overflowing and inconsistent; truncated; prepended stub (self-extractor); appended junk; two central directories; local/central name mismatch; non-ZIP renamed `.zip`; empty archive; comment containing a fake end record.
- **Content:** `.env`, `id_rsa`, `.git/hooks/*`, a `.git/config` with fsmonitor and hooks; HTML/SVG/JS payloads (never rendered); LFS pointers; binaries.

**Hostile folders** (temporary directories under a test root):

- symlinks out of the root, to the root and in loops; FIFO; socket; device where permitted (otherwise skipped and recorded); hard link to a file outside the root;
- `chmod 000` files and directories;
- files that grow or shrink during the read;
- a selected path through a symlink; a root containing a fake `EI_DATA_DIR`;
- Git fixtures: hostile config, hooks, alternates outside, `.git` file pointer, unborn `HEAD`, detached `HEAD`, 300 branches.

**Process and side-effect checks:**

- sentinel files for every hook and config command;
- `ps` sampling for project-named processes;
- before/after hashes of source folders;
- filesystem diff outside `EI_DATA_DIR`;
- storage sentinel scans for excluded secrets.

**API:**

- every new route against the request-security matrix (Host, Origin, `Sec-Fetch-Site`, session, unknown fields, query rules);
- upload edge cases (length, type, abort, slow body);
- `GIT_ALLOW_PROTOCOL` stays `https` for GitHub imports (environment builder test).

**Robustness:** property tests over random archive mutations (bit flips and truncations of valid fixtures). The reader must reject or succeed, never hang, crash or exceed caps. At least 5,000 cases per run.

**Measurements:** RSS sampling for Z03 and Z05; timing recorded, not promised (PRD quality targets).

**Review:** a fresh-context security review of the reader, walker, upload route and Git file-protocol path, given the code and specifications but not the test report.

**Regression:** all ING-001 and ING-002 suites; three unit-suite runs; fresh remote-clone verification before publication.

## 10. Implementation sequence

1. Migration and data layer; configuration and limits.
2. ZIP reader with the hostile corpus (unit level first).
3. Object store (`fast-import`, `mktree`) and the archive import path through the existing job.
4. Upload routes (Fastify and Next.js) and `import_sources` with inspection.
5. Local roots, walker, files-only import; Git-backed local import.
6. Exclusion patterns, duplicate detection, digests, re-import, maintenance.
7. UI (four sources, panels, badges), display escaping.
8. Integration, E2E, documentation, ADR 0009.

Internal checkpoints after steps 3, 5 and 7: the diff is inspected and reported within the implementation stage.

## 11. Workflow and approval gates

Per `AGENTS.md`:

1. Implementation starts only after this plan is approved.
2. Stop before formal testing.
3. Stop before review.
4. Stop before fixes or publication.

Applying the migration to the owner's development database needs explicit approval (Q14); all testing uses isolated databases and storage. Publication follows `GIT_WORKFLOW.md`. Hosted CI stays inactive. IDX-001 is not started.

## 12. Estimated size

Roughly 6,000–8,000 lines of code and tests across about 45 files, one migration and one ADR. This is about twice ING-002, mostly the ZIP reader, the hostile corpus and the walker.

## 13. Owner decisions

| # | Question | Recommendation |
|---|---|---|
| Q1 | ZIP reader | Own strict reader on `node:zlib`, no dependency (4.1 A). Alternative: `yauzl` plus a strict layer (three new packages) |
| Q2 | Storage for source-only snapshots | A Git object store with blobs and trees, a ref to the tree, and no commit (4.2 A). Alternative: a separate SHA-256 file store |
| Q3 | Local folder access | Server-side reading under `IMPORT_LOCAL_ROOTS` set in `.env`; local import disabled while empty; roots shown read-only in Settings (4.3 A). Alternative: roots editable in Settings |
| Q4 | Local Git | Git-backed mode clones the chosen branch from `file://` at depth 1 (real commit); a files-only mode is offered for every folder; a `.git` inside a ZIP is always ignored (4.4 A) |
| Q5 | Storing excluded content (source-only) | Never store excluded files' content, so `.env` and keys are not at rest; metadata rows only. Git-backed imports keep ING-001 behaviour |
| Q6 | Exclusion patterns | Add-only, gitignore-style subset (`*`, `**`, `?`, trailing `/`, leading `/`) implemented in-house (B), no `.gitignore` reading in this phase. Alternative (A): the `ignore` package (MIT, already in the lockfile transitively) with honouring of `.gitignore` in files-only mode |
| Q7 | Limit defaults | As in section 5.4: upload 1 GiB, expanded 4 GiB, 200,000 entries, ratio 200:1, storage quota 50 GiB, free disk 5 GiB |
| Q8 | Uploaded archive retention | Delete once the import is terminal; unused uploads expire after 24 h. Alternative: keep the archive with the repository |
| Q9 | Identity and re-import | Archive repositories are named by the user; a re-import uploads a new archive into the same repository. Local repositories are unique per project and real path; a re-import re-reads the folder |
| Q10 | Snapshot retention | Keep ING-001 behaviour (current, plus superseded until pruned after 15 min). Alternative: keep the last K snapshots |
| Q11 | Upload transport | One raw `application/zip` streaming route on each side (4.5); all other routes keep JSON-only, 16 KiB |
| Q12 | Folder changes during import | Fail the attempt with retryable `source_changed`. Alternative: snapshot whatever was read |
| Q13 | Hard-linked files in folders | Exclude as `special_file` (conservative: a hard link can expose a file from outside the root). Alternative: include |
| Q14 | Migration on your development database | Only after the isolated tests pass, with your explicit approval at that stage; until then use isolated databases. `dev:up --skip-migrate` avoids an accidental apply |
| Q15 | Delivery | One task and one pull request, with internal checkpoints. Alternative: two pull requests (ZIP first, then local) |

## 14. Owner decisions and required corrections (approved 21 December 2026)

The plan was approved with these decisions. Where they differ from the proposals above, the decision applies. See [ADR 0009](../decisions/0009-zip-and-local-import.md) and the [implementation report](./ING-003-implementation.md).

| # | Decision |
|---|---|
| Q1 | **Changed from the proposal:** use a maintained ZIP library (`yauzl` 3.4.0) with strict additional validation, rather than an own reader. Licence (MIT), advisories (GHSA-gmq8-994r-jv83 affects ≤ 3.2.0 only) and the supply-chain policy were verified before adoption. |
| Q2 | Git object storage, without fabricated commits. |
| Q3 | Explicitly configured local roots, disabled by default. |
| Q4 | Git-backed and files-only modes. |
| Q5 | Never persist excluded file contents in source-only object stores. |
| Q6 | Add-only exclusion patterns with bounded matching. |
| Q7 | The proposed configurable resource limits. |
| Q8 | Delete uploaded archives after terminal import states; unused uploads expire after 24 hours. |
| Q9 | The proposed repository identity and re-import behaviour. |
| Q10 | Preserve existing snapshot retention. |
| Q11 | Dedicated streaming upload routes. |
| Q12 | Retry when a local source changes during import. |
| Q13 | Exclude hard-linked files. |
| Q14 | Isolated databases only; the development migration needs separate approval. |
| Q15 | One task and one PR, with internal checkpoints. |

**Required security corrections:**

1. Protect against parent-directory symlink races and filesystem TOCTOU attacks.
2. Reject ambiguous archive paths, including file/directory conflicts and normalisation collisions.
3. Verify hostile local Git configuration, external references and command-execution isolation; disable Git-backed local import if safe isolation cannot be established.
4. Enforce aggregate disk, memory and concurrency limits.
5. Protect temporary archives containing sensitive content, and document their retention risks.
6. Reflect preview and exclusion changes accurately before publication.

The implementation report, section 3, maps each correction to the code and its tests.
