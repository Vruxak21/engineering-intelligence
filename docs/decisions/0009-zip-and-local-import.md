# ADR 0009 — ING-003 ZIP and local project import

Status: accepted (plan approved 21 December 2026 with owner decisions Q1–Q15 and six required security corrections). Implemented on `feat/ing-003-zip-local-import`, uncommitted. Formal testing, code review and remediation of the review findings are done; publication was approved on 24 December 2026. The migration has been applied only to isolated test databases.

## Context

ING-001 and ING-002 import GitHub repositories as Git snapshots. Owners also need to import code that is not on GitHub:

- a ZIP archive uploaded from the browser;
- a folder on the same computer, with or without Git.

Both are untrusted input. A hostile archive can contain path traversal, ambiguous names, overlapping entries or a decompression bomb. A local folder can change while it is read, or contain symbolic links, hard links, special files or a hostile `.git` configuration.

Revfolio stays local-first and zero-cost: there is no hosted parser and no paid dependency, and imported code is never executed.

## Decision

### Archive reading (Q1)

- **Library.** `yauzl` 3.4.0 (MIT), whose only dependency is `pend` 1.2.0 (MIT); `@types/yauzl` 3.4.0 is a development dependency.
  - No install scripts. Published 7 June 2026, well past the seven-day release-age policy.
  - GHSA-gmq8-994r-jv83 (medium) affects versions up to 3.2.0 only; `pend` has no advisories.
  - The lockfile passed pnpm's policy check with exactly these three additions. No pnpm policy was relaxed.
