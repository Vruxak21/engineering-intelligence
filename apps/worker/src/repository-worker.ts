import { randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import type { ImportEnv, SecurityEnv } from "@local/config";
import {
  createGitHubConnectionStore,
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
} from "@local/ingestion";
import {
  createRepositoryJobQueue,
  type RepositoryJobQueue,
} from "@local/queue";
import { loadSecretFile, type LocalStorage } from "@local/storage";

/** Resolves the Git binary: explicit GIT_BINARY, else the first `git` on PATH. */
export function resolveGitBinary(
  configured: string | undefined,
  pathValue = process.env.PATH ?? "",
): string | undefined {
  if (configured) return configured;
  for (const directory of pathValue.split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    const candidate = join(directory, "git");
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // Try the next PATH entry.
    }
  }
  return undefined;
}

function log(event: Record<string, string | number | boolean>) {
  console.info(JSON.stringify({ service: "worker", ...event }));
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
  /** ING-002: key-file location and test-only endpoints. */
  security: SecurityEnv;
  /** Base for relative key-file paths (the repository root). */
  repositoryRoot: string;
  workerId: string;
  isStopped: () => boolean;
}): Promise<RepositoryWorker> {
  const { settings, storage } = input;
  const pool = createRepositoryPool(input.databaseUrl, {
    max: Math.max(3, settings.IMPORT_CONCURRENCY + 2),
    statementTimeoutMs: 120_000,
  });
  const store: RepositoryStore = createRepositoryStore(pool);
  const connections = createGitHubConnectionStore(pool);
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
  let maintenanceTimer: NodeJS.Timeout | undefined;
  let startupOwnership: StorageOwnership | undefined;
  let startupProcessGuard: string | undefined;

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
    if (!git) log({ event: "git_unavailable" });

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

    const useMetadata =
      settings.IMPORT_GITHUB_METADATA && !settings.IMPORT_HTTPS_PROXY;
    const importDependencies: ImportJobDependencies | undefined = git
      ? {
          store,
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
          },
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
                `${security.testGitRemoteOrigin}${new URL(repository.canonicalUrl).pathname}`
            : undefined,
          shutdownSignal: shutdown.signal,
          onEvent: log,
        }
      : undefined;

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
        const result = await runRepositoryImport(importDependencies, importId);
        log({ event: "import_attempt", outcome: result.outcome });
        // Throwing hands the retry delay (with backoff) to pg-boss.
        if (result.outcome === "requeued" || result.outcome === "interrupted")
          throw new Error(`import ${result.outcome}`);
      },
    );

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
    },
    interrupt() {
      shutdown.abort();
      if (maintenanceTimer) clearInterval(maintenanceTimer);
    },
    async close() {
      shutdown.abort();
      if (maintenanceTimer) clearInterval(maintenanceTimer);
      await Promise.allSettled([jobs?.close()]);
      await pool.end().catch(() => undefined);
    },
  };
}
