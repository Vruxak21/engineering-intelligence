import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { infrastructureEnv, requireDatabaseUrl } from "@local/config";
import { createInfrastructureDatabase } from "@local/database";
import { createInfrastructureQueue } from "@local/queue";
import { createLocalStorage } from "@local/storage";
import { createOllamaAdapter } from "@local/ollama";
import { isAbsolute, resolve } from "node:path";

const envFile = fileURLToPath(new URL("../.local/infra.env", import.meta.url));
try {
  process.loadEnvFile(envFile);
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
    throw error;
}

const env = infrastructureEnv(process.env);
const database = await createInfrastructureDatabase(
  requireDatabaseUrl(env, "DATABASE_URL"),
  5,
);
const queue = await createInfrastructureQueue(
  requireDatabaseUrl(env, "QUEUE_DATABASE_URL"),
  5,
);
const storage = await createLocalStorage(
  isAbsolute(env.EI_DATA_DIR)
    ? env.EI_DATA_DIR
    : resolve(fileURLToPath(new URL("../", import.meta.url)), env.EI_DATA_DIR),
  64 * 1024 * 1024,
);
const ollama = createOllamaAdapter({
  baseUrl: env.OLLAMA_BASE_URL,
  chatModel: env.OLLAMA_CHAT_MODEL,
  embeddingModel: env.OLLAMA_EMBED_MODEL,
  timeoutMs: 3000,
});

let exitCode = 0;
try {
  const databaseReady = await database.checkDatabase();
  const pgvectorReady = await database.checkPgVector();
  const vectorOrder = pgvectorReady ? await database.vectorSmoke() : [];
  const heartbeatInstance = `infra-smoke-${randomUUID()}`;
  await database.upsertHeartbeat(heartbeatInstance);
  const heartbeat = await database
    .readHeartbeat(heartbeatInstance)
    .finally(() => database.invalidateHeartbeat(heartbeatInstance));

  await queue.registerSmokeWorker(env.WORKER_CONCURRENT_JOBS);
  const nonce = randomUUID();
  const jobId = await queue.submitSmokeJob({ source: "infra-smoke", nonce });
  let job = null;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    job = await queue.getSmokeJob(jobId);
    if (job?.state === "completed") break;
    if (job?.state === "failed" || job?.state === "cancelled") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const key = `smoke/${nonce}.txt`;
  await storage.create(key);
  let storageRead;
  try {
    await storage.write(key, nonce);
    storageRead = (await storage.read(key)).toString("utf8");
  } finally {
    await storage.delete(key);
  }
  const storageReady = (await storage.available()) && storageRead === nonce;
  const ollamaStatus = await ollama.status();

  const result = {
    database: databaseReady,
    pgvector: pgvectorReady,
    vectorOrder,
    heartbeat: Boolean(heartbeat),
    queue: job?.state === "completed",
    queueJobState: job?.state ?? "missing",
    storage: storageReady,
    ollama: ollamaStatus.available,
    ollamaVersion: ollamaStatus.version,
  };
  console.info(JSON.stringify({ service: "infra", event: "smoke", ...result }));
  exitCode =
    databaseReady &&
    pgvectorReady &&
    vectorOrder.join(",") === "1,2,3" &&
    heartbeat &&
    job?.state === "completed" &&
    storageReady
      ? 0
      : 1;
} catch (error) {
  exitCode = 1;
  console.error(
    JSON.stringify({
      service: "infra",
      event: "smoke_failed",
      reason: error instanceof Error ? "exception" : "unknown",
    }),
  );
} finally {
  await queue.close();
  await database.close();
  process.exitCode = exitCode;
}
