import { randomBytes } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ArchiveIndex } from "./archive-reader.ts";
import {
  classifyByContent,
  classifyByMetadata,
  finalizeFile,
  RULES_VERSION,
  TooManyEntriesError,
  TreeParseError,
  TreeParser,
  type DiscoveredFile,
  type ExclusionReason,
} from "./discovery.ts";
import {
  IMPORT_ERROR_MESSAGES,
  ImportError,
  importErrorCode,
  isTransientImportError,
  type ImportErrorCode,
} from "./errors.ts";
import {
  createExclusionMatcher,
  exclusionPatternsDigest,
  type ExclusionMatcher,
} from "./exclusion-patterns.ts";
import {
  directorySize,
  freeBytes,
  restrictToOwner,
  sealReadOnly,
} from "./fs-utils.ts";
import type { GitAuth, GitRunner } from "./git.ts";
import type { GitHubMetadataResult } from "./github-metadata.ts";
import { inspectLocalGitDirectory } from "./local-git.ts";
import type {
  FolderWalker,
  LocalSourceAccess,
  PinnedGitFolder,
} from "./local-source.ts";
import { mapYielding } from "./map-yielding.ts";
import { overallPercent } from "./progress.ts";
import {
  listArchive,
  listFolder,
  previewDigestOf,
  readArchiveEntry,
  sha256OfFile,
  storeSource,
  type ListedEntry,
  type SourceLimits,
  type SourceSnapshotRow,
} from "./source-import.ts";

export type ImportPhase =
  "resolving" | "cloning" | "reading" | "discovering" | "publishing";
export type ImportStatusValue =
  | "queued"
  | "running"
  | "cancel_requested"
  | "succeeded"
  | "failed"
  | "cancelled";

export type RepositoryAccess =
  { mode: "anonymous" } | { mode: "connection"; connectionId: string | null };

/** A snapshot row as the store writes it: a Git tree entry or a source entry (ING-003). */
export type SnapshotRowInput = DiscoveredFile | SourceSnapshotRow;

/** The subset of the repository store the import job needs (structurally typed). */
export type ImportJobStore = {
  claimImport(
    importId: string,
    workerId: string,
  ): Promise<{
    importId: string;
    repositoryId: string;
    attempt: number;
    maxAttempts: number;
    /** ING-003: the archive or previewed folder this import reads. */
    sourceId?: string | null;
    /** ING-003: patterns captured at request time (absent: none). */
    exclusionPatterns?: string[];
    previewDigest?: Buffer | null;
    repository: {
      /** ING-003: absent means "github" (ING-001/002 stores). */
      provider?: "github" | "archive" | "local";
      owner: string | null;
      name: string;
      canonicalUrl: string | null;
      storageId: string;
      local?: {
        path: string;
        mode: "git" | "files";
        branch: string | null;
      } | null;
      /**
       * ING-002: anonymous public import, or a private import through a GitHub connection
       * (connectionId null when that connection was removed).
       */
      access?: RepositoryAccess;
      currentSnapshot: {
        id: string;
        history?: "git" | "none";
        commitSha: string | null;
        treeSha?: string | null;
        contentDigest?: Buffer | null;
        /** Null for snapshots published before ING-003 (no patterns existed). */
        exclusionsDigest?: Buffer | null;
        rulesVersion: number;
      } | null;
    };
  } | null>;
  reportProgress(
    importId: string,
    workerId: string,
    progress: {
      phase: ImportPhase;
      percent: number;
      receivedBytes: number;
      filesDiscovered: number;
    },
  ): Promise<ImportStatusValue | null>;
  updateRepositoryMetadata(
    repositoryId: string,
    metadata: {
      defaultBranch?: string;
      description?: string | null;
      archived?: boolean | null;
      remoteSizeKb?: number | null;
      visibility?: "public" | "private" | null;
    },
    fence: { importId: string; workerId: string },
  ): Promise<boolean>;
  /** Null when this worker no longer owns the running import (review B-6). */
  createStagingSnapshot(input: {
    repositoryId: string;
    importId: string;
    commitSha: string | null;
    refName: string | null;
    rulesVersion: number;
    workerId: string;
    history?: "git" | "none";
    treeSha?: string | null;
    contentDigest?: Buffer | null;
    sourceSha256?: Buffer | null;
    exclusionsDigest?: Buffer | null;
  }): Promise<string | null>;
  /** False when this worker no longer owns the running import (review B-6). */
  insertSnapshotFiles(
    snapshotId: string,
    files: readonly SnapshotRowInput[],
    fence: { workerId: string; signal?: AbortSignal },
  ): Promise<boolean>;
  publishSnapshot(input: {
    importId: string;
    workerId: string;
    repositoryId: string;
    snapshotId: string;
    refName: string | null;
    commitSha: string | null;
    counts: {
      fileCount: number;
      includedCount: number;
      excludedCount: number;
      includedBytes: number;
    };
    storedBytes?: number | null;
    previewChanged?: boolean | null;
    maxStorageBytes?: number;
    index?: { indexerVersion: number; maxAttempts: number };
  }): Promise<
    "published" | "cancelled" | "deleting" | "lost" | "quota_exceeded"
  >;
  /** T3-02: bytes held or promised, without this import's own archive. */
  storageUsage?(importId: string): Promise<number>;
  finishImport(
    importId: string,
    workerId: string,
    outcome:
      | {
          status: "succeeded";
          commitSha: string | null;
          snapshotId: string | null;
          unchanged: boolean;
        }
      | { status: "failed"; code: string; message: string }
      | { status: "cancelled" },
  ): Promise<boolean>;
  requeueImport(
    importId: string,
    workerId: string,
    input: {
      code: string;
      message: string;
      consumeAttempt: boolean;
      /** T3-05: no job carries the import any more; it must be sent again at once. */
      awaitingSend?: boolean;
    },
  ): Promise<"requeued" | "cancelled" | "lost">;
  /** The snapshot's state, or null when the row does not exist. */
  getSnapshotState(snapshotId: string): Promise<string | null>;
  deleteSnapshotRow(snapshotId: string): Promise<void>;
};

