import { randomBytes } from "node:crypto";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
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
import { freeBytes, restrictToOwner } from "./fs-utils.ts";
import type { GitAuth, GitRunner } from "./git.ts";
import type { GitHubMetadataResult } from "./github-metadata.ts";
import { overallPercent } from "./progress.ts";

export type ImportPhase =
  "resolving" | "cloning" | "discovering" | "publishing";
export type ImportStatusValue =
  | "queued"
  | "running"
  | "cancel_requested"
  | "succeeded"
  | "failed"
  | "cancelled";

export type RepositoryAccess =
  { mode: "anonymous" } | { mode: "connection"; connectionId: string | null };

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
    repository: {
      owner: string;
      name: string;
      canonicalUrl: string;
      storageId: string;
      /**
       * ING-002: anonymous public import, or a private import through a GitHub connection
       * (connectionId null when that connection was removed).
       */
      access?: RepositoryAccess;
      currentSnapshot: {
        id: string;
        commitSha: string;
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
    commitSha: string;
    refName: string;
    rulesVersion: number;
    workerId: string;
  }): Promise<string | null>;
  /** False when this worker no longer owns the running import (review B-6). */
  insertSnapshotFiles(
    snapshotId: string,
    files: readonly DiscoveredFile[],
    fence: { workerId: string; signal?: AbortSignal },
  ): Promise<boolean>;
  publishSnapshot(input: {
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
  }): Promise<"published" | "cancelled" | "deleting" | "lost">;
  finishImport(
    importId: string,
    workerId: string,
    outcome:
      | {
          status: "succeeded";
          commitSha: string;
          snapshotId: string | null;
          unchanged: boolean;
        }
      | { status: "failed"; code: string; message: string }
      | { status: "cancelled" },
  ): Promise<boolean>;
  requeueImport(
    importId: string,
    workerId: string,
    input: { code: string; message: string; consumeAttempt: boolean },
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
  remoteUrlFor?: (repository: { canonicalUrl: string }) => string;
  heartbeatIntervalMs?: number;
  shutdownSignal?: AbortSignal;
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
  const onShutdown = () => stop("shutdown");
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

  try {
    if (!(await deps.verifyStorage()))
      throw new ImportError("storage_unverified");
    await deps.git.checkVersion();
    const remote = deps.remoteUrlFor
      ? deps.remoteUrlFor(claimed.repository)
      : claimed.repository.canonicalUrl;
    // ING-002: a private repository is fetched with its connection's token, resolved only
    // now and kept only in this attempt's local scope. A disconnected private repository
    // is never fetched anonymously.
    const access = claimed.repository.access ?? { mode: "anonymous" as const };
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
        claimed.repository.owner,
        claimed.repository.name,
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
      claimed.repositoryId,
      metadataUpdate,
      { importId, workerId },
    );
    if (!owned) await refused();

    const current = claimed.repository.currentSnapshot;
    if (
      current &&
      current.commitSha === head.sha &&
      current.rulesVersion === RULES_VERSION &&
      (await snapshotStoragePresent(current.id))
    ) {
      await deps.store.finishImport(importId, workerId, {
        status: "succeeded",
        commitSha: head.sha,
        snapshotId: current.id,
        unchanged: true,
      });
      return { outcome: "succeeded", unchanged: true };
    }

    const freeBytesOf = deps.freeBytesOf ?? freeBytes;
    if ((await freeBytesOf(deps.storage.root)) < deps.limits.minFreeBytes)
      throw new ImportError("disk_space");

    // Phase: cloning into a private temporary directory named only from server IDs.
    state.phase = "cloning";
    state.percent = overallPercent("cloning", 0);
    const reservedRelative = `${TEMPORARY_DIRECTORY}/${importId}.${randomBytes(6).toString("hex")}`;
    const temporaryAbsolute =
      await deps.storage.reserveDirectory(reservedRelative);
    // Recorded for clean-up only once this job created it (review A-6).
    temporaryRelative = reservedRelative;
    const cloneDirectory = join(temporaryAbsolute, "repo.git");
    await deps.git.cloneBare({
      url: remote,
      branch: head.branch,
      destination: cloneDirectory,
      signal,
      timeoutMs: deps.limits.cloneTimeoutMs,
      maxBytes: deps.limits.maxCloneBytes,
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
    const pending = entries.map((entry) => {
      const classified = classifyByMetadata(entry, deps.limits.maxFileBytes);
      if (classified.needsSniff && entry.objectType === "blob")
        sniffShas.add(entry.objectSha);
      return classified;
    });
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

    // Phase: publishing. Stage rows and the directory, then swap atomically.
    state.phase = "publishing";
    state.percent = overallPercent("publishing", 0);
    const stagedId =
      (await deps.store.createStagingSnapshot({
        repositoryId: claimed.repositoryId,
        importId,
        commitSha,
        refName: head.branch,
        rulesVersion: RULES_VERSION,
        workerId,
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
      `${reservedRelative}/repo.git`,
      stagedRelative,
    );
    // Recorded for clean-up only once this job created it (review A-6).
    snapshotRelative = stagedRelative;
    await deps.storage.removeDirectoryTree(reservedRelative);
    temporaryRelative = undefined;
    if (
      !(await deps.store.insertSnapshotFiles(stagedId, files, {
        workerId,
        signal,
      }))
    )
      await refused();
    signal.throwIfAborted();

    const included = files.filter((file) => file.included);
    await flushProgress();
    publishUncertain = true;
    const published = await deps.store.publishSnapshot({
      importId,
      workerId,
      repositoryId: claimed.repositoryId,
      snapshotId: stagedId,
      refName: head.branch,
      commitSha,
      counts: {
        fileCount: files.length,
        includedCount: included.length,
        excludedCount: files.length - included.length,
        includedBytes: included.reduce(
          (total, file) => total + (file.sizeBytes ?? 0),
          0,
        ),
      },
    });
    publishUncertain = false;
    if (published === "published") {
      emit({ event: "import_published", files: files.length });
      return { outcome: "succeeded", unchanged: false };
    }
    await cleanup();
    if (published === "lost") return { outcome: "lost" };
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
      const requeued = await deps.store.requeueImport(importId, workerId, {
        code: "worker_lost",
        message:
          "The import was interrupted by a worker shutdown and will resume.",
        consumeAttempt: false,
      });
      if (requeued === "cancelled") return { outcome: "cancelled" };
      return requeued === "requeued"
        ? { outcome: "interrupted" }
        : { outcome: "lost" };
    }
    const code = errorFrom(reason instanceof ImportError ? reason : error);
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
