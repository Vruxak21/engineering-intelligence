import { randomBytes } from "node:crypto";
import type { FallbackReason } from "./analysis.ts";
import { DETECTION_BYTES, detectGrammar, needsContent } from "./detect.ts";
import {
  createFallbackIndexer,
  fallbackFileIndex,
  parsedFileIndex,
  type FileIndex,
} from "./file-index.ts";
import type { Grammar } from "./grammars.ts";
import {
  ParserUnavailableError,
  type ParserSupervisor,
} from "./parser-supervisor.ts";
import { INDEXER_VERSION } from "./version.ts";

/**
 * Indexes one snapshot (plan 5.2). Safe to call for duplicate or stale deliveries: the claim
 * is a compare-and-set from `queued`, and every write is fenced by a token made per claim.
 *
 * Results are stored batch by batch and found again by content, so a run that is cancelled,
 * interrupted or fails continues where it stopped. Nothing is visible to readers before the
 * final publication.
 */

export type IndexPhase = "preparing" | "indexing" | "publishing";

/** The grammar recorded for content without a supported language. */
export const NO_GRAMMAR = "none";

type Run = {
  indexId: string;
  repositoryId: string;
  snapshotId: string;
  storageId: string;
  indexerVersion: number;
  retryFallbacks: boolean;
  attempt: number;
  maxAttempts: number;
};
type Fenced = Run & { workerId: string };

export type StoredFile = Omit<FileIndex, "grammar"> & {
  objectSha: string;
  grammar: string;
};

/** What the job needs from the database (packages/database provides it). */
export type IndexJobStore = {
  claimIndex(
    indexId: string,
    workerId: string,
    indexerVersion: number,
  ): Promise<Run | null>;
  reportIndexProgress(
    indexId: string,
    workerId: string,
    progress: {
      phase: IndexPhase;
      filesTotal: number;
      filesDone: number;
      filesReused: number;
    },
  ): Promise<string | null>;
  listIndexableFiles(
    snapshotId: string,
    after: number,
    limit: number,
  ): Promise<
    Array<{
      ordinal: number;
      objectSha: string;
      sizeBytes: number;
      path: string;
    }>
  >;
  linkExistingFiles(
    run: Fenced,
    files: ReadonlyArray<{
      ordinal: number;
      objectSha: string;
      grammar: string;
    }>,
    maxFileBytes: number,
  ): Promise<{ ordinals: number[]; symbols: number } | null>;
  saveFiles(
    run: Fenced,
    files: ReadonlyArray<{ file: StoredFile; ordinals: readonly number[] }>,
  ): Promise<boolean>;
  publishIndex(
    run: Fenced,
  ): Promise<"published" | "cancelled" | "lost" | "incomplete">;
  finishIndex(
    indexId: string,
    workerId: string,
    outcome: { status: "cancelled" } | { status: "failed"; code: string },
  ): Promise<boolean>;
  requeueIndex(
    indexId: string,
    workerId: string,
    input: { code: string; interrupted: boolean },
  ): Promise<"requeued" | "cancelled" | "lost">;
  acquireSnapshotLease(
    snapshotId: string,
    holder: string,
    ttlMs: number,
  ): Promise<string | null>;
  renewSnapshotLease(leaseId: string, ttlMs: number): Promise<boolean>;
  releaseSnapshotLease(leaseId: string): Promise<void>;
};