export type RepositoryDirectoryStorage = {
  root: string;
  reserveDirectory(relativePath: string): Promise<string>;
  ensureDirectory(relativePath: string): Promise<string>;
  promoteDirectory(
    fromRelativePath: string,
    toRelativePath: string,
  ): Promise<string>;
  removeDirectoryTree(relativePath: string): Promise<void>;
  resolveDirectory(relativePath: string): Promise<string>;
  listSubdirectories(relativePath: string): Promise<string[]>;
};

export type ImportLimits = {
  cloneTimeoutMs: number;
  maxCloneBytes: number;
  minFreeBytes: number;
  maxTreeEntries: number;
  /** Cumulative bytes of all tree paths (review A-4). */
  maxTreePathBytes: number;
  maxFileBytes: number;
  /** ING-003: total included bytes an archive or folder may expand to. */
  maxSourceBytes?: number;
  maxSourceDepth?: number;
  maxArchiveRatio?: number;
  /** T3-02: the instance-wide storage quota (IMPORT_MAX_STORAGE_BYTES). */
  maxStorageBytes?: number;
};

export type ImportJobDependencies = {
  store: ImportJobStore;
  git: Pick<
    GitRunner,
    | "checkVersion"
    | "lsRemoteHead"
    | "cloneBare"
    | "resolveCommit"
    | "isBareRepository"
    | "listTree"
    | "classifyBlobs"
  > &
    Partial<
      Pick<
        GitRunner,
        | "initObjectStore"
        | "writeBlobs"
        | "makeTrees"
        | "setSnapshotTreeRef"
        | "readConfigFile"
        | "listLocalBranches"
        | "cloneLocalBare"
      >
    >;
  storage: RepositoryDirectoryStorage;
  /**
   * F-03: true only when repository storage is verified (or was just claimed) for this
   * database. Imports never write into storage another installation may own.
   */
  verifyStorage: () => Promise<boolean>;
  limits: ImportLimits;
  workerId: string;
  /** Optional REST metadata; undefined disables it (for example when a proxy is set). */
  fetchMetadata?: (
    owner: string,
    repo: string,
    signal: AbortSignal,
    auth?: GitAuth,
  ) => Promise<GitHubMetadataResult>;
  /**
   * ING-002: decrypts a connection's token just before it is needed. Throws an ImportError
   * (`credential_expired`, `credential_invalid`, `credential_unavailable`,
   * `connection_missing`). Undefined means private imports cannot run.
   */
  resolveCredential?: (connectionId: string) => Promise<GitAuth>;
  /**
   * ING-002: records that GitHub rejected a connection's token. Best effort. Review R-04:
   * it receives the token version this attempt used, so a stalled attempt cannot mark a
   * token invalid after the owner replaced it, and it is called only while this worker
   * still owns the import.
   */
  onCredentialRejected?: (
    connectionId: string,
    tokenVersion: number | undefined,
  ) => Promise<void>;
  /** TEST ONLY: maps a repository to a local fixture remote. */
  remoteUrlFor?: (repository: { canonicalUrl: string | null }) => string;
  /**
   * ING-003: the absolute path of an uploaded archive (owner-only storage). Undefined
   * means archive imports cannot run in this process.
   */
  uploadPathFor?: (sourceId: string) => Promise<string>;
  /** ING-003: the expected SHA-256 of an uploaded archive, recorded when it was received. */
  uploadSha256For?: (sourceId: string) => Promise<Buffer | null>;
  /** ING-003: configured local roots; undefined or unsupported disables local imports. */
  localSources?: LocalSourceAccess;
  /** ING-003: the start-up isolation probe's verdict for Git-backed local imports. */
  localGitSafe?: boolean;
  heartbeatIntervalMs?: number;
  /** IDX-001: publication queues the new snapshot's index in its own transaction. */
  index?: { indexerVersion: number; maxAttempts: number };
  shutdownSignal?: AbortSignal;
  /**
   * Review DB-3: called once a shutdown has requeued the import (its attempt given back),
   * before this attempt unwinds. Sends the replacement job; best effort, because start-up
   * maintenance sends it otherwise.
   */
  onInterrupted?: (importId: string) => Promise<void>;
  freeBytesOf?: (path: string) => Promise<number>;
  onEvent?: (event: Record<string, string | number | boolean>) => void;
};

export type ImportJobResult =
  | { outcome: "skipped" }
  | { outcome: "succeeded"; unchanged: boolean }
  | { outcome: "failed"; code: ImportErrorCode }
  | { outcome: "cancelled" }
  | { outcome: "requeued"; code: ImportErrorCode }
  | { outcome: "interrupted" }
  | { outcome: "lost" };

