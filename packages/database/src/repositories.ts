import { randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * Data access for ING-001 repository import (schema "app").
 *
 * Race safety rests on three rules:
 * 1. Every state transition is a single conditional UPDATE (compare-and-set on status and,
 *    for worker transitions, on worker_id), or a short transaction that locks rows in one
 *    fixed order: repository row first, then import row.
 * 2. A partial unique index allows at most one active import per repository, and one
 *    published snapshot per repository.
 * 3. Snapshot publication swaps `current_snapshot_id` in one transaction that re-checks the
 *    import is still owned and running and the repository is not being deleted.
 */

export type ProjectSummary = {
  id: string;
  name: string;
  repositoryCount: number;
  createdAt: string;
};

export type ImportStatus =
  | "queued"
  | "running"
  | "cancel_requested"
  | "succeeded"
  | "failed"
  | "cancelled";
export type ImportPhase =
  "queued" | "resolving" | "cloning" | "discovering" | "publishing" | "done";
export type RepositoryDisplayStatus =
  "pending" | "importing" | "ready" | "failed" | "cancelled" | "deleting";

export type ImportSummary = {
  id: string;
  repositoryId: string;
  status: ImportStatus;
  phase: ImportPhase;
  progressPercent: number;
  receivedBytes: number;
  filesDiscovered: number;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  commitSha: string | null;
  unchanged: boolean;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type SnapshotSummary = {
  id: string;
  commitSha: string;
  refName: string;
  rulesVersion: number;
  fileCount: number;
  includedCount: number;
  excludedCount: number;
  includedBytes: number;
  publishedAt: string | null;
};

/**
 * ING-002: how a repository is fetched. "anonymous" is a public import; "connected" uses a
 * GitHub connection; "disconnected" is a private repository whose connection was removed
 * (never treated as anonymous).
 */
export type RepositoryAccess = {
  state: "anonymous" | "connected" | "disconnected";
  connectionId: string | null;
  connectionLabel: string | null;
};

export type RepositorySummary = {
  id: string;
  projectId: string;
  provider: "github";
  access: RepositoryAccess;
  visibility: "public" | "private" | null;
  owner: string;
  name: string;
  webUrl: string;
  defaultBranch: string | null;
  description: string | null;
  archived: boolean | null;
  remoteSizeKb: number | null;
  status: RepositoryDisplayStatus;
  currentSnapshot: SnapshotSummary | null;
  latestImport: ImportSummary | null;
  createdAt: string;
  updatedAt: string;
};

export type SnapshotFileRow = {
  ordinal: number;
  path: string;
  pathUtf8: boolean;
  objectType: "blob" | "commit";
  objectSha: string;
  mode: string;
  sizeBytes: number | null;
  included: boolean;
  exclusionReason: string | null;
  language: string | null;
};

export type FileFilter = "all" | "included" | "excluded";

export type NewSnapshotFile = {
  ordinal: number;
  pathBytes: Buffer;
  pathSha256: Buffer;
  displayPath: string;
  pathUtf8: boolean;
  objectType: "blob" | "commit";
  objectSha: string;
  mode: string;
  sizeBytes: number | null;
  included: boolean;
  exclusionReason: string | null;
  language: string | null;
};

export type ClaimedImport = {
  importId: string;
  repositoryId: string;
  attempt: number;
  maxAttempts: number;
  repository: {
    owner: string;
    name: string;
    canonicalUrl: string;
    storageId: string;
    access:
      | { mode: "anonymous" }
      | { mode: "connection"; connectionId: string | null };
    currentSnapshot: {
      id: string;
      commitSha: string;
      rulesVersion: number;
    } | null;
  };
};

export type ImportOutcome =
  | {
      status: "succeeded";
      commitSha: string;
      snapshotId: string | null;
      unchanged: boolean;
    }
  | { status: "failed"; code: string; message: string }
  | { status: "cancelled" };

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILE_BATCH_SIZE = 500;

function iso(value: Date | null | undefined) {
  return value ? value.toISOString() : null;
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function constraintName(error: unknown) {
  return error && typeof error === "object" && "constraint" in error
    ? String((error as { constraint: unknown }).constraint)
    : undefined;
}

type ImportRow = {
  id: string;
  repository_id: string;
  status: ImportStatus;
  phase: ImportPhase;
  progress_percent: number;
  received_bytes: string;
  files_discovered: number;
  attempt: number;
  max_attempts: number;
  error_code: string | null;
  error_message: string | null;
  commit_sha: string | null;
  unchanged: boolean;
  requested_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
};

const IMPORT_COLUMNS = `id, repository_id, status, phase, progress_percent, received_bytes,
  files_discovered, attempt, max_attempts, error_code, error_message, commit_sha, unchanged,
  requested_at, started_at, finished_at`;

function mapImport(row: ImportRow): ImportSummary {
  return {
    id: row.id,
    repositoryId: row.repository_id,
    status: row.status,
    phase: row.phase,
    progressPercent: row.progress_percent,
    receivedBytes: Number(row.received_bytes),
    filesDiscovered: row.files_discovered,
    attempt: row.attempt,
    maxAttempts: row.max_attempts,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    commitSha: row.commit_sha,
    unchanged: row.unchanged,
    requestedAt: row.requested_at.toISOString(),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
  };
}

const REPOSITORY_SELECT = `
SELECT r.id, r.project_id, r.provider, r.owner, r.name, r.default_branch, r.description,
  r.archived, r.remote_size_kb, r.lifecycle, r.created_at, r.updated_at,
  r.access_mode, r.connection_id, r.visibility, gc.label AS connection_label,
  s.id AS s_id, s.commit_sha AS s_commit_sha, s.ref_name AS s_ref_name,
  s.rules_version AS s_rules_version, s.file_count AS s_file_count,
  s.included_count AS s_included_count, s.excluded_count AS s_excluded_count,
  s.included_bytes AS s_included_bytes, s.published_at AS s_published_at,
  li.id AS i_id, li.repository_id AS i_repository_id, li.status AS i_status,
  li.phase AS i_phase, li.progress_percent AS i_progress_percent,
  li.received_bytes AS i_received_bytes, li.files_discovered AS i_files_discovered,
  li.attempt AS i_attempt, li.max_attempts AS i_max_attempts, li.error_code AS i_error_code,
  li.error_message AS i_error_message, li.commit_sha AS i_commit_sha,
  li.unchanged AS i_unchanged, li.requested_at AS i_requested_at,
  li.started_at AS i_started_at, li.finished_at AS i_finished_at
FROM app.repositories r
LEFT JOIN app.github_connections gc ON gc.id = r.connection_id
LEFT JOIN app.repository_snapshots s ON s.id = r.current_snapshot_id
LEFT JOIN LATERAL (
  SELECT * FROM app.repository_imports i
  WHERE i.repository_id = r.id
  ORDER BY i.requested_at DESC, i.id DESC
  LIMIT 1
) li ON true`;

type RepositoryRow = Record<string, unknown> & {
  id: string;
  project_id: string;
  owner: string;
  name: string;
  default_branch: string | null;
  description: string | null;
  archived: boolean | null;
  remote_size_kb: string | null;
  lifecycle: "active" | "deleting";
  created_at: Date;
  updated_at: Date;
  access_mode: "anonymous" | "connection";
  connection_id: string | null;
  connection_label: string | null;
  visibility: "public" | "private" | null;
};

function mapRepository(row: RepositoryRow): RepositorySummary {
  const latestImport = row.i_id
    ? mapImport({
        id: row.i_id as string,
        repository_id: row.i_repository_id as string,
        status: row.i_status as ImportStatus,
        phase: row.i_phase as ImportPhase,
        progress_percent: row.i_progress_percent as number,
        received_bytes: row.i_received_bytes as string,
        files_discovered: row.i_files_discovered as number,
        attempt: row.i_attempt as number,
        max_attempts: row.i_max_attempts as number,
        error_code: row.i_error_code as string | null,
        error_message: row.i_error_message as string | null,
        commit_sha: row.i_commit_sha as string | null,
        unchanged: row.i_unchanged as boolean,
        requested_at: row.i_requested_at as Date,
        started_at: row.i_started_at as Date | null,
        finished_at: row.i_finished_at as Date | null,
      })
    : null;
  const currentSnapshot: SnapshotSummary | null = row.s_id
    ? {
        id: row.s_id as string,
        commitSha: row.s_commit_sha as string,
        refName: row.s_ref_name as string,
        rulesVersion: row.s_rules_version as number,
        fileCount: row.s_file_count as number,
        includedCount: row.s_included_count as number,
        excludedCount: row.s_excluded_count as number,
        includedBytes: Number(row.s_included_bytes),
        publishedAt: iso(row.s_published_at as Date | null),
      }
    : null;
  const active =
    latestImport &&
    ["queued", "running", "cancel_requested"].includes(latestImport.status);
  let status: RepositoryDisplayStatus;
  if (row.lifecycle === "deleting") status = "deleting";
  else if (currentSnapshot) status = "ready";
  else if (active) status = "importing";
  else if (latestImport?.status === "failed") status = "failed";
  else if (latestImport?.status === "cancelled") status = "cancelled";
  else status = "pending";
  return {
    id: row.id,
    projectId: row.project_id,
    provider: "github",
    access: {
      state:
        row.access_mode === "anonymous"
          ? "anonymous"
          : row.connection_id
            ? "connected"
            : "disconnected",
      connectionId: row.connection_id,
      connectionLabel: row.connection_label,
    },
    visibility: row.visibility,
    owner: row.owner,
    name: row.name,
    webUrl: `https://github.com/${row.owner}/${row.name}`,
    defaultBranch: row.default_branch,
    description: row.description,
    archived: row.archived,
    remoteSizeKb:
      row.remote_size_kb === null ? null : Number(row.remote_size_kb),
    status,
    currentSnapshot,
    latestImport,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export function encodeFileCursor(snapshotId: string, ordinal: number) {
  return Buffer.from(JSON.stringify({ s: snapshotId, o: ordinal })).toString(
    "base64url",
  );
}

export const MAX_ORDINAL = 2_147_483_647;
/**
 * Byte budget for one file page (review B-4): well under the Next.js proxy's 1 MiB upstream
 * limit, whatever the path lengths and JSON escaping. A page is cut short (with a cursor)
 * rather than exceeding it; it always holds at least one file.
 */
export const MAX_FILE_PAGE_BYTES = 512 * 1024;

function decodeFileCursor(
  cursor: string,
): { snapshotId: string; ordinal: number } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(cursor)) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      !value ||
      typeof value.s !== "string" ||
      !UUID_PATTERN.test(value.s) ||
      !Number.isSafeInteger(value.o) ||
      value.o < 0 ||
      // snapshot_files.ordinal is INTEGER (review B-3).
      value.o > MAX_ORDINAL
    )
      return null;
    return { snapshotId: value.s, ordinal: value.o };
  } catch {
    return null;
  }
}

export type RepositoryStore = ReturnType<typeof createRepositoryStore>;

export function createRepositoryStore(pool: pg.Pool) {
  async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ---------------------------------------------------------------- projects

  async function listProjects(): Promise<ProjectSummary[]> {
    const result = await pool.query(
      `SELECT p.id, p.name, p.created_at,
         (SELECT count(*) FROM app.repositories r
            WHERE r.project_id = p.id AND r.lifecycle = 'active')::int AS repository_count
       FROM app.projects p ORDER BY p.created_at, p.id`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      repositoryCount: row.repository_count,
      createdAt: row.created_at.toISOString(),
    }));
  }

  async function createProject(
    name: string,
  ): Promise<
    { ok: true; project: ProjectSummary } | { ok: false; reason: "duplicate" }
  > {
    const id = randomUUID();
    try {
      const result = await pool.query(
        `INSERT INTO app.projects (id, name, name_key) VALUES ($1, $2, $3)
         RETURNING id, name, created_at`,
        [id, name, name.toLocaleLowerCase("en-US")],
      );
      const row = result.rows[0];
      return {
        ok: true,
        project: {
          id: row.id,
          name: row.name,
          repositoryCount: 0,
          createdAt: row.created_at.toISOString(),
        },
      };
    } catch (error) {
      if (errorCode(error) === "23505")
        return { ok: false, reason: "duplicate" };
      throw error;
    }
  }

  /** Deletes an empty project. The RESTRICT foreign key makes this race-free. */
  async function deleteProject(
    id: string,
  ): Promise<"deleted" | "not_found" | "not_empty" | "repositories_deleting"> {
    try {
      const result = await pool.query(
        "DELETE FROM app.projects WHERE id = $1",
        [id],
      );
      return result.rowCount === 1 ? "deleted" : "not_found";
    } catch (error) {
      if (errorCode(error) !== "23503") throw error;
      // Review B-5: only deleting repositories remain, which the user cannot act on.
      const active = await pool.query(
        "SELECT 1 FROM app.repositories WHERE project_id = $1 AND lifecycle = 'active' LIMIT 1",
        [id],
      );
      return active.rowCount === 0 ? "repositories_deleting" : "not_empty";
    }
  }

  // ------------------------------------------------------------ repositories

  async function listRepositories(
    projectId: string,
  ): Promise<RepositorySummary[] | null> {
    const project = await pool.query(
      "SELECT 1 FROM app.projects WHERE id = $1",
      [projectId],
    );
    if (project.rowCount !== 1) return null;
    const result = await pool.query(
      `${REPOSITORY_SELECT} WHERE r.project_id = $1 AND r.lifecycle = 'active'
       ORDER BY r.created_at DESC, r.id`,
      [projectId],
    );
    return result.rows.map(mapRepository);
  }

  async function getRepository(id: string): Promise<RepositorySummary | null> {
    const result = await pool.query(
      `${REPOSITORY_SELECT} WHERE r.id = $1 AND r.lifecycle = 'active'`,
      [id],
    );
    return result.rows[0] ? mapRepository(result.rows[0]) : null;
  }

  async function createRepositoryWithImport(input: {
    projectId: string;
    owner: string;
    name: string;
    ownerKey: string;
    nameKey: string;
    canonicalUrl: string;
    maxAttempts: number;
    /** ING-002: a private import through this GitHub connection. */
    connectionId?: string;
    /**
     * Review R-05: the token version whose access to the repository was just verified. The
     * binding is stored only if the connection still has it, as rebinding does.
     */
    expectedTokenVersion?: number;
  }): Promise<
    | { ok: true; repositoryId: string; importId: string }
    | { ok: false; reason: "project_not_found" }
    | {
        ok: false;
        reason:
          "connection_not_found" | "connection_unusable" | "connection_changed";
      }
    | {
        ok: false;
        reason: "duplicate";
        repositoryId: string;
        deleting: boolean;
      }
  > {
    try {
      return await transaction(async (client) => {
        const repositoryId = randomUUID();
        if (input.connectionId) {
          // Serialises with rotation and disconnect (see github-connections.ts).
          const connection = await client.query(
            `SELECT status, expires_at, token_version FROM app.github_connections
             WHERE id = $1 FOR SHARE`,
            [input.connectionId],
          );
          if (connection.rowCount !== 1)
            return {
              ok: false as const,
              reason: "connection_not_found" as const,
            };
          const row = connection.rows[0];
          if (
            row.status !== "active" ||
            (row.expires_at !== null && row.expires_at <= new Date())
          )
            return {
              ok: false as const,
              reason: "connection_unusable" as const,
            };
          if (
            input.expectedTokenVersion !== undefined &&
            row.token_version !== input.expectedTokenVersion
          )
            return {
              ok: false as const,
              reason: "connection_changed" as const,
            };
        }
        const inserted = await client.query(
          `INSERT INTO app.repositories
             (id, project_id, provider, owner, name, owner_key, name_key, canonical_url,
              storage_id, access_mode, connection_id, visibility)
           VALUES ($1, $2, 'github', $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT ON CONSTRAINT repositories_unique_remote DO NOTHING
           RETURNING id`,
          [
            repositoryId,
            input.projectId,
            input.owner,
            input.name,
            input.ownerKey,
            input.nameKey,
            input.canonicalUrl,
            randomUUID(),
            input.connectionId ? "connection" : "anonymous",
            input.connectionId ?? null,
            input.connectionId ? "private" : null,
          ],
        );
        if (inserted.rowCount !== 1) {
          const existing = await client.query(
            `SELECT id, lifecycle FROM app.repositories
             WHERE project_id = $1 AND provider = 'github' AND owner_key = $2 AND name_key = $3`,
            [input.projectId, input.ownerKey, input.nameKey],
          );
          const row = existing.rows[0];
          return {
            ok: false as const,
            reason: "duplicate" as const,
            repositoryId: row.id as string,
            deleting: row.lifecycle === "deleting",
          };
        }
        const importId = randomUUID();
        await client.query(
          `INSERT INTO app.repository_imports (id, repository_id, status, max_attempts)
           VALUES ($1, $2, 'queued', $3)`,
          [importId, repositoryId, input.maxAttempts],
        );
        return { ok: true as const, repositoryId, importId };
      });
    } catch (error) {
      if (errorCode(error) === "23503")
        return { ok: false, reason: "project_not_found" };
      throw error;
    }
  }

  async function requestImport(
    repositoryId: string,
    maxAttempts: number,
  ): Promise<
    | { ok: true; importId: string }
    | {
        ok: false;
        reason:
          | "not_found"
          | "deleting"
          | "connection_missing"
          | "credential_invalid"
          | "credential_expired";
      }
    | { ok: false; reason: "active_exists"; importId: string }
  > {
    try {
      return await transaction(async (client) => {
        const repository = await client.query(
          `SELECT lifecycle, access_mode, connection_id FROM app.repositories
           WHERE id = $1 FOR UPDATE`,
          [repositoryId],
        );
        if (repository.rowCount !== 1)
          return { ok: false as const, reason: "not_found" as const };
        if (repository.rows[0].lifecycle !== "active")
          return { ok: false as const, reason: "deleting" as const };
        if (repository.rows[0].access_mode === "connection") {
          // ING-002: a disconnected private repository is never re-imported anonymously,
          // and the connection is held FOR SHARE until the import row exists, so a
          // rotation or disconnect cannot interleave (repository row first, then connection).
          const connectionId = repository.rows[0].connection_id as
            string | null;
          if (!connectionId)
            return {
              ok: false as const,
              reason: "connection_missing" as const,
            };
          const connection = await client.query(
            `SELECT status, expires_at FROM app.github_connections WHERE id = $1 FOR SHARE`,
            [connectionId],
          );
          if (connection.rowCount !== 1)
            return {
              ok: false as const,
              reason: "connection_missing" as const,
            };
          if (connection.rows[0].status !== "active")
            return {
              ok: false as const,
              reason: "credential_invalid" as const,
            };
          const expiresAt = connection.rows[0].expires_at as Date | null;
          if (expiresAt !== null && expiresAt <= new Date())
            return {
              ok: false as const,
              reason: "credential_expired" as const,
            };
        }
        const importId = randomUUID();
        await client.query(
          `INSERT INTO app.repository_imports (id, repository_id, status, max_attempts)
           VALUES ($1, $2, 'queued', $3)`,
          [importId, repositoryId, maxAttempts],
        );
        return { ok: true as const, importId };
      });
    } catch (error) {
      if (
        errorCode(error) === "23505" &&
        constraintName(error) === "repository_imports_one_active"
      ) {
        const active = await pool.query(
          `SELECT id FROM app.repository_imports WHERE repository_id = $1
             AND status IN ('queued', 'running', 'cancel_requested')`,
          [repositoryId],
        );
        return {
          ok: false,
          reason: "active_exists",
          importId: active.rows[0]?.id ?? "",
        };
      }
      throw error;
    }
  }

  async function markEnqueued(importId: string) {
    await pool.query(
      `UPDATE app.repository_imports SET enqueued_at = now()
       WHERE id = $1 AND status = 'queued'`,
      [importId],
    );
  }

  async function getImport(id: string): Promise<ImportSummary | null> {
    const result = await pool.query(
      `SELECT ${IMPORT_COLUMNS} FROM app.repository_imports i
       WHERE i.id = $1 AND EXISTS (
         SELECT 1 FROM app.repositories r WHERE r.id = i.repository_id AND r.lifecycle = 'active')`,
      [id],
    );
    return result.rows[0] ? mapImport(result.rows[0]) : null;
  }

  async function listImports(
    repositoryId: string,
    limit = 10,
  ): Promise<ImportSummary[]> {
    const result = await pool.query(
      `SELECT ${IMPORT_COLUMNS} FROM app.repository_imports
       WHERE repository_id = $1 ORDER BY requested_at DESC, id DESC LIMIT $2`,
      [repositoryId, limit],
    );
    return result.rows.map(mapImport);
  }

  /**
   * Cancels a queued import immediately, or asks the worker to stop a running one. A single
   * conditional UPDATE, so it cannot interleave badly with the worker's claim. Repeating the
   * request while the worker is still stopping returns "cancel_requested" again.
   */
  async function requestCancel(
    importId: string,
  ): Promise<"cancelled" | "cancel_requested" | "not_active" | "not_found"> {
    const result = await pool.query(
      `UPDATE app.repository_imports SET
         status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE 'cancel_requested' END,
         phase = CASE WHEN status = 'queued' THEN 'done' ELSE phase END,
         finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
         -- A repeated cancel keeps the first request time: the stale-cancel sweep
         -- measures from it, so repeats must not postpone that sweep.
         cancel_requested_at = COALESCE(cancel_requested_at, now())
       WHERE id = $1 AND status IN ('queued', 'running', 'cancel_requested')
       RETURNING status`,
      [importId],
    );
    if (result.rowCount === 1) return result.rows[0].status;
    const existing = await pool.query(
      `SELECT 1 FROM app.repository_imports i JOIN app.repositories r ON r.id = i.repository_id
       WHERE i.id = $1 AND r.lifecycle = 'active'`,
      [importId],
    );
    return existing.rowCount === 1 ? "not_active" : "not_found";
  }

  async function listFiles(
    repositoryId: string,
    options: { cursor?: string; limit: number; filter: FileFilter },
  ): Promise<
    | {
        ok: true;
        snapshot: SnapshotSummary;
        files: SnapshotFileRow[];
        nextCursor: string | null;
      }
    | {
        ok: false;
        reason:
          "not_found" | "no_snapshot" | "invalid_cursor" | "snapshot_changed";
      }
  > {
    const repository = await getRepository(repositoryId);
    if (!repository) return { ok: false, reason: "not_found" };
    const snapshot = repository.currentSnapshot;
    if (!snapshot) return { ok: false, reason: "no_snapshot" };
    let after = -1;
    if (options.cursor) {
      const decoded = decodeFileCursor(options.cursor);
      if (!decoded) return { ok: false, reason: "invalid_cursor" };
      if (decoded.snapshotId !== snapshot.id)
        return { ok: false, reason: "snapshot_changed" };
      after = decoded.ordinal;
    }
    const filterClause =
      options.filter === "included"
        ? "AND included"
        : options.filter === "excluded"
          ? "AND NOT included"
          : "";
    const result = await pool.query(
      `SELECT ordinal, display_path, path_utf8, object_type, object_sha, mode, size_bytes,
         included, exclusion_reason, language
       FROM app.snapshot_files
       WHERE snapshot_id = $1 AND ordinal > $2 ${filterClause}
       ORDER BY ordinal LIMIT $3`,
      [snapshot.id, after, options.limit + 1],
    );
    const rows = result.rows.slice(0, options.limit);
    const files = rows.map((row) => ({
      ordinal: row.ordinal,
      path: row.display_path,
      pathUtf8: row.path_utf8,
      objectType: row.object_type,
      objectSha: row.object_sha,
      mode: row.mode,
      sizeBytes: row.size_bytes === null ? null : Number(row.size_bytes),
      included: row.included,
      exclusionReason: row.exclusion_reason,
      language: row.language,
    }));
    let bytes = 0;
    let kept = 0;
    for (const file of files) {
      bytes += Buffer.byteLength(JSON.stringify(file)) + 1;
      if (kept > 0 && bytes > MAX_FILE_PAGE_BYTES) break;
      kept += 1;
    }
    const page = files.slice(0, kept);
    const more = result.rows.length > options.limit || kept < files.length;
    const last = page[page.length - 1];
    return {
      ok: true,
      snapshot,
      files: page,
      nextCursor:
        more && last ? encodeFileCursor(snapshot.id, last.ordinal) : null,
    };
  }

  /**
   * Marks a repository for deletion and stops its imports in one transaction. The worker's
   * claim requires an active repository and publication re-checks the lifecycle under the
   * same row lock, so no import can start or publish after this commits.
   */
  async function requestDelete(
    repositoryId: string,
  ): Promise<"accepted" | "already_deleting" | "not_found"> {
    return transaction(async (client) => {
      const repository = await client.query(
        "SELECT lifecycle FROM app.repositories WHERE id = $1 FOR UPDATE",
        [repositoryId],
      );
      if (repository.rowCount !== 1) return "not_found" as const;
      if (repository.rows[0].lifecycle === "deleting")
        return "already_deleting" as const;
      await client.query(
        `UPDATE app.repositories SET lifecycle = 'deleting', delete_requested_at = now(),
           updated_at = now() WHERE id = $1`,
        [repositoryId],
      );
      await client.query(
        `UPDATE app.repository_imports SET
           status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE 'cancel_requested' END,
           phase = CASE WHEN status = 'queued' THEN 'done' ELSE phase END,
           finished_at = CASE WHEN status = 'queued' THEN now() ELSE finished_at END,
           cancel_requested_at = now()
         WHERE repository_id = $1 AND status IN ('queued', 'running')`,
        [repositoryId],
      );
      return "accepted" as const;
    });
  }

  // ------------------------------------------------------- worker: imports

  async function claimImport(
    importId: string,
    workerId: string,
  ): Promise<ClaimedImport | null> {
    const result = await pool.query(
      `UPDATE app.repository_imports i SET status = 'running', phase = 'resolving',
         attempt = i.attempt + 1, worker_id = $2, started_at = now(), heartbeat_at = now(),
         progress_percent = 0, received_bytes = 0, files_discovered = 0
       FROM app.repositories r
       WHERE i.id = $1 AND i.status = 'queued' AND r.id = i.repository_id
         AND r.lifecycle = 'active'
       RETURNING i.id, i.repository_id, i.attempt, i.max_attempts, r.owner, r.name,
         r.canonical_url, r.storage_id, r.current_snapshot_id, r.access_mode,
         r.connection_id`,
      [importId, workerId],
    );
    const row = result.rows[0];
    if (!row) return null;
    let currentSnapshot: ClaimedImport["repository"]["currentSnapshot"] = null;
    if (row.current_snapshot_id) {
      const snapshot = await pool.query(
        "SELECT id, commit_sha, rules_version FROM app.repository_snapshots WHERE id = $1",
        [row.current_snapshot_id],
      );
      if (snapshot.rows[0])
        currentSnapshot = {
          id: snapshot.rows[0].id,
          commitSha: snapshot.rows[0].commit_sha,
          rulesVersion: snapshot.rows[0].rules_version,
        };
    }
    return {
      importId: row.id,
      repositoryId: row.repository_id,
      attempt: row.attempt,
      maxAttempts: row.max_attempts,
      repository: {
        owner: row.owner,
        name: row.name,
        canonicalUrl: row.canonical_url,
        storageId: row.storage_id,
        access:
          row.access_mode === "connection"
            ? { mode: "connection", connectionId: row.connection_id }
            : { mode: "anonymous" },
        currentSnapshot,
      },
    };
  }

  /**
   * Heartbeat and progress. Returns the current status (so the worker sees cancellation) or
   * null when this worker no longer owns the import.
   */
  async function reportProgress(
    importId: string,
    workerId: string,
    progress: {
      phase: ImportPhase;
      percent: number;
      receivedBytes: number;
      filesDiscovered: number;
    },
  ): Promise<ImportStatus | null> {
    const result = await pool.query(
      `UPDATE app.repository_imports SET heartbeat_at = now(), phase = $3,
         progress_percent = GREATEST(progress_percent, $4),
         received_bytes = GREATEST(received_bytes, $5),
         files_discovered = GREATEST(files_discovered, $6)
       WHERE id = $1 AND worker_id = $2 AND status IN ('running', 'cancel_requested')
       RETURNING status`,
      [
        importId,
        workerId,
        progress.phase,
        Math.max(0, Math.min(99, Math.round(progress.percent))),
        Math.max(0, Math.round(progress.receivedBytes)),
        Math.max(0, Math.round(progress.filesDiscovered)),
      ],
    );
    return result.rows[0]?.status ?? null;
  }

  async function updateRepositoryMetadata(
    repositoryId: string,
    metadata: {
      defaultBranch?: string;
      description?: string | null;
      archived?: boolean | null;
      remoteSizeKb?: number | null;
      visibility?: "public" | "private" | null;
    },
    fence: { importId: string; workerId: string },
  ): Promise<boolean> {
    const result = await pool.query(
      `UPDATE app.repositories SET
         visibility = COALESCE($11, visibility),
         default_branch = COALESCE($2, default_branch),
         description = CASE WHEN $3::boolean THEN $4 ELSE description END,
         archived = CASE WHEN $5::boolean THEN $6 ELSE archived END,
         remote_size_kb = CASE WHEN $7::boolean THEN $8 ELSE remote_size_kb END,
         updated_at = now()
       WHERE id = $1 AND lifecycle = 'active'
         AND EXISTS (SELECT 1 FROM app.repository_imports i
                     WHERE i.id = $9 AND i.repository_id = $1 AND i.worker_id = $10
                       AND i.status = 'running')`,
      [
        repositoryId,
        metadata.defaultBranch ?? null,
        metadata.description !== undefined,
        metadata.description ?? null,
        metadata.archived !== undefined,
        metadata.archived ?? null,
        metadata.remoteSizeKb !== undefined,
        metadata.remoteSizeKb ?? null,
        fence.importId,
        fence.workerId,
        metadata.visibility ?? null,
      ],
    );
    // Review B-6: false when this worker no longer owns a running import of the repository.
    return result.rowCount === 1;
  }

  async function createStagingSnapshot(input: {
    repositoryId: string;
    importId: string;
    commitSha: string;
    refName: string;
    rulesVersion: number;
    workerId: string;
  }): Promise<string | null> {
    const id = randomUUID();
    // Review B-6: only the worker that owns the running import can stage a snapshot.
    const result = await pool.query(
      `INSERT INTO app.repository_snapshots
         (id, repository_id, import_id, commit_sha, ref_name, rules_version, state)
       SELECT $1, $2, $3, $4, $5, $6, 'staging'
       WHERE EXISTS (SELECT 1 FROM app.repository_imports i
                     WHERE i.id = $3 AND i.repository_id = $2 AND i.worker_id = $7
                       AND i.status = 'running')`,
      [
        id,
        input.repositoryId,
        input.importId,
        input.commitSha,
        input.refName,
        input.rulesVersion,
        input.workerId,
      ],
    );
    return result.rowCount === 1 ? id : null;
  }

  async function insertSnapshotFiles(
    snapshotId: string,
    files: readonly NewSnapshotFile[],
    fence: { workerId: string; signal?: AbortSignal },
  ): Promise<boolean> {
    for (let start = 0; start < files.length; start += FILE_BATCH_SIZE) {
      fence.signal?.throwIfAborted();
      const batch = files.slice(start, start + FILE_BATCH_SIZE);
      // Review B-6: rows are written only into a staging snapshot of an import this worker
      // still owns and runs; otherwise nothing is inserted and false is returned.
      const result = await pool.query(
        `INSERT INTO app.snapshot_files (snapshot_id, ordinal, path_bytes, path_sha256,
           display_path, path_utf8, object_type, object_sha, mode, size_bytes, included,
           exclusion_reason, language)
         SELECT $1, u.* FROM unnest($2::int[], $3::bytea[], $4::bytea[], $5::text[],
           $6::boolean[], $7::text[], $8::text[], $9::text[], $10::bigint[], $11::boolean[],
           $12::text[], $13::text[]) AS u
         WHERE EXISTS (SELECT 1 FROM app.repository_snapshots s
                       JOIN app.repository_imports i ON i.id = s.import_id
                       WHERE s.id = $1 AND s.state = 'staging' AND i.worker_id = $14
                         AND i.status = 'running')`,
        [
          snapshotId,
          batch.map((file) => file.ordinal),
          batch.map((file) => file.pathBytes),
          batch.map((file) => file.pathSha256),
          batch.map((file) => file.displayPath),
          batch.map((file) => file.pathUtf8),
          batch.map((file) => file.objectType),
          batch.map((file) => file.objectSha),
          batch.map((file) => file.mode),
          batch.map((file) => file.sizeBytes),
          batch.map((file) => file.included),
          batch.map((file) => file.exclusionReason),
          batch.map((file) => file.language),
          fence.workerId,
        ],
      );
      if (result.rowCount !== batch.length) return false;
    }
    return true;
  }

  async function publishSnapshot(input: {
    importId: string;
    workerId: string;
    repositoryId: string;
    snapshotId: string;
    refName: string;
    commitSha: string;
    counts: {
      fileCount: number;
      includedCount: number;
      excludedCount: number;
      includedBytes: number;
    };
  }): Promise<"published" | "cancelled" | "deleting" | "lost"> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const repository = await client.query(
        "SELECT lifecycle FROM app.repositories WHERE id = $1 FOR UPDATE",
        [input.repositoryId],
      );
      const current = await client.query(
        "SELECT status, worker_id FROM app.repository_imports WHERE id = $1 FOR UPDATE",
        [input.importId],
      );
      const importRow = current.rows[0];
      let outcome: "published" | "cancelled" | "deleting" | "lost" =
        "published";
      if (
        !importRow ||
        importRow.worker_id !== input.workerId ||
        !["running", "cancel_requested"].includes(importRow.status)
      )
        outcome = "lost";
      else if (
        repository.rowCount !== 1 ||
        repository.rows[0].lifecycle !== "active"
      )
        outcome = "deleting";
      else if (importRow.status === "cancel_requested") outcome = "cancelled";
      if (outcome !== "published") {
        await client.query("ROLLBACK");
        return outcome;
      }
      await client.query(
        `UPDATE app.repository_snapshots SET state = 'superseded', superseded_at = now()
         WHERE repository_id = $1 AND state = 'published'`,
        [input.repositoryId],
      );
      const published = await client.query(
        `UPDATE app.repository_snapshots SET state = 'published', published_at = now(),
           file_count = $3, included_count = $4, excluded_count = $5, included_bytes = $6
         WHERE id = $1 AND repository_id = $2 AND state = 'staging'`,
        [
          input.snapshotId,
          input.repositoryId,
          input.counts.fileCount,
          input.counts.includedCount,
          input.counts.excludedCount,
          input.counts.includedBytes,
        ],
      );
      if (published.rowCount !== 1) {
        await client.query("ROLLBACK");
        return "lost";
      }
      await client.query(
        `UPDATE app.repositories SET current_snapshot_id = $2, default_branch = $3,
           updated_at = now() WHERE id = $1`,
        [input.repositoryId, input.snapshotId, input.refName],
      );
      await client.query(
        `UPDATE app.repository_imports SET status = 'succeeded', phase = 'done',
           progress_percent = 100, commit_sha = $2, snapshot_id = $3, unchanged = false,
           error_code = NULL, error_message = NULL, heartbeat_at = now(), finished_at = now()
         WHERE id = $1`,
        [input.importId, input.commitSha, input.snapshotId],
      );
      await client.query("COMMIT");
      return "published";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Terminal transition. A pending cancellation request always wins. */
  async function finishImport(
    importId: string,
    workerId: string,
    outcome: ImportOutcome,
  ): Promise<boolean> {
    const succeeded = outcome.status === "succeeded";
    const failed = outcome.status === "failed";
    const result = await pool.query(
      `UPDATE app.repository_imports SET
         status = CASE WHEN status = 'cancel_requested' THEN 'cancelled' ELSE $3::text END,
         phase = 'done',
         progress_percent = CASE WHEN status <> 'cancel_requested' AND $3::text = 'succeeded'
           THEN 100 ELSE progress_percent END,
         error_code = CASE WHEN status <> 'cancel_requested' AND $4::boolean THEN $5 ELSE NULL END,
         error_message = CASE WHEN status <> 'cancel_requested' AND $4::boolean THEN $6 ELSE NULL END,
         commit_sha = COALESCE($7, commit_sha),
         snapshot_id = COALESCE($8, snapshot_id),
         unchanged = $9,
         heartbeat_at = now(),
         finished_at = now()
       WHERE id = $1 AND worker_id = $2 AND status IN ('running', 'cancel_requested')`,
      [
        importId,
        workerId,
        outcome.status,
        failed,
        failed ? outcome.code : null,
        failed ? outcome.message.slice(0, 500) : null,
        succeeded ? outcome.commitSha : null,
        succeeded ? outcome.snapshotId : null,
        succeeded ? outcome.unchanged : false,
      ],
    );
    return result.rowCount === 1;
  }

  /**
   * Returns an owned running import to the queue for a retry. `consumeAttempt: false` is used
   * when the worker is shutting down, so an interruption does not count as a failed attempt.
   * A pending cancellation wins over the retry.
   */
  async function requeueImport(
    importId: string,
    workerId: string,
    input: { code: string; message: string; consumeAttempt: boolean },
  ): Promise<"requeued" | "cancelled" | "lost"> {
    const result = await pool.query(
      `UPDATE app.repository_imports SET status = 'queued', phase = 'queued',
         worker_id = NULL, heartbeat_at = NULL, started_at = NULL, progress_percent = 0,
         received_bytes = 0, files_discovered = 0, error_code = $3, error_message = $4,
         attempt = CASE WHEN $5::boolean THEN attempt ELSE GREATEST(attempt - 1, 0) END,
         enqueued_at = now()
       WHERE id = $1 AND worker_id = $2 AND status = 'running'`,
      [
        importId,
        workerId,
        input.code,
        input.message.slice(0, 500),
        input.consumeAttempt,
      ],
    );
    if (result.rowCount === 1) return "requeued";
    const cancelled = await finishImport(importId, workerId, {
      status: "cancelled",
    });
    return cancelled ? "cancelled" : "lost";
  }

  /** The snapshot's state, or null when the row does not exist (review A-3). */
  async function getSnapshotState(snapshotId: string): Promise<string | null> {
    const result = await pool.query(
      "SELECT state FROM app.repository_snapshots WHERE id = $1",
      [snapshotId],
    );
    return (result.rows[0]?.state as string | undefined) ?? null;
  }

  async function deleteSnapshotRow(snapshotId: string) {
    await pool.query(
      `DELETE FROM app.repository_snapshots
       WHERE id = $1 AND state IN ('staging', 'pruning')`,
      [snapshotId],
    );
  }

  // --------------------------------------------------------- snapshot leases

  /** Leases can only be taken on a published snapshot of an active repository. */
  async function acquireSnapshotLease(
    snapshotId: string,
    holder: string,
    ttlMs: number,
  ): Promise<string | null> {
    return transaction(async (client) => {
      // Repository row first, then the snapshot: the lock order publication and deletion
      // use, so a lease never deadlocks with them (follow-up review of B-7). The share lock
      // waits for a deletion request in progress and then sees lifecycle 'deleting'.
      const repository = await client.query(
        `SELECT r.id FROM app.repositories r
         WHERE r.id = (SELECT repository_id FROM app.repository_snapshots WHERE id = $1)
           AND r.lifecycle = 'active'
         FOR SHARE`,
        [snapshotId],
      );
      if (repository.rowCount !== 1) return null;
      const snapshot = await client.query(
        `SELECT id FROM app.repository_snapshots
         WHERE id = $1 AND state = 'published'
         FOR SHARE`,
        [snapshotId],
      );
      if (snapshot.rowCount !== 1) return null;
      const id = randomUUID();
      await client.query(
        `INSERT INTO app.snapshot_leases (id, snapshot_id, holder, expires_at)
         VALUES ($1, $2, $3, now() + ($4::double precision * interval '1 millisecond'))`,
        [id, snapshotId, holder.slice(0, 100), ttlMs],
      );
      return id;
    });
  }

  async function releaseSnapshotLease(leaseId: string) {
    await pool.query("DELETE FROM app.snapshot_leases WHERE id = $1", [
      leaseId,
    ]);
  }

  // ------------------------------------------------------------ maintenance

  async function reconcileStaleImports(staleMs: number) {
    const stale = "($1::double precision * interval '1 millisecond')";
    const cancelled = await pool.query(
      `UPDATE app.repository_imports SET status = 'cancelled', phase = 'done', finished_at = now()
       WHERE status = 'cancel_requested' AND COALESCE(heartbeat_at, cancel_requested_at, requested_at) < now() - ${stale}
       RETURNING id`,
      [staleMs],
    );
    const failed = await pool.query(
      `UPDATE app.repository_imports SET status = 'failed', phase = 'done', finished_at = now(),
         error_code = 'worker_lost', error_message = $2
       WHERE status = 'running' AND COALESCE(heartbeat_at, started_at, requested_at) < now() - ${stale}
         AND attempt >= max_attempts
       RETURNING id`,
      [staleMs, "The import stopped unexpectedly and could not be resumed."],
    );
    const requeued = await pool.query(
      `UPDATE app.repository_imports SET status = 'queued', phase = 'queued', worker_id = NULL,
         heartbeat_at = NULL, started_at = NULL, progress_percent = 0, received_bytes = 0,
         files_discovered = 0, enqueued_at = NULL
       WHERE status = 'running' AND COALESCE(heartbeat_at, started_at, requested_at) < now() - ${stale}
         AND attempt < max_attempts
       RETURNING id`,
      [staleMs],
    );
    return {
      cancelled: cancelled.rowCount ?? 0,
      failed: failed.rowCount ?? 0,
      requeued: requeued.rows.map((row) => row.id as string),
    };
  }

  async function listImportsToEnqueue(
    resendAfterMs: number,
    limit = 100,
  ): Promise<string[]> {
    const result = await pool.query(
      `SELECT i.id FROM app.repository_imports i JOIN app.repositories r ON r.id = i.repository_id
       WHERE i.status = 'queued' AND r.lifecycle = 'active'
         AND (i.enqueued_at IS NULL AND i.requested_at < now() - interval '15 seconds'
              OR i.enqueued_at < now() - ($1::double precision * interval '1 millisecond'))
       ORDER BY i.requested_at LIMIT $2`,
      [resendAfterMs, limit],
    );
    return result.rows.map((row) => row.id as string);
  }

  async function listDeletingRepositoryIds(limit = 100): Promise<string[]> {
    const result = await pool.query(
      `SELECT id FROM app.repositories WHERE lifecycle = 'deleting'
       ORDER BY delete_requested_at LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => row.id as string);
  }

  async function getDeletionTarget(
    repositoryId: string,
  ): Promise<{ storageId: string; deleting: boolean } | null> {
    const result = await pool.query(
      "SELECT storage_id, lifecycle FROM app.repositories WHERE id = $1",
      [repositoryId],
    );
    const row = result.rows[0];
    return row
      ? { storageId: row.storage_id, deleting: row.lifecycle === "deleting" }
      : null;
  }

  const BLOCKED_SQL = `
    EXISTS (SELECT 1 FROM app.repository_imports i WHERE i.repository_id = $1
      AND i.status IN ('running', 'cancel_requested')
      AND COALESCE(i.heartbeat_at, i.started_at, i.requested_at) >= now() - ($2::double precision * interval '1 millisecond'))
    OR EXISTS (SELECT 1 FROM app.snapshot_leases l JOIN app.repository_snapshots s ON s.id = l.snapshot_id
      WHERE s.repository_id = $1 AND l.expires_at > now())`;

  async function isDeletionBlocked(repositoryId: string, staleMs: number) {
    const result = await pool.query(`SELECT (${BLOCKED_SQL}) AS blocked`, [
      repositoryId,
      staleMs,
    ]);
    return result.rows[0]?.blocked === true;
  }

  /** Removes a deleting repository's rows; everything else cascades. */
  async function deleteRepositoryRows(
    repositoryId: string,
    staleMs: number,
  ): Promise<"deleted" | "missing" | "blocked"> {
    return transaction(async (client) => {
      const repository = await client.query(
        "SELECT lifecycle FROM app.repositories WHERE id = $1 FOR UPDATE",
        [repositoryId],
      );
      if (
        repository.rowCount !== 1 ||
        repository.rows[0].lifecycle !== "deleting"
      )
        return "missing" as const;
      const blocked = await client.query(`SELECT (${BLOCKED_SQL}) AS blocked`, [
        repositoryId,
        staleMs,
      ]);
      if (blocked.rows[0]?.blocked === true) return "blocked" as const;
      await client.query(
        "UPDATE app.repositories SET current_snapshot_id = NULL WHERE id = $1",
        [repositoryId],
      );
      await client.query("DELETE FROM app.repositories WHERE id = $1", [
        repositoryId,
      ]);
      return "deleted" as const;
    });
  }

  /** Staging snapshots whose import is no longer actively running. */
  async function listOrphanStagingSnapshots(staleMs: number) {
    const result = await pool.query(
      `SELECT s.id, r.storage_id FROM app.repository_snapshots s
       JOIN app.repositories r ON r.id = s.repository_id
       WHERE s.state = 'staging' AND NOT EXISTS (
         SELECT 1 FROM app.repository_imports i WHERE i.id = s.import_id
           AND i.status IN ('running', 'cancel_requested')
           AND COALESCE(i.heartbeat_at, i.started_at) >= now() - ($1::double precision * interval '1 millisecond'))`,
      [staleMs],
    );
    return result.rows.map((row) => ({
      snapshotId: row.id as string,
      storageId: row.storage_id as string,
    }));
  }

  /**
   * Marks superseded snapshots for pruning once the grace period has passed and no
   * unexpired lease remains, then returns every snapshot in the pruning state (including
   * ones left by an interrupted earlier run).
   */
  async function claimPrunableSnapshots(graceMs: number) {
    await pool.query(
      `UPDATE app.repository_snapshots s SET state = 'pruning'
       WHERE s.state = 'superseded'
         AND s.superseded_at < now() - ($1::double precision * interval '1 millisecond')
         AND NOT EXISTS (SELECT 1 FROM app.snapshot_leases l
                         WHERE l.snapshot_id = s.id AND l.expires_at > now())
         AND NOT EXISTS (SELECT 1 FROM app.repositories r WHERE r.current_snapshot_id = s.id)`,
      [graceMs],
    );
    await pool.query(
      "DELETE FROM app.snapshot_leases WHERE expires_at <= now()",
    );
    const result = await pool.query(
      `SELECT s.id, r.storage_id FROM app.repository_snapshots s
       JOIN app.repositories r ON r.id = s.repository_id WHERE s.state = 'pruning'`,
    );
    return result.rows.map((row) => ({
      snapshotId: row.id as string,
      storageId: row.storage_id as string,
    }));
  }

  async function freshActiveImportIds(
    ids: string[],
    staleMs: number,
  ): Promise<Set<string>> {
    const valid = ids.filter((id) => UUID_PATTERN.test(id));
    if (valid.length === 0) return new Set();
    const result = await pool.query(
      `SELECT id FROM app.repository_imports WHERE id = ANY($1::uuid[])
         AND status IN ('running', 'cancel_requested')
         AND COALESCE(heartbeat_at, started_at) >= now() - ($2::double precision * interval '1 millisecond')`,
      [valid, staleMs],
    );
    return new Set(result.rows.map((row) => row.id as string));
  }

  async function existingStorageIds(ids: string[]): Promise<Set<string>> {
    const valid = ids.filter((id) => UUID_PATTERN.test(id));
    if (valid.length === 0) return new Set();
    const result = await pool.query(
      "SELECT storage_id FROM app.repositories WHERE storage_id = ANY($1::uuid[])",
      [valid],
    );
    return new Set(result.rows.map((row) => row.storage_id as string));
  }

  /** Which of the given import ids exist in this database (any status). */
  async function listImportIds(repositoryId: string): Promise<string[]> {
    const result = await pool.query(
      "SELECT id FROM app.repository_imports WHERE repository_id = $1",
      [repositoryId],
    );
    return result.rows.map((row) => row.id as string);
  }

  async function existingImportIds(ids: string[]): Promise<Set<string>> {
    const valid = ids.filter((id) => UUID_PATTERN.test(id));
    if (valid.length === 0) return new Set();
    const result = await pool.query(
      "SELECT id FROM app.repository_imports WHERE id = ANY($1::uuid[])",
      [valid],
    );
    return new Set(result.rows.map((row) => row.id as string));
  }

  /** The database's storage-ownership identity (F-03), or null before the migration. */
  async function getInstallationId(): Promise<string | null> {
    const result = await pool.query(
      "SELECT id FROM app.installation WHERE singleton",
    );
    return (result.rows[0]?.id as string | undefined) ?? null;
  }

  /**
   * The identity repository storage is bound to (review A-1): the installation row, this
   * database's OID and the cluster's system identifier. Null if any part is unavailable.
   */
  async function getStorageIdentity(): Promise<{
    installationId: string;
    databaseOid: string;
    clusterId: string;
  } | null> {
    const result = await pool.query(
      `SELECT i.id AS installation_id, d.oid::text AS database_oid,
         (SELECT system_identifier::text FROM pg_control_system()) AS cluster_id
       FROM app.installation i
       JOIN pg_database d ON d.datname = current_database()
       WHERE i.singleton`,
    );
    const row = result.rows[0];
    if (!row?.installation_id || !row.database_oid || !row.cluster_id)
      return null;
    return {
      installationId: row.installation_id as string,
      databaseOid: row.database_oid as string,
      clusterId: row.cluster_id as string,
    };
  }

  async function existingSnapshotIds(ids: string[]): Promise<Set<string>> {
    const valid = ids.filter((id) => UUID_PATTERN.test(id));
    if (valid.length === 0) return new Set();
    const result = await pool.query(
      "SELECT id FROM app.repository_snapshots WHERE id = ANY($1::uuid[])",
      [valid],
    );
    return new Set(result.rows.map((row) => row.id as string));
  }

  /** ING-002: what the API needs to verify access before rebinding a repository. */
  async function getRebindTarget(repositoryId: string): Promise<{
    owner: string;
    name: string;
    accessMode: "anonymous" | "connection";
    connectionId: string | null;
  } | null> {
    const result = await pool.query(
      `SELECT owner, name, access_mode, connection_id FROM app.repositories
       WHERE id = $1 AND lifecycle = 'active'`,
      [repositoryId],
    );
    const row = result.rows[0];
    return row
      ? {
          owner: row.owner,
          name: row.name,
          accessMode: row.access_mode,
          connectionId: row.connection_id,
        }
      : null;
  }

  /**
   * ING-002 Q4: binds a private repository to a connection after the caller verified that
   * the connection's token (at `tokenVersion`) can read it. Refused for anonymous
   * repositories, while an import is active, or when the token changed since the check.
   */
  async function rebindRepository(input: {
    repositoryId: string;
    connectionId: string;
    tokenVersion: number;
  }): Promise<
    | "rebound"
    | "not_found"
    | "not_private"
    | "import_active"
    | "connection_not_found"
    | "connection_changed"
  > {
    return transaction(async (client) => {
      const repository = await client.query(
        `SELECT access_mode FROM app.repositories
         WHERE id = $1 AND lifecycle = 'active' FOR UPDATE`,
        [input.repositoryId],
      );
      if (repository.rowCount !== 1) return "not_found";
      if (repository.rows[0].access_mode !== "connection") return "not_private";
      const active = await client.query(
        `SELECT 1 FROM app.repository_imports WHERE repository_id = $1
           AND status IN ('queued', 'running', 'cancel_requested')`,
        [input.repositoryId],
      );
      if (active.rowCount !== 0) return "import_active";
      const connection = await client.query(
        "SELECT token_version FROM app.github_connections WHERE id = $1 FOR SHARE",
        [input.connectionId],
      );
      if (connection.rowCount !== 1) return "connection_not_found";
      if (connection.rows[0].token_version !== input.tokenVersion)
        return "connection_changed";
      await client.query(
        `UPDATE app.repositories SET connection_id = $2, updated_at = now() WHERE id = $1`,
        [input.repositoryId, input.connectionId],
      );
      return "rebound";
    });
  }

  return {
    getRebindTarget,
    rebindRepository,
    listProjects,
    createProject,
    deleteProject,
    getSnapshotState,
    listRepositories,
    getRepository,
    createRepositoryWithImport,
    requestImport,
    markEnqueued,
    getImport,
    listImports,
    requestCancel,
    listFiles,
    requestDelete,
    claimImport,
    reportProgress,
    updateRepositoryMetadata,
    createStagingSnapshot,
    insertSnapshotFiles,
    publishSnapshot,
    finishImport,
    requeueImport,
    deleteSnapshotRow,
    acquireSnapshotLease,
    releaseSnapshotLease,
    reconcileStaleImports,
    listImportsToEnqueue,
    listDeletingRepositoryIds,
    getDeletionTarget,
    isDeletionBlocked,
    deleteRepositoryRows,
    listOrphanStagingSnapshots,
    claimPrunableSnapshots,
    freshActiveImportIds,
    existingStorageIds,
    existingImportIds,
    listImportIds,
    existingSnapshotIds,
    getInstallationId,
    getStorageIdentity,
  };
}
