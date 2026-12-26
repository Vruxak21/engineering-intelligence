import { randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * Data access for IDX-001, the code index of imported snapshots (ADR 0010).
 *
 * The rules that keep it correct under concurrent jobs, re-imports, deletion and clean-up:
 *
 * 1. Every transition of an index is one conditional UPDATE on its status and, for the
 *    worker's, its fencing token; publication is a short transaction that locks the
 *    repository row first, as import publication and deletion do.
 * 2. Stored results (`code_files`) are shared between snapshots of one repository. A result
 *    is in use exactly while an index links to it, and a job links results in the
 *    transaction that stores or reuses them, holding a key-share lock on them. A stored
 *    result never changes, so nothing a run does shows in a published index before the run
 *    itself is published.
 * 3. Clean-up locks its candidates first and looks for links again afterwards, so it can
 *    neither remove a result being linked nor block one that is in use.
 * 4. Locks are taken in one order: the repository row, then the index row, then results in
 *    the order of their content key.
 * 5. Readers start from a snapshot's `ready` index. Until a run is published they see its
 *    progress, never its rows. Each answer is read in one transaction that sees one state.
 * 6. A worker only takes runs of its own indexer version or an older one, and stores its
 *    results under its own.
 */

export type IndexStatus =
  | "queued"
  | "running"
  | "cancel_requested"
  | "ready"
  | "failed"
  | "cancelled"
  | "superseded";
export type IndexPhase =
  "queued" | "preparing" | "indexing" | "publishing" | "done";

export type IndexSummary = {
  id: string;
  snapshotId: string;
  indexerVersion: number;
  status: IndexStatus;
  phase: IndexPhase;
  filesTotal: number;
  filesDone: number;
  filesReused: number;
  filesParsed: number;
  filesPartial: number;
  filesFallback: number;
  symbolCount: number;
  chunkCount: number;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type ClaimedIndex = {
  indexId: string;
  repositoryId: string;
  snapshotId: string;
  storageId: string;
  indexerVersion: number;
  retryFallbacks: boolean;
  attempt: number;
  maxAttempts: number;
};

/** An included file of the snapshot being indexed. */
export type IndexableFile = {
  ordinal: number;
  objectSha: string;
  sizeBytes: number;
  path: string;
};

type RowRange = {
  startByte: number;
  endByte: number;
  startLine: number;
  endLine: number;
};

/** The result for one content, as packages/indexing produces it. */
export type NewCodeFile = {
  objectSha: string;
  /** The detected grammar, also when parsing failed; "none" without one. */
  grammar: string;
  status: "parsed" | "partial" | "fallback";
  reason: string | null;
  byteSize: number;
  lineCount: number;
  symbols: ReadonlyArray<
    RowRange & {
      kind: string;
      name: string;
      qualifiedName: string;
      parent: number | null;
      signature: string;
      exported: boolean | null;
      uncertain: boolean;
    }
  >;
  symbolTotal: number;
  moduleRefs: ReadonlyArray<
    RowRange & {
      kind: string;
      module: string | null;
      names: ReadonlyArray<{ name: string; alias?: string }>;
      isDefault: boolean;
      isNamespace: boolean;
      typeOnly: boolean;
    }
  >;
  moduleRefTotal: number;
  chunks: ReadonlyArray<RowRange & { sha256: Buffer; symbol: number | null }>;
};

/** Reasons that say nothing about the content itself, tried again when the owner asks. */
const RETRIED_REASONS = [
  "timeout",
  "memory_limit",
  "parser_crashed",
  "result_too_large",
];

/**
 * A search in one language reads all its symbols when there are at most this many, in at most
 * so many files, and they are less than half of the index. Otherwise it goes by name.
 */
const FEW_SYMBOLS = 50_000;
const FEW_FILES = 2_000;
/** After so many, only the owner asks again. A run that ends its worker may be the cause. */
const MAX_RETRIES = 8;
const MAX_RETRIES_WORKER_LOST = 1;
/** Failures of the installation, not of the snapshot: tried again by themselves later. */
const RETRIED_CODES = [
  "worker_lost",
  "parser_unavailable",
  "storage_unverified",
  "git_unavailable",
  "git_unsupported",
  "internal",
];

const INDEX_COLUMNS = `id, snapshot_id, indexer_version, status, phase, files_total, files_done,
  files_reused, files_parsed, files_partial, files_fallback, symbol_count, chunk_count,
  attempt, max_attempts, error_code, requested_at, started_at, finished_at`;

function mapIndex(row: Record<string, unknown>): IndexSummary {
  const time = (value: unknown) =>
    value ? (value as Date).toISOString() : null;
  return {
    id: row.id as string,
    snapshotId: row.snapshot_id as string,
    indexerVersion: row.indexer_version as number,
    status: row.status as IndexStatus,
    phase: row.phase as IndexPhase,
    filesTotal: row.files_total as number,
    filesDone: row.files_done as number,
    filesReused: row.files_reused as number,
    filesParsed: row.files_parsed as number,
    filesPartial: row.files_partial as number,
    filesFallback: row.files_fallback as number,
    symbolCount: row.symbol_count as number,
    chunkCount: row.chunk_count as number,
    attempt: row.attempt as number,
    maxAttempts: row.max_attempts as number,
    errorCode: row.error_code as string | null,
    requestedAt: time(row.requested_at)!,
    startedAt: time(row.started_at),
    finishedAt: time(row.finished_at),
  };
}

/** Adds the queued index of a snapshot; used inside import publication's transaction. */
export async function insertQueuedIndex(
  client: Pick<pg.PoolClient, "query">,
  input: {
    snapshotId: string;
    repositoryId: string;
    indexerVersion: number;
    maxAttempts: number;
    retryFallbacks?: boolean;
  },
): Promise<string | null> {
  const result = await client.query(
    `INSERT INTO app.snapshot_indexes
       (id, snapshot_id, repository_id, indexer_version, status, max_attempts, retry_fallbacks)
     VALUES ($1, $2, $3, $4, 'queued', $5, $6)
     ON CONFLICT (snapshot_id) WHERE status IN ('queued', 'running', 'cancel_requested')
     DO NOTHING RETURNING id`,
    [
      randomUUID(),
      input.snapshotId,
      input.repositoryId,
      input.indexerVersion,
      input.maxAttempts,
      input.retryFallbacks ?? false,
    ],
  );
  return (result.rows[0]?.id as string | undefined) ?? null;
}

/**
 * Ends the runs of a repository's other snapshots: their content is no longer current. The
 * worker notices at its next fenced write or heartbeat.
 */
export async function supersedeIndexes(
  client: Pick<pg.PoolClient, "query">,
  repositoryId: string,
  currentSnapshotId: string | null,
) {
  await client.query(
    `UPDATE app.snapshot_indexes SET status = 'superseded', phase = 'done',
       finished_at = now(), worker_id = NULL
     WHERE repository_id = $1 AND snapshot_id IS DISTINCT FROM $2
       AND status IN ('queued', 'running', 'cancel_requested')`,
    [repositoryId, currentSnapshotId],
  );
}

export type SymbolCursor = { name: string; ordinal: number; symbol: number };

export type SymbolResult = {
  /** Position in its file: with the file's ordinal, unique within an index. */
  ordinal: number;
  name: string;
  qualifiedName: string;
  kind: string;
  signature: string;
  exported: boolean | null;
  startLine: number;
  endLine: number;
  /**
   * A syntax error lies inside, or its place is a guess: lines, parent, kind and export flag
   * are approximate. False is no guarantee in a file whose status is "partial": only a
   * chunk's range is exact in every file (see listCitableChunks).
   */
  uncertain: boolean;
  file: { ordinal: number; path: string; status: "parsed" | "partial" };
  language: string | null;
};

/** What a citation names: a range of one blob in one snapshot, with the hash of its text. */
export type CitableChunk = {
  ordinal: number;
  startByte: number;
  endByte: number;
  startLine: number;
  endLine: number;
  sha256: string;
};

export type FileOutline = {
  ordinal: number;
  path: string;
  language: string | null;
  sizeBytes: number;
  objectSha: string;
  /** Null while the snapshot has no published index. */
  analysis: {
    indexerVersion: number;
    grammar: string | null;
    status: "parsed" | "partial" | "fallback";
    reason: string | null;
    lineCount: number;
    chunkCount: number;
    symbolTotal: number;
    moduleRefTotal: number;
    symbols: Array<{
      ordinal: number;
      parent: number | null;
      kind: string;
      name: string;
      qualifiedName: string;
      signature: string;
      exported: boolean | null;
      startLine: number;
      endLine: number;
      /** See {@link SymbolResult}. */
      uncertain: boolean;
    }>;
    moduleRefs: Array<{
      kind: string;
      module: string | null;
      names: Array<{ name: string; alias?: string }>;
      isDefault: boolean;
      isNamespace: boolean;
      typeOnly: boolean;
      startLine: number;
      endLine: number;
    }>;
  } | null;
};

export type CodeIndexStore = ReturnType<typeof createCodeIndexStore>;

export function createCodeIndexStore(pool: pg.Pool) {
  async function transaction<T>(
    work: (client: pg.PoolClient) => Promise<T>,
    begin = "BEGIN",
  ) {
    const client = await pool.connect();
    try {
      await client.query(begin);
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

  /** Several statements that see one state of the database, whatever is published meanwhile. */
  const readTransaction = <T>(work: (client: pg.PoolClient) => Promise<T>) =>
    transaction(work, "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");

  // --------------------------------------------------------------- requests

  /**
   * The repository's current snapshot with its latest run and, when that is not it, the index
   * readers use.
   */
  async function getRepositoryIndex(repositoryId: string): Promise<{
    snapshotId: string | null;
    latest: IndexSummary | null;
    ready: IndexSummary | null;
  } | null> {
    return readTransaction(async (client) => {
      const repository = await client.query(
        `SELECT current_snapshot_id FROM app.repositories
       WHERE id = $1 AND lifecycle = 'active'`,
        [repositoryId],
      );
      if (repository.rowCount !== 1) return null;
      const snapshotId = repository.rows[0].current_snapshot_id as
        string | null;
      if (!snapshotId) return { snapshotId, latest: null, ready: null };
      const rows = await client.query(
        `(SELECT ${INDEX_COLUMNS} FROM app.snapshot_indexes WHERE snapshot_id = $1
        ORDER BY requested_at DESC, id DESC LIMIT 1)
       UNION ALL
       (SELECT ${INDEX_COLUMNS} FROM app.snapshot_indexes
        WHERE snapshot_id = $1 AND status = 'ready')`,
        [snapshotId],
      );
      const indexes = rows.rows.map(mapIndex);
      return {
        snapshotId,
        latest: indexes[0] ?? null,
        ready: indexes.find((index) => index.status === "ready") ?? null,
      };
    });
  }

  /** Files of a published index per language and outcome, for the status card. */
  async function getIndexLanguages(indexId: string) {
    const result = await pool.query(
      `SELECT f.grammar, f.status, f.reason, count(*)::int AS files,
         sum(f.symbol_count)::int AS symbols
       FROM app.snapshot_index_files l JOIN app.code_files f ON f.id = l.file_id
       WHERE l.index_id = $1
       GROUP BY f.grammar, f.status, f.reason
       ORDER BY files DESC, f.grammar, f.status, f.reason`,
      [indexId],
    );
    return result.rows.map((row) => ({
      grammar: row.grammar === "none" ? null : (row.grammar as string),
      status: row.status as "parsed" | "partial" | "fallback",
      reason: row.reason as string | null,
      files: row.files as number,
      symbols: row.symbols as number,
    }));
  }

  /** Queues a run for the current snapshot (rebuild, or retry after a failure). */
  async function requestIndex(input: {
    repositoryId: string;
    indexerVersion: number;
    maxAttempts: number;
  }): Promise<
    | { ok: true; indexId: string }
    | {
        ok: false;
        reason: "not_found" | "no_snapshot" | "already_active" | "newer_index";
      }
  > {
    return transaction(async (client) => {
      // The lock import publication takes: the snapshot cannot change until this commits.
      const repository = await client.query(
        `SELECT current_snapshot_id FROM app.repositories
         WHERE id = $1 AND lifecycle = 'active' FOR UPDATE`,
        [input.repositoryId],
      );
      if (repository.rowCount !== 1)
        return { ok: false as const, reason: "not_found" as const };
      const snapshotId = repository.rows[0].current_snapshot_id as
        string | null;
      if (!snapshotId)
        return { ok: false as const, reason: "no_snapshot" as const };
      // An older Revfolio on the same database must not replace a better index.
      const newer = await client.query(
        `SELECT 1 FROM app.snapshot_indexes
         WHERE snapshot_id = $1 AND status = 'ready' AND indexer_version > $2`,
        [snapshotId, input.indexerVersion],
      );
      if (newer.rowCount)
        return { ok: false as const, reason: "newer_index" as const };
      const indexId = await insertQueuedIndex(client, {
        ...input,
        snapshotId,
        retryFallbacks: true,
      });
      return indexId
        ? { ok: true as const, indexId }
        : { ok: false as const, reason: "already_active" as const };
    });
  }

  async function markIndexEnqueued(indexId: string) {
    await pool.query(
      `UPDATE app.snapshot_indexes SET enqueued_at = now()
       WHERE id = $1 AND status = 'queued'`,
      [indexId],
    );
  }

  /** Cancels a queued run at once, or asks the worker to stop a running one. */
  async function requestIndexCancel(
    indexId: string,
  ): Promise<"cancelled" | "cancel_requested" | "not_active" | "not_found"> {
    const result = await pool.query(
      `UPDATE app.snapshot_indexes i SET
         status = CASE WHEN i.status = 'queued' THEN 'cancelled' ELSE 'cancel_requested' END,
         phase = CASE WHEN i.status = 'queued' THEN 'done' ELSE i.phase END,
         finished_at = CASE WHEN i.status = 'queued' THEN now() ELSE i.finished_at END,
         cancel_requested_at = COALESCE(i.cancel_requested_at, now())
       FROM app.repositories r
       WHERE i.id = $1 AND r.id = i.repository_id AND r.lifecycle = 'active'
         AND i.status IN ('queued', 'running', 'cancel_requested')
       RETURNING i.status`,
      [indexId],
    );
    if (result.rowCount === 1) return result.rows[0].status;
    const existing = await pool.query(
      `SELECT 1 FROM app.snapshot_indexes i JOIN app.repositories r ON r.id = i.repository_id
       WHERE i.id = $1 AND r.lifecycle = 'active'`,
      [indexId],
    );
    return existing.rowCount === 1 ? "not_active" : "not_found";
  }

  // ----------------------------------------------------------------- worker

  /**
   * Takes a queued run of a repository's current snapshot. A run of a newer indexer is left
   * for a worker that has it; one of an older indexer becomes a run of this worker's version,
   * which is what it is going to store.
   */
  async function claimIndex(
    indexId: string,
    workerId: string,
    indexerVersion: number,
  ): Promise<ClaimedIndex | null> {
    // One transaction: a worker that stalls between the two statements must not come back
    // and remove the links of the one that took over.
    const row = await transaction(async (client) => {
      const claimed = await client.query(
        `UPDATE app.snapshot_indexes i SET status = 'running', phase = 'preparing',
           attempt = i.attempt + 1, worker_id = $2, started_at = now(), heartbeat_at = now(),
           files_total = 0, files_done = 0, files_reused = 0, error_code = NULL,
           indexer_version = $3
         FROM app.repositories r
         WHERE i.id = $1 AND i.status = 'queued' AND r.id = i.repository_id
           AND i.indexer_version <= $3
           AND r.lifecycle = 'active' AND r.current_snapshot_id = i.snapshot_id
         RETURNING i.id, i.repository_id, i.snapshot_id, i.indexer_version, i.retry_fallbacks,
           i.attempt, i.max_attempts, r.storage_id`,
        [indexId, workerId, indexerVersion],
      );
      // Links of an earlier attempt: the files are found and linked again below.
      if (claimed.rowCount === 1)
        await client.query(
          "DELETE FROM app.snapshot_index_files WHERE index_id = $1",
          [indexId],
        );
      return claimed.rows[0];
    });
    if (!row) return null;
    return {
      indexId: row.id,
      repositoryId: row.repository_id,
      snapshotId: row.snapshot_id,
      storageId: row.storage_id,
      indexerVersion: row.indexer_version,
      retryFallbacks: row.retry_fallbacks,
      attempt: row.attempt,
      maxAttempts: row.max_attempts,
    };
  }

  /** Heartbeat and progress. Null when this worker no longer owns the run. */
  async function reportIndexProgress(
    indexId: string,
    workerId: string,
    progress: {
      phase: IndexPhase;
      filesTotal: number;
      filesDone: number;
      filesReused: number;
    },
  ): Promise<IndexStatus | null> {
    const result = await pool.query(
      `UPDATE app.snapshot_indexes SET heartbeat_at = now(), phase = $3,
         files_total = GREATEST(files_total, $4),
         files_done = GREATEST(files_done, LEAST($5, GREATEST(files_total, $4))),
         files_reused = GREATEST(files_reused, $6)
       WHERE id = $1 AND worker_id = $2 AND status IN ('running', 'cancel_requested')
       RETURNING status`,
      [
        indexId,
        workerId,
        progress.phase,
        progress.filesTotal,
        progress.filesDone,
        progress.filesReused,
      ],
    );
    return result.rows[0]?.status ?? null;
  }

  /** Included files of the snapshot, in order, one page at a time. */
  async function listIndexableFiles(
    snapshotId: string,
    after: number,
    limit: number,
  ): Promise<IndexableFile[]> {
    const result = await pool.query(
      `SELECT ordinal, object_sha, size_bytes, path_bytes FROM app.snapshot_files
       WHERE snapshot_id = $1 AND included AND ordinal > $2
       ORDER BY ordinal LIMIT $3`,
      [snapshotId, after, limit],
    );
    return result.rows.map((row) => ({
      ordinal: row.ordinal,
      objectSha: row.object_sha,
      sizeBytes: Number(row.size_bytes),
      // Included paths are valid UTF-8 (a table constraint).
      path: (row.path_bytes as Buffer).toString("utf8"),
    }));
  }

  /**
   * The run is still this worker's and wanted; held until the transaction ends. The
   * repository row is locked first, as deletion, import publication and index publication
   * do: the rows written next refer to it, so taking it later could deadlock with them.
   */
  async function holdRun(
    client: pg.PoolClient,
    run: { indexId: string; workerId: string; repositoryId: string },
  ) {
    const repository = await client.query(
      `SELECT 1 FROM app.repositories WHERE id = $1 AND lifecycle = 'active' FOR KEY SHARE`,
      [run.repositoryId],
    );
    if (repository.rowCount !== 1) return false;
    const index = await client.query(
      `SELECT 1 FROM app.snapshot_indexes
       WHERE id = $1 AND worker_id = $2 AND status = 'running' FOR SHARE`,
      [run.indexId, run.workerId],
    );
    return index.rowCount === 1;
  }

  /**
   * Links files whose content already has a result for the same blob, grammar and indexer
   * version (refinement A3). Returns the linked ordinals and their symbols, or null when the
   * run is no longer this worker's.
   */
  async function linkExistingFiles(
    run: { indexId: string; workerId: string } & Pick<
      ClaimedIndex,
      "repositoryId" | "indexerVersion" | "retryFallbacks"
    >,
    files: ReadonlyArray<{
      ordinal: number;
      objectSha: string;
      grammar: string;
    }>,
    /** Contents refused as larger than an earlier, lower limit are read again. */
    maxFileBytes: number,
  ): Promise<{ ordinals: number[]; symbols: number } | null> {
    if (files.length === 0) return { ordinals: [], symbols: 0 };
    return transaction(async (client) => {
      if (!(await holdRun(client, run))) return null;
      const linked = await client.query(
        `WITH wanted AS (
           SELECT * FROM unnest($1::int[], $2::text[], $3::text[]) AS w(ordinal, sha, grammar)
         ), found AS (
           -- One look-up per content by the whole unique key, newest generation first. Written
           -- as a join, a repository the planner has no statistics for would be read as a
           -- whole for every file. The cast is part of it: the column is CHAR(40), and a
           -- comparison as text cannot use the index.
           -- Locked here: clean-up skips locked results, and cannot remove them after.
           SELECT f.id, f.object_sha, f.grammar, f.symbol_count
           FROM (SELECT DISTINCT sha::char(40) AS sha, grammar FROM wanted) c
           CROSS JOIN LATERAL (
             SELECT g.* FROM app.code_files g
             WHERE g.repository_id = $4 AND g.object_sha = c.sha AND g.grammar = c.grammar
               AND g.indexer_version = $5
             ORDER BY g.generation DESC LIMIT 1 FOR KEY SHARE OF g) f
           WHERE f.reason IS DISTINCT FROM 'symbol_quota'
             AND NOT (f.reason IS NOT DISTINCT FROM 'too_large' AND f.byte_size <= $6)
             AND NOT ($7 AND f.reason IS NOT NULL AND f.reason = ANY($8::text[]))
         ), linked AS (
           INSERT INTO app.snapshot_index_files (index_id, repository_id, ordinal, file_id)
           SELECT $9, $4, w.ordinal, f.id FROM wanted w
           JOIN found f ON f.object_sha = w.sha AND f.grammar = w.grammar
           RETURNING ordinal, file_id
         )
         SELECT l.ordinal, f.symbol_count FROM linked l JOIN found f ON f.id = l.file_id`,
        [
          files.map((file) => file.ordinal),
          files.map((file) => file.objectSha),
          files.map((file) => file.grammar),
          run.repositoryId,
          run.indexerVersion,
          maxFileBytes,
          run.retryFallbacks,
          RETRIED_REASONS,
          run.indexId,
        ],
      );
      return {
        ordinals: linked.rows.map((row) => row.ordinal as number),
        symbols: linked.rows.reduce(
          (sum, row) => sum + (row.symbol_count as number),
          0,
        ),
      };
    });
  }

  /**
   * Stores results and links them to every file with that content, in one transaction. False
   * when the run is no longer this worker's; then nothing is stored.
   */
  async function saveFiles(
    run: { indexId: string; workerId: string } & Pick<
      ClaimedIndex,
      "repositoryId" | "indexerVersion"
    >,
    files: ReadonlyArray<{ file: NewCodeFile; ordinals: readonly number[] }>,
  ): Promise<boolean> {
    if (files.length === 0) return true;
    return transaction(async (client) => {
      if (!(await holdRun(client, run))) return false;
      // One order for every transaction, so two workers cannot wait for each other.
      const items = [...files].sort((a, b) =>
        key(a.file) < key(b.file) ? -1 : 1,
      );
      const ids = new Map<string, string>();
      // A stored result is never changed: an index may be using it. One that was not good
      // enough to reuse gets a successor. That is rare, so its number is only looked up when
      // the first one is taken. Two workers can choose the same: the second one waits for the
      // first, and chooses again.
      const generations = new Map<string, number>();
      for (let round = 0; ids.size < items.length; round += 1) {
        if (round === 10) throw new Error("A result could not be stored");
        const missing = items.filter(({ file }) => !ids.has(key(file)));
        const stored = await client.query(
          `INSERT INTO app.code_files (repository_id, object_sha, grammar, indexer_version,
             generation, status, reason, byte_size, line_count, symbol_count, symbol_total,
             module_ref_count, module_ref_total, chunk_count)
           SELECT $1, u.sha, u.grammar, $2,
             u.generation,
             u.status, u.reason, u.bytes, u.lines, u.symbols, u.symbol_total, u.refs,
             u.ref_total, u.chunks
           FROM unnest($3::text[], $4::text[], $5::text[], $6::text[], $7::bigint[],
             $8::int[], $9::int[], $10::int[], $11::int[], $12::int[], $13::int[],
             $14::int[])
             WITH ORDINALITY AS u(sha, grammar, status, reason, bytes, lines, symbols,
               symbol_total, refs, ref_total, chunks, generation, position)
           ORDER BY u.position
           ON CONFLICT (repository_id, object_sha, grammar, indexer_version, generation)
             DO NOTHING
           RETURNING id, object_sha, grammar`,
          [
            run.repositoryId,
            run.indexerVersion,
            missing.map(({ file }) => file.objectSha),
            missing.map(({ file }) => file.grammar),
            missing.map(({ file }) => file.status),
            missing.map(({ file }) => file.reason),
            missing.map(({ file }) => file.byteSize),
            missing.map(({ file }) => file.lineCount),
            missing.map(({ file }) => file.symbols.length),
            missing.map(({ file }) => file.symbolTotal),
            missing.map(({ file }) => file.moduleRefs.length),
            missing.map(({ file }) => file.moduleRefTotal),
            missing.map(({ file }) => file.chunks.length),
            missing.map(({ file }) => generations.get(key(file)) ?? 0),
          ],
        );
        for (const row of stored.rows)
          ids.set(`${row.object_sha}:${row.grammar}`, row.id);
        if (ids.size === items.length) break;
        const taken = await client.query(
          `SELECT object_sha, grammar, max(generation) + 1 AS next FROM app.code_files
           WHERE repository_id = $1 AND indexer_version = $2 AND object_sha = ANY($3::char(40)[])
           GROUP BY object_sha, grammar`,
          [
            run.repositoryId,
            run.indexerVersion,
            missing.map(({ file }) => file.objectSha),
          ],
        );
        for (const row of taken.rows)
          generations.set(`${row.object_sha}:${row.grammar}`, row.next);
      }
      await insertDetails(
        client,
        run.repositoryId,
        items.map(({ file }) => ({ file, id: ids.get(key(file))! })),
      );
      const links = items.flatMap(({ file, ordinals }) =>
        ordinals.map((ordinal) => ({ ordinal, id: ids.get(key(file))! })),
      );
      await client.query(
        `INSERT INTO app.snapshot_index_files (index_id, repository_id, ordinal, file_id)
         SELECT $1, $2, u.* FROM unnest($3::int[], $4::bigint[]) AS u`,
        [
          run.indexId,
          run.repositoryId,
          links.map((link) => link.ordinal),
          links.map((link) => link.id),
        ],
      );
      return true;
    });
  }

  /**
   * Publishes a finished run: from this commit on, readers use it. Everything it needs is
   * checked again under locks. The previous index of the snapshot, if any, is retired.
   */
  async function publishIndex(run: {
    indexId: string;
    workerId: string;
    repositoryId: string;
    snapshotId: string;
  }): Promise<"published" | "cancelled" | "lost" | "incomplete"> {
    return transaction(async (client) => {
      const repository = await client.query(
        `SELECT 1 FROM app.repositories WHERE id = $1 AND lifecycle = 'active'
           AND current_snapshot_id = $2 FOR SHARE`,
        [run.repositoryId, run.snapshotId],
      );
      const current = await client.query(
        `SELECT status, worker_id FROM app.snapshot_indexes WHERE id = $1 FOR UPDATE`,
        [run.indexId],
      );
      const row = current.rows[0];
      if (!row || row.worker_id !== run.workerId) return "lost";
      if (row.status === "cancel_requested") return "cancelled";
      if (row.status !== "running" || repository.rowCount !== 1) return "lost";
      // Every included file, exactly once: the index is complete or not published at all.
      // EXCEPT hashes or sorts both sides. A join would be planned from statistics, which do
      // not know this index yet, and can then compare every file with every link.
      const complete = await client.query(
        `SELECT NOT EXISTS (
           SELECT s.ordinal FROM app.snapshot_files s WHERE s.snapshot_id = $2 AND s.included
           EXCEPT
           SELECT l.ordinal FROM app.snapshot_index_files l WHERE l.index_id = $1) AS complete`,
        [run.indexId, run.snapshotId],
      );
      if (complete.rows[0]?.complete !== true) return "incomplete";
      await client.query(
        `UPDATE app.snapshot_indexes SET status = 'superseded', finished_at = now()
         WHERE snapshot_id = $1 AND status = 'ready'`,
        [run.snapshotId],
      );
      await client.query(
        `UPDATE app.snapshot_indexes i SET status = 'ready', phase = 'done', error_code = NULL,
           heartbeat_at = now(), finished_at = now(), files_total = t.files,
           files_done = t.files, files_parsed = t.parsed, files_partial = t.partial,
           files_fallback = t.fallback, symbol_count = t.symbols, chunk_count = t.chunks
         FROM (SELECT count(*)::int AS files,
                 count(*) FILTER (WHERE f.status = 'parsed')::int AS parsed,
                 count(*) FILTER (WHERE f.status = 'partial')::int AS partial,
                 count(*) FILTER (WHERE f.status = 'fallback')::int AS fallback,
                 COALESCE(sum(f.symbol_count), 0)::int AS symbols,
                 COALESCE(sum(f.chunk_count), 0)::int AS chunks
               FROM app.snapshot_index_files l JOIN app.code_files f ON f.id = l.file_id
               WHERE l.index_id = $1) t
         WHERE i.id = $1`,
        [run.indexId],
      );
      return "published";
    });
  }

  /** Ends a run without publishing it. A pending cancellation always wins. */
  async function finishIndex(
    indexId: string,
    workerId: string,
    outcome: { status: "cancelled" } | { status: "failed"; code: string },
  ): Promise<boolean> {
    const result = await pool.query(
      `UPDATE app.snapshot_indexes SET
         status = CASE WHEN status = 'cancel_requested' THEN 'cancelled' ELSE $3 END,
         error_code = CASE WHEN status = 'cancel_requested' THEN NULL ELSE $4 END,
         phase = 'done', heartbeat_at = now(), finished_at = now()
       WHERE id = $1 AND worker_id = $2 AND status IN ('running', 'cancel_requested')`,
      [
        indexId,
        workerId,
        outcome.status,
        outcome.status === "failed" ? outcome.code : null,
      ],
    );
    return result.rowCount === 1;
  }

  /**
   * Gives a running index back to the queue. A worker shutdown does not use up the attempt
   * and leaves the run without a job (`enqueued_at` NULL), to be sent at once.
   */
  async function requeueIndex(
    indexId: string,
    workerId: string,
    input: { code: string; interrupted: boolean },
  ): Promise<"requeued" | "cancelled" | "lost"> {
    const result = await pool.query(
      `UPDATE app.snapshot_indexes SET status = 'queued', phase = 'queued', worker_id = NULL,
         heartbeat_at = NULL, started_at = NULL, files_total = 0, files_done = 0,
         files_reused = 0, error_code = $3,
         attempt = CASE WHEN $4::boolean THEN GREATEST(attempt - 1, 0) ELSE attempt END,
         enqueued_at = CASE WHEN $4::boolean THEN NULL ELSE now() END
       WHERE id = $1 AND worker_id = $2 AND status = 'running'`,
      [indexId, workerId, input.code, input.interrupted],
    );
    if (result.rowCount === 1) return "requeued";
    return (await finishIndex(indexId, workerId, { status: "cancelled" }))
      ? "cancelled"
      : "lost";
  }

  // ------------------------------------------------------------ maintenance

  /** Runs whose worker stopped reporting: requeued, or failed after the last attempt. */
  async function reconcileStaleIndexes(staleMs: number) {
    const stale = `COALESCE(heartbeat_at, started_at, requested_at)
      < now() - ($1::double precision * interval '1 millisecond')`;
    const cancelled = await pool.query(
      `UPDATE app.snapshot_indexes SET status = 'cancelled', phase = 'done', finished_at = now()
       WHERE status = 'cancel_requested' AND ${stale}`,
      [staleMs],
    );
    const failed = await pool.query(
      `UPDATE app.snapshot_indexes SET status = 'failed', phase = 'done', finished_at = now(),
         error_code = 'worker_lost'
       WHERE status = 'running' AND ${stale} AND attempt >= max_attempts`,
      [staleMs],
    );
    const requeued = await pool.query(
      `UPDATE app.snapshot_indexes SET status = 'queued', phase = 'queued', worker_id = NULL,
         heartbeat_at = NULL, started_at = NULL, files_total = 0, files_done = 0,
         files_reused = 0, enqueued_at = NULL, error_code = 'worker_lost'
       WHERE status = 'running' AND ${stale} AND attempt < max_attempts`,
      [staleMs],
    );
    return {
      cancelled: cancelled.rowCount ?? 0,
      failed: failed.rowCount ?? 0,
      requeued: requeued.rowCount ?? 0,
    };
  }

  /**
   * Queues an index for current snapshots that never had one for this indexer version:
   * repositories imported before IDX-001, and all of them after the version is raised. A run
   * that was cancelled is not repeated by itself; the owner can ask for it. For one that
   * failed, see retryFailedIndexes.
   */
  async function queueMissingIndexes(input: {
    indexerVersion: number;
    maxAttempts: number;
    limit: number;
  }): Promise<number> {
    const missing = await pool.query(
      `SELECT r.id AS repository_id, r.current_snapshot_id AS snapshot_id
       FROM app.repositories r
       WHERE r.lifecycle = 'active' AND r.current_snapshot_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM app.snapshot_indexes i WHERE i.snapshot_id = r.current_snapshot_id
             AND (i.indexer_version >= $1
                  OR i.status IN ('queued', 'running', 'cancel_requested')))
       ORDER BY r.created_at LIMIT $2`,
      [input.indexerVersion, input.limit],
    );
    let queued = 0;
    for (const row of missing.rows)
      if (
        await transaction(async (client) => {
          // Still the current snapshot: a re-import may have replaced it meanwhile.
          const current = await client.query(
            `SELECT 1 FROM app.repositories WHERE id = $1 AND lifecycle = 'active'
               AND current_snapshot_id = $2 FOR UPDATE`,
            [row.repository_id, row.snapshot_id],
          );
          return (
            current.rowCount === 1 &&
            (await insertQueuedIndex(client, {
              snapshotId: row.snapshot_id,
              repositoryId: row.repository_id,
              indexerVersion: input.indexerVersion,
              maxAttempts: input.maxAttempts,
            })) !== null
          );
        })
      )
        queued += 1;
    return queued;
  }

  /**
   * Queues a failed run again, some time after a failure that was not the snapshot's fault,
   * while its repository has no index of this version: otherwise a passing problem during an
   * upgrade would leave the old index in use for good. The delay doubles each time.
   */
  async function retryFailedIndexes(input: {
    indexerVersion: number;
    afterMs: number;
    limit: number;
  }): Promise<number> {
    const failed = await pool.query(
      `SELECT i.id, i.repository_id, i.snapshot_id FROM app.snapshot_indexes i
       JOIN app.repositories r ON r.id = i.repository_id AND r.lifecycle = 'active'
         AND r.current_snapshot_id = i.snapshot_id
       WHERE i.status = 'failed' AND i.indexer_version <= $1 AND i.error_code = ANY($2::text[])
         AND i.retries < CASE i.error_code WHEN 'worker_lost' THEN $5::int ELSE $6::int END
         AND i.finished_at
           < now() - ($3::double precision * power(2, i.retries) * interval '1 millisecond')
         AND NOT EXISTS (
           SELECT 1 FROM app.snapshot_indexes o WHERE o.snapshot_id = i.snapshot_id
             AND o.id <> i.id
             AND (o.requested_at > i.requested_at
                  OR o.status IN ('queued', 'running', 'cancel_requested')
                  OR (o.status = 'ready' AND o.indexer_version >= $1)))
       ORDER BY i.finished_at LIMIT $4`,
      [
        input.indexerVersion,
        RETRIED_CODES,
        input.afterMs,
        input.limit,
        MAX_RETRIES_WORKER_LOST,
        MAX_RETRIES,
      ],
    );
    let queued = 0;
    for (const row of failed.rows)
      await transaction(async (client) => {
        // The lock every new run of this repository takes, so there is no second one.
        await client.query(
          "SELECT 1 FROM app.repositories WHERE id = $1 FOR UPDATE",
          [row.repository_id],
        );
        const result = await client.query(
          `UPDATE app.snapshot_indexes i SET status = 'queued', phase = 'queued', attempt = 0,
             retries = i.retries + 1,
             finished_at = NULL, worker_id = NULL, heartbeat_at = NULL, started_at = NULL,
             enqueued_at = NULL, files_total = 0, files_done = 0, files_reused = 0
           FROM app.repositories r
           WHERE i.id = $1 AND i.status = 'failed' AND r.id = i.repository_id
             AND r.lifecycle = 'active' AND r.current_snapshot_id = i.snapshot_id
             AND NOT EXISTS (SELECT 1 FROM app.snapshot_indexes o
               WHERE o.snapshot_id = i.snapshot_id
                 AND o.status IN ('queued', 'running', 'cancel_requested'))`,
          [row.id],
        );
        queued += result.rowCount ?? 0;
      });
    return queued;
  }

  /** Queued runs without a job, or whose job was sent long ago and may be lost. */
  async function listIndexesToEnqueue(
    resendAfterMs: number,
    limit = 100,
  ): Promise<string[]> {
    const result = await pool.query(
      `SELECT i.id FROM app.snapshot_indexes i JOIN app.repositories r ON r.id = i.repository_id
       WHERE i.status = 'queued' AND r.lifecycle = 'active'
         AND (i.enqueued_at IS NULL
              OR i.enqueued_at < now() - ($1::double precision * interval '1 millisecond'))
       ORDER BY i.requested_at LIMIT $2`,
      [resendAfterMs, limit],
    );
    return result.rows.map((row) => row.id as string);
  }

  /**
   * Removes runs that a later published index of their snapshot replaced, then results no
   * index links to. At most `batch` results per call; returns how many were removed.
   */
  async function cleanUpIndexes(batch: number): Promise<number> {
    await pool.query(
      `DELETE FROM app.snapshot_indexes old
       WHERE old.status IN ('superseded', 'failed', 'cancelled')
         AND EXISTS (SELECT 1 FROM app.snapshot_indexes new
                     WHERE new.snapshot_id = old.snapshot_id AND new.status = 'ready'
                       AND new.requested_at >= old.requested_at)`,
    );
    return transaction(async (client) => {
      const candidates = await client.query(
        `SELECT f.id FROM app.code_files f
         WHERE NOT EXISTS (SELECT 1 FROM app.snapshot_index_files l WHERE l.file_id = f.id)
         ORDER BY f.id LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [batch],
      );
      if (candidates.rowCount === 0) return 0;
      // A new statement sees links committed while the first one ran; the locks keep any
      // further link out until the rows are gone.
      const removed = await client.query(
        `DELETE FROM app.code_files f WHERE f.id = ANY($1::bigint[])
           AND NOT EXISTS (SELECT 1 FROM app.snapshot_index_files l WHERE l.file_id = f.id)`,
        [candidates.rows.map((row) => row.id)],
      );
      return removed.rowCount ?? 0;
    });
  }

  // ------------------------------------------------------------------ reads

  /**
   * Symbols of a repository's current snapshot by exact name or prefix (any letter case), in
   * name order. `index` is the published index the page came from; a cursor is only valid
   * for that one.
   */
  async function searchSymbols(
    repositoryId: string,
    options: {
      prefix: string;
      kind?: string;
      grammar?: string;
      limit: number;
      cursor?: { indexId: string } & SymbolCursor;
    },
  ): Promise<
    | {
        ok: true;
        snapshotId: string;
        indexId: string;
        indexerVersion: number;
        symbols: SymbolResult[];
        next: SymbolCursor | null;
      }
    | { ok: false; reason: "not_found" | "not_indexed" | "index_changed" }
  > {
    return readTransaction(async (client) => {
      // Lower-cased here, like the names in the index: other rules (JavaScript's) differ for
      // some letters, and would look for a name that is not there.
      const current = await client.query(
        `SELECT r.current_snapshot_id AS snapshot_id, i.id AS index_id, i.indexer_version, i.symbol_count,
           lower($2::text) AS prefix
         FROM app.repositories r LEFT JOIN app.snapshot_indexes i
           ON i.snapshot_id = r.current_snapshot_id AND i.status = 'ready'
         WHERE r.id = $1 AND r.lifecycle = 'active'`,
        [repositoryId, options.prefix],
      );
      if (current.rowCount !== 1)
        return { ok: false as const, reason: "not_found" as const };
      const {
        snapshot_id: snapshotId,
        index_id: indexId,
        indexer_version: indexerVersion,
        symbol_count: symbolCount,
        prefix,
      } = current.rows[0];
      if (options.cursor && options.cursor.indexId !== indexId)
        return { ok: false as const, reason: "index_changed" as const };
      if (!indexId)
        return { ok: false as const, reason: "not_indexed" as const };
      const cursor = options.cursor;
      // From the names to the files, so that a page reads little more than it shows. Only a
      // language with few symbols is searched from its files, because the names of all others
      // would be read in vain. OFFSET 0 keeps the planner from turning any of it around: it
      // knows nothing of an index published a moment ago, takes it for tiny, and would read
      // all its files and symbols for every page.
      let isRare = false;
      if (options.grammar !== undefined) {
        // One more file than wanted is enough to know that there are too many.
        const own = await client.query(
          `SELECT count(*)::int AS files, COALESCE(sum(x.symbol_count), 0)::int AS symbols
           FROM (SELECT g.symbol_count FROM app.snapshot_index_files k
                 JOIN app.code_files g ON g.id = k.file_id
                 WHERE k.index_id = $1 AND g.grammar = $2 LIMIT $3) x`,
          [indexId, options.grammar, FEW_FILES + 1],
        );
        const { files, symbols } = own.rows[0];
        isRare =
          files <= FEW_FILES &&
          symbols <= FEW_SYMBOLS &&
          symbols * 2 < symbolCount;
      }
      const source = isRare
        ? `(SELECT k.ordinal, k.file_id FROM app.snapshot_index_files k
              JOIN app.code_files g ON g.id = k.file_id AND g.grammar = $8
            WHERE k.index_id = $2 OFFSET 0) l
           CROSS JOIN LATERAL (
             SELECT * FROM app.code_symbols y WHERE y.file_id = l.file_id OFFSET 0) s`
        : `app.code_symbols s
           CROSS JOIN LATERAL (
             SELECT k.ordinal FROM app.snapshot_index_files k
             WHERE k.file_id = s.file_id AND k.index_id = $2 OFFSET 0) l`;
      const result = await client.query(
        `SELECT lower(s.name) COLLATE "C" AS name_key, s.ordinal AS symbol, l.ordinal, s.name,
           s.qualified_name, s.kind, s.signature, s.exported, s.start_line, s.end_line,
           f.status, COALESCE(s.uncertain, f.status = 'partial') AS uncertain
         FROM ${source}
         CROSS JOIN LATERAL (
           SELECT g.status, g.grammar FROM app.code_files g
           WHERE g.id = s.file_id ${options.grammar ? "AND g.grammar = $8" : ""} OFFSET 0) f
         WHERE s.repository_id = $1
           AND lower(s.name) COLLATE "C" >= $3
           AND ($4::text IS NULL OR lower(s.name) COLLATE "C" < $4)
           AND ($5::text IS NULL OR s.kind = $5)
           ${
             cursor
               ? `AND (lower(s.name) COLLATE "C", l.ordinal, s.ordinal) > ($3, $6::int, $7::int)`
               : "AND $6::int IS NULL AND $7::int IS NULL"
           }
         ORDER BY lower(s.name) COLLATE "C", l.ordinal, s.ordinal
         LIMIT ${Math.max(1, Math.min(500, Math.trunc(options.limit))) + 1}`,
        [
          repositoryId,
          indexId,
          cursor?.name ?? prefix,
          prefix ? prefixEnd(prefix) : null,
          options.kind ?? null,
          cursor?.ordinal ?? null,
          cursor?.symbol ?? null,
          ...(options.grammar ? [options.grammar] : []),
        ],
      );
      const rows = result.rows.slice(0, options.limit);
      // Only now, and only for this page. In the query above, a snapshot the planner does not
      // know yet could be read as a whole for every single symbol.
      const files = await client.query(
        `SELECT ordinal, display_path, language FROM app.snapshot_files
         WHERE snapshot_id = $1 AND ordinal = ANY($2::int[])`,
        [snapshotId, [...new Set(rows.map((row) => row.ordinal as number))]],
      );
      const byOrdinal = new Map(files.rows.map((row) => [row.ordinal, row]));
      const last = rows.at(-1);
      return {
        ok: true as const,
        snapshotId,
        indexId,
        indexerVersion,
        symbols: rows.map((row) => ({
          ordinal: row.symbol,
          name: row.name,
          qualifiedName: row.qualified_name,
          kind: row.kind,
          signature: row.signature,
          exported: row.exported,
          startLine: row.start_line,
          endLine: row.end_line,
          uncertain: row.uncertain,
          file: {
            ordinal: row.ordinal,
            path: byOrdinal.get(row.ordinal)!.display_path,
            status: row.status,
          },
          language: byOrdinal.get(row.ordinal)!.language,
        })),
        next:
          result.rows.length > options.limit && last
            ? {
                name: last.name_key,
                ordinal: last.ordinal,
                symbol: last.symbol,
              }
            : null,
      };
    });
  }

  /**
   * An included file of one of the repository's stored snapshots, current or not. "gone" is a
   * snapshot this repository no longer stores: a link to it never shows another revision.
   */
  async function getSnapshotFile(
    repositoryId: string,
    snapshotId: string,
    ordinal: number,
  ): Promise<
    | {
        ok: true;
        current: boolean;
        snapshot: {
          id: string;
          storageId: string;
          commitSha: string | null;
          refName: string | null;
          treeSha: string | null;
          publishedAt: string | null;
        };
        file: {
          ordinal: number;
          path: string;
          language: string | null;
          sizeBytes: number;
          objectSha: string;
        };
      }
    | { ok: false; reason: "not_found" | "gone" | "excluded" }
  > {
    return readTransaction(async (client) => {
      const repository = await client.query(
        `SELECT storage_id, current_snapshot_id FROM app.repositories
       WHERE id = $1 AND lifecycle = 'active'`,
        [repositoryId],
      );
      if (repository.rowCount !== 1)
        return { ok: false as const, reason: "not_found" as const };
      const result = await client.query(
        `SELECT s.commit_sha, s.ref_name, s.tree_sha, s.published_at, f.display_path, f.language,
         f.size_bytes, f.object_sha, f.included
       FROM app.repository_snapshots s
       LEFT JOIN app.snapshot_files f ON f.snapshot_id = s.id AND f.ordinal = $3
       WHERE s.id = $2 AND s.repository_id = $1 AND s.state IN ('published', 'superseded')`,
        [repositoryId, snapshotId, ordinal],
      );
      const row = result.rows[0];
      if (!row) return { ok: false as const, reason: "gone" as const };
      if (row.included === null)
        return { ok: false as const, reason: "not_found" as const };
      if (row.included !== true)
        return { ok: false as const, reason: "excluded" as const };
      return {
        ok: true as const,
        current: repository.rows[0].current_snapshot_id === snapshotId,
        snapshot: {
          id: snapshotId,
          storageId: repository.rows[0].storage_id,
          commitSha: row.commit_sha,
          refName: row.ref_name,
          treeSha: row.tree_sha,
          publishedAt: row.published_at?.toISOString() ?? null,
        },
        file: {
          ordinal,
          path: row.display_path,
          language: row.language,
          sizeBytes: Number(row.size_bytes),
          objectSha: row.object_sha,
        },
      };
    });
  }

  /** What the snapshot's published index knows about one file; null without an index. */
  async function getFileAnalysis(
    snapshotId: string,
    ordinal: number,
  ): Promise<FileOutline["analysis"]> {
    return readTransaction(async (client) => {
      const found = await client.query(
        `SELECT f.* FROM app.snapshot_indexes i
       JOIN app.snapshot_index_files l ON l.index_id = i.id AND l.ordinal = $2
       JOIN app.code_files f ON f.id = l.file_id
       WHERE i.snapshot_id = $1 AND i.status = 'ready'`,
        [snapshotId, ordinal],
      );
      const file = found.rows[0];
      if (!file) return null;
      const symbols = await client.query(
        `SELECT ordinal, parent_ordinal, kind, name, qualified_name, signature, exported,
           start_line, end_line, COALESCE(uncertain, $2) AS uncertain FROM app.code_symbols WHERE file_id = $1 ORDER BY ordinal`,
        [file.id, file.status === "partial"],
      );
      const refs = await client.query(
        `SELECT kind, module, names, is_default, is_namespace, type_only, start_line, end_line
         FROM app.code_module_refs WHERE file_id = $1 ORDER BY ordinal`,
        [file.id],
      );
      return {
        indexerVersion: file.indexer_version,
        grammar: file.grammar === "none" ? null : file.grammar,
        status: file.status,
        reason: file.reason,
        lineCount: file.line_count,
        chunkCount: file.chunk_count,
        symbolTotal: file.symbol_total,
        moduleRefTotal: file.module_ref_total,
        symbols: symbols.rows.map((row) => ({
          ordinal: row.ordinal,
          parent: row.parent_ordinal,
          kind: row.kind,
          name: row.name,
          qualifiedName: row.qualified_name,
          signature: row.signature,
          exported: row.exported,
          startLine: row.start_line,
          endLine: row.end_line,
          uncertain: row.uncertain,
        })),
        moduleRefs: refs.rows.map((row) => ({
          kind: row.kind,
          module: row.module,
          names: row.names,
          isDefault: row.is_default,
          isNamespace: row.is_namespace,
          typeOnly: row.type_only,
          startLine: row.start_line,
          endLine: row.end_line,
        })),
      };
    });
  }

  /**
   * The authoritative source of citations (ADR 0010, for Phase 08): the chunks of one
   * included file of the repository's current snapshot. Their ranges and hashes are exact in
   * every file, whatever the parser made of it. Symbols are not given here on purpose.
   *
   * Only an index of the caller's indexer version counts. An outdated one stays readable for
   * people, marked as such, but is refused here.
   */
  async function listCitableChunks(input: {
    repositoryId: string;
    ordinal: number;
    indexerVersion: number;
  }): Promise<
    | {
        ok: true;
        snapshotId: string;
        objectSha: string;
        path: string;
        chunks: CitableChunk[];
      }
    | { ok: false; reason: "not_found" | "not_indexed" | "outdated" }
  > {
    return readTransaction(async (client) => {
      const found = await client.query(
        `SELECT r.current_snapshot_id, i.indexer_version, l.file_id, p.object_sha, p.display_path
         FROM app.repositories r
         LEFT JOIN app.snapshot_indexes i
           ON i.snapshot_id = r.current_snapshot_id AND i.status = 'ready'
         LEFT JOIN app.snapshot_index_files l ON l.index_id = i.id AND l.ordinal = $2
         LEFT JOIN app.snapshot_files p
           ON p.snapshot_id = i.snapshot_id AND p.ordinal = l.ordinal AND p.included
         WHERE r.id = $1 AND r.lifecycle = 'active'`,
        [input.repositoryId, input.ordinal],
      );
      const row = found.rows[0];
      if (!row) return { ok: false as const, reason: "not_found" as const };
      if (row.indexer_version === null)
        return { ok: false as const, reason: "not_indexed" as const };
      if (row.indexer_version !== input.indexerVersion)
        return { ok: false as const, reason: "outdated" as const };
      if (row.object_sha === null)
        return { ok: false as const, reason: "not_found" as const };
      const chunks = await client.query(
        `SELECT ordinal, start_byte, end_byte, start_line, end_line,
           encode(content_sha256, 'hex') AS sha256
         FROM app.code_chunks WHERE file_id = $1 ORDER BY ordinal`,
        [row.file_id],
      );
      return {
        ok: true as const,
        snapshotId: row.current_snapshot_id,
        objectSha: row.object_sha,
        path: row.display_path,
        chunks: chunks.rows.map((chunk) => ({
          ordinal: chunk.ordinal,
          startByte: chunk.start_byte,
          endByte: chunk.end_byte,
          startLine: chunk.start_line,
          endLine: chunk.end_line,
          sha256: chunk.sha256,
        })),
      };
    });
  }

  return {
    getRepositoryIndex,
    getIndexLanguages,
    requestIndex,
    markIndexEnqueued,
    requestIndexCancel,
    claimIndex,
    reportIndexProgress,
    listIndexableFiles,
    linkExistingFiles,
    saveFiles,
    publishIndex,
    finishIndex,
    requeueIndex,
    reconcileStaleIndexes,
    queueMissingIndexes,
    retryFailedIndexes,
    listIndexesToEnqueue,
    cleanUpIndexes,
    searchSymbols,
    getSnapshotFile,
    getFileAnalysis,
    listCitableChunks,
  };
}

const key = (file: Pick<NewCodeFile, "objectSha" | "grammar">) =>
  `${file.objectSha}:${file.grammar}`;

/** The first string in byte order after every string with this prefix. */
function prefixEnd(prefix: string): string | null {
  // PostgreSQL's "C" order compares UTF-8 bytes, which is code point order.
  const points = Array.from(prefix, (character) => character.codePointAt(0)!);
  for (let at = points.length - 1; at >= 0; at -= 1) {
    let next = points[at]! + 1;
    // Surrogates are not characters: the next one is after them.
    if (next === 0xd800) next = 0xe000;
    if (next <= 0x10ffff)
      return String.fromCodePoint(...points.slice(0, at), next);
  }
  return null;
}

async function insertDetails(
  client: pg.PoolClient,
  repositoryId: string,
  files: ReadonlyArray<{ id: string; file: NewCodeFile }>,
) {
  const symbols = files.flatMap(({ id, file }) =>
    file.symbols.map((item, ordinal) => ({ id, ordinal, item })),
  );
  if (symbols.length)
    await client.query(
      `INSERT INTO app.code_symbols (repository_id, file_id, ordinal, parent_ordinal, kind,
         name, qualified_name, signature, exported, start_byte, end_byte, start_line, end_line,
         uncertain)
       SELECT $1, u.* FROM unnest($2::bigint[], $3::int[], $4::int[], $5::text[], $6::text[],
         $7::text[], $8::text[], $9::boolean[], $10::int[], $11::int[], $12::int[],
         $13::int[], $14::boolean[]) AS u`,
      [
        repositoryId,
        symbols.map((row) => row.id),
        symbols.map((row) => row.ordinal),
        symbols.map((row) => row.item.parent),
        symbols.map((row) => row.item.kind),
        symbols.map((row) => row.item.name),
        symbols.map((row) => row.item.qualifiedName),
        symbols.map((row) => row.item.signature),
        symbols.map((row) => row.item.exported),
        symbols.map((row) => row.item.startByte),
        symbols.map((row) => row.item.endByte),
        symbols.map((row) => row.item.startLine),
        symbols.map((row) => row.item.endLine),
        symbols.map((row) => row.item.uncertain),
      ],
    );
  const refs = files.flatMap(({ id, file }) =>
    file.moduleRefs.map((item, ordinal) => ({ id, ordinal, item })),
  );
  if (refs.length)
    await client.query(
      `INSERT INTO app.code_module_refs (file_id, ordinal, kind, module, names, is_default,
         is_namespace, type_only, start_byte, end_byte, start_line, end_line)
       SELECT u.id, u.ordinal, u.kind, u.module, u.names::jsonb, u.d, u.n, u.t, u.sb, u.eb,
         u.sl, u.el
       FROM unnest($1::bigint[], $2::int[], $3::text[], $4::text[], $5::text[],
         $6::boolean[], $7::boolean[], $8::boolean[], $9::int[], $10::int[], $11::int[],
         $12::int[]) AS u(id, ordinal, kind, module, names, d, n, t, sb, eb, sl, el)`,
      [
        refs.map((row) => row.id),
        refs.map((row) => row.ordinal),
        refs.map((row) => row.item.kind),
        refs.map((row) => row.item.module),
        refs.map((row) => JSON.stringify(row.item.names)),
        refs.map((row) => row.item.isDefault),
        refs.map((row) => row.item.isNamespace),
        refs.map((row) => row.item.typeOnly),
        refs.map((row) => row.item.startByte),
        refs.map((row) => row.item.endByte),
        refs.map((row) => row.item.startLine),
        refs.map((row) => row.item.endLine),
      ],
    );
  const chunks = files.flatMap(({ id, file }) =>
    file.chunks.map((item, ordinal) => ({ id, ordinal, item })),
  );
  if (chunks.length)
    await client.query(
      `INSERT INTO app.code_chunks (file_id, ordinal, symbol_ordinal, start_byte, end_byte,
         start_line, end_line, content_sha256)
       SELECT * FROM unnest($1::bigint[], $2::int[], $3::int[], $4::int[], $5::int[],
         $6::int[], $7::int[], $8::bytea[])`,
      [
        chunks.map((row) => row.id),
        chunks.map((row) => row.ordinal),
        chunks.map((row) => row.item.symbol),
        chunks.map((row) => row.item.startByte),
        chunks.map((row) => row.item.endByte),
        chunks.map((row) => row.item.startLine),
        chunks.map((row) => row.item.endLine),
        chunks.map((row) => row.item.sha256),
      ],
    );
}