/** Total size of the pack files Git received for a clone (0 if none can be read). */
async function packBytes(gitDirectory: string): Promise<number> {
  const packDirectory = join(gitDirectory, "objects", "pack");
  try {
    let total = 0;
    for (const entry of await readdir(packDirectory, { withFileTypes: true }))
      if (entry.isFile() && entry.name.endsWith(".pack"))
        total += (await lstat(join(packDirectory, entry.name))).size;
    return total;
  } catch {
    return 0;
  }
}

export const REPOSITORIES_DIRECTORY = "repositories";
export const TEMPORARY_DIRECTORY = `${REPOSITORIES_DIRECTORY}/tmp`;

export function snapshotDirectory(storageId: string, snapshotId: string) {
  return `${REPOSITORIES_DIRECTORY}/${storageId}/${snapshotId}.git`;
}

class ImportStop extends Error {
  readonly kind: "cancelled" | "lost" | "shutdown";

  constructor(kind: "cancelled" | "lost" | "shutdown") {
    super(`Import stopped: ${kind}`);
    this.name = "ImportStop";
    this.kind = kind;
  }
}

const EMPTY_EXCLUSIONS = exclusionPatternsDigest([]);

/**
 * What an acquire step produced in the import's private temporary directory: a Git clone
 * (GitHub or a local repository) or a source-only object store (archive or folder).
 */
type Acquired =
  | {
      kind: "git";
      repositoryRelative: string;
      commitSha: string;
      branch: string;
      files: DiscoveredFile[];
    }
  | {
      kind: "source";
      repositoryRelative: string;
      treeSha: string;
      contentDigest: Buffer;
      sourceSha256: Buffer | null;
      rows: SourceSnapshotRow[];
      includedBytes: number;
      previewChanged: boolean | null;
    }
  | { kind: "unchanged"; commitSha: string | null; snapshotId: string };

function errorFrom(error: unknown): ImportErrorCode {
  if (error instanceof TooManyEntriesError) return "too_many_files";
  if (error instanceof TreeParseError) return "integrity_failed";
  return importErrorCode(error);
}

/**
 * Runs one import attempt. Safe to call for duplicate or stale deliveries: the claim is a
 * compare-and-set from `queued`, so only one worker ever runs an attempt.
 */
