import { randomUUID } from "node:crypto";
import { infrastructureEnv, requireDatabaseUrl } from "@local/config";
import {
  createInfrastructureDatabase,
  type InfrastructureDatabase,
} from "@local/database";
import {
  createInfrastructureQueue,
  type InfrastructureQueue,
} from "@local/queue";
import { createWorkerShutdown } from "./shutdown.ts";

const env = infrastructureEnv(process.env);
let database: InfrastructureDatabase | undefined;
let queue: InfrastructureQueue | undefined;
let heartbeatTimer: NodeJS.Timeout | undefined;
const instanceId = randomUUID();
const keepAlive = setInterval(() => {}, 60_000);
const cleanupDeadlineMs = 4500;

let initialization: Promise<void> = Promise.resolve();
const workerLifecycle = createWorkerShutdown({
  initialize: Promise.resolve().then(() => initialization),
  getQueue: () => queue,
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
  if (!workerLifecycle.isStopped())
    console.info(JSON.stringify({ service: "worker", event: "ready" }));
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
