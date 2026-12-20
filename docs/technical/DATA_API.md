# Data and API design — preliminary
Entities: user/workspace/project, repository/ref/commit/blob/snapshot/file/symbol/chunk/embedding, index revision/job, document/version/source, feature/edge, meeting/transcript segment, requirement/criteria/evidence, decision/source, conversation/message/citation, permission/audit. Deduplicate blobs within authorized scope; distinguish content from snapshot paths. Track immutable revisions and embedding model versions. Avoid storing full duplicated snapshots unless justified.
API groups: projects, repositories/imports, sync/jobs, refs/history, search/chat, docs, features, meetings, requirements, decisions, MCP. Each endpoint needs schema, authorization, pagination where relevant, error contract and tests. Exact routes, SQL and migrations require approved design. ING-001 implements the first group below.

## Implemented: repository import (ING-001)

Migration `packages/database/prisma/migrations/20261218120000_ing_001_repository_import/migration.sql` is additive. It is raw SQL in the `app` schema and is not modelled in Prisma ([ADR 0006](../decisions/0006-repository-import.md)). `ei_app` has DML only.

| Table | Purpose and integrity |
|---|---|
| `projects` | Name 1–80 characters, unique case-insensitively (`name_key`). A project with repositories cannot be deleted (`RESTRICT`). |
| `repositories` | GitHub owner and name with lower-cased keys, unique per project. `canonical_url`, `storage_id` (server UUID), `lifecycle` (`active`/`deleting`), metadata, and `current_snapshot_id` (composite FK to a snapshot of the same repository). Display status is derived: deleting > ready > importing > failed > cancelled > pending. |
| `repository_imports` | `status`, `phase`, progress (monotonic within one attempt; a new claim after a retry resets it to 0), `attempt`/`max_attempts`, `worker_id` (a per-claim fencing token), heartbeat, sanitized error code and message (≤ 500 characters). A partial unique index allows one active (`queued`, `running`, `cancel_requested`) import per repository. |
| `repository_snapshots` | `state` `staging` → `published` → `superseded` → `pruning`. A partial unique index allows one `published` snapshot per repository. Commit SHA, `rules_version` and counts. |
| `snapshot_files` | Keyed by (`snapshot_id`, `ordinal`) and unique on (`snapshot_id`, `path_sha256`). See the path rules below. |
| `snapshot_leases` | Reader leases that block pruning and deletion until they expire. |
| `installation` | One row (`singleton`) with a random `id`, created by migration `20261218130000_ing_001_storage_ownership`. Together with the database OID and the cluster system identifier (`pg_control_system()`), it binds the repository storage directory to this database through `repositories/.ownership.json`. The application role has `SELECT` only. |

**Migrations added by ING-001:**

- `20261218120000_ing_001_repository_import`: the `app` schema tables above.
- `20261218130000_ing_001_storage_ownership`: `app.installation`.
- `20261218140000_ing_001_app_role_grants` (review B-2): repeats the application-role grants for whatever role name `POSTGRES_APP_USER` configures. The earlier two migrations granted only to the default name `ei_app`. The role is the login role that the init script gave `USAGE` on schema `app` by a direct grant. Grants through `PUBLIC` or role membership do not count, and superusers, the schema owner and members of the owner are excluded. It is idempotent, and changes nothing for the default role names.

**`snapshot_files` path rules:**

- `path_bytes` holds the raw tree path as `bytea`, with an escaped `display_path` and a `path_utf8` flag.
- Constraints:
  - gitlink ⇔ `object_type = 'commit'` ⇔ no size, and gitlinks are never included;
  - non-UTF-8 paths are never included;
  - an excluded file has exactly one reason.

**Routes:**

- **Fastify (loopback):**
  - `GET/POST /projects` and `DELETE /projects/:id`;
  - `GET/POST /projects/:id/repositories`;
  - `GET/DELETE /repositories/:id`;
  - `GET/POST /repositories/:id/imports`;
  - `GET /repositories/:id/files?cursor&limit≤500&filter=all|included|excluded` (keyset by ordinal; the cursor is bound to the snapshot and returns `409 snapshot_changed` after a re-import). A page can hold fewer than `limit` files: it is also capped at 512 KiB of file data, but always holds at least one file. Clients must follow `nextCursor` and must not stop on a short page (review B-4). An out-of-range cursor ordinal returns `400 invalid_cursor` (review B-3).
  - `GET /imports/:id` and `POST /imports/:id/cancel`. Cancelling returns `202 {status: "cancelled"}` for a queued import and `202 {status: "cancel_requested"}` for a running one; repeating the request while the worker is still stopping returns `cancel_requested` again and keeps the original request time. A finished import returns `409 import_not_active`.
- **Next.js:** the same paths under `/api/…`.

**Contract details:**

- Errors use one shape, `{error: {code, message}}`; URL validation errors are `invalid_url.<reason>`.
- Bodies are limited to 16 KiB, and identifiers must be UUIDs.
- Undeclared body properties, undeclared or repeated query parameters (also checked in Next.js before proxying) and bodies on GET or DELETE are rejected with `400 invalid_request` (ING-001 remediation F-01).
- Repository creation returns `201 {repositoryId, importId}`. Duplicates return `409` with the existing `repositoryId`, or `repository_deleting`.
- Project deletion returns `409 project_not_empty` while the project has active repositories, and `409 project_repositories_deleting` while its only remaining repositories are still being deleted (review B-5).