export async function runRepositoryImport(
  deps: ImportJobDependencies,
  importId: string,
): Promise<ImportJobResult> {
  // Review B-1: a fencing token per claim, not per process, so a stale attempt can never
  // act for a newer attempt of the same import that lands on the same worker process.
  const workerId = `${deps.workerId}:${randomBytes(8).toString("hex")}`;
  const claimed = await deps.store.claimImport(importId, workerId);
  if (!claimed) return { outcome: "skipped" };

  const emit = deps.onEvent ?? (() => undefined);
  const controller = new AbortController();
  const signal = controller.signal;
  const stop = (kind: ImportStop["kind"]) => {
    if (!signal.aborted) controller.abort(new ImportStop(kind));
  };
  /**
   * A fenced write was refused (review B-6): the import is no longer running for this
   * claim. Asks the store why, so a cancellation ends as cancelled and anything else as
   * lost ownership.
   */
  const refused = async (): Promise<never> => {
    const status = await deps.store
      .reportProgress(importId, workerId, { ...state })
      .catch(() => null);
    const kind = status === "cancel_requested" ? "cancelled" : "lost";
    stop(kind);
    throw new ImportStop(kind);
  };
  /**
   * Review DB-3: a shutdown gives the import back at once, before the unwinding, whose clean-up
   * of a large clone can outlast the worker's exit deadline. From then on this attempt no
   * longer owns the import, so every write it still tries is refused by the fencing token.
   */
  let interruption:
    Promise<"requeued" | "cancelled" | "lost" | "failed"> | undefined;
  const requeueInterrupted = async () => {
    const result = await deps.store.requeueImport(importId, workerId, {
      code: "worker_lost",
      message:
        "The import was interrupted by a worker shutdown and will resume.",
      consumeAttempt: false,
      awaitingSend: true,
    });
    if (result === "requeued")
      await deps.onInterrupted?.(importId).catch(() => undefined);
    return result;
  };
  const onShutdown = () => {
    // Already stopping for another reason (cancelled or lost): that outcome stands.
    if (signal.aborted) return;
    stop("shutdown");
    interruption = requeueInterrupted().catch(() => "failed" as const);
  };
  /** The attempt's outcome when a shutdown took the import away; undefined when none did. */
  const interruptedOutcome = async (): Promise<ImportJobResult | undefined> => {
    if (!interruption) return undefined;
    let result = await interruption;
    // The database refused the first try: once more, now that the unwinding is over.
    if (result === "failed") result = await requeueInterrupted();
    if (result === "requeued") return { outcome: "interrupted" };
    return result === "cancelled"
      ? { outcome: "cancelled" }
      : { outcome: "lost" };
  };
  if (deps.shutdownSignal?.aborted) onShutdown();
  deps.shutdownSignal?.addEventListener("abort", onShutdown, { once: true });

  const state = {
    phase: "resolving" as ImportPhase,
    percent: overallPercent("resolving", 0),
    receivedBytes: 0,
    filesDiscovered: 0,
  };
  let reporting = false;
  async function heartbeat() {
    if (reporting) return;
    reporting = true;
    try {
      const status = await deps.store.reportProgress(importId, workerId, {
        ...state,
      });
      if (status === null) stop("lost");
      else if (status === "cancel_requested") stop("cancelled");
    } catch {
      // A transient database error must not kill the import; the next tick retries.
    } finally {
      reporting = false;
    }
  }
  const ticker = setInterval(
    () => void heartbeat(),
    deps.heartbeatIntervalMs ?? 1000,
  );
  /**
   * F-04: writes the final counters before the import leaves `running`, so fast imports
   * (finished before the first heartbeat) do not keep zero counters. Waits for an in-flight
   * heartbeat; ownership is still enforced by the store's conditional update.
   */
  async function flushProgress() {
    while (reporting) await new Promise((done) => setTimeout(done, 5));
    reporting = true;
    try {
      await deps.store.reportProgress(importId, workerId, { ...state });
    } catch {
      // Counters are diagnostic; a failed flush must not change the outcome.
    } finally {
      reporting = false;
    }
  }

  let temporaryRelative: string | undefined;
  let snapshotId: string | undefined;
  let snapshotRelative: string | undefined;

  // True from the publication call until it returns a definite answer.
  let publishUncertain = false;
  // R-04: the token version the attempt used, for fencing a rejection.
  let credentialVersion: number | undefined;

  async function cleanup() {
    if (temporaryRelative)
      await deps.storage
        .removeDirectoryTree(temporaryRelative)
        .catch(() => undefined);
    if (!snapshotId) return;
    if (publishUncertain) {
      // Review A-3: a publication error can follow a COMMIT that succeeded, or one that
      // is still completing on the server, so even a "staging" state read now cannot be
      // trusted (follow-up review). Nothing is removed; maintenance's orphan-staging sweep
      // removes the snapshot later, under row locks, if it is still staging by then.
      const state = await deps.store
        .getSnapshotState(snapshotId)
        .catch(() => "unknown");
      emit({ event: "snapshot_kept_after_error", state: state ?? "missing" });
      return;
    }
    if (snapshotRelative) {
      const removed = await deps.storage
        .removeDirectoryTree(snapshotRelative)
        .then(() => true)
        .catch(() => false);
      // The row is deleted only once its directory is gone, so storage never outlives
      // every row that refers to it.
      if (!removed) return;
    }
    await deps.store.deleteSnapshotRow(snapshotId).catch(() => undefined);
  }

  /**
   * Review A-3: the unchanged short-circuit is taken only when the current snapshot's
   * storage is really there. A missing or damaged directory is rebuilt by a full import.
   */
  async function snapshotStoragePresent(currentSnapshotId: string) {
    try {
      const directory = await deps.storage.resolveDirectory(
        snapshotDirectory(claimed!.repository.storageId, currentSnapshotId),
      );
      if (await deps.git.isBareRepository(directory)) return true;
    } catch {
      // Missing or unreadable: fall through.
    }
    emit({ event: "snapshot_storage_missing" });
    return false;
  }

  const provider = claimed.repository.provider ?? "github";
  const patterns = claimed.exclusionPatterns ?? [];
  // ING-003 (Q6): add-only patterns captured when the import was requested.
  const matcher: ExclusionMatcher | undefined = patterns.length
    ? createExclusionMatcher(patterns)
    : undefined;
  const exclusionsDigest = exclusionPatternsDigest(patterns);
  const freeBytesOf = deps.freeBytesOf ?? freeBytes;
  let reservedRelative: string | undefined;

  /** A private temporary directory named only from server IDs (review A-6). */
  async function reserveTemporary() {
    const relative = `${TEMPORARY_DIRECTORY}/${importId}.${randomBytes(6).toString("hex")}`;
    const absolute = await deps.storage.reserveDirectory(relative);
    // Recorded for clean-up only once this job created it (review A-6).
    temporaryRelative = relative;
    reservedRelative = relative;
    return absolute;
  }

  /** T3-02: set when a byte cap was lowered to the quota, so exceeding it is a quota error. */
  let quotaBound = false;

  /** Storage left under the quota (Infinity without one). */
  async function quotaLeft(): Promise<number> {
    if (deps.limits.maxStorageBytes === undefined || !deps.store.storageUsage)
      return Number.POSITIVE_INFINITY;
    return (
      deps.limits.maxStorageBytes - (await deps.store.storageUsage(importId))
    );
  }

  /** Free disk above the floor, and room under the quota; returns the quota left. */
  async function requireFreeSpace(): Promise<number> {
    if ((await freeBytesOf(deps.storage.root)) < deps.limits.minFreeBytes)
      throw new ImportError("disk_space");
    const left = await quotaLeft();
    if (left <= 0) throw new ImportError("storage_quota");
    return left;
  }

  /** A byte limit, lowered to the quota left when that is smaller. */
  function capByQuota(limit: number, left: number): number {
    if (left < limit) {
      quotaBound = true;
      return Math.max(1, Math.floor(left));
    }
    return limit;
  }

  /** The current snapshot is reused when nothing that decides its content changed. */
  function sameExclusions(digest: Buffer | null | undefined) {
    return (digest ?? EMPTY_EXCLUSIONS).equals(exclusionsDigest);
  }

  /** Discovery over a Git commit's tree (GitHub and local Git-backed imports). */
  async function discoverGitTree(cloneDirectory: string, commitSha: string) {
    state.phase = "discovering";
    state.percent = overallPercent("discovering", 0);
    // Review A-4: the tree is parsed while Git streams it and blobs are classified one by
    // one, so memory is bounded by the entry and cumulative path-byte limits, not by the
    // size of Git's output or of the blobs.
    const parser = new TreeParser(
      {
        maxEntries: deps.limits.maxTreeEntries,
        maxPathBytes: deps.limits.maxTreePathBytes,
      },
      (count) => {
        state.filesDiscovered = count;
      },
    );
    await deps.git.listTree(cloneDirectory, commitSha, {
      signal,
      maxOutputBytes:
        deps.limits.maxTreeEntries * 128 + deps.limits.maxTreePathBytes,
      timeoutMs: 120_000,
      onChunk: (chunk) => parser.push(chunk),
    });
    const entries = parser.finish();
    state.filesDiscovered = entries.length;
    signal.throwIfAborted();
    const sniffShas = new Set<string>();
    const classify = (entry: (typeof entries)[number]) => {
      const classified = classifyByMetadata(
        entry,
        deps.limits.maxFileBytes,
        matcher,
      );
      if (classified.needsSniff && entry.objectType === "blob")
        sniffShas.add(entry.objectSha);
      return classified;
    };
    // The names are the repository's: many deep ones must not hold up heartbeats.
    const pending = await mapYielding(entries, classify, signal);
    const contentReasons = await deps.git.classifyBlobs(
      cloneDirectory,
      [...sniffShas],
      classifyByContent,
      {
        signal,
        timeoutMs: 300_000,
        onBlob: (count) => {
          state.percent = overallPercent(
            "discovering",
            sniffShas.size ? (count / sniffShas.size) * 100 : 100,
          );
        },
      },
    );
    const files: DiscoveredFile[] = new Array(entries.length);
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const item = pending[index]!;
      let reason: ExclusionReason | null = item.reason;
      if (item.needsSniff) {
        const content = contentReasons.get(entry.objectSha);
        if (content === undefined) throw new ImportError("integrity_failed");
        reason = content;
      }
      files[index] = finalizeFile(entry, item.decoded, reason, item.language);
    }
    signal.throwIfAborted();
    return files;
  }

  /** ING-001/002: a GitHub repository, public or through a connection. */
  async function acquireGitHub(): Promise<Acquired> {
    const remote = deps.remoteUrlFor
      ? deps.remoteUrlFor(claimed!.repository)
      : claimed!.repository.canonicalUrl;
    if (!remote || !claimed!.repository.owner)
      throw new ImportError("internal");
    // ING-002: a private repository is fetched with its connection's token, resolved only
    // now and kept only in this attempt's local scope. A disconnected private repository
    // is never fetched anonymously.
    const access = claimed!.repository.access ?? { mode: "anonymous" as const };
    let auth: GitAuth | undefined;
    if (access.mode === "connection") {
      if (!access.connectionId) throw new ImportError("connection_missing");
      if (!deps.resolveCredential)
        throw new ImportError("credential_unavailable");
      auth = await deps.resolveCredential(access.connectionId);
      credentialVersion = auth.tokenVersion;
    }
    const head = await deps.git.lsRemoteHead(remote, {
      signal,
      timeoutMs: 60_000,
      auth,
    });
    signal.throwIfAborted();

    const metadataUpdate: Parameters<
      ImportJobStore["updateRepositoryMetadata"]
    >[1] = {
      defaultBranch: head.branch,
    };
    if (deps.fetchMetadata) {
      const metadata = await deps.fetchMetadata(
        claimed!.repository.owner,
        claimed!.repository.name,
        signal,
        auth,
      );
      if (metadata.status === "ok") {
        metadataUpdate.visibility = metadata.metadata.visibility;
        metadataUpdate.description = metadata.metadata.description;
        metadataUpdate.archived = metadata.metadata.archived;
        metadataUpdate.remoteSizeKb = metadata.metadata.sizeKb;
        if (
          metadata.metadata.sizeKb !== null &&
          metadata.metadata.sizeKb * 1024 > deps.limits.maxCloneBytes
        )
          throw new ImportError("too_large");
      } else emit({ event: "metadata_unavailable", reason: metadata.reason });
    }
    const owned = await deps.store.updateRepositoryMetadata(
      claimed!.repositoryId,
      metadataUpdate,
      { importId, workerId },
    );
    if (!owned) await refused();

    const current = claimed!.repository.currentSnapshot;
    if (
      current &&
      current.commitSha === head.sha &&
      current.rulesVersion === RULES_VERSION &&
      sameExclusions(current.exclusionsDigest) &&
      (await snapshotStoragePresent(current.id))
    )
      return { kind: "unchanged", commitSha: head.sha, snapshotId: current.id };

    const cloneQuotaLeft = await requireFreeSpace();
    // Phase: cloning into a private temporary directory named only from server IDs.
    state.phase = "cloning";
    state.percent = overallPercent("cloning", 0);
    const temporaryAbsolute = await reserveTemporary();
    const cloneDirectory = join(temporaryAbsolute, "repo.git");
    await deps.git.cloneBare({
      url: remote,
      branch: head.branch,
      destination: cloneDirectory,
      signal,
      timeoutMs: deps.limits.cloneTimeoutMs,
      maxBytes: capByQuota(deps.limits.maxCloneBytes, cloneQuotaLeft),
      // Review A-5: free space is re-checked while cloning, so concurrent imports cannot
      // run the disk below the floor between the start check and the end of the clone.
      hasFreeSpace: async () =>
        (await freeBytesOf(deps.storage.root)) >= deps.limits.minFreeBytes,
      onProgress: (progress) => {
        state.percent = overallPercent("cloning", progress.percent);
        state.receivedBytes = progress.receivedBytes;
      },
      auth,
    });
    const commitSha = await deps.git.resolveCommit(
      cloneDirectory,
      head.branch,
      signal,
    );
    if (commitSha !== head.sha) throw new ImportError("ref_changed");
    if (!(await deps.git.isBareRepository(cloneDirectory)))
      throw new ImportError("integrity_failed");
    // Transports that print no byte counts (local remotes, tiny packs): use the pack size.
    state.receivedBytes = Math.max(
      state.receivedBytes,
      await packBytes(cloneDirectory),
    );
    await restrictToOwner(temporaryAbsolute);
    // Phase: discovery from the immutable commit's tree (no working tree exists).
    const files = await discoverGitTree(cloneDirectory, commitSha);
    return {
      kind: "git",
      repositoryRelative: `${reservedRelative}/repo.git`,
      commitSha,
      branch: head.branch,
      files,
    };
  }

  /** The selected folder, still inside a configured root (ING-003 Q3). */
  async function resolveLocalFolder() {
    const local = claimed!.repository.local;
    if (!local) throw new ImportError("internal");
    const access = deps.localSources;
    if (!access || !access.support.supported || access.roots.length === 0)
      throw new ImportError("source_unavailable");
    const selection = await access.resolveSelection(local.path);
    // The stored path is a real path: anything else means the folder moved or a link
    // appeared where it was.
    if (!selection || selection.realPath !== local.path)
      throw new ImportError("source_missing");
    return { local, access };
  }

  /** ING-003 (Q4): a local repository through upload-pack, after its .git was inspected. */
  async function acquireLocalGit(): Promise<Acquired> {
    const { local, access } = await resolveLocalFolder();
    if (!deps.localGitSafe) throw new ImportError("local_git_unsafe");
    // Review LOC-2: the repository that was inspected is the one that is listed and cloned.
    // Git opens it by path, so its identity is checked around every use. A swap that is
    // undone again within one Git command is not detected (ADR 0009).
    const pinned = await access.pinGitFolder(local.path);
    try {
      return await acquirePinnedGit(local, pinned);
    } finally {
      await pinned.close();
    }
  }

  async function acquirePinnedGit(
    local: { path: string; branch: string | null },
    pinned: PinnedGitFolder,
  ): Promise<Acquired> {
    const git = deps.git;
    const { readConfigFile } = git;
    if (!readConfigFile || !git.listLocalBranches || !git.cloneLocalBare)
      throw new ImportError("source_unavailable");
    const inspect = async () => {
      await pinned.verify();
      await inspectLocalGitDirectory(local.path, { readConfigFile }, signal);
      await pinned.verify();
    };
    await inspect();
    const listed = await git.listLocalBranches(local.path, {
      signal,
      maxBranches: 1000,
    });
    await pinned.verify();
    const branchName = local.branch ?? listed.head;
    const branch = listed.branches.find((item) => item.name === branchName);
    if (!branch) throw new ImportError("empty_repository");
    const owned = await deps.store.updateRepositoryMetadata(
      claimed!.repositoryId,
      { defaultBranch: branch.name },
      { importId, workerId },
    );
    if (!owned) await refused();
    const current = claimed!.repository.currentSnapshot;
    if (
      current &&
      current.history !== "none" &&
      current.commitSha === branch.sha &&
      current.rulesVersion === RULES_VERSION &&
      sameExclusions(current.exclusionsDigest) &&
      (await snapshotStoragePresent(current.id))
    )
      return {
        kind: "unchanged",
        commitSha: branch.sha,
        snapshotId: current.id,
      };

    const localQuotaLeft = await requireFreeSpace();
    state.phase = "cloning";
    state.percent = overallPercent("cloning", 0);
    const temporaryAbsolute = await reserveTemporary();
    const cloneDirectory = join(temporaryAbsolute, "repo.git");
    await git.cloneLocalBare({
      realPath: local.path,
      branch: branch.name,
      destination: cloneDirectory,
      signal,
      timeoutMs: deps.limits.cloneTimeoutMs,
      maxBytes: capByQuota(deps.limits.maxCloneBytes, localQuotaLeft),
      hasFreeSpace: async () =>
        (await freeBytesOf(deps.storage.root)) >= deps.limits.minFreeBytes,
    });
    // Inspected again: nothing added to .git meanwhile (alternates, configuration, links)
    // could have taken part in the clone unnoticed.
    await inspect();
    const commitSha = await deps.git.resolveCommit(
      cloneDirectory,
      branch.name,
      signal,
    );
    // Q12: the branch moved while it was read: retried.
    if (commitSha !== branch.sha) throw new ImportError("source_changed");
    if (!(await deps.git.isBareRepository(cloneDirectory)))
      throw new ImportError("integrity_failed");
    state.receivedBytes = await packBytes(cloneDirectory);
    await restrictToOwner(temporaryAbsolute);
    const files = await discoverGitTree(cloneDirectory, commitSha);
    return {
      kind: "git",
      repositoryRelative: `${reservedRelative}/repo.git`,
      commitSha,
      branch: branch.name,
      files,
    };
  }

  /** ING-003: an uploaded archive or a folder without Git, as a source-only snapshot. */
  async function acquireSource(): Promise<Acquired> {
    const git = deps.git;
    if (
      !git.initObjectStore ||
      !git.writeBlobs ||
      !git.makeTrees ||
      !git.setSnapshotTreeRef
    )
      throw new ImportError("source_unavailable");
    const owned = await deps.store.updateRepositoryMetadata(
      claimed!.repositoryId,
      {},
      { importId, workerId },
    );
    if (!owned) await refused();
    const limits: SourceLimits = {
      maxEntries: deps.limits.maxTreeEntries,
      maxPathBytes: deps.limits.maxTreePathBytes,
      maxDepth: deps.limits.maxSourceDepth ?? 64,
      maxFileBytes: deps.limits.maxFileBytes,
      // T3-02: what an archive or folder may add is bounded by the quota left, too.
      maxSourceBytes: capByQuota(
        deps.limits.maxSourceBytes ?? deps.limits.maxCloneBytes,
        await requireFreeSpace(),
      ),
      maxArchiveRatio: deps.limits.maxArchiveRatio,
    };
    state.phase = "reading";
    state.percent = overallPercent("reading", 0);
    let entries: ListedEntry[];
    let archive: ArchiveIndex | undefined;
    let walker: FolderWalker | undefined;
    let sourceSha256: Buffer | null = null;
    try {
      if (provider === "archive") {
        if (!claimed!.sourceId || !deps.uploadPathFor || !deps.uploadSha256For)
          throw new ImportError("upload_missing");
        const path = await deps.uploadPathFor(claimed!.sourceId).catch(() => {
          throw new ImportError("upload_missing");
        });
        const expected = await deps.uploadSha256For(claimed!.sourceId);
        const actual = await sha256OfFile(path, signal).catch(
          (error: unknown) => {
            if (signal.aborted) throw error;
            throw new ImportError("upload_missing");
          },
        );
        // The archive read is the archive that was received and previewed.
        if (!expected || !expected.equals(actual))
          throw new ImportError("upload_missing");
        sourceSha256 = actual;
        const listed = await listArchive(path, limits, matcher, signal);
        entries = listed.entries;
        archive = listed.archive;
      } else {
        const { access } = await resolveLocalFolder();
        walker = await access.openWalker(claimed!.repository.local!.path);
        entries = await listFolder(walker, limits, matcher, {
          signal,
          onCount: (count) => {
            state.filesDiscovered = count;
          },
        });
      }
      state.filesDiscovered = entries.length;
      signal.throwIfAborted();
      // Owner correction: what is published is compared with what was previewed.
      const previewChanged = claimed!.previewDigest
        ? !previewDigestOf(entries, exclusionsDigest).equals(
            claimed!.previewDigest,
          )
        : null;
      if (previewChanged) emit({ event: "preview_changed" });

      await requireFreeSpace();
      const temporaryAbsolute = await reserveTemporary();
      const storeDirectory = join(temporaryAbsolute, "repo.git");
      await git.initObjectStore(storeDirectory, signal);
      const openArchive = archive;
      const openWalker = walker;
      const stored = await storeSource({
        git: {
          writeBlobs: git.writeBlobs,
          makeTrees: git.makeTrees,
          setSnapshotTreeRef: git.setSnapshotTreeRef,
        },
        gitDir: storeDirectory,
        entries,
        limits,
        signal,
        read: (entry) => {
          if (openArchive && entry.archiveEntry)
            return readArchiveEntry(
              openArchive,
              entry.archiveEntry,
              deps.limits.maxFileBytes,
              signal,
            );
          if (openWalker && entry.folderEntry)
            return openWalker.readFile(
              entry.folderEntry,
              deps.limits.maxFileBytes,
            );
          throw new ImportError("internal");
        },
        onProgress: (done, total, bytes) => {
          state.percent = overallPercent(
            "reading",
            total ? (done / total) * 100 : 100,
          );
          state.receivedBytes = bytes;
        },
      });
      // A folder must still be the folder that was walked (Q12: otherwise retried).
      if (openWalker) await openWalker.verifyRoot();
      await restrictToOwner(temporaryAbsolute);
      if (!(await deps.git.isBareRepository(storeDirectory)))
        throw new ImportError("integrity_failed");

      const current = claimed!.repository.currentSnapshot;
      if (
        current &&
        current.history === "none" &&
        current.contentDigest &&
        current.contentDigest.equals(stored.contentDigest) &&
        current.rulesVersion === RULES_VERSION &&
        sameExclusions(current.exclusionsDigest) &&
        (await snapshotStoragePresent(current.id))
      )
        return { kind: "unchanged", commitSha: null, snapshotId: current.id };
      return {
        kind: "source",
        repositoryRelative: `${reservedRelative}/repo.git`,
        treeSha: stored.treeSha,
        contentDigest: stored.contentDigest,
        sourceSha256,
        rows: stored.rows,
        includedBytes: stored.includedBytes,
        previewChanged,
      };
    } finally {
      archive?.close();
      await walker?.close();
    }
  }

  try {
    if (!(await deps.verifyStorage()))
      throw new ImportError("storage_unverified");
    await deps.git.checkVersion();

    const acquired =
      provider === "github"
        ? await acquireGitHub()
        : provider === "local" && claimed.repository.local?.mode === "git"
          ? await acquireLocalGit()
          : await acquireSource();

    if (acquired.kind === "unchanged") {
      // A source import has already read into a temporary store: it is not needed.
      await cleanup();
      const finished = await deps.store.finishImport(importId, workerId, {
        status: "succeeded",
        commitSha: acquired.commitSha,
        snapshotId: acquired.snapshotId,
        unchanged: true,
      });
      if (!finished) return (await interruptedOutcome()) ?? { outcome: "lost" };
      return { outcome: "succeeded", unchanged: true };
    }

    // Phase: publishing. Stage rows and the directory, then swap atomically.
    state.phase = "publishing";
    state.percent = overallPercent("publishing", 0);
    const git = acquired.kind === "git";
    const stagedId =
      (await deps.store.createStagingSnapshot({
        repositoryId: claimed.repositoryId,
        importId,
        commitSha: git ? acquired.commitSha : null,
        refName: git ? acquired.branch : null,
        rulesVersion: RULES_VERSION,
        workerId,
        history: git ? "git" : "none",
        treeSha: git ? null : acquired.treeSha,
        contentDigest: git ? null : acquired.contentDigest,
        sourceSha256: git ? null : acquired.sourceSha256,
        exclusionsDigest,
      })) ?? (await refused());
    snapshotId = stagedId;
    const stagedRelative = snapshotDirectory(
      claimed.repository.storageId,
      stagedId,
    );
    await deps.storage.ensureDirectory(
      `${REPOSITORIES_DIRECTORY}/${claimed.repository.storageId}`,
    );
    await deps.storage.promoteDirectory(
      acquired.repositoryRelative,
      stagedRelative,
    );
    // Recorded for clean-up only once this job created it (review A-6).
    snapshotRelative = stagedRelative;
    await deps.storage.removeDirectoryTree(reservedRelative!);
    temporaryRelative = undefined;
    const files: readonly SnapshotRowInput[] = git
      ? acquired.files
      : acquired.rows;
    if (
      !(await deps.store.insertSnapshotFiles(stagedId, files, {
        workerId,
        signal,
      }))
    )
      await refused();
    signal.throwIfAborted();

    const stagedAbsolute = await deps.storage.resolveDirectory(stagedRelative);
    const storedBytes = await directorySize(stagedAbsolute).catch(() => null);
    // Plan 5.7: nothing writes to a snapshot once it is complete; it is published read-only.
    await sealReadOnly(stagedAbsolute);
    let includedCount = 0;
    let includedBytes = 0;
    for (const file of files)
      if (file.included) {
        includedCount += 1;
        includedBytes += file.sizeBytes ?? 0;
      }
    await flushProgress();
    publishUncertain = true;
    const published = await deps.store.publishSnapshot({
      importId,
      workerId,
      repositoryId: claimed.repositoryId,
      snapshotId: stagedId,
      refName: git ? acquired.branch : null,
      commitSha: git ? acquired.commitSha : null,
      counts: {
        fileCount: files.length,
        includedCount,
        excludedCount: files.length - includedCount,
        includedBytes,
      },
      storedBytes,
      previewChanged: git ? null : acquired.previewChanged,
      maxStorageBytes: deps.limits.maxStorageBytes,
      ...(deps.index ? { index: deps.index } : {}),
    });
    publishUncertain = false;
    if (published === "published") {
      emit({ event: "import_published", files: files.length });
      return { outcome: "succeeded", unchanged: false };
    }
    await cleanup();
    if (published === "lost")
      return (await interruptedOutcome()) ?? { outcome: "lost" };
    if (published === "quota_exceeded") throw new ImportError("storage_quota");
    await deps.store.finishImport(importId, workerId, {
      status: "cancelled",
    });
    return { outcome: "cancelled" };
  } catch (error) {
    await cleanup();
    await flushProgress();
    const reason = signal.aborted ? signal.reason : undefined;
    if (reason instanceof ImportStop) {
      if (reason.kind === "lost") return { outcome: "lost" };
      if (reason.kind === "cancelled") {
        await deps.store.finishImport(importId, workerId, {
          status: "cancelled",
        });
        return { outcome: "cancelled" };
      }
      return (await interruptedOutcome()) ?? { outcome: "lost" };
    }
    let code = errorFrom(reason instanceof ImportError ? reason : error);
    // T3-02: a byte cap lowered to the quota was hit: report the quota, not the size.
    if (code === "too_large" && quotaBound) code = "storage_quota";
    emit({ event: "import_failed", code });
    const failedAccess = claimed.repository.access;
    // R-04: record a rejected token only while this worker still owns the import (the
    // requeue or finish below confirms that) and only for the token version it used.
    const rejectCredential = async () => {
      if (
        code === "credential_invalid" &&
        failedAccess?.mode === "connection" &&
        failedAccess.connectionId &&
        deps.onCredentialRejected
      )
        await deps
          .onCredentialRejected(failedAccess.connectionId, credentialVersion)
          .catch(() => undefined);
    };
    if (isTransientImportError(code) && claimed.attempt < claimed.maxAttempts) {
      const requeued = await deps.store.requeueImport(importId, workerId, {
        code,
        message: IMPORT_ERROR_MESSAGES[code],
        consumeAttempt: true,
      });
      if (requeued === "requeued") return { outcome: "requeued", code };
      return requeued === "cancelled"
        ? { outcome: "cancelled" }
        : { outcome: "lost" };
    }
    const finished = await deps.store.finishImport(importId, workerId, {
      status: "failed",
      code,
      message: IMPORT_ERROR_MESSAGES[code],
    });
    if (!finished) return { outcome: "lost" };
    await rejectCredential();
    return { outcome: "failed", code };
  } finally {
    clearInterval(ticker);
    deps.shutdownSignal?.removeEventListener("abort", onShutdown);
  }
}