export type IndexJobDependencies = {
  store: IndexJobStore;
  git: {
    streamBlobs(
      gitDir: string,
      shas: readonly string[],
      sink: {
        blob(sha: string, size: number): void;
        data(piece: Buffer): void;
        end(): void;
      },
      input: { signal?: AbortSignal; timeoutMs: number },
    ): Promise<void>;
  };
  /** The snapshot's Git object store, inside verified storage. */
  openSnapshot(storageId: string, snapshotId: string): Promise<string>;
  /** Called once per run; the run closes it. */
  createParser(): ParserSupervisor;
  workerId: string;
  /** Tests only: this worker is otherwise what its code is. */
  indexerVersion?: number;
  limits: {
    /** Larger files get line chunks only. */
    maxFileBytes: number;
    /** Symbols one snapshot may store; further files get line chunks only. */
    maxSymbols: number;
  };
  heartbeatIntervalMs?: number;
  leaseMs?: number;
  shutdownSignal?: AbortSignal;
  /** Called once a shutdown gave the run back, while its unwinding still goes on. */
  onInterrupted?: (indexId: string) => Promise<void>;
  /** Events hold codes and counts only: never paths, names or source text (A8). */
  onEvent?: (event: Record<string, string | number | boolean>) => void;
};

export type IndexJobResult = {
  outcome:
    | "ready"
    | "cancelled"
    | "lost"
    | "interrupted"
    | "requeued"
    | "failed"
    | "skipped";
  code?: string;
};

const PAGE_FILES = 5_000;
const LINK_FILES = 2_000;
/**
 * Content held in memory at a time, unless one file alone is larger. This and SAVE_ROWS were
 * chosen by measurement: larger batches save little time and cost the worker memory.
 */
const READ_BYTES = 2 * 1024 * 1024;
const READ_FILES = 500;
/** Rows stored in one transaction, about. */
const SAVE_ROWS = 5_000;
const READ_TIMEOUT_MS = 300_000;
/** This many crashes in a row are checked to be the files' fault, not the parser's. */
const SUSPICIOUS_CRASHES = 20;

class IndexStop extends Error {
  readonly kind: "cancelled" | "lost" | "shutdown";

  constructor(kind: "cancelled" | "lost" | "shutdown") {
    super(`Indexing stopped: ${kind}`);
    this.kind = kind;
  }
}

/** One content to index, and every file of the snapshot that has it. */
type Work = {
  objectSha: string;
  grammar: Grammar | null;
  sizeBytes: number;
  ordinals: number[];
};

/** Codes that say the stored snapshot is damaged or unavailable: trying again is useless. */
const PERMANENT_CODES = new Set(["integrity_failed", "snapshot_unavailable"]);

function codeOf(error: unknown): string {
  if (error instanceof ParserUnavailableError) return "parser_unavailable";
  const code = (error as { code?: unknown } | null)?.code;
  return code === "integrity_failed" ||
    code === "snapshot_unavailable" ||
    code === "storage_unverified" ||
    code === "git_unavailable" ||
    code === "git_unsupported"
    ? code
    : "internal";
}