## Implemented: private repositories and local access (ING-002)

Migration `20261219120000_ing_002_private_github` is additive raw SQL in the `app` schema ([ADR 0007](../decisions/0007-private-github-access.md)). Existing grants cover the new tables through the schema's default privileges, which requires the migration to run as the schema owner (`ei_migrate` in the documented setup).

| Table or column | Purpose and integrity |
|---|---|
| `github_connections` | `label` (1–80 characters) is unique case-insensitively through `label_key`. Also stores the GitHub user id and login and `token_kind` (`fine_grained`). Holds the encrypted token: `ciphertext` (17–1024 bytes), `nonce` (12 bytes) and `key_id` (32 hex). `token_version` is incremented on every replacement. `expires_at` and `expires_source` (`github`/`owner`/`unknown`). `status` is `active` or `invalid`; `expired` is computed from `expires_at`. Also `last_validated_at` and `last_error_code`. |
| `repositories.access_mode` | `anonymous` (the default for existing rows) or `connection`. A CHECK forbids an anonymous repository with a connection. |
| `repositories.connection_id` | Foreign key to `github_connections`, `ON DELETE SET NULL`. `connection` with a NULL id means the repository is disconnected. |
| `repositories.visibility` | `public`/`private` as GitHub reported it, or NULL. |
| `local_sessions` | `token_hash` (SHA-256 of the whole two-half secret, 32 bytes, unique), `access_key_id`, `created_at`, `last_seen_at` and `expires_at`. |

**Routes:**

- **Fastify; every route below needs both session halves, `x-revfolio-session` (the cookie half; up to four comma-separated candidates, more is refused) and `x-revfolio-binding` (review R-01), except the two public session routes:**
  - **Sessions:**
    - `GET /session` (public) returns `{authenticated}`.
    - `POST /session` (public, `{accessKey}`) returns `201 {session, binding, expiresAt}`. Failures are `401 access_key_invalid`, `429 unlock_rate_limited` (wrong keys after 10 failures a minute; the correct key is always accepted) and `503 access_key_unavailable`.
    - `DELETE /session` and `DELETE /sessions` (returns `{ended}`); both need a session.
  - **Connections:**
    - `GET /github/connections`.
    - `POST /github/connections` (`{label, token, expiresOn?}`): GitHub is checked first, and it returns `201`.
    - `POST /github/connections/:id/validate`: `409 connection_changed` when the token was replaced, or the connection was marked invalid, while GitHub was being asked (R-21).
    - `PUT /github/connections/:id/token` (`{token, expiresOn?}`).
    - `PUT /github/connections/:id` (`{label?, expiresOn?}`): both are validated first and applied together in one transaction (R-16).
    - `DELETE /github/connections/:id` (`409 connection_in_use`).
    - `GET /github/connections/:id/repositories-bound`.
  - **Discovery:** `GET /github/connections/:id/repositories?page≤50&visibility=private|all&projectId` returns `{repositories, nextPage}`, with `inProject` marking repositories already in the given project.
  - **Imports:**
    - `POST /projects/:id/repositories/private` (`{url, connectionId}`) returns `201 {repositoryId, importId}`.
    - `POST /projects/:id/repositories/batch` (`{connectionId, repositories[1..20]}`) returns `200 {results[]}`. Each result's status is one of `created`, `exists`, `deleting`, `access_denied`, `credential_invalid`, `github_rate_limited` (with `retryAt`), `connection_unusable`, `connection_changed` (the token was replaced after GitHub confirmed access; R-05), `github_unavailable`, `github_unexpected` or `invalid`. A rejected token, a rate limit, an unusable connection or a changed token stops the rest of the batch. `POST …/private` returns `409 connection_changed` in the same case.
    - `POST /repositories/:id/connection` (`{connectionId}`) rebinds after verified access.
- **Next.js:** the same paths under `/api/…`. `POST /api/session` sets the HttpOnly cookie with the cookie half and returns only `{authenticated, binding, expiresAt}`; the page keeps `binding` in `localStorage` and sends it as `x-revfolio-binding`. The proxy forwards no session without a well-formed binding header, and forwards the last four well-formed session cookies (Revfolio's `Path=/` cookie is sent last). `DELETE /api/session(s)` clears the cookie, and the page removes the binding.

**Errors added:**

| Status | Codes |
|---|---|
| `400` | `token_classic_not_allowed`, `token_invalid_format`, `invalid_label`, `invalid_expiry` |
| `401` | `authentication_required` |
| `403` | `access_denied` |
| `409` | `credential_invalid`, `credential_expired`, `credential_user_mismatch`, `connection_in_use`, `connection_changed`, `connection_label_exists`, `connection_unusable`, `connection_missing`, `repository_not_private`, `import_active`, `expiry_from_github` |
| `429` | `github_rate_limited` (with `retryAt`; the message says "Try again later", and the page adds the time) |
| `502` | `github_unavailable`, `github_unexpected` |
| `503` | `credential_unavailable` |

`POST /repositories/:id/imports` can also return `409 connection_missing`, `credential_invalid` or `credential_expired`.

Repository summaries gain `access {state: anonymous|connected|disconnected, connectionId, connectionLabel}` and `visibility`.
