# ADR 0006 — ING-001 public GitHub repository import

Status: accepted (plan approved 18 December 2026 with owner decisions Q1–Q8). Implementation is under review and not yet published.

## Context

Phase 04 adds the first product capability: importing a public GitHub repository into a project, storing a local copy and listing its files for later indexing (IDX-001). Imported repositories are untrusted input. Git itself is a recurring attack surface: Git 2.56.1 (released 2026-10-26; advisories published 2026-11-10) fixed six vulnerabilities, including CVE-2026-113408 (ref updates through a path-traversing unborn `HEAD` advertised by a server) and CVE-2026-111760 (GHSA-vp2w-7xxj-jvxr: a cache-entry name-length overflow from crafted trees that can lead to code execution; per the advisory, exploitation is not limited to recursive clones). The design never runs `git status`, creates no working tree, sets `core.fsmonitor=false` and does not recurse into submodules, but these mitigations are defence in depth: the version gate remains mandatory.

## Decision

**Source and transport**

- Only `https://github.com/<owner>/<repo>` is accepted. A strict ASCII parser produces the canonical URL, and only canonical URLs reach Git.
- Optional anonymous GitHub REST metadata is used (Q1).
- Clones are bare, single-branch, `--depth 1`, with `--no-tags` and an empty template (Q2).
- Git runs as a direct child process, never through a shell, with an allowlisted environment:
  - `GIT_CONFIG_NOSYSTEM`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_ALLOW_PROTOCOL=https`;
  - no prompts or credential helpers;
  - hooks disabled, `fsckObjects` on, submodule recursion off, redirects refused.
- Imported code is never checked out or executed; no working tree exists.
- A proxy is used only when the explicit trusted setting `IMPORT_HTTPS_PROXY` is set (Q6). Ambient `*_PROXY` variables are ignored, and REST metadata is disabled while a proxy is configured.

**Git version gate (Q7)**

- The worker refuses Git releases without the 2026-10-26 security fixes (verified against the official 2.56.1 release notes and GHSA-vp2w-7xxj-jvxr):
  - 2.56.1 or later;
  - or the patched maintenance releases 2.55.1, 2.54.1, 2.53.1, 2.52.1, 2.51.3 and 2.50.2.
- Earlier series have no fix and are refused.
- A test-only option skips the gate, and only together with local `file://` fixtures.

**Resource limits (Q3)**

| Setting | Default |
|---|---|
| Clone timeout | 10 minutes |
| Clone size | 2 GiB (polled during transfer) |
| Minimum free disk space | 5 GiB |
| Tree entries | 200,000 |
| Content-sniffed file size | 1 MiB |
| Import concurrency | 1 |
| Attempts | 3 |

**Projects (Q4)**

- Projects are created and selected explicitly.

**Discovery**

- `git ls-tree -r -z -l` of the resolved commit gives each entry one of 11 outcomes (`RULES_VERSION` 1): included, or one of 10 exclusion reasons.
- `.gitattributes`-based exclusions are deferred to IDX-001 (Q5).
- Paths are stored as raw bytes plus a SHA-256 key.
  - Non-UTF-8 paths keep their exact bytes. Their display form escapes invalid bytes as `\xNN` and doubles backslashes, and they are never included.
  - Gitlinks are recorded as `commit` entries without a size, are never included, and are never read as blobs.
  - Database check constraints enforce these shapes.

**Storage**

- Bare clones live in `EI_DATA_DIR/repositories/<storage_id>/<snapshot_id>.git`, named only from server-generated UUIDs.
- Clones are made in `repositories/tmp/<import_id>.<random>` and renamed into place.
- After cloning, directories are set to `0700` and files to owner-only permission bits.
- A bare clone contains every blob of the commit, including files excluded from analysis such as `.env` or private keys. That storage is therefore treated as sensitive: owner-only permissions, local disk only, never served by any route, and removed on deletion or pruning.

**Data layer (deviation from the plan)**

- The new `app` schema tables are created by a raw SQL migration and accessed through `pg` (`packages/database/src/repositories.ts`), not through Prisma models.
- The race-safety design needs row locks, partial unique indexes, `bytea` keys and deferrable composite foreign keys. Prisma 7 cannot express several of these, and the existing raw-SQL heartbeat code sets the precedent.
- Prisma's `schemas` list is unchanged (`public`, `infra`), so Prisma does not manage or drift-check `app`.
- `ei_app` gets DML and default privileges only.

**Concurrency and recovery**

- The import claim is a compare-and-set from `queued`, and duplicate or stale pg-boss deliveries are no-ops.
- Each claim records a fresh fencing token (`<worker id>:<random>`), not the bare worker id (review B-1).
- Every worker write is conditional on that token owning the running import. This includes metadata, staging-snapshot and file-row inserts, which are fenced in SQL (review B-6).
- Two partial unique indexes enforce one active import per repository and one published snapshot per repository.
- Publication runs in one transaction. It locks the repository row and then the import row, the same lock order deletion uses, and re-checks ownership, cancellation and lifecycle. A cancellation or deletion that commits first always wins.
- A maintenance pass (every 60 s) recovers from crashes:
  - stale running imports are requeued, or failed once attempts are exhausted;
  - queued imports whose job was lost are re-sent, as are pending deletions;
  - orphan staging snapshots and temporary clones of known imports are removed, but only under the storage guards below;
  - directories this database does not reference are counted as `unreferenced` and never removed (review A-1).