export async function runSnapshotIndex(
  deps: IndexJobDependencies,
  indexId: string,
): Promise<IndexJobResult> {
  const { store } = deps;
  const workerId = `${deps.workerId}:${randomBytes(8).toString("hex")}`;
  const claimed = await store.claimIndex(
    indexId,
    workerId,
    deps.indexerVersion ?? INDEXER_VERSION,
  );
  if (!claimed) return { outcome: "skipped" };
  const run: Fenced = { ...claimed, workerId };
  const emit = deps.onEvent ?? (() => undefined);
  const leaseMs = deps.leaseMs ?? 60_000;

  const controller = new AbortController();
  const { signal } = controller;
  const stop = (kind: IndexStop["kind"]) => {
    if (!signal.aborted) controller.abort(new IndexStop(kind));
  };
  const state = {
    phase: "preparing" as IndexPhase,
    filesTotal: 0,
    filesDone: 0,
    filesReused: 0,
  };

  /** A shutdown gives the run back at once, before the unwinding (the ING-003 lesson). */
  let interruption: Promise<"requeued" | "cancelled" | "lost"> | undefined;
  const giveBack = async () => {
    const result = await store.requeueIndex(indexId, workerId, {
      code: "worker_lost",
      interrupted: true,
    });
    if (result === "requeued")
      await deps.onInterrupted?.(indexId).catch(() => undefined);
    return result;
  };
  const onShutdown = () => {
    if (signal.aborted) return;
    stop("shutdown");
    interruption = giveBack();
    // Tried once more after the unwinding if it fails.
    interruption.catch(() => undefined);
  };
  if (deps.shutdownSignal?.aborted) onShutdown();
  deps.shutdownSignal?.addEventListener("abort", onShutdown, { once: true });

  let leaseId: string | null = null;
  let reporting: Promise<void> | undefined;
  const heartbeat = () =>
    (reporting ??= (async () => {
      try {
        const status = await store.reportIndexProgress(indexId, workerId, {
          ...state,
        });
        if (status === null) stop("lost");
        else if (status === "cancel_requested") stop("cancelled");
        if (leaseId && !(await store.renewSnapshotLease(leaseId, leaseMs)))
          stop("lost");
      } catch {
        // A passing database error must not end the run; the next beat tries again.
      } finally {
        reporting = undefined;
      }
    })());
  const ticker = setInterval(
    () => void heartbeat(),
    deps.heartbeatIntervalMs ?? 1_000,
  );
  /** A fenced write was refused: finds out why, and stops. */
  const refused = async (): Promise<never> => {
    await reporting;
    await heartbeat();
    stop("lost");
    throw signal.reason;
  };

  let parser: ParserSupervisor | undefined;
  try {
    signal.throwIfAborted();
    leaseId = await store.acquireSnapshotLease(
      run.snapshotId,
      `index:${indexId}`,
      leaseMs,
    );
    if (!leaseId) {
      // Superseded or being deleted: the run was ended with it, or ends here.
      await heartbeat();
      signal.throwIfAborted();
      throw Object.assign(new Error("No lease"), {
        code: "snapshot_unavailable",
      });
    }
    const gitDir = await deps.openSnapshot(run.storageId, run.snapshotId);
    const work = await collectWork(gitDir);
    const { todo, symbols } = await linkStored(work);
    state.phase = "indexing";
    await heartbeat();
    signal.throwIfAborted();
    parser = deps.createParser();
    await indexContents(gitDir, todo, symbols, parser);
    await parser.close();

    state.phase = "publishing";
    await reporting;
    await heartbeat();
    signal.throwIfAborted();
    const published = await store.publishIndex(run);
    if (published === "published") {
      emit({
        event: "index_published",
        files: state.filesTotal,
        reused: state.filesReused,
        parser_starts: parser.stats.started,
      });
      return { outcome: "ready" };
    }
    if (published === "cancelled") throw new IndexStop("cancelled");
    if (published === "lost") throw new IndexStop("lost");
    throw new Error("The index is incomplete");
  } catch (error) {
    // First of all: nothing keeps computing for a run that is over.
    await parser?.close();
    const reason = signal.aborted ? signal.reason : error;
    if (reason instanceof IndexStop) {
      if (reason.kind === "cancelled")
        return {
          outcome: (await store.finishIndex(indexId, workerId, {
            status: "cancelled",
          }))
            ? "cancelled"
            : "lost",
        };
      if (reason.kind === "lost") return { outcome: "lost" };
      const result = await interruption!.catch(() => giveBack());
      return { outcome: result === "requeued" ? "interrupted" : result };
    }
    const code = codeOf(error);
    emit({ event: "index_failed", code });
    if (!PERMANENT_CODES.has(code) && run.attempt < run.maxAttempts) {
      const outcome = await store.requeueIndex(indexId, workerId, {
        code,
        interrupted: false,
      });
      return { outcome, code };
    }
    return (await store.finishIndex(indexId, workerId, {
      status: "failed",
      code,
    }))
      ? { outcome: "failed", code }
      : { outcome: "lost" };
  } finally {
    clearInterval(ticker);
    deps.shutdownSignal?.removeEventListener("abort", onShutdown);
    await reporting;
    if (leaseId)
      await store.releaseSnapshotLease(leaseId).catch(() => undefined);
  }

  /** The snapshot's included files grouped by content and grammar, in file order. */
  async function collectWork(gitDir: string): Promise<Work[]> {
    const work = new Map<string, Work>();
    const add = (
      file: { ordinal: number; objectSha: string; sizeBytes: number },
      grammar: Grammar | null,
    ) => {
      const key = `${file.objectSha}:${grammar ?? NO_GRAMMAR}`;
      const known = work.get(key);
      if (known) known.ordinals.push(file.ordinal);
      else
        work.set(key, {
          objectSha: file.objectSha,
          grammar,
          sizeBytes: file.sizeBytes,
          ordinals: [file.ordinal],
        });
    };
    for (let after = -1; ;) {
      signal.throwIfAborted();
      const page = await store.listIndexableFiles(
        run.snapshotId,
        after,
        PAGE_FILES,
      );
      if (page.length === 0) break;
      after = page.at(-1)!.ordinal;
      state.filesTotal += page.length;
      // Files without an extension are looked up by their first bytes.
      const unnamed = page.filter((file) => needsContent(file.path));
      const starts = await readStarts(gitDir, unnamed);
      for (const file of page)
        add(
          file,
          detectGrammar(
            file.path,
            starts.get(file.objectSha) ?? Buffer.alloc(0),
          ),
        );
    }
    return [...work.values()].sort((a, b) => a.ordinals[0]! - b.ordinals[0]!);
  }

  async function readStarts(
    gitDir: string,
    files: ReadonlyArray<{ objectSha: string }>,
  ) {
    const starts = new Map<string, Buffer>();
    let sha = "";
    let start = Buffer.alloc(0);
    await deps.git.streamBlobs(
      gitDir,
      [...new Set(files.map((file) => file.objectSha))],
      {
        blob(current) {
          sha = current;
          start = Buffer.alloc(0);
        },
        data(piece) {
          if (start.length < DETECTION_BYTES)
            start = Buffer.concat([
              start,
              piece.subarray(0, DETECTION_BYTES - start.length),
            ]);
        },
        end: () => void starts.set(sha, start),
      },
      { signal, timeoutMs: READ_TIMEOUT_MS },
    );
    return starts;
  }

  /** Links stored results; returns the contents that have none, and the symbols linked. */
  async function linkStored(work: readonly Work[]) {
    const files = work.flatMap((item) =>
      item.ordinals.map((ordinal) => ({
        ordinal,
        objectSha: item.objectSha,
        grammar: item.grammar ?? NO_GRAMMAR,
      })),
    );
    const done = new Set<number>();
    let symbols = 0;
    for (let at = 0; at < files.length; at += LINK_FILES) {
      signal.throwIfAborted();
      const linked = await store.linkExistingFiles(
        run,
        files.slice(at, at + LINK_FILES),
        deps.limits.maxFileBytes,
      );
      if (!linked) return refused();
      for (const ordinal of linked.ordinals) done.add(ordinal);
      symbols += linked.symbols;
      state.filesReused = state.filesDone = done.size;
    }
    return {
      todo: work.filter((item) => !done.has(item.ordinals[0]!)),
      symbols,
    };
  }

  async function indexContents(
    gitDir: string,
    todo: readonly Work[],
    linkedSymbols: number,
    parser: ParserSupervisor,
  ) {
    let symbols = linkedSymbols;
    let crashes = 0;
    let unsaved: Array<{ file: StoredFile; ordinals: number[] }> = [];
    let rows = 0;
    const save = async () => {
      if (unsaved.length === 0) return;
      const batch = unsaved;
      unsaved = [];
      rows = 0;
      if (!(await store.saveFiles(run, batch))) await refused();
      for (const { ordinals } of batch) state.filesDone += ordinals.length;
    };
    const keep = async (item: Work, file: FileIndex) => {
      symbols += file.symbols.length * item.ordinals.length;
      rows += file.symbols.length + file.moduleRefs.length + file.chunks.length;
      unsaved.push({
        ordinals: item.ordinals,
        file: {
          ...file,
          objectSha: item.objectSha,
          grammar: item.grammar ?? NO_GRAMMAR,
        },
      });
      if (rows >= SAVE_ROWS) await save();
    };

    /** Why a file is not parsed at all; undefined when it is. */
    const unparsed = (item: Work): FallbackReason | undefined =>
      !item.grammar
        ? "unsupported_language"
        : item.sizeBytes > deps.limits.maxFileBytes
          ? "too_large"
          : symbols >= deps.limits.maxSymbols
            ? "symbol_quota"
            : undefined;

    async function indexOne(item: Work, content: Buffer): Promise<FileIndex> {
      const skip = unparsed(item);
      if (skip) return fallbackFileIndex(content, skip);
      const outcome = await parser.parse(item.grammar!, content, signal);
      if (outcome.ok) {
        crashes = 0;
        return parsedFileIndex(content, outcome.file);
      }
      crashes = outcome.reason === "parser_crashed" ? crashes + 1 : 0;
      if (crashes >= SUSPICIOUS_CRASHES) {
        // Many files in a row: make sure the parser still works at all. If it does, they
        // really are hostile, and the run goes on with their line chunks.
        const probe = await parser.parse(
          item.grammar!,
          Buffer.from("\n"),
          signal,
        );
        if (!probe.ok) throw new ParserUnavailableError();
        crashes = 0;
      }
      return fallbackFileIndex(content, outcome.reason);
    }

    for (let at = 0; at < todo.length;) {
      signal.throwIfAborted();
      const first = todo[at]!;
      const skipped = unparsed(first);
      if (skipped && first.sizeBytes > READ_BYTES) {
        // It is not going to be parsed, so it is never held: indexed as it streams by.
        await keep(first, await indexStream(gitDir, first, skipped));
        await save();
        at += 1;
        continue;
      }
      const batch: Work[] = [];
      for (let bytes = 0; at < todo.length; at += 1) {
        const item = todo[at]!;
        bytes += item.sizeBytes;
        if (batch.length === READ_FILES || (batch.length && bytes > READ_BYTES))
          break;
        batch.push(item);
      }
      const contents = await readContents(gitDir, batch);
      for (const item of batch) {
        signal.throwIfAborted();
        await keep(item, await indexOne(item, contents.get(item.objectSha)!));
      }
      await save();
    }
  }

  async function readContents(gitDir: string, batch: readonly Work[]) {
    const sizes = new Map(
      batch.map((item) => [item.objectSha, item.sizeBytes] as const),
    );
    const contents = new Map<string, Buffer>();
    let buffer = Buffer.alloc(0);
    let filled = 0;
    await deps.git.streamBlobs(
      gitDir,
      [...sizes.keys()],
      {
        blob(sha, size) {
          // The import recorded this size; memory was planned with it.
          if (size !== sizes.get(sha))
            throw Object.assign(new Error("Unexpected blob size"), {
              code: "integrity_failed",
            });
          buffer = Buffer.allocUnsafeSlow(size);
          filled = 0;
          contents.set(sha, buffer);
        },
        data(piece) {
          filled += piece.copy(buffer, filled);
        },
        end() {},
      },
      { signal, timeoutMs: READ_TIMEOUT_MS },
    );
    return contents;
  }

  async function indexStream(
    gitDir: string,
    item: Work,
    reason: FallbackReason,
  ): Promise<FileIndex> {
    const indexer = createFallbackIndexer(item.sizeBytes, reason);
    await deps.git.streamBlobs(
      gitDir,
      [item.objectSha],
      {
        blob(_sha, size) {
          if (size !== item.sizeBytes)
            throw Object.assign(new Error("Unexpected blob size"), {
              code: "integrity_failed",
            });
        },
        data: (piece) => indexer.push(piece),
        end() {},
      },
      { signal, timeoutMs: READ_TIMEOUT_MS },
    );
    return indexer.finish();
  }
}
