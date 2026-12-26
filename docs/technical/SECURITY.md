# Security requirements
Loopback by default, explicit team-mode auth. Least-privilege credentials, no plaintext token logging, scoped storage and retrieval, deletion/revocation, safe backups and retention. Validate GitHub URLs/protocols; reject unsafe transports, SSRF targets, redirects as appropriate; do not execute hooks, submodules, build scripts or imported code automatically. Sandbox workers, limit CPU/disk/time; safe ZIP extraction against traversal, symlinks and bombs. Ignore secrets, generated/binary files by default. Verify webhook signatures when enabled, deduplicate, reconcile missed events. Sanitize rendered Markdown/diagrams. Treat repository/transcript text as data, restrict AI tools, no unapproved outbound transfer. Consent for meetings. Test tenant isolation and authorization before enabling shared mode. Threat model and implementation review pending.

## INFRA-001 container publication policy

Container publication requires:
- Applicable Critical findings with available fixes remediated.
- Applicable High findings with fixes remediated unless an explicit owner exception exists.
- Unfixed Critical findings documented with risk assessment and owner approval.
- Unfixed High findings documented with applicability, mitigation and reassessment date.
- Verified false positives supported by evidence.
- A full unfiltered vulnerability inventory preserved for comparison (no severity filtering, `--ignore-unfixed`, or silent suppression).
- Unavailable security scanning is not a passing result.
- No blanket vulnerability suppression.

Trivy or another approved open-source scanner must be run against the exact configured image digest or built image ID. Every exception must identify the exact advisory, package, image digest, rationale, compensating controls and expiry or reassessment date.

## Approved image-selection and update strategy

- Prefer official upstream images pinned by immutable digest when they satisfy the container publication policy.
- Where upstream published images retain remediable Critical/High toolchain or OS findings (such as `gosu` built with an unpatched Go stdlib or unpatched base packages), build from a minimal, transparent, reproducible multi-stage `Dockerfile` (`infrastructure/postgres/Dockerfile`) using digest-pinned official Docker Hub base images (`postgres:17-alpine`, `golang`) and commit-pinned trusted upstream sources (`pgvector/pgvector`, `tianon/gosu`).
- Use the identical image definition across development (`compose.yaml`) and integration testing (`compose.test.yaml`).
- To update the database image: refresh base digests and pinned source commits, rebuild locally, run an unfiltered Trivy vulnerability scan (`CRITICAL,HIGH,MEDIUM,LOW,UNKNOWN`), run `pnpm test:integration`, verify backup/restore compatibility on isolated volumes before replacing any existing development volume, and preserve the previous pinned reference for rollback.

## Runtime, storage, and lifecycle controls

- Database roles remain separated (`ei_init` bootstrap only, `ei_migrate` schema/migration owner, `ei_app` application DML only, `ei_queue` isolated `pgboss` schema without `CREATE` on database).
- Local storage rejects absolute POSIX/Windows paths, UNC/device prefixes, traversal, reserved Windows filenames, unsupported characters, and symlinks; rejects `"."` for file operations (`create`, `read`, `write`, `delete`); cleans up temporary write files on error; and restricts temporary directories to `0700` permissions with instance-owned cleanup.
- API readiness enforces a 3000 ms aggregate deadline with single-flight probe deduplication and PostgreSQL statement timeouts (`2500` ms) while keeping `GET /health` independent; worker shutdown enforces a 4500 ms cleanup deadline (within the five-second contract) and exits nonzero on failure or deadline expiry.
- Runtime pin `.node-version` (`24.24.0`) incorporates the 9 December 2026 Node.js security fixes alongside `pnpm@12.26.0` supply-chain controls (`minimumReleaseAgeStrict`, `strictPeerDependencies`, `effect@3.22.1` override).
- Development PostgreSQL runs on Alpine (`ei_postgres_alpine_data`) with `pgvector` `v1.0.0` (PostgreSQL License) and `tianon/gosu` `1.20` (Apache-2.0, compiled with Go `1.27.5` for Linux). The remaining `UNKNOWN` scanner record `CVE-2026-39824` (`golang.org/x/sys/windows` `NewNTUnicodeString`) is Windows-only and unreachable in the Linux `gosu` executable; pre-distribution container license review remains required before publishing images.