- If publication fails ambiguously (the commit may have succeeded or still be completing), the worker removes nothing. A snapshot that stays `staging` is removed later by the orphan-staging sweep (review A-3 and its follow-up).
- Repository deletion removes the temporary clones of the repository's imports before its rows, so they never become unreferenced.
- An unchanged re-import short-circuits only if the current snapshot's bare repository is present. If it is missing, the snapshot is rebuilt and `snapshot_storage_missing` is logged (review A-3).
- Worker shutdown requeues running imports without using an attempt.
- Final import counters (`files_discovered`, `received_bytes`) are flushed before publication and after failure, so fast imports do not end with zeros.

**Storage guards (remediation, approved 18 December 2026)**

- **Ownership (F-03, strengthened by review A-1):** migration `20261218130000_ing_001_storage_ownership` adds `app.installation` (one random id, read-only to the application role).
  - `EI_DATA_DIR/repositories/.ownership.json` (version 2) must hold that id, the database OID and the cluster system identifier before any import, deletion or maintenance filesystem step.
  - The OID and the system identifier tell a copied or restored database apart from the original, even though both hold the same installation row.
  - Empty storage is claimed atomically; non-empty storage is never claimed automatically.
  - A missing, mismatched, outdated or invalid marker disables destructive cleanup; the manual procedure is in `SETUP.md`.
  - Alternative rejected: deriving identity from the database name or URL, which a restore or rename changes.
  - Accepted residual risk: a physical copy of the whole cluster keeps all three values.
- **Orphaned Git (F-02):** a temporary clone is removed only after a fresh process-table check finds no process naming it.
  - Orphaned Git processes (and their verified process groups) are stopped first, re-verified before SIGKILL.
  - Non-Git processes only block, and an unreadable process table defers.
  - Directories must also have been quiet for 15 s.
  - Review A-2: `ps` runs in a UTF-8 locale. A path with characters outside printable ASCII is matched only after a probe process shows that `ps` prints them verbatim; otherwise the check reports `unknown` and removal is deferred.
  - Alternative rejected: storing child PIDs in the database, which would signal recycled PIDs after a restart.
- **Resource limits (review A-4, A-5):** tree listing and blob classification stream with bounded memory. Only the partial record and per-blob sniff prefixes are buffered. Limits: entry count (`IMPORT_MAX_TREE_ENTRIES`, at most 1,000,000), cumulative path bytes (`IMPORT_MAX_TREE_PATH_BYTES`, default 64 MiB) and free disk space, checked during the clone as well as before it.
- pg-boss retries carry backoff. The database attempt counter, not pg-boss, decides when an import gives up.

**Superseded snapshots (Q8)**

- A re-import supersedes the previous snapshot. The old snapshot is pruned only after a 15-minute grace period, when it is no longer current and no unexpired reader lease (`app.snapshot_leases`) references it.
- Deletion waits for running imports and active leases.

**Request security**

- Both the Next.js route handlers and Fastify enforce, independently:
  - a loopback `Host` (DNS-rebinding defence);
  - cross-site refusal;
  - JSON-only mutations (Fastify additionally refuses any `Origin` header);
  - bounded bodies and validated identifiers;
  - rejection (400) of unknown body fields, unknown or repeated query parameters, and bodies on GET or DELETE (remediation F-01).
- Next.js mutations require an `Origin` matching the host, or `Sec-Fetch-Site: same-origin`.

## Consequences

- Real GitHub imports fail with `git_unsupported` until a patched Git is installed and `GIT_BINARY` points to it. The development host currently has Apple Git 2.50.1, which is unpatched.
- `app` schema changes need hand-written SQL migrations and integration tests rather than Prisma schema edits. The owner approved this raw SQL data-layer deviation on 18 December 2026, subject to formal review; Prisma remains the migration manager.
- A data directory moved between databases stops imports and cleanup until the owner fixes the marker. Clean-up is deferred, never forced.
- Unreferenced directories accumulate until an operator removes them, for example storage left after a database restore. The `maintenance` log reports the count.
- Existing data directories written before this change have a version 1 marker. The worker reports `marker_outdated`, and imports fail with `storage_unverified` until the owner rewrites the marker (`SETUP.md`). A restore into a new database or cluster, including a dump-and-restore for a PostgreSQL major-version upgrade, changes the identity and stops it in the same way. This is deliberate: it fails closed.
- Bare clones increase disk use (≈ the compressed size of one commit) and hold excluded secrets at rest. Disk encryption and the host account boundary are the remaining protections. Users are told that imported repositories are stored locally.
- Snapshot leases exist in the data layer but have no reader yet. IDX-001 readers must acquire them.
