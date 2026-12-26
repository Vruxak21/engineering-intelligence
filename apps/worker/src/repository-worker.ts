import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, resolve } from "node:path";
import type { ImportEnv, IndexEnv, SecurityEnv } from "@local/config";
import {
  createCodeIndexStore,
  createGitHubConnectionStore,
  createImportSourceStore,
  createRepositoryPool,
  createRepositoryStore,
  type RepositoryStore,
} from "@local/database";
import {
  createCredentialVault,
  createGitRunner,
  createProcessGuard,
  DeletionBlockedError,
  isOwnershipVerified,
  StorageOwnershipError,
  verifyStorageOwnership,
  type StorageOwnership,
  fetchGitHubMetadata,
  runRepositoryDeletion,
  runRepositoryImport,
  runRepositoryMaintenance,
  REPOSITORIES_DIRECTORY,
  type ImportJobDependencies,
  createLocalSourceAccess,
  parseLocalRoots,
  probeLocalGitIsolation,
  runSourceInspection,
  runSourceMaintenance,
  releaseSourceArchives,
  uploadPath,
  type LocalSourceAccess,
  resolveGitBinary,
  GIT_MINIMUM_DESCRIPTION,
  ImportError,
  snapshotDirectory,
} from "@local/ingestion";
import {
  createParserSupervisor,
  INDEXER_VERSION,
  runSnapshotIndex,
  type IndexJobDependencies,
} from "@local/indexing";
import {
  createRepositoryJobQueue,
  type RepositoryJobQueue,
} from "@local/queue";
import { loadSecretFile, type LocalStorage } from "@local/storage";

/**
 * T3-05 / review DB-3: the shutdown budget. Running handlers get this long to unwind, then
 * pg-boss this long to stop; both, plus closing the pools, fit in the process's 4.5 s
 * cleanup deadline (apps/worker/src/main.ts). An interrupted import is requeued at the start
 * of the shutdown, so running out of this budget costs only its clean-up, which start-up
 * maintenance finishes.
 */
export const SHUTDOWN_HANDLER_GRACE_MS = 2_500;
export const SHUTDOWN_QUEUE_STOP_MS = 1_000;
/** An index that failed for a reason outside the snapshot is tried again after this long. */
const RETRY_FAILED_INDEXES_MS = 60 * 60_000;

function log(event: Record<string, string | number | boolean>) {
  console.info(JSON.stringify({ service: "worker", ...event }));
}

/** IDX-001: stored results removed per transaction. */
const CLEAN_UP_BATCH = 500;

const pickLeases = (store: RepositoryStore) => ({
  acquireSnapshotLease: store.acquireSnapshotLease,
  renewSnapshotLease: store.renewSnapshotLease,
  releaseSnapshotLease: store.releaseSnapshotLease,
});

/** Sends an import's replacement job during a shutdown; false when that did not succeed. */
export async function handOverImport(
  jobs: {
    sendImport(importId: string): Promise<unknown>;
    markEnqueued(importId: string): Promise<unknown>;
  },
  importId: string,
): Promise<boolean> {
  try {
    await jobs.sendImport(importId);
    await jobs.markEnqueued(importId);
    log({ event: "import_handed_over" });
    return true;
  } catch {
    log({ event: "import_handover_deferred" });
    return false;
  }
}

export type RepositoryWorker = {
  /** Logs the storage ownership found at start; called after the "ready" line. */
  reportStartup(): void;
  /** Interrupts running imports (they requeue without using an attempt) and stops timers. */
  interrupt(): void;
  close(): Promise<void>;
};