- **Strict layer (`archive-reader.ts`).** Opened with `lazyEntries`, `decodeStrings: false`, `validateEntrySizes` and `strictFileNames`. Before any content is read, the layer indexes the whole central directory and refuses:
  - **`archive_ambiguous`:** empty, NUL, backslash, absolute, drive-letter, `.`, `..` or empty-segment names; duplicate raw names; names that collide after NFC normalisation; file/directory conflicts, including implicit parents; names that differ only by letter case (remediation, owner decision: they would overwrite each other on a case-insensitive file system); a Unicode-path extra field (0x7075) that disagrees with the name; a directory mode without a trailing slash.
  - **`archive_invalid`:** names flagged UTF-8 that are not; local/central header mismatches (name, method, flags; CRC and sizes unless bit 3 is set); prepended data or gaps between entries; stored entries whose sizes differ.
  - **`archive_bomb`:** overlapping entries; a compression ratio above `IMPORT_MAX_ARCHIVE_RATIO` (ignored below 1 MiB); an entry that inflates past its declared size (yauzl's size check included).
  - **`too_many_files` or `too_large`:** entry count, path length, depth, central-directory size or declared expanded size over its limit.
- **Reading.** CRC-32 is verified while streaming, and every entry read is bounded by `maxBytes`.
- **Not refused, but warned and recorded.** Encrypted entries, unsupported compression and special modes are recorded as excluded rows, never read. Names without the UTF-8 flag, and an archive identical (same SHA-256) to the current snapshot of other repositories, are shown as preview warnings.

- **Limits while indexing (review ZIP-1).** Path length and depth are checked as each name is read. An entry over them is recorded as excluded (`invalid_path`) and takes no part in the collision checks; a name over 32,768 bytes makes the archive invalid. Collisions are found by sorting, so the cost no longer grows with the square of the depth, and indexing stops when the job is cancelled or times out.
- **Collisions (review ZIP-6).** Names equal after Unicode normalisation or letter-case folding are ambiguous, also between a file and a folder, and also when a file is used as a folder. Folders that differ only in case are allowed.
- **Names are classified raw and shown escaped (review ZIP-2).** Every rule reads the decoded name; escaping of invisible and bidirectional characters applies to display only. Such names are therefore imported, not excluded. `RULES_VERSION` stays 1, because the classification equals the one on `main`, and the version that differed was never published.

### Source-only snapshots (Q2, Q5)

- **History.** Archives and files-only folders have no history. Their snapshots are recorded with `history = 'none'`, `commit_sha = NULL` and `ref_name = NULL`. **No commit is fabricated.**
- **Storage.**
  - Included blobs are written with `git fast-import` into a bare object store.
  - Revfolio computes tree SHAs itself and verifies them against `git mktree`.
  - The root tree is referenced by `refs/revfolio/snapshot`.
- **Hashes.** Snapshot files record the Git blob SHA and the content's SHA-256. The snapshot records:
  - `tree_sha`;
  - a content digest (`revfolio-source-content-v1`, over every row);
  - the archive's SHA-256;
  - the exclusions digest;
  - `stored_bytes`.
- **Excluded content is never written to the object store (Q5).** This covers sensitive, user-excluded, vendored and binary files, links and Git metadata. A file found to be binary while reading is excluded and its bytes are discarded.
- **Git metadata names.** `.git` path components are detected as Git does (`hasDotgit`): HFS-ignorable code points, case, trailing dots and spaces, `:stream` suffixes and `git~1`. Detection runs on the raw decoded name, because display escaping would hide them. `mktree` accepts such names, so this check is Revfolio's.

### Local folders (Q3, Q4, Q12, Q13)

- **Roots.** Disabled by default. `IMPORT_LOCAL_ROOTS` lists absolute folders, separated by `:`. A selection must resolve (by real path) inside a root. Revfolio's own storage, `<repository>/.local` and the key directories are always refused, and so is every folder inside them: each selection checks the identity (device and inode) of the folder and of all its ancestors (review LOC-1). A configured root is ignored, with the reason logged as `refused_roots`, when it is missing, is the filesystem root, is or contains a home directory (on macOS also through `/System/Volumes/Data`), or is inside a protected folder (LOC-8).
- **Platform support.** A start-up probe checks the platform's no-follow primitives. Where it fails, local import is reported as unsupported and stays disabled.
- **Symlink-race and TOCTOU protection (correction 1).**
  - **Linux:** every component is opened relative to its parent descriptor through `/proc/self/fd/N/<name>` with `O_NOFOLLOW`, and listings are read through the descriptor. Opened files, and the root each time it is opened, are checked against `readlink(/proc/self/fd/M)` (LOC-7).
  - **macOS:** opens use `O_NOFOLLOW_ANY`, which refuses a symlink in any component, with `O_NONBLOCK`. Directories are listed by path, because `/dev/fd/N` cannot list directories. The device and inode are compared before and after each listing, and any listed name that then fails to open fails the import with `source_changed`. A name from a substituted directory is therefore never recorded.
  - **Files:** each is verified before and after it is read (device, inode, size, mtime, ctime and `nlink`), so a file rewritten in place during the read gives `source_changed` (LOC-4).
  - **Changes during the walk (Q12):** any change gives `source_changed`, which is a transient error, so the import retries.
- **Recorded, never followed or read:**
  - symbolic links;
  - hard-linked files (`nlink > 1`, Q13) and special files (`special_file`);
  - unreadable files;
  - directories on another device;
  - pruned directories (Git metadata, vendored folders, user patterns, depth over 64).
- **Two modes (Q4).**
  - **Files only:** a source-only snapshot, as for archives.
  - **Git-backed:** the latest commit of a chosen local branch, with its real commit SHA. Uncommitted changes are not included.

### Local Git isolation (correction 3)

- **Before Git runs.** `.git` is inspected without following links. It must have:
  - no symbolic links;
  - no `commondir`, `gitdir` file or `objects/info/alternates`;
  - nothing on another device;
  - no dangerous configuration keys, such as `core.fsmonitor`, `core.hooksPath`, `core.sshCommand`, `*.helper`, filters, `include*`, `protocol.*` or `uploadpack.*`. The config is read with `--no-includes`.
- **Clone.** `git clone --bare --no-local --depth 1 file://…`, so objects travel through `upload-pack` rather than hard links. It runs with:
  - `GIT_ALLOW_PROTOCOL=file`;
  - system and global config disabled (`GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`);
  - hooks, fsmonitor, credential helpers and other protocols disabled through `-c` overrides, with fsck checks enabled. **These overrides protect the cloning side only.** Git removes command-line configuration before it starts `upload-pack` for a local transport (corrected after review LOC-3). The source side is protected by three other things: `upload-pack` ignores program-naming settings in the repository's own configuration, the inspection above refuses such repositories, and the start-up probe below checks the effect;
  - the existing size and free-space polling.
- **Start-up probe.** The worker builds a hostile repository (`core.fsmonitor`, `core.hooksPath`, `core.alternateRefsCommand`, `uploadpack.packObjectsHook` and clean/smudge filters, each pointing at a marker script) and clones it the same way. If any marker command runs, or the clone fails, Git-backed local import is disabled (`local_git_unsafe`) and only files-only mode is offered. The probe passed with Git 2.56.1 on macOS (Homebrew) and on Linux (built from source).
- **The folder must stay the same folder (review LOC-2).** The worker holds descriptors on the folder and its `.git` for the whole import, and compares their identity with the path before and after the inspection, after listing branches and after the clone. A mismatch gives `source_changed`. **Residual window:** Git opens the path itself, so another local process that can write to the parent folder could swap the folder and restore it between two checks. Nothing from such a repository is executed; the effect is limited to importing content that process could already read or write.

### Exclusion patterns (Q6)

- **Add-only.** Patterns can exclude more, never re-include. Fixed rules (secrets, links, Git metadata) always apply.
- **Syntax.** At most 100 patterns of 200 characters. `*`, `?`, `**`, a trailing `/` for folders and a leading `/` for anchoring are supported. Negation, character classes and braces are refused.
- **Matching.** Each pattern is matched against a path and all its parent folders in one forward pass, so the cost grows linearly with depth (focused review: the earlier version matched every parent again, and a small repository with very deep paths blocked the worker for seconds). Names of archives, folders and Git trees are classified in slices of about 25 ms, so heartbeats, timeouts, cancellation and shutdown keep working.
- **Storage.** Patterns are stored on the repository and snapshotted onto each import.

### Previews (correction 6)

- **Metadata only.** Inspection runs in the worker (`source.inspect` queue, concurrency 1). It reads names and sizes only, never contents. It produces counts by reason, examples, warnings and Git branch information, capped at 60 KB of JSON.
- **Preview digest.** A preview digest (`revfolio-preview-v1`) covers the patterns and every row's path, size and reason.
- **Changing patterns.** Editing a source's patterns resets it to `received` and discards its preview. The API refuses an import unless the source is `ready`, and the UI disables Import while pattern edits are unapplied or a preview is being computed.
- **Publication.** At publication the import recomputes the digest from what it actually read. If the result differs (for example, a folder changed between preview and import), the snapshot is still published and records `preview_changed = true`, and the UI says so.
- **Re-imports.** The "unchanged" short-cut also compares the exclusions digest, so changed patterns always produce a new snapshot.
- **Repository patterns (remediation T3-07).** Patterns set on a repository apply from its next import (`appliesFrom: "next_import"`), including an archive or folder re-import with a new source: the import uses the union of the repository's and the source's patterns, which becomes the repository's patterns. Patterns are add-only, so the union can only exclude more. A union over 100 patterns is refused (`409 too_many_patterns`), never truncated. When the union differs from the source's own patterns, the import is not compared with the preview (`preview_changed` stays null).

### Uploads, retention and limits (Q7, Q8, Q11, corrections 4 and 5)

- **Dedicated streaming route (Q11).** `POST /projects/:id/uploads` accepts only `application/zip` or `application/x-zip-compressed` with a declared `content-length`; a chunked body or a missing length gets `411 length_required` (remediation T3-08). Every other route stays JSON-only. Next.js streams the body through (`duplex: "half"`) and buffers nothing, since the app has no middleware.
- **Writing the upload.**
  - The API checks the declared size, the storage quota and free disk before accepting a byte.
  - It writes `<storage>/repositories/uploads/<uuid>.zip.part` with mode `0600`, in a service directory, hashing as it writes.
  - The first bytes must be a ZIP signature.
  - The file is renamed only when complete, and recorded under the quota lock (below).
  - The body is read with explicit flow control: paused while each chunk is hashed and written. A young-generation garbage collection every 8 MiB (enabled at start-up, `apps/api/src/gc.ts`) frees chunk buffers promptly (remediation T3-04). The credential guard (T2-05) searches only parsed request data (strings, arrays and plain objects): walking an upload's request stream cost about 100 ms and over 100 MiB of heap per upload, which was the larger part of the growth measured on the real stack.
  - An upload that sends nothing for `IMPORT_UPLOAD_IDLE_TIMEOUT_MS` (60 s) or lasts longer than `IMPORT_UPLOAD_TOTAL_TIMEOUT_MS` (30 min) is stopped with `408 upload_timeout`; its partial file and row are removed and the upload slot is freed (remediation T3-03).
  - A refusal part-way (signature, size, quota) is answered first; the rest of the body is then read and discarded (at most 8 MiB or 5 s) before the connection is closed, so the client receives the error instead of a reset (remediation T3-06).
  - A refusal decided from the headers alone never receives the body. The web proxy sends the upload over `node:http` with `Expect: 100-continue`, and the API grants it only after every check that needs no body (review UI-1). `fetch` is not used for this hop, because it reports a write failure instead of the reply it already has.
  - The file name (`x-revfolio-filename`) is checked for credentials explicitly, in the browser, the proxy and the API (review API-1).
  - Every failure after the upload row exists, expected or not, deletes the partial file and frees the slot (review API-4). So does a client that leaves before its body is read, or after its last byte but before the answer: it would never learn the source's id.
  - One deadline applies at every hop, each a little longer than the one behind it, so the API's own `408` is the answer the browser gets: API total < proxy (+1 min) < Next.js server (+2 min) < browser (review API-2).
- **Aggregate limits (correction 4).**
  - One upload at a time (`upload_busy`). One inspection at a time. Imports keep `IMPORT_CONCURRENCY`.
  - `IMPORT_MAX_UPLOAD_BYTES` (1 GiB; at most 8 GiB).
  - `IMPORT_MAX_EXPANDED_BYTES` (4 GiB; at most 32 GiB): the declared and actually read total.
  - `IMPORT_MAX_STORAGE_BYTES` (50 GiB): uploads plus stored snapshots, for every source (GitHub, archive, folder). Remediation T3-02:
    - one SQL definition of usage (`STORAGE_USAGE_SQL`): snapshots in staging, published, superseded or pruning (`stored_bytes`, else included bytes), plus archives still on disk;
    - a transaction-level advisory lock (`STORAGE_QUOTA_LOCK`) serialises the final check of a finishing upload and of a publishing snapshot, so concurrent jobs cannot together exceed the quota;
    - the worker caps each import's clone or read size at the quota left, and fails with `storage_quota` when it is reached;
    - the API refuses new imports and re-imports (`507 storage_quota`) when the quota is already used up, not counting the archive being imported.
  - Free-disk minimum (`IMPORT_MIN_FREE_BYTES`).
  - Memory is bounded by the existing entry and path-byte limits, per-file reads (`IMPORT_MAX_FILE_BYTES`) and the preview cap.
- **Retention (Q8, correction 5; remediation T3-01).**
  - An archive is deleted as soon as its import reaches a terminal state, when its inspection rejects it, when it is abandoned (by the API at once), and when its repository is deleted (by the deletion job, which collects the archive ids before the rows cascade away).
  - Abandoning a source cancels an inspection in progress at its next heartbeat; its result is never recorded.
  - Maintenance also sweeps the uploads directory for `<uuid>.zip` and `<uuid>.zip.part` files whose row is gone or no longer needs them (older than 60 s), so a crash between deleting a row and its file cannot leave an archive behind. Other names are never touched.
  - An archive never imported expires after `IMPORT_UPLOAD_TTL_MS` (24 h).
  - Maintenance deletes released and expired files, including orphaned `.part` files, only while storage ownership is verified.
  - Until then the archive is a full copy of possibly sensitive source on disk. It is protected only by file mode `0600` and the storage directory's permissions, is not encrypted, and is included in any backup of the storage directory. `docs/technical/SECURITY.md` records this risk.

### Identity and re-import (Q9, Q10, Q14, Q15)

- **Identity.**
  - Archive repositories are identified by project plus name (case-folded `name_key`).
  - Local repositories are identified by project plus real path (`local_path_key`).
  - Importing an existing identity returns `409` with its `repositoryId`.
- **Re-import.**
  - An archive re-import needs a new upload (`sourceId`).
  - A local re-import reads the folder again.
- **Retention.** Snapshot retention is unchanged (Q10).
- **Read-only snapshots (plan 5.7, remediation).** A snapshot is sealed just before publication: directories `0500`, files `0400`, links never followed. Storage deletion (pruning, repository deletion, failed publication) restores owner write permission on directories before removing a tree. Removing a data directory by hand therefore needs `chmod -R u+w` first.
- **Worker shutdown (remediation T3-05).** `close()` stops fetching on every queue and waits (at most 2.5 s, within the 4.5 s cleanup deadline) for running handlers. An interrupted import is requeued with no job (`enqueued_at = NULL`), sends its own replacement job while the queue is still open, and completes its pg-boss job. The requeue and the replacement job come first, before temporary files are removed, so a slow clean-up no longer costs an attempt (review DB-3); start-up maintenance removes what is left. The handler wait (2.5 s) and pg-boss's stop (1 s) fit in the 4.5 s deadline. The next worker claims it at its next poll, without pg-boss's randomised retry backoff, which is timed by the database clock. If that send fails, start-up maintenance re-sends imports left queued after a shutdown (`worker_lost`) at once.
- **Rollout.** One forward migration, `20261220120000_ing_003_local_sources`. It is tested only on isolated databases (Q14); applying it to the development database needs separate approval. One task and one PR (Q15).

## Consequences

- **New dependency.** One small, maintained ZIP library, plus Revfolio-owned validation that must be kept in step with it.
- **Nullable commit fields.** Snapshots can now lack a commit, so `commitSha` and `refName` are nullable throughout the API and UI. Citations for source-only snapshots use the snapshot ID, tree SHA and blob SHA.
- **Off by default.** Local import is off until the owner configures roots.
- **Git-backed local import has a runtime gate.** On a platform or Git build where isolation cannot be shown, only files-only import is available.
- **Known limitations** (see the implementation report):
  - macOS listing is path-based, protected by identity checks rather than by descriptors;
  - `.gitignore` is not honoured;
  - the duplicate warning compares archive SHA-256 only (identical content in a different archive, or in a folder, is not detected before import);
  - the worker shutdown handover waits at most 2.5 s for running imports; by then an interrupted import is already queued again, and only its clean-up is left to maintenance;
  - local-folder import is verified on macOS (full stack) and on Linux arm64 in a container (unit suites only); file systems whose device number changes inside one tree (btrfs subvolumes, ZFS datasets) are untested.
