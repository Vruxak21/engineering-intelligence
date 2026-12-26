import { createApp } from "./app.ts";
import { apiPort } from "./env.ts";
import { createApiReadiness } from "./readiness.ts";
import { createApiShutdown } from "./shutdown.ts";
import { youngGenerationCollector } from "./gc.ts";
import { fileURLToPath } from "node:url";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  importEnv,
  indexEnv,
  infrastructureEnv,
  securityEnv,
  testModeRefusal,
} from "@local/config";
import {
  createCodeIndexStore,
  createGitHubConnectionStore,
  createImportSourceStore,
  createInfrastructureDatabase,
  createLocalSessionStore,
  createRepositoryPool,
  createRepositoryStore,
  type InfrastructureDatabase,
} from "@local/database";
import {
  createCredentialVault,
  createGitHubClient,
  createGitRunner,
  createLocalSourceAccess,
  freeBytes,
  parseLocalRoots,
  REPOSITORIES_DIRECTORY,
  resolveGitBinary,
  snapshotDirectory,
} from "@local/ingestion";
import { INDEXER_VERSION } from "@local/indexing";
import { createSourceReader } from "./source-reader.ts";
import { loadSecretFile } from "@local/storage";
import { createLocalAuth } from "./local-auth.ts";
import {
  createQueueReadinessChecker,
  createRepositoryJobQueue,
  type RepositoryJobQueue,
} from "@local/queue";
import { createLocalStorage, type LocalStorage } from "@local/storage";
import { createOllamaAdapter } from "@local/ollama";

let port: number | undefined;
try {
  port = apiPort(process.env);
} catch {
  console.error(
    JSON.stringify({
      service: "api",
      event: "startup_failed",
      reason: "invalid_config",
    }),
  );
  console.error("API_PORT must be a decimal integer between 1 and 65535");
  process.exitCode = 1;
}

// R-06: never run the test seams in normal operation.
const testModeRefused = testModeRefusal(process.env, import.meta.url);
if (testModeRefused) {
  console.error(
    JSON.stringify({
      service: "api",
      event: "startup_failed",
      reason: "test_mode_refused",
    }),
  );
  console.error(testModeRefused);
  process.exitCode = 1;
} else if (process.env.EI_TEST_MODE === "1")
  console.warn(JSON.stringify({ service: "api", event: "test_mode_enabled" }));