export async function startRepositoryWorker(input: {
  databaseUrl: string;
  queueDatabaseUrl: string;
  storage: LocalStorage;
  settings: ImportEnv;
  /** IDX-001: limits of the code index. */
  indexSettings: IndexEnv;
  /** ING-002: key-file location and test-only endpoints. */
  security: SecurityEnv;
  /** Base for relative key-file paths (the repository root). */
  repositoryRoot: string;
  workerId: string;
  isStopped: () => boolean;
}): Promise<RepositoryWorker> {
  const { settings, indexSettings, storage } = input;
  const pool = createRepositoryPool(input.databaseUrl, {
    max: Math.max(3, settings.IMPORT_CONCURRENCY + 2),
    statementTimeoutMs: 120_000,
  });
  const store: RepositoryStore = createRepositoryStore(pool);
  const connections = createGitHubConnectionStore(pool);
  const codeIndex = createCodeIndexStore(pool);
  /** What a new snapshot's index is queued with. */
  const indexRequest = {
    indexerVersion: INDEXER_VERSION,
    maxAttempts: indexSettings.INDEX_MAX_ATTEMPTS,
  };
  const { security } = input;
  const credentialKeyPath = isAbsolute(security.credentialKeyFile)
    ? security.credentialKeyFile
    : resolve(input.repositoryRoot, security.credentialKeyFile);
  // The worker only decrypts: it never creates a key (create is always false here).
  const vault = createCredentialVault({
    loadKey: () => loadSecretFile(credentialKeyPath, { create: false }),
    store: connections,
    installationId: () => store.getInstallationId(),
  });
  let jobs: RepositoryJobQueue | undefined;
  const shutdown = new AbortController();
  /** Settles once no queue fetches jobs any more and the running handlers returned. */
  let workersStopped: Promise<void> | undefined;
  const beginShutdown = () => {
    // Fetching stops first, so this worker cannot fetch the job an interruption sends.
    workersStopped ??= jobs
      ?.stopWorkers(SHUTDOWN_HANDLER_GRACE_MS)
      .catch(() => undefined);
    shutdown.abort();
    if (maintenanceTimer) clearInterval(maintenanceTimer);
  };
  let maintenanceTimer: NodeJS.Timeout | undefined;
  let startupOwnership: StorageOwnership | undefined;
  let startupProcessGuard: string | undefined;
  const sources = createImportSourceStore(pool);
  let startupLocal: Record<string, string | number | boolean> | undefined;
  let startupGit: Record<string, string> | undefined;

  try {
    jobs = await createRepositoryJobQueue({
      connectionString: input.queueDatabaseUrl,
      importExpireSeconds:
        Math.ceil(settings.IMPORT_CLONE_TIMEOUT_MS / 1000) + 900,
      maxPoolConnections: 3,
      role: "worker",
    });
    const queue = jobs;

    const gitHome = await storage.ensureDirectory(
      `${REPOSITORIES_DIRECTORY}/git-home`,
    );
    await storage.ensureDirectory(`${REPOSITORIES_DIRECTORY}/tmp`);
    const binary = resolveGitBinary(settings.GIT_BINARY);
    const git = binary
      ? createGitRunner({
          binary,
          homeDirectory: gitHome,
          httpsProxy: settings.IMPORT_HTTPS_PROXY,
          niceness: 10,
          // TEST ONLY (EI_TEST_MODE=1): clone from a loopback fake Git server.
          allowLoopbackHttpRemotesForTests:
            security.testGitRemoteOrigin !== undefined,
        })
      : undefined;
    // Reported once at the start: otherwise imports and indexes fail for no visible reason.
    if (!git) startupGit = { event: "git_unavailable" };
    await git?.checkVersion().catch((error: unknown) => {
      startupGit =
        error instanceof ImportError && error.code === "git_unsupported"
          ? {
              event: "git_unsupported",
              found: error.gitVersion ?? "unknown",
              required: GIT_MINIMUM_DESCRIPTION,
            }
          : { event: "git_unavailable" };
    });
    await storage.ensureDirectory(`${REPOSITORIES_DIRECTORY}/uploads`);

    // ING-003 (Q3): local folders only under configured roots, only where links in any
    // path component can be refused, and never Revfolio's own data or keys.
    const configuredRoots = parseLocalRoots(settings.IMPORT_LOCAL_ROOTS);
    let localSources: LocalSourceAccess | undefined;
    let localGitSafe = false;
    if (configuredRoots.length > 0) {
      localSources = await createLocalSourceAccess({
        roots: configuredRoots,
        protectedPaths: [
          storage.root,
          resolve(input.repositoryRoot, ".local"),
          dirname(credentialKeyPath),
          isAbsolute(security.accessKeyFile)
            ? dirname(security.accessKeyFile)
            : dirname(resolve(input.repositoryRoot, security.accessKeyFile)),
        ],
      });
      // Owner correction: Git-backed local import only when the hostile-repository probe
      // shows that this Git runs none of a repository's programs.
      const isolation = git
        ? await probeLocalGitIsolation(git)
        : { safe: false as const, reason: "git_unavailable" };
      localGitSafe = isolation.safe;
      startupLocal = {
        event: "local_sources",
        roots: localSources.roots.length,
        supported: localSources.support.supported,
        ...(localSources.refusedRoots.length > 0
          ? { refused_roots: localSources.refusedRoots.join(",") }
          : {}),
        git: isolation.safe ? "isolated" : `disabled:${isolation.reason}`,
      };
    }

    // F-02/F-03 guards for every destructive storage operation.
    const processes = createProcessGuard();
    const ownership = async () =>
      verifyStorageOwnership(
        storage,
        await store.getStorageIdentity().catch(() => null),
      );
    startupOwnership = await ownership();
    // Review A-2/A-8: report up front when process checks cannot work here, since every
    // clean-up and deletion would then wait.
    startupProcessGuard = await processes
      .diagnose(await storage.ensureDirectory("repositories"))
      .catch(() => "process_table_unavailable" as const);

    const handOver = (importId: string) =>
      handOverImport(
        {
          sendImport: (id) => queue.sendImport(id),
          markEnqueued: (id) => store.markEnqueued(id),
        },
        importId,
      );
    const useMetadata =
      settings.IMPORT_GITHUB_METADATA && !settings.IMPORT_HTTPS_PROXY;
    const importDependencies: ImportJobDependencies | undefined = git
      ? {
          // T3-02: the quota counts every snapshot and kept archive.
          store: {
            ...store,
            storageUsage: (importId: string) => sources.storageUsage(importId),
          },
          git,
          storage,
          verifyStorage: async () => isOwnershipVerified(await ownership()),
          workerId: input.workerId,
          limits: {
            cloneTimeoutMs: settings.IMPORT_CLONE_TIMEOUT_MS,
            maxCloneBytes: settings.IMPORT_MAX_CLONE_BYTES,
            minFreeBytes: settings.IMPORT_MIN_FREE_BYTES,
            maxTreeEntries: settings.IMPORT_MAX_TREE_ENTRIES,
            maxTreePathBytes: settings.IMPORT_MAX_TREE_PATH_BYTES,
            maxFileBytes: settings.IMPORT_MAX_FILE_BYTES,
            maxSourceBytes: settings.IMPORT_MAX_EXPANDED_BYTES,
            maxArchiveRatio: settings.IMPORT_MAX_ARCHIVE_RATIO,
            maxStorageBytes: settings.IMPORT_MAX_STORAGE_BYTES,
          },
          uploadPathFor: (sourceId) => uploadPath(storage, sourceId),
          uploadSha256For: (sourceId) => sources.getUploadDigest(sourceId),
          localSources,
          localGitSafe,
          fetchMetadata: useMetadata
            ? (owner, repo, signal, auth) =>
                fetchGitHubMetadata(owner, repo, {
                  signal,
                  token: auth?.token,
                  apiOrigin: security.testGitHubApiOrigin,
                })
            : undefined,
          // ING-002: the token is decrypted just before Git or REST needs it.
          resolveCredential: async (connectionId) => {
            const secret = await vault.decrypt(connectionId);
            return { token: secret.token, tokenVersion: secret.tokenVersion };
          },
          // R-04: fenced by the token version the attempt used.
          onCredentialRejected: async (connectionId, tokenVersion) => {
            await connections.markInvalid(connectionId, tokenVersion);
          },
          remoteUrlFor: security.testGitRemoteOrigin
            ? (repository) =>
                `${security.testGitRemoteOrigin}${new URL(repository.canonicalUrl ?? "https://github.com/").pathname}`
            : undefined,
          index: indexRequest,
          shutdownSignal: shutdown.signal,
          // T3-05 / review DB-3: an interrupted import gets its replacement job as soon as
          // it is requeued. The next worker claims it without a pg-boss retry delay. If the
          // send fails, start-up maintenance finds the import without a job and sends it.
          onInterrupted: async (importId) => {
            await handOver(importId);
          },
          onEvent: log,
        }
      : undefined;

    /** IDX-001: sends the jobs of queued indexes that have none, never failing. */
    const enqueueIndexes = async () => {
      let sent = 0;
      try {
        for (const indexId of await codeIndex.listIndexesToEnqueue(
          Math.max(settings.IMPORT_STALE_MS, 5 * 60_000),
        )) {
          await queue.sendIndex(indexId);
          await codeIndex.markIndexEnqueued(indexId);
          sent += 1;
        }
      } catch {
        log({ event: "index_enqueue_deferred" });
      }
      return sent;
    };

    const indexDependencies: IndexJobDependencies | undefined = git
      ? {
          store: { ...codeIndex, ...pickLeases(store) },
          git,
          openSnapshot: async (storageId, snapshotId) => {
            if (!isOwnershipVerified(await ownership()))
              throw Object.assign(new Error("Storage is not verified"), {
                code: "storage_unverified",
              });
            await git.checkVersion();
            const directory = await storage
              .resolveDirectory(snapshotDirectory(storageId, snapshotId))
              .catch(() => null);
            if (!directory || !(await git.isBareRepository(directory)))
              throw Object.assign(new Error("The snapshot is not stored"), {
                code: "snapshot_unavailable",
              });
            return directory;
          },
          createParser: () =>
            createParserSupervisor({
              parseTimeoutMs: indexSettings.INDEX_PARSE_TIMEOUT_MS,
              wasmBytes: indexSettings.INDEX_MAX_PARSER_BYTES,
              processBytes: indexSettings.INDEX_MAX_PROCESS_BYTES,
              maxFileBytes: indexSettings.INDEX_MAX_FILE_BYTES,
            }),
          workerId: input.workerId,
          limits: {
            maxFileBytes: indexSettings.INDEX_MAX_FILE_BYTES,
            maxSymbols: indexSettings.INDEX_MAX_SYMBOLS,
          },
          leaseMs: Math.max(settings.IMPORT_STALE_MS, 60_000),
          shutdownSignal: shutdown.signal,
          onInterrupted: async (indexId) => {
            await queue.sendIndex(indexId);
            await codeIndex.markIndexEnqueued(indexId);
            log({ event: "index_handed_over" });
          },
          onEvent: log,
        }
      : undefined;

    /** T3-01: releases finished archives and sweeps orphaned upload files, never failing. */
    const releaseArchives = async () => {
      try {
        if (!isOwnershipVerified(await ownership())) return;
        const report = await releaseSourceArchives(
          { store: sources, storage },
          {
            receivingStaleMs: Math.max(settings.IMPORT_STALE_MS, 10 * 60_000),
          },
        );
        if (report.released > 0 || report.swept > 0)
          log({ event: "source_release", ...report });
      } catch {
        log({ event: "source_release_failed" });
      }
    };

    await queue.registerImportWorker(
      settings.IMPORT_CONCURRENCY,
      async (importId) => {
        if (!importDependencies) {
          // A fencing token per claim (review B-1), as runRepositoryImport uses.
          const token = `${input.workerId}:${randomUUID()}`;
          const claimed = await store.claimImport(importId, token);
          if (claimed)
            await store.finishImport(importId, token, {
              status: "failed",
              code: "git_unavailable",
              message:
                "Git is not available to the worker. Install Git and set GIT_BINARY.",
            });
          return;
        }
        // A fetch that was in flight when the shutdown began: pass the job on unclaimed.
        // If that fails, pg-boss keeps this job and retries it: maintenance would find an
        // import that still counts as enqueued only much later.
        if (shutdown.signal.aborted) {
          if (!(await handOver(importId)))
            throw new Error("import handover failed");
          return;
        }
        const result = await runRepositoryImport(importDependencies, importId);
        log({ event: "import_attempt", outcome: result.outcome });
        // Q8 / T3-01: an archive is deleted as soon as its import is terminal, not at the
        // next maintenance pass.
        if (
          result.outcome === "succeeded" ||
          result.outcome === "failed" ||
          result.outcome === "cancelled"
        )
          await releaseArchives();
        if (result.outcome === "succeeded") await enqueueIndexes();
        // Throwing hands the retry delay (with backoff) to pg-boss.
        if (result.outcome === "requeued")
          throw new Error(`import ${result.outcome}`);
      },
    );

    // IDX-001: indexes published snapshots, in a separate parser process.
    await queue.registerIndexWorker(async (indexId) => {
      // Not claimed: the job fails, and pg-boss delivers it to the next worker. Without Git
      // the index waits in the same way until Git is configured.
      if (!indexDependencies || shutdown.signal.aborted)
        throw new Error("indexing is not possible now");
      const result = await runSnapshotIndex(indexDependencies, indexId);
      log({
        event: "index_attempt",
        outcome: result.outcome,
        ...(result.code ? { code: result.code } : {}),
      });
      if (result.outcome === "requeued") throw new Error("index requeued");
    });

    // ING-003: inspection of uploaded archives and selected folders (metadata only).
    await queue.registerInspectWorker(async (sourceId) => {
      const result = await runSourceInspection(
        {
          store: sources,
          storage,
          git,
          localSources,
          localGitSafe,
          limits: {
            maxEntries: settings.IMPORT_MAX_TREE_ENTRIES,
            maxPathBytes: settings.IMPORT_MAX_TREE_PATH_BYTES,
            maxDepth: 64,
            maxFileBytes: settings.IMPORT_MAX_FILE_BYTES,
            maxSourceBytes: settings.IMPORT_MAX_EXPANDED_BYTES,
            maxArchiveRatio: settings.IMPORT_MAX_ARCHIVE_RATIO,
          },
          maxAttempts: settings.IMPORT_MAX_ATTEMPTS,
          timeoutMs: settings.IMPORT_INSPECT_TIMEOUT_MS,
          workerId: input.workerId,
          shutdownSignal: shutdown.signal,
          onEvent: log,
        },
        sourceId,
      );
      log({ event: "source_inspection", outcome: result.outcome });
      // T3-01: a rejected archive, or one abandoned while it was inspected, is deleted now
      // rather than at the next maintenance pass.
      if (result.outcome !== "ready" && result.outcome !== "skipped")
        await releaseArchives();
      if (result.outcome === "requeued") throw new Error("inspection requeued");
    });

    await queue.registerDeleteWorker(async (repositoryId) => {
      try {
        const result = await runRepositoryDeletion(
          {
            store,
            storage,
            staleMs: settings.IMPORT_STALE_MS,
            ownership,
            processes,
          },
          repositoryId,
        );
        log({ event: "repository_deletion", outcome: result });
        await releaseArchives();
      } catch (error) {
        if (error instanceof DeletionBlockedError)
          throw new Error("deletion blocked");
        if (error instanceof StorageOwnershipError) {
          log({ event: "repository_deletion", outcome: "storage_unverified" });
          throw new Error("deletion waiting for storage ownership");
        }
        throw error;
      }
    });

    /**
     * IDX-001: recovers runs whose worker is gone, queues indexes that are missing (snapshots
     * imported before this feature, or a newer indexer version), and removes results that no
     * index uses any more.
     */
    const maintainIndexes = async () => {
      const stale = await codeIndex.reconcileStaleIndexes(
        settings.IMPORT_STALE_MS,
      );
      const missing = indexDependencies
        ? await codeIndex.queueMissingIndexes({ ...indexRequest, limit: 20 })
        : 0;
      const retried = indexDependencies
        ? await codeIndex.retryFailedIndexes({
            indexerVersion: INDEXER_VERSION,
            afterMs: RETRY_FAILED_INDEXES_MS,
            limit: 20,
          })
        : 0;
      const enqueued = await enqueueIndexes();
      let removed = 0;
      for (let round = 0; round < 50 && !input.isStopped(); round += 1) {
        const batch = await codeIndex.cleanUpIndexes(CLEAN_UP_BATCH);
        removed += batch;
        if (batch < CLEAN_UP_BATCH) break;
      }
      return { ...stale, missing, retried, enqueued, removed };
    };

    let maintaining = false;
    const maintain = async () => {
      if (maintaining || input.isStopped()) return;
      maintaining = true;
      try {
        const report = await runRepositoryMaintenance(
          {
            store,
            storage,
            ownership,
            processes,
            jobs: {
              sendImport: async (importId) => {
                await queue.sendImport(importId);
              },
              sendDelete: (repositoryId) => queue.sendDelete(repositoryId),
            },
          },
          {
            staleMs: settings.IMPORT_STALE_MS,
            resendAfterMs: Math.max(settings.IMPORT_STALE_MS, 5 * 60_000),
            pruneGraceMs: settings.IMPORT_PRUNE_GRACE_MS,
          },
        );
        // ING-003 (Q8): archive files of finished, rejected, abandoned or expired sources.
        const indexReport = await maintainIndexes().catch(() => null);
        if (indexReport) log({ event: "index_maintenance", ...indexReport });
        const sourceReport = await runSourceMaintenance(
          {
            store: sources,
            storage,
            sendInspect: (sourceId) => queue.sendInspect(sourceId),
            storageVerified: async () => isOwnershipVerified(await ownership()),
          },
          {
            staleMs: settings.IMPORT_STALE_MS,
            maxAttempts: settings.IMPORT_MAX_ATTEMPTS,
            receivingStaleMs: Math.max(settings.IMPORT_STALE_MS, 10 * 60_000),
            retainExpiredMs: 7 * 24 * 3_600_000,
          },
        ).catch(() => null);
        if (sourceReport) log({ event: "source_maintenance", ...sourceReport });
        log({
          event: "repository_maintenance",
          requeued: report.reconciled.requeued,
          failed: report.reconciled.failed,
          enqueued: report.enqueued,
          pruned: report.snapshotsPruned,
          storage: report.storage,
          deferred: report.deferred,
          unreferenced: report.unreferenced,
          removed: report.stagingRemoved + report.temporaryRemoved,
        });
      } catch {
        log({ event: "repository_maintenance_failed" });
      } finally {
        maintaining = false;
      }
    };
    void maintain();
    maintenanceTimer = setInterval(
      () => void maintain(),
      settings.IMPORT_MAINTENANCE_INTERVAL_MS,
    );
  } catch (error) {
    await Promise.allSettled([jobs?.close(), pool.end()]);
    throw error;
  }

  return {
    // Logged after the worker's "ready" line, which stays the first line it prints.
    reportStartup() {
      if (startupGit) log(startupGit);
      if (!startupOwnership) return;
      log({
        event: "storage_ownership",
        state: startupOwnership.state,
        ...(startupOwnership.state === "unverified"
          ? { reason: startupOwnership.reason }
          : {}),
      });
      if (startupProcessGuard)
        log({ event: "process_guard", state: startupProcessGuard });
      if (startupLocal) log(startupLocal);
    },
    interrupt: beginShutdown,
    async close() {
      beginShutdown();
      // T3-05: let running handlers unwind before the queue and the pool close (bounded;
      // pg-boss fails whatever is left into a retry).
      await workersStopped;
      await Promise.allSettled([jobs?.close(SHUTDOWN_QUEUE_STOP_MS)]);
      await pool.end().catch(() => undefined);
    },
  };
}
