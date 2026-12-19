import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { isAbsolute, resolve } from "node:path";
import {
  importEnv,
  infrastructureEnv,
  requireDatabaseUrl,
} from "@local/config";
import { createLocalStorage } from "@local/storage";
import {
  createInfrastructureDatabase,
  type InfrastructureDatabase,
} from "@local/database";
import {
  createInfrastructureQueue,
  type InfrastructureQueue,
} from "@local/queue";
import { createWorkerShutdown } from "./shutdown.ts";
import {
  startRepositoryWorker,
  type RepositoryWorker,
} from "./repository-worker.ts";

const env = infrastructureEnv(process.env);
let database: InfrastructureDatabase | undefined;
let queue: InfrastructureQueue | undefined;
let repositoryWorker: RepositoryWorker | undefined;
let heartbeatTimer: NodeJS.Timeout | undefined;
const instanceId = randomUUID();
const keepAlive = setInterval(() => {}, 60_000);
const cleanupDeadlineMs = 4500;

let initialization: Promise<void> = Promise.resolve();
const workerLifecycle = createWorkerShutdown({
  initialize: Promise.resolve().then(() => initialization),
  getQueue: () =>
    queue || repositoryWorker
      ? {
          close: async () => {
            // Running imports requeue themselves (no attempt used) before pools close.
            const results = await Promise.allSettled([
              repositoryWorker?.close(),
              queue?.close(),
            ]);
            const failed = results.find(
              (result) => result.status === "rejected",
            );
            if (failed) throw failed.reason;
          },
        }
      : undefined,
  getDatabase: () => database,
  instanceId,
  cleanupDeadlineMs,
  onDraining: () => {
    if (
      process.env.NODE_ENV === "test" &&
      process.env.INFRA_TEST_HANDLER_BARRIER === "1"
    )
      process.send?.({ event: "draining" });
  },
  beforeCleanup: () => {
    repositoryWorker?.interrupt();
    clearInterval(keepAlive);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
  },
});

async function initializeInfrastructure() {
  if (!env.DATABASE_URL || !env.QUEUE_DATABASE_URL) return;

  database = await createInfrastructureDatabase(
    requireDatabaseUrl(env, "DATABASE_URL"),
    5,
  );
  queue = await createInfrastructureQueue(
    requireDatabaseUrl(env, "QUEUE_DATABASE_URL"),
    5,
  );
  if (workerLifecycle.isStopped()) return;
  await queue.registerSmokeWorker(env.WORKER_CONCURRENT_JOBS);
  if (workerLifecycle.isStopped()) return;
  const repositoryRoot = fileURLToPath(new URL("../../../", import.meta.url));
  const storage = await createLocalStorage(
    isAbsolute(env.EI_DATA_DIR)
      ? env.EI_DATA_DIR
      : resolve(repositoryRoot, env.EI_DATA_DIR),
  );
  repositoryWorker = await startRepositoryWorker({
    databaseUrl: requireDatabaseUrl(env, "DATABASE_URL"),
    queueDatabaseUrl: requireDatabaseUrl(env, "QUEUE_DATABASE_URL"),
    storage,
    settings: importEnv(process.env),
    workerId: instanceId,
    isStopped: () => workerLifecycle.isStopped(),
  });
  if (workerLifecycle.isStopped()) repositoryWorker.interrupt();
  await database.upsertHeartbeat(instanceId);
  if (workerLifecycle.isStopped()) return;
  heartbeatTimer = setInterval(() => {
    void Promise.all([
      database?.upsertHeartbeat(instanceId),
      database?.cleanupStaleHeartbeats(24 * 60 * 60 * 1000),
    ]).catch(() => undefined);
  }, env.HEARTBEAT_INTERVAL_MS);
}

initialization = initializeInfrastructure();

process.on("SIGINT", () => {
  void workerLifecycle.shutdown();
});
process.on("SIGTERM", () => {
  void workerLifecycle.shutdown();
});

try {
  await initialization;
  if (!workerLifecycle.isStopped()) {
    console.info(JSON.stringify({ service: "worker", event: "ready" }));
    repositoryWorker?.reportStartup();
  }
} catch {
  clearInterval(keepAlive);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  console.error(
    JSON.stringify({
      service: "worker",
      event: "startup_failed",
      reason: "infrastructure",
    }),
  );
  process.exitCode = 1;
  if (!workerLifecycle.isStopped()) await workerLifecycle.shutdown();
}