if (port !== undefined && !testModeRefused) {
  const env = infrastructureEnv(process.env);
  const importSettings = importEnv(process.env);
  const indexSettings = indexEnv(process.env);
  const security = securityEnv(process.env);
  let database: InfrastructureDatabase | undefined;
  let repositoryPool: ReturnType<typeof createRepositoryPool> | undefined;
  let repositoryJobs: RepositoryJobQueue | undefined;
  const queueReadiness = env.QUEUE_DATABASE_URL
    ? createQueueReadinessChecker(env.QUEUE_DATABASE_URL, 2500, 2)
    : undefined;
  const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const storage: LocalStorage = await createLocalStorage(
    isAbsolute(env.EI_DATA_DIR)
      ? env.EI_DATA_DIR
      : resolve(repositoryRoot, env.EI_DATA_DIR),
    64 * 1024 * 1024,
  );

  if (env.DATABASE_URL) {
    database = await createInfrastructureDatabase(env.DATABASE_URL, 5);
    repositoryPool = createRepositoryPool(env.DATABASE_URL, {
      max: 5,
      statementTimeoutMs: 10_000,
    });
  }
  if (env.QUEUE_DATABASE_URL) {
    try {
      repositoryJobs = await createRepositoryJobQueue({
        connectionString: env.QUEUE_DATABASE_URL,
        importExpireSeconds:
          Math.ceil(importSettings.IMPORT_CLONE_TIMEOUT_MS / 1000) + 900,
        maxPoolConnections: 2,
        role: "producer",
      });
    } catch {
      // Imports stay queued in the database; the worker's maintenance pass enqueues them.
      console.error(
        JSON.stringify({
          service: "api",
          event: "repository_queue_unavailable",
        }),
      );
    }
  }
  const jobs = repositoryJobs;

  const ollama = createOllamaAdapter({
    baseUrl: env.OLLAMA_BASE_URL,
    chatModel: env.OLLAMA_CHAT_MODEL,
    embeddingModel: env.OLLAMA_EMBED_MODEL,
    timeoutMs: 3000,
  });

  const readiness = createApiReadiness({
    checkDatabase: () => database?.checkDatabase() ?? Promise.resolve(false),
    checkPgVector: () => database?.checkPgVector() ?? Promise.resolve(false),
    checkQueue: () => queueReadiness?.check() ?? Promise.resolve(false),
    checkStorage: () => storage.available(),
    checkWorkerHeartbeat: () =>
      database?.checkWorkerHeartbeat(env.HEARTBEAT_LEASE_MS) ??
      Promise.resolve(false),
    checkOllama: () => ollama.status(),
    deadlineMs: 3000,
  });

  const keyPath = (value: string) =>
    isAbsolute(value) ? value : resolve(repositoryRoot, value);
  const repositoryStore = repositoryPool
    ? createRepositoryStore(repositoryPool)
    : undefined;
  const connectionStore = repositoryPool
    ? createGitHubConnectionStore(repositoryPool)
    : undefined;
  // ING-002 Q13: the access key is created on first start (owner-only file), then only read.
  // Without a database there is no session store, so the key file is not touched at all.
  const accessKeyFile = keyPath(security.accessKeyFile);
  if (repositoryPool)
    await loadSecretFile(accessKeyFile, { create: true }).catch(() => {
      console.error(
        JSON.stringify({ service: "api", event: "access_key_unavailable" }),
      );
    });
  const auth = repositoryPool
    ? createLocalAuth({
        loadAccessKey: () => loadSecretFile(accessKeyFile, { create: false }),
        sessions: createLocalSessionStore(repositoryPool),
      })
    : undefined;
  const enqueueImport = async (importId: string) => {
    try {
      if (!jobs) throw new Error("queue unavailable");
      await jobs.sendImport(importId);
      await repositoryStore?.markEnqueued(importId);
    } catch {
      console.info(
        JSON.stringify({ service: "api", event: "enqueue_deferred" }),
      );
    }
  };
  const credentialKeyFile = keyPath(security.credentialKeyFile);
  const github =
    repositoryStore && connectionStore
      ? {
          connections: connectionStore,
          repositories: repositoryStore,
          vault: createCredentialVault({
            loadKey: (options: { create: boolean }) =>
              loadSecretFile(credentialKeyFile, options),
            store: connectionStore,
            installationId: () => repositoryStore.getInstallationId(),
          }),
          github: createGitHubClient({
            apiOrigin: security.testGitHubApiOrigin,
          }),
          enqueueImport,
          maxAttempts: importSettings.IMPORT_MAX_ATTEMPTS,
          log: (event: Record<string, string | number | boolean>) =>
            console.info(JSON.stringify({ service: "api", ...event })),
        }
      : undefined;

  // ING-003 (Q3): local folders only under configured roots; Revfolio's own data and key
  // folders are never offered. Without roots (the default) local import is disabled.
  const localRoots = parseLocalRoots(importSettings.IMPORT_LOCAL_ROOTS);
  const local =
    localRoots.length > 0
      ? await createLocalSourceAccess({
          roots: localRoots,
          protectedPaths: [
            storage.root,
            resolve(repositoryRoot, ".local"),
            dirname(keyPath(security.credentialKeyFile)),
            dirname(accessKeyFile),
          ],
        })
      : undefined;
  const sourceStore = repositoryPool
    ? createImportSourceStore(repositoryPool)
    : undefined;

  // IDX-001: the source view reads blobs with the same hardened Git runner as the worker. It
  // is set up when a file is first opened, after its snapshot was found in the storage.
  let gitReader: Promise<ReturnType<typeof createGitRunner>> | undefined;
  const git = () =>
    (gitReader ??= (async () => {
      const binary = resolveGitBinary(importSettings.GIT_BINARY);
      if (!binary) throw new Error("Git is not available");
      const runner = createGitRunner({
        binary,
        homeDirectory: await storage.ensureDirectory(
          `${REPOSITORIES_DIRECTORY}/git-home`,
        ),
      });
      await runner.checkVersion();
      return runner;
    })().catch((error: unknown) => {
      gitReader = undefined;
      throw error;
    }));

  const app = createApp({
    readiness,
    index:
      repositoryPool && repositoryStore
        ? {
            store: createCodeIndexStore(repositoryPool),
            jobs: {
              sendIndex: (indexId) =>
                jobs
                  ? jobs.sendIndex(indexId)
                  : Promise.reject(new Error("queue unavailable")),
            },
            source: createSourceReader({
              git,
              openSnapshot: (storageId, snapshotId) =>
                storage
                  .resolveDirectory(snapshotDirectory(storageId, snapshotId))
                  .catch(() => null),
              leases: repositoryStore,
            }),
            indexerVersion: INDEXER_VERSION,
            maxAttempts: indexSettings.INDEX_MAX_ATTEMPTS,
            log: (event) =>
              console.info(JSON.stringify({ service: "api", ...event })),
          }
        : undefined,
    auth,
    github,
    sources:
      repositoryStore && sourceStore
        ? {
            sources: sourceStore,
            repositories: repositoryStore,
            jobs: {
              sendImport: (importId) =>
                jobs
                  ? jobs.sendImport(importId)
                  : Promise.reject(new Error("queue unavailable")),
              sendInspect: (sourceId) =>
                jobs
                  ? jobs.sendInspect(sourceId)
                  : Promise.reject(new Error("queue unavailable")),
            },
            storage,
            local,
            limits: {
              maxUploadBytes: importSettings.IMPORT_MAX_UPLOAD_BYTES,
              maxStorageBytes: importSettings.IMPORT_MAX_STORAGE_BYTES,
              minFreeBytes: importSettings.IMPORT_MIN_FREE_BYTES,
              uploadTtlMs: importSettings.IMPORT_UPLOAD_TTL_MS,
              uploadIdleMs: importSettings.IMPORT_UPLOAD_IDLE_TIMEOUT_MS,
              uploadTotalMs: importSettings.IMPORT_UPLOAD_TOTAL_TIMEOUT_MS,
              maxAttempts: importSettings.IMPORT_MAX_ATTEMPTS,
            },
            freeBytes,
            collectGarbage: youngGenerationCollector(),
            log: (event) =>
              console.info(JSON.stringify({ service: "api", ...event })),
          }
        : undefined,
    repositories: repositoryStore
      ? {
          store: repositoryStore,
          jobs: {
            sendImport: (importId) =>
              jobs
                ? jobs.sendImport(importId)
                : Promise.reject(new Error("queue unavailable")),
            sendDelete: (repositoryId) =>
              jobs
                ? jobs.sendDelete(repositoryId)
                : Promise.reject(new Error("queue unavailable")),
          },
          maxAttempts: importSettings.IMPORT_MAX_ATTEMPTS,
          log: (event) =>
            console.info(JSON.stringify({ service: "api", ...event })),
          // T3-02: re-imports are refused when the quota is used up (the archive being
          // re-imported is not counted; publishing re-checks under lock).
          quotaExhausted: sourceStore
            ? async (sourceId?: string) => {
                let usage = await sourceStore.storageUsage();
                if (sourceId) {
                  const source = await sourceStore.getSource(sourceId);
                  if (source?.kind === "archive") usage -= source.byteSize ?? 0;
                }
                return usage >= importSettings.IMPORT_MAX_STORAGE_BYTES;
              }
            : undefined,
        }
      : undefined,
  });
  const shutdown = createApiShutdown({
    closeServer: () => app.close(),
    closeQueueReadiness: queueReadiness
      ? () => queueReadiness.close()
      : undefined,
    closeDatabase:
      database || repositoryPool || repositoryJobs
        ? async () => {
            await Promise.allSettled([
              repositoryJobs?.close(),
              repositoryPool?.end(),
            ]);
            await database?.close();
          }
        : undefined,
    cleanupDeadlineMs: 5000,
  });

  try {
    await app.listen({ host: "127.0.0.1", port });
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
    console.info(JSON.stringify({ service: "api", event: "listening", port }));
  } catch {
    try {
      await app.close();
    } catch {
      // Preserve the startup failure status and emit no underlying details.
    }
    await Promise.allSettled([
      queueReadiness ? queueReadiness.close() : Promise.resolve(),
      database ? database.close() : Promise.resolve(),
      repositoryPool ? repositoryPool.end() : Promise.resolve(),
      repositoryJobs ? repositoryJobs.close() : Promise.resolve(),
    ]);
    console.error(
      JSON.stringify({
        service: "api",
        event: "startup_failed",
        reason: "listen_failed",
      }),
    );
    console.error("API could not listen on the configured loopback port");
    process.exitCode = 1;
  }
}