## UI-001 frontend and same-origin adapter controls

- `GET /api/system/status` executes strictly server-side (`apps/web/lib/api-client.ts`), resolves `API_PORT` (1..65535, default `3001`) or optional `API_ORIGIN` exclusively against loopback hosts (`127.0.0.1`, `localhost`, `::1` / `[::1]`), and rejects non-HTTP protocols, credentials, paths, query strings, fragments, and external/LAN targets.
- The adapter queries only `/health` and `/ready` with `redirect: "error"`, `cache: "no-store"`, a `4000 ms` timeout, and request-abort propagation, returning sanitized error states without raw exceptions, stack traces, database URLs, or internal environment values. No backend origins or credentials are exposed via `NEXT_PUBLIC_*` variables.
- Phase 03.6: `api-client.ts` imports `server-only`, so importing it from a client component fails the build (verified with a disposable negative build). Upstream bodies are limited to 64 KiB: an oversized `Content-Length` is rejected before reading, streamed bytes are counted, and the stream is cancelled on overflow, invalid UTF-8, deadline or caller abort. Validated readiness bodies are re-emitted from the schema, so unknown upstream fields are dropped. A client-bundle sentinel build found no backend origin, environment-variable name or adapter internals in `.next/static`.
- Contradictory upstream evidence (for example HTTP 503 with every check ready, or a ready aggregate with a failed required check) is reported as `inconsistent_response` with unknown capability state and never as an all-clear.
- UI-001 final verification: a caller-cancelled status request yields no snapshot (`/api/system/status` returns an empty `499` with `no-store`), so a superseded browser request is never recorded as an upstream timeout. A `/health` timeout or connection failure while `/ready` answers is reported as `timeout` or `unreachable` with unverified capabilities, not as a contradiction; a health error or invalid body alongside a ready answer remains `inconsistent_response`.
- Supply chain: pnpm 12 runs with `trustPolicy: no-downgrade`, a 7-day `minimumReleaseAge` (`minimumReleaseAgeStrict: true`), `strictPeerDependencies`, `engineStrict` and an explicit `allowBuilds` list. These are not to be relaxed to make an install pass. `prisma@7.10.1` (CLI) fails the trust policy because it lacks the trusted-publisher provenance earlier releases had, so the project pins the trusted Prisma 7.9.1 with exact overrides `mysql2` and `deepmerge-ts: "8.0.2"` instead of adding any trust exception. `mysql2` was `3.24.4` (the version 7.10.1 ships) until ING-003 remediation, which moved it to `3.25.0` (owner-approved) to fix GHSA-f763-mv98-7rv9 / CVE-2026-139877. 3.25.0 satisfied every supply-chain policy unchanged and only removed a transitive dependency (`named-placeholders`). `mysql2` reaches the tree only through the Prisma CLI; the application uses PostgreSQL. Do not run `prisma studio` on 7.9.1 (it predates 7.10.0's Studio origin checks). See [UI-001-prisma-trust-recommendation.md](../reports/UI-001-prisma-trust-recommendation.md). A clean `pnpm audit` does not override a trust-policy failure.

## ING-001 repository import controls

See [ADR 0006](../decisions/0006-repository-import.md) for the rationale.

**Input and transport**

- Accepted input: only `https://github.com/<owner>/<repo>`. The parser rejects other schemes and hosts, credentials, ports, queries, fragments, percent-encoding, backslashes, non-ASCII text and any path below the repository root. Error messages never echo the input.
- Accepted Git remotes: only canonical URLs. Production never accepts a `file://` remote.
- No imported code runs:
  - clones are bare with an empty template, so there is no working tree, hooks or LFS smudge;
  - submodules are not recursed, `core.symlinks=false`, `fsckObjects` is on and HTTP redirects are refused.
- Git environment: allowlisted, with no system or global config, no credential helpers or prompts, and `GIT_ALLOW_PROTOCOL=https`. Ambient `GIT_*`, proxy and SSH variables are not inherited.
- Git process: started without a shell, in its own process group, at lowered priority, with a timeout and output limits. Cancellation kills the whole group (SIGTERM, then SIGKILL after 3 s).
- Proxy: only the explicit `IMPORT_HTTPS_PROXY` (an http/https URL without a path) is used. REST metadata is disabled while a proxy is set.
- **Git version policy:** the worker refuses Git without the 2026-10-26 security fixes (CVE-2026-111760, CVE-2026-113408, CVE-2026-114466, CVE-2026-114467, CVE-2026-114469 and CVE-2026-105437; release notes `Documentation/RelNotes/2.56.1.adoc` and GHSA-vp2w-7xxj-jvxr). CVE-2026-111760 is exploitable without recursive clones, so avoiding `--recurse-submodules` is not a substitute for the gate. The minimum is 2.56.1, or one of the patched maintenance releases 2.55.1, 2.54.1, 2.53.1, 2.52.1, 2.51.3 or 2.50.2. Apple Git 2.50.1 is refused. Re-check this table against new Git security releases.

**Sensitive blobs at rest**

- A bare clone holds every blob of the imported commit, including files excluded from analysis (`.env`, keys, credentials).
- Exclusion only affects what is listed as included and what IDX-001 will index; it does not remove data from disk.
- Protections:
  - after cloning, storage directories are `0700` and files have no group or other permissions;
  - paths are built only from server UUIDs;
  - no route serves blob content;
  - deletion and pruning remove the directories.
- Full-disk encryption is recommended. Do not import repositories you are not permitted to copy.

**Request boundary**

- Both Next.js and Fastify:
  - require a loopback `Host` (`127.0.0.1`, `localhost`, `[::1]`; otherwise `421`);
  - refuse `Sec-Fetch-Site: cross-site|same-site`;
  - require `application/json` for POST.
- Fastify additionally refuses any request that carries an `Origin` header, because browsers must go through Next.js.
- Next.js mutations require an `Origin` equal to the host, or `Sec-Fetch-Site: same-origin`.
- Unknown request fields are rejected with `400 invalid_request` in both layers. This covers undeclared body properties (Ajv `removeAdditional: false`), undeclared or repeated query parameters, and bodies on GET or DELETE. Nothing is silently stripped.
- Bodies are limited to 16 KiB in both layers. Next.js re-serializes validated JSON, forwards only `accept` and `content-type`, refuses upstream redirects and bounds upstream bodies to 1 MiB.
- Responses are `no-store`, and errors are generic with no stack traces, paths or SQL.

**Destructive storage operations (ING-001 remediation F-02, F-03; review A-1, A-2)**

- Storage ownership: `repositories/.ownership.json` (version 2) must name this database's `app.installation` id, the database OID and the cluster system identifier. The application role may only read `app.installation`. Imports, deletion and every maintenance filesystem step check the marker first.
  - On a missing, mismatched, outdated (version 1), oversized, non-regular or symlinked marker, nothing is removed. Imports fail with `storage_unverified`, deletions retry and maintenance runs only its database steps.
  - Non-empty storage is never claimed automatically. An empty directory is claimed with an atomic create-if-absent (`link()`), so two concurrent workers cannot both claim it.
  - The database OID detects a copy within one cluster (`CREATE DATABASE … TEMPLATE`, or a dump restored into a new database), and the system identifier detects a restore into another cluster.
  - Remaining risk: a physical copy of the whole cluster (a file-level copy or a streaming replica promoted to primary) keeps all three values. Two such clusters pointed at one data directory are not told apart.
- Directories this database does not reference are never deleted automatically. This covers unknown storage, unknown snapshots and temporary clones of unknown imports. A restored or copied database can legitimately not know them, so maintenance only counts them as `unreferenced`. Rows are created before their directories and removed after them, so a known directory always has a row while it exists.
- Orphaned Git: before removing a temporary clone, maintenance reads a fresh process table (`/bin/ps`, fixed environment). It signals only Git executables whose command line names that directory, plus the members of process groups led by such a Git. It sends SIGTERM, then after 2 s re-reads the table and sends SIGKILL only to processes that still match.
  - No PID is stored or reused between runs. The remaining risk is PID recycling in the short gap between one snapshot and its signal; the command-line match keeps an unrelated process from qualifying unless it also names the directory.
  - Any other process that names the directory blocks removal and is never signalled. If the process table cannot be read, removal is deferred.
  - A path is matched only if `ps` can show it verbatim (review A-2). `ps` runs with a UTF-8 locale. On macOS `ps` encodes non-ASCII characters in other locales, so a literal match on such a path would silently find nothing.
  - Paths made only of printable ASCII (except the backslash) are matched directly.
  - For any other character set, the worker first starts a short-lived probe process (`node -e` with a timer, no imported code) whose arguments contain those exact characters. It checks that the process table shows them verbatim, then kills the probe. Only a verified set is cached.
  - Paths with control characters, or a failed probe, make the check report `unknown`, so removal is deferred. This is fail-closed in practice, not only on paper.
  - The worker logs `process_guard` at startup with `ok`, `process_table_unavailable` or `path_not_representable`, so a data directory that blocks clean-up is visible at once.
- Quiet period: temporary and staging directories are removed only when nothing under them changed for 15 s (`newestModification`, no symlink following, unknown or very large trees count as busy).
- An ambiguous publication result (for example, a connection lost during `COMMIT`) never deletes the snapshot, whatever state a re-read shows: the commit may still be completing. The worker logs `snapshot_kept_after_error`. If the snapshot is still `staging` once the import is stale, maintenance's orphan-staging sweep removes it under row locks (review A-3 and its follow-up).
- Deleting a repository also removes the temporary clones of its imports, under the same process and quiet-period guards. Deletion retries while any of them is busy or recently modified, so a clone is never left behind without a row that names it.

**Concurrency and fencing**

- Every worker state change is conditional on the worker's ownership and current status, and publication re-checks both under row locks.
- Ownership is a fencing token generated for each claim (`<worker id>:<random>`), so a restarted process with the same worker id cannot act for an earlier attempt (review B-1).
- Metadata, staging-snapshot and file-row writes are fenced by the same token in SQL. A refused write stops the attempt as `cancelled` or `lost` (review B-6).
- A reader lease takes a share lock on the snapshot and the repository, so it cannot be granted after deletion was requested (review B-7).
- Deletion and cancellation that commit first always win.
- Stale workers cannot publish after recovery.

**Untrusted text**

- Repository descriptions, paths and names are rendered as React text only, never as HTML.
- External GitHub links use `rel="noopener noreferrer nofollow"`.

## ING-002 private repository and local-access controls

See [ADR 0007](../decisions/0007-private-github-access.md) for the rationale.

**Local access**

- **Sessions everywhere.** Every API route except `/health`, `/ready`, `GET /session` and `POST /session` (unlock) needs a session; both sign-out routes need one too. An API without an authenticator refuses them all.
- **Unlocking.** The access key file unlocks the browser. Sessions are stored only as SHA-256 hashes, bound to the access key's identifier, and expire after 12 hours idle or 7 days in total.
- **Split session (review R-01).** Cookies reach every port of a host, so the secret has two halves. The cookie half lives only in an `HttpOnly; SameSite=Strict` cookie and is forwarded by Next.js as `x-revfolio-session`; the binding half lives in Revfolio's own `localStorage` (port-scoped) and is sent by the page as `x-revfolio-binding`. Fastify and Next.js need both, so a cookie obtained by another local port is useless. Next.js forwards the last four same-name cookies (the real one, with the shortest path, is sent last), so cookies planted with longer paths cannot push it out, and it never forwards a client-supplied session header. Overwriting the cookie at the same path signs the owner out but discloses nothing.
- **Unlock attempts (R-07, R-08).** The correct key is always accepted. Wrong keys are delayed, and after 10 failures a minute answered `429`; failures are counted without a check-then-act gap.
- **Password managers (R-02).** Credential fields use `autocomplete="off"` and third-party managers' ignore hints, and tell the owner to choose Never. These are hints only: browsers' built-in managers may ignore them and still offer to save, which Revfolio cannot prevent.
- **Test seams (R-06).** An allowlist: the API and worker honour `EI_TEST_MODE=1` only from their source entry points with `NODE_ENV=test` (set only by test runners). `pnpm dev`, `pnpm start:*` and the built entry points refuse to start with it.

**Credential storage**

- **Encryption.** Tokens are fine-grained PATs only, encrypted with AES-256-GCM. The additional data binds each ciphertext to the installation, the connection row and the key.
- **Key files.** Owner-only regular files (`0600`) in owner-only directories (`0700`). Symbolic links, other owners and malformed content are refused, and a missing credential key is never recreated while ciphertext exists.
- **Responses.** Built from allowlists: no token text, fragment, ciphertext, nonce or key id leaves the API. Errors and log events use fixed codes.

**Token use**

- **REST.** A bearer header, sent only to `api.github.com`, with redirects not followed.
- **Git.** An origin-scoped `extraHeader` passed only through `GIT_CONFIG_*` environment variables. It is never in arguments, URLs or files, and prompts and helpers stay disabled.
- **Rejected tokens.** A rejected token marks its connection invalid, fenced by the token version the import used and only while the import is still its own (R-04); a validation does not revive a connection invalidated after it began (R-21). A disconnected private repository is never fetched anonymously.

**Races**

- **Lock order.** Repository rows are locked before the connection row.
- **Replace and disconnect.** Both are refused while bound imports are active, and replacement also needs an unchanged `token_version`.
- **Rebinding and new bindings.** Both need verified GitHub access and an unchanged `token_version` (R-05 for private and batch import).
- **Connection edits.** A rename and an owner-entered expiry are validated first and applied in one transaction (R-16).

**Residual risks (documented, accepted for the single-owner local model)**

- **Same-user processes.** A process running as the same OS user can read the key files, the database credentials and, during a clone, the Git child's environment (which holds the Basic header).
- **Backups.** Database backups contain ciphertext and are protected only while `credentials.key` is stored apart from them.
- **Unlock throttling.** In memory and per API process; never blocks the correct key.
- **Same-origin script.** Script running on Revfolio's own origin can read the binding half; it could already call the API. This includes a process that binds Revfolio's web port while the web app is stopped (port squatting), so stop the API with the web app and prefer an uncommon `WEB_PORT` on shared machines.
- **Cookie overwrite.** Another local port can overwrite the session cookie and sign the owner out; it cannot use the session.
- **Revocation.** Revfolio does not revoke tokens on GitHub (Q6 deferred); revoke them manually as `SETUP.md` describes.

## ING-003 archive and local-folder controls

See [ADR 0009](../decisions/0009-zip-and-local-import.md). Archives and folders are untrusted data: nothing in them is extracted to disk, executed, or used as configuration.

**Archives:**

- `yauzl` with strict names and entry sizes, plus Revfolio's own validation. Before any content is read, the import refuses:
  - ambiguous paths: traversal, absolute or drive paths, backslashes, duplicates, NFC collisions, file/directory conflicts, disagreeing Unicode-path fields;
  - local/central header mismatches, prepended data and gaps;
  - overlapping entries, compression ratios over the limit, and archives over the entry, path or size limits.
- CRC-32 is verified while streaming. Encrypted entries and unsupported methods are recorded, never read.

**Excluded content is never stored.** Only included, non-binary content reaches the snapshot object store. Secrets, user-excluded files, Git metadata (including disguised `.git` names) and links are recorded by path only.

**Local folders:**

- Off by default, confined to `IMPORT_LOCAL_ROOTS`. Revfolio's storage and key directories are refused, with everything inside them. Roots that are, or contain, a home directory are ignored.
- The walk never follows symbolic links (Linux: descriptor-relative `O_NOFOLLOW`; macOS: `O_NOFOLLOW_ANY` plus device and inode identity checks around each listing).
- Hard-linked and special files are excluded. Each file is re-verified when read. Any change gives `source_changed` and a retry.

**Local Git:**

- `.git` is inspected for links, `commondir`/`gitdir`/alternates, other devices and dangerous configuration before Git runs.
- The clone uses `file://` with `--no-local`, an isolated configuration and environment, and fsck. The `-c` overrides protect the cloning side only; Git does not pass them to `upload-pack`. The source side relies on `upload-pack` ignoring program settings in the repository's configuration, on the inspection above and on the start-up probe.
- The folder and its `.git` are held open and their identity is compared before and after the inspection and the clone, so a swapped folder gives `source_changed`. A local process that can write to the parent folder could still swap and restore it between two checks; nothing from it is executed.
- A start-up probe with a hostile repository must show that no configured command runs; otherwise Git-backed local import is disabled and only files-only mode remains.

**Uploads:**

- A dedicated streaming route with a declared length (a chunked body or missing length gets `411`). The size, quota and free-disk checks run before a byte is accepted. One upload runs at a time.
- Files are written `0600` in the storage service directory and renamed only when complete. The completed upload is recorded under the storage-quota lock, so concurrent uploads and imports cannot together exceed `IMPORT_MAX_STORAGE_BYTES`.
- A stalled or endless upload cannot hold the single upload slot: it is stopped after `IMPORT_UPLOAD_IDLE_TIMEOUT_MS` without data (60 s) or `IMPORT_UPLOAD_TOTAL_TIMEOUT_MS` in total (30 min), and its partial file and row are removed.
- The body is read with flow control (at most one chunk in memory) and chunk buffers are collected every 8 MiB, keeping API memory growth for a 1 GiB upload within the 64 MiB limit (see the remediation report for measurements).
- A refused upload is answered before its connection closes; the rest of its body is discarded within 8 MiB or 5 s. The web proxy asks first (`Expect: 100-continue`), so a refusal that needs only the headers is given before any of the body is sent.
- The upload file name is stored and shown, so it is checked for GitHub credentials like any other text (`400 credential_in_text_field`).

**Snapshots:**

- A published snapshot is read-only on disk: directories `0500`, files `0400`. Only Revfolio's storage deletion restores write permission, immediately before it removes the tree. Links inside a tree are never followed by either step.

**Temporary archive retention risk:**

- An uploaded archive is a complete, unencrypted copy of possibly sensitive source code (it may include secrets the import later excludes).
- It stays on disk from upload until:
  - its import reaches a terminal state (deleted by the worker straight away);
  - its inspection rejects it (deleted straight away);
  - it is abandoned (`DELETE /api/sources/:id`: deleted by the API at once; an inspection in progress stops at its next heartbeat);
  - its repository is deleted (deleted by the deletion job); or
  - it expires unused after `IMPORT_UPLOAD_TTL_MS` (24 hours by default).
- Worker deletions happen only while storage ownership is verified. Maintenance (every `IMPORT_MAINTENANCE_INTERVAL_MS`) repeats them, and also removes any `<uuid>.zip` or `<uuid>.zip.part` in the uploads directory that no row needs any more (after 60 s), which covers a crash between deleting a row and its file. A stopped worker therefore delays only the deletions that are the worker's.
- While it exists, it is protected only by its `0600` mode and the storage directory's permissions. Any backup or snapshot of the storage directory taken in that window also contains it. Owners who need stronger guarantees should keep the storage directory on an encrypted volume, exclude `repositories/uploads/` from backups, and delete sources they abandon (`DELETE /api/sources/:id`).

## IDX-001 code index controls

See [ADR 0010](../decisions/0010-code-index.md). Source files are hostile input to a parser.

- **Never executed.** Files are read as text. No project configuration, plugin, build or language server is used.
- **Separate process** with an empty environment and Node's permission mode: no other files, no writes, no child processes, workers or addons. It receives content only. This does **not** cover the network; see below.
- **Limits:** 256 MiB of WebAssembly memory, 768 MiB resident, 5 seconds per file, requests of 16 MiB and answers of 6 MiB at most, one file at a time. A process over a limit is killed, and the file falls back to line chunks with a recorded reason.
- **Network: a remaining risk.** Node 24's permission mode does not block connections. The parser has no network function inside its WebAssembly sandbox, but code that escaped the sandbox could open connections, including to local ports. The process holds no credentials.
- **Signals: a remaining risk.** The permission mode does not restrict them. Code that escaped the WebAssembly sandbox could end other processes of the same user, such as the worker or a local database.
- **Answers are checked** before use, and grammar files are compared with recorded SHA-256 values before they are compiled.
- **Source view:** included files only, for a valid session, from the snapshot named in the link. Text is never rendered as markup, and hidden characters are shown as escapes: every character Unicode marks as not shown, control characters, and spaces that look like the ordinary one. A line shows at most 600,000 characters, and says when it was cut. Secrets inside ordinary source files are visible to the owner, as they are in the repository.
- **At rest:** the database holds names, signatures and hashes, not source text. Signatures can contain default parameter values as written.
- **Logs** hold event names, codes and counts only.
- **Orphaned parser:** if the worker is killed, its parser process ends after the file it is working on, at most about 5 seconds later.
