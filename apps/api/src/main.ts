import { createApp } from "./app.ts";
import { apiPort } from "./env.ts";
import { createApiReadiness } from "./readiness.ts";
import { createApiShutdown } from "./shutdown.ts";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";
import { importEnv, infrastructureEnv } from "@local/config";
import {
  createInfrastructureDatabase,
  createRepositoryPool,
  createRepositoryStore,
  type InfrastructureDatabase,
} from "@local/database";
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

if (port !== undefined) {
  const env = infrastructureEnv(process.env);
  const importSettings = importEnv(process.env);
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

  const app = createApp({
    readiness,
    repositories: repositoryPool
      ? {
          store: createRepositoryStore(repositoryPool),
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
