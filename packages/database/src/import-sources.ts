import { randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * ING-003: uploaded archives and selected folders, before and while they are imported.
 *
 * Life cycle:
 *   receiving → received → inspecting → ready | rejected
 *   ready → consumed (attached to exactly one import, see repositories.ts attachSource)
 *   receiving | received | inspecting | ready | rejected → expired (after `expires_at`)
 *
 * An archive's file lives under owner-only storage while the row is receiving, received,
 * inspecting, ready or consumed-with-an-active-import; maintenance deletes it afterwards
 * (owner decision Q8) and the worker deletes a rejected archive's file at once.
 */

export type SourceKind = "archive" | "local";
export type SourceStatus =
  | "receiving"
  | "received"
  | "inspecting"
  | "ready"
  | "rejected"
  | "consumed"
  | "expired";

export type ImportSourceSummary = {
  id: string;
  projectId: string;
  repositoryId: string | null;
  kind: SourceKind;
  status: SourceStatus;
  byteSize: number | null;
  originalName: string | null;
  localPath: string | null;
  exclusionPatterns: string[];
  /** Bounded preview JSON written by the worker (counts, examples, warnings). */
  preview: unknown;
  errorCode: string | null;
  createdAt: string;
  expiresAt: string;
};

export type ClaimedSource = {
  id: string;
  projectId: string;
  kind: SourceKind;
  attempt: number;
  byteSize: number | null;
  sha256: Buffer | null;
  localPath: string | null;
  exclusionPatterns: string[];
};

const SOURCE_COLUMNS = `id, project_id, repository_id, kind, status, byte_size, original_name,
  local_path, exclusion_patterns, preview, error_code, created_at, expires_at`;

function mapSource(row: Record<string, unknown>): ImportSourceSummary {
  return {
    id: row.id as string,
    projectId: row.project_id as string,
    repositoryId: (row.repository_id as string | null) ?? null,
    kind: row.kind as SourceKind,
    status: row.status as SourceStatus,
    byteSize: row.byte_size === null ? null : Number(row.byte_size),
    originalName: row.original_name as string | null,
    localPath: row.local_path as string | null,
    exclusionPatterns: (row.exclusion_patterns as string[]) ?? [],
    preview: row.preview ?? null,
    errorCode: row.error_code as string | null,
    createdAt: (row.created_at as Date).toISOString(),
    expiresAt: (row.expires_at as Date).toISOString(),
  };
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

const MS = "($1::double precision * interval '1 millisecond')";

/**
 * T3-02: one transaction-scoped advisory lock serialises every check that commits storage
 * against the quota (publishing a snapshot, finishing an upload), so concurrent jobs cannot
 * each see room for themselves and overshoot together.
 */
export const STORAGE_QUOTA_LOCK = 7_265_766_001;

/**
 * Bytes the instance holds or has promised, as one SQL expression. `$1` is an import whose
 * own archive is left out (it is released as soon as that import ends), or NULL.
 * - Every snapshot not yet removed: its measured object store, or, for one published before
 *   ING-003 and not yet measured by maintenance, its included bytes as an estimate.
 * - Every archive still kept on disk (a released archive has a NULL size).
 */
export const STORAGE_USAGE_SQL = `
  COALESCE((SELECT sum(COALESCE(stored_bytes, included_bytes)) FROM app.repository_snapshots
            WHERE state IN ('staging', 'published', 'superseded', 'pruning')), 0)
  + COALESCE((SELECT sum(byte_size) FROM app.import_sources
              WHERE kind = 'archive' AND byte_size IS NOT NULL
                AND status IN ('receiving', 'received', 'inspecting', 'ready', 'consumed')
                AND id IS DISTINCT FROM (SELECT source_id FROM app.repository_imports
                                         WHERE id = $1::uuid)), 0)`;

export type ImportSourceStore = ReturnType<typeof createImportSourceStore>;

export function createImportSourceStore(pool: pg.Pool) {
  /**
   * Bytes the instance already holds or has promised (see {@link STORAGE_USAGE_SQL}).
   */
  async function storageUsage(
    excludeImportId: string | null = null,
  ): Promise<number> {
    const result = await pool.query(`SELECT (${STORAGE_USAGE_SQL}) AS used`, [
      excludeImportId,
    ]);
    return Number(result.rows[0]?.used ?? 0);
  }

  /**
   * Starts an upload. At most one upload is received at a time (aggregate concurrency):
   * a second one gets "busy" from the partial unique index.
   */
  async function beginUpload(input: {
    projectId: string;
    originalName: string;
    exclusionPatterns: readonly string[];
    ttlMs: number;
  }): Promise<
    | { ok: true; id: string }
    | { ok: false; reason: "busy" | "project_not_found" }
  > {
    const id = randomUUID();
    try {
      await pool.query(
        `INSERT INTO app.import_sources
           (id, project_id, kind, status, original_name, exclusion_patterns, expires_at)
         VALUES ($1, $2, 'archive', 'receiving', $3, $4,
                 now() + ($5::double precision * interval '1 millisecond'))`,
        [
          id,
          input.projectId,
          input.originalName,
          [...input.exclusionPatterns],
          input.ttlMs,
        ],
      );
      return { ok: true, id };
    } catch (error) {
      if (errorCode(error) === "23505") return { ok: false, reason: "busy" };
      if (errorCode(error) === "23503")
        return { ok: false, reason: "project_not_found" };
      throw error;
    }
  }

  /**
   * Records a received upload. With `maxStorageBytes`, the quota is re-checked under the
   * storage-quota lock against everything committed meanwhile (concurrent imports may have
   * published since the upload began); over the quota, the upload is refused (T3-02).
   */
  async function finishUpload(
    id: string,
    input: { byteSize: number; sha256: Buffer; maxStorageBytes?: number },
  ): Promise<"received" | "gone" | "quota_exceeded"> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      if (input.maxStorageBytes !== undefined) {
        await client.query("SELECT pg_advisory_xact_lock($1)", [
          STORAGE_QUOTA_LOCK,
        ]);
        const usage = await client.query(
          `SELECT (${STORAGE_USAGE_SQL}) AS used`,
          [null],
        );
        if (
          Number(usage.rows[0]?.used ?? 0) + input.byteSize >
          input.maxStorageBytes
        ) {
          await client.query("ROLLBACK");
          return "quota_exceeded";
        }
      }
      const result = await client.query(
        `UPDATE app.import_sources SET status = 'received', byte_size = $2, sha256 = $3,
           updated_at = now()
         WHERE id = $1 AND status = 'receiving'`,
        [id, input.byteSize, input.sha256],
      );
      await client.query("COMMIT");
      return result.rowCount === 1 ? "received" : "gone";
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Keeps a long upload from being treated as abandoned by maintenance. */
  async function touchUpload(id: string): Promise<boolean> {
    const result = await pool.query(
      `UPDATE app.import_sources SET updated_at = now()
       WHERE id = $1 AND status = 'receiving'`,
      [id],
    );
    return result.rowCount === 1;
  }

  /**
   * The owner abandons a source before importing it: it expires now and maintenance removes
   * its archive. A consumed source belongs to its import and cannot be abandoned.
   */
  async function abandonSource(
    id: string,
  ): Promise<"abandoned" | "not_found" | "in_use"> {
    const result = await pool.query(
      `UPDATE app.import_sources SET expires_at = now(), updated_at = now()
       WHERE id = $1 AND status IN ('received', 'inspecting', 'ready', 'rejected')
       RETURNING id`,
      [id],
    );
    if (result.rowCount === 1) return "abandoned";
    const exists = await pool.query(
      "SELECT status FROM app.import_sources WHERE id = $1",
      [id],
    );
    if (exists.rowCount !== 1 || exists.rows[0].status === "expired")
      return "not_found";
    return "in_use";
  }

  /** An aborted or refused upload leaves no row (its partial file is removed by the caller). */
  async function abortUpload(id: string) {
    await pool.query(
      "DELETE FROM app.import_sources WHERE id = $1 AND status = 'receiving'",
      [id],
    );
  }

  async function createLocalSource(input: {
    projectId: string;
    localPath: string;
    exclusionPatterns: readonly string[];
    ttlMs: number;
  }): Promise<
    { ok: true; id: string } | { ok: false; reason: "project_not_found" }
  > {
    const id = randomUUID();
    try {
      await pool.query(
        `INSERT INTO app.import_sources
           (id, project_id, kind, status, local_path, exclusion_patterns, expires_at)
         VALUES ($1, $2, 'local', 'received', $3, $4,
                 now() + ($5::double precision * interval '1 millisecond'))`,
        [
          id,
          input.projectId,
          input.localPath,
          [...input.exclusionPatterns],
          input.ttlMs,
        ],
      );
      return { ok: true, id };
    } catch (error) {
      if (errorCode(error) === "23503")
        return { ok: false, reason: "project_not_found" };
      throw error;
    }
  }

  /**
   * The SHA-256 recorded when an archive was received, while an import may still read it.
   * Null otherwise (the import then fails with upload_missing).
   */
  async function getUploadDigest(id: string): Promise<Buffer | null> {
    const result = await pool.query(
      `SELECT sha256 FROM app.import_sources
       WHERE id = $1 AND kind = 'archive' AND status IN ('ready', 'consumed')`,
      [id],
    );
    return (result.rows[0]?.sha256 as Buffer | undefined) ?? null;
  }

  async function getSource(id: string): Promise<ImportSourceSummary | null> {
    const result = await pool.query(
      `SELECT ${SOURCE_COLUMNS} FROM app.import_sources WHERE id = $1`,
      [id],
    );
    return result.rows[0] ? mapSource(result.rows[0]) : null;
  }

  /**
   * Replaces a source's exclusion patterns. Its preview is discarded and it returns to
   * 'received', so it must be inspected again before it can be imported: an import is
   * never requested against a preview computed with other patterns.
   *
   * Review DB-1/DB-2: a rejected archive can never be edited, whatever it was rejected for.
   * Its file is deleted from the moment it is rejected, so re-inspecting it could only fail,
   * and because nothing leaves that state, an edit cannot race its release either.
   */
  async function setSourcePatterns(
    id: string,
    patterns: readonly string[],
  ): Promise<"updated" | "not_found" | "not_editable"> {
    const result = await pool.query(
      `UPDATE app.import_sources SET exclusion_patterns = $2, status = 'received',
         preview = NULL, preview_digest = NULL, error_code = NULL, worker_id = NULL,
         heartbeat_at = NULL, updated_at = now()
       WHERE id = $1 AND status IN ('received', 'inspecting', 'ready', 'rejected')
         AND expires_at > now()
         AND NOT (kind = 'archive' AND status = 'rejected')
       RETURNING id`,
      [id, [...patterns]],
    );
    if (result.rowCount === 1) return "updated";
    const exists = await pool.query(
      "SELECT 1 FROM app.import_sources WHERE id = $1",
      [id],
    );
    return exists.rowCount === 1 ? "not_editable" : "not_found";
  }

  /** Worker: takes a received source for inspection (fenced by worker id like imports). */
  async function claimInspection(
    id: string,
    workerId: string,
  ): Promise<ClaimedSource | null> {
    const result = await pool.query(
      `UPDATE app.import_sources SET status = 'inspecting', worker_id = $2,
         heartbeat_at = now(), attempt = attempt + 1, updated_at = now()
       WHERE id = $1 AND status = 'received' AND expires_at > now()
       RETURNING id, project_id, kind, attempt, byte_size, sha256, local_path,
         exclusion_patterns`,
      [id, workerId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      kind: row.kind,
      attempt: row.attempt,
      byteSize: row.byte_size === null ? null : Number(row.byte_size),
      sha256: row.sha256,
      localPath: row.local_path,
      exclusionPatterns: row.exclusion_patterns ?? [],
    };
  }

  async function heartbeatInspection(
    id: string,
    workerId: string,
  ): Promise<boolean> {
    const result = await pool.query(
      `UPDATE app.import_sources SET heartbeat_at = now()
       WHERE id = $1 AND worker_id = $2 AND status = 'inspecting'
         -- Abandoned (expired) meanwhile: the inspection is no longer wanted.
         AND expires_at > now()`,
      [id, workerId],
    );
    return result.rowCount === 1;
  }

  /**
   * Records the inspection result. Fenced: a worker whose claim was lost (for example
   * because the patterns changed meanwhile) writes nothing and gets false.
   */
  async function completeInspection(
    id: string,
    workerId: string,
    result:
      | { status: "ready"; preview: unknown; previewDigest: Buffer }
      | { status: "rejected"; preview: unknown; errorCode: string },
  ): Promise<boolean> {
    const updated = await pool.query(
      `UPDATE app.import_sources SET status = $3, preview = $4::jsonb, preview_digest = $5,
         error_code = $6, worker_id = NULL, heartbeat_at = NULL, updated_at = now()
       WHERE id = $1 AND worker_id = $2 AND status = 'inspecting' AND expires_at > now()`,
      [
        id,
        workerId,
        result.status,
        JSON.stringify(result.preview),
        result.status === "ready" ? result.previewDigest : null,
        result.status === "rejected" ? result.errorCode.slice(0, 40) : null,
      ],
    );
    return updated.rowCount === 1;
  }

  /** Returns an interrupted inspection to the queue (transient failure or shutdown). */
  async function requeueInspection(
    id: string,
    workerId: string,
  ): Promise<boolean> {
    const result = await pool.query(
      `UPDATE app.import_sources SET status = 'received', worker_id = NULL,
         heartbeat_at = NULL, updated_at = now()
       WHERE id = $1 AND worker_id = $2 AND status = 'inspecting'`,
      [id, workerId],
    );
    return result.rowCount === 1;
  }

  // ---------------------------------------------------------------- maintenance

  /** Received sources to (re)enqueue, and stale inspections returned to 'received'. */
  async function reconcileInspections(staleMs: number, maxAttempts: number) {
    await pool.query(
      `UPDATE app.import_sources SET status = 'rejected', error_code = 'worker_lost',
         worker_id = NULL, heartbeat_at = NULL, updated_at = now()
       WHERE status = 'inspecting' AND heartbeat_at < now() - ${MS} AND attempt >= $2`,
      [staleMs, maxAttempts],
    );
    await pool.query(
      `UPDATE app.import_sources SET status = 'received', worker_id = NULL,
         heartbeat_at = NULL, updated_at = now()
       WHERE status = 'inspecting' AND heartbeat_at < now() - ${MS}`,
      [staleMs],
    );
    const pending = await pool.query(
      `SELECT id FROM app.import_sources
       WHERE status = 'received' AND expires_at > now()
         AND updated_at < now() - interval '15 seconds'
       ORDER BY created_at LIMIT 100`,
    );
    return pending.rows.map((row) => row.id as string);
  }

  /**
   * Sources whose archive file must go: expired ones, rejected ones, uploads abandoned while
   * receiving, and consumed ones whose import reached a terminal state (owner decision Q8).
   * The caller claims each with `claimRelease` before it deletes the file.
   */
  async function listReleasableSources(receivingStaleMs: number, limit = 100) {
    const result = await pool.query(
      `SELECT s.id, s.kind, s.status FROM app.import_sources s
       WHERE (s.status IN ('received', 'inspecting', 'ready', 'rejected') AND s.expires_at <= now())
          OR (s.status = 'receiving' AND s.updated_at < now() - ${MS})
          -- A rejected archive's file goes at once; its row (preview, error) stays until
          -- expiry. A NULL size marks the file as already released.
          OR (s.status = 'rejected' AND s.kind = 'archive' AND s.byte_size IS NOT NULL)
          OR (s.status = 'consumed' AND NOT EXISTS (
                SELECT 1 FROM app.repository_imports i WHERE i.source_id = s.id
                  AND i.status IN ('queued', 'running', 'cancel_requested')))
       ORDER BY s.updated_at LIMIT $2`,
      [receivingStaleMs, limit],
    );
    return result.rows.map((row) => ({
      id: row.id as string,
      kind: row.kind as SourceKind,
      status: row.status as SourceStatus,
    }));
  }

  /**
   * Claims the release of a source before its file is deleted (review DB-2): one statement
   * re-checks that the source is still releasable and moves it to a state that nothing
   * leaves, so no concurrent edit, finished upload or import can end up needing a deleted
   * file. False when it is no longer releasable: its file must be kept. A file whose
   * deletion then fails is removed by the orphan sweep (see `liveUploadIds`).
   *
   * An abandoned upload's row is deleted; an expired or consumed source becomes 'expired'
   * (kept briefly so the UI can say why); a rejected archive keeps its status and preview
   * until it expires, but no longer counts towards storage.
   */
  async function claimRelease(
    id: string,
    status: SourceStatus,
    receivingStaleMs: number,
  ): Promise<boolean> {
    if (status === "receiving") {
      const deleted = await pool.query(
        `DELETE FROM app.import_sources
         WHERE id = $2 AND status = 'receiving' AND updated_at < now() - ${MS}`,
        [receivingStaleMs, id],
      );
      return deleted.rowCount === 1;
    }
    const updated = await pool.query(
      `UPDATE app.import_sources s SET
         status = CASE WHEN status = 'rejected' AND expires_at > now() THEN 'rejected'
                       ELSE 'expired' END,
         byte_size = NULL, sha256 = NULL, updated_at = now()
       WHERE id = $1 AND status = $2
         AND (status IN ('received', 'inspecting', 'ready', 'rejected') AND expires_at <= now()
              OR status = 'rejected' AND kind = 'archive'
              OR status = 'consumed' AND NOT EXISTS (
                   SELECT 1 FROM app.repository_imports i WHERE i.source_id = s.id
                     AND i.status IN ('queued', 'running', 'cancel_requested')))`,
      [id, status],
    );
    return updated.rowCount === 1;
  }

  /** Deletes rows that have been expired for longer than `retainMs`. */
  async function purgeExpired(retainMs: number) {
    const result = await pool.query(
      `DELETE FROM app.import_sources
       WHERE status = 'expired' AND updated_at < now() - ${MS}`,
      [retainMs],
    );
    return result.rowCount ?? 0;
  }

  /** Which of the given ids are archive uploads that still need their file. */
  async function liveUploadIds(ids: string[]): Promise<Set<string>> {
    const valid = ids.filter((id) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        id,
      ),
    );
    if (valid.length === 0) return new Set();
    const result = await pool.query(
      `SELECT id FROM app.import_sources WHERE id = ANY($1::uuid[]) AND kind = 'archive'
         AND (status IN ('receiving', 'received', 'inspecting', 'ready')
              OR status = 'consumed' AND EXISTS (
                SELECT 1 FROM app.repository_imports i WHERE i.source_id = import_sources.id
                  AND i.status IN ('queued', 'running', 'cancel_requested')))`,
      [valid],
    );
    return new Set(result.rows.map((row) => row.id as string));
  }

  /** Snapshots published before ING-003 whose stored size must be measured. */
  async function listSnapshotsWithoutStoredBytes(limit = 50) {
    const result = await pool.query(
      `SELECT s.id, r.storage_id FROM app.repository_snapshots s
       JOIN app.repositories r ON r.id = s.repository_id
       WHERE s.state IN ('published', 'superseded') AND s.stored_bytes IS NULL
       LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => ({
      snapshotId: row.id as string,
      storageId: row.storage_id as string,
    }));
  }

  async function setStoredBytes(snapshotId: string, bytes: number) {
    await pool.query(
      `UPDATE app.repository_snapshots SET stored_bytes = $2
       WHERE id = $1 AND stored_bytes IS NULL`,
      [snapshotId, Math.max(0, Math.round(bytes))],
    );
  }

  /**
   * T3-13: how many active repositories (other than `exceptRepositoryId`) have an archive
   * with this SHA-256 as their current snapshot's source. Counts only: never names.
   */
  async function duplicateRepositoryCount(
    sha256: Buffer,
    exceptRepositoryId: string | null = null,
  ): Promise<number> {
    const result = await pool.query(
      `SELECT count(DISTINCT r.id)::int AS n
       FROM app.repositories r
       JOIN app.repository_snapshots s ON s.id = r.current_snapshot_id
       WHERE r.lifecycle = 'active' AND s.source_sha256 = $1
         AND ($2::uuid IS NULL OR r.id <> $2::uuid)`,
      [sha256, exceptRepositoryId],
    );
    return result.rows[0]?.n ?? 0;
  }

  return {
    storageUsage,
    duplicateRepositoryCount,
    beginUpload,
    finishUpload,
    touchUpload,
    abandonSource,
    abortUpload,
    createLocalSource,
    getSource,
    getUploadDigest,
    setSourcePatterns,
    claimInspection,
    heartbeatInspection,
    completeInspection,
    requeueInspection,
    reconcileInspections,
    listReleasableSources,
    claimRelease,
    purgeExpired,
    liveUploadIds,
    listSnapshotsWithoutStoredBytes,
    setStoredBytes,
  };
}
