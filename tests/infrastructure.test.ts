import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { rm, symlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { createInfrastructureDatabase } from "../packages/database/src/index.ts";
import {
  createInfrastructureQueue,
  INFRA_SMOKE_QUEUE,
  INFRA_SMOKE_RETRY_POLICY,
} from "../packages/queue/src/index.ts";
import { createLocalStorage } from "../packages/storage/src/index.ts";
import { createOllamaAdapter } from "../packages/ollama/src/index.ts";
import { createApp } from "../apps/api/src/app.ts";

const databaseUrl = process.env.DATABASE_URL;
const queueUrl = process.env.QUEUE_DATABASE_URL;

if (!databaseUrl || !queueUrl)
  throw new Error("Infrastructure test isolation credentials are missing");

const project = process.env.TEST_COMPOSE_PROJECT ?? "";
const runId = /^engineering-intelligence-test-([a-f0-9]{12})$/.exec(
  project,
)?.[1];
const expectedContainer = project + "-postgres-1";
if (
  !runId ||
  process.env.TEST_POSTGRES_CONTAINER !== expectedContainer ||
  process.env.EI_DATA_DIR !== ".local/test-data-" + runId ||
  ![databaseUrl, queueUrl].every((value) => {
    const url = new URL(value);
    return (
      url.hostname === "127.0.0.1" &&
      url.port === process.env.POSTGRES_PORT &&
      url.pathname === "/engineering_intelligence_test_" + runId
    );
  })
)
  throw new Error("Refusing an unowned integration target");
const target = spawnSync(
  "docker",
  [
    "inspect",
    "--format",
    '{{index .Config.Labels "com.docker.compose.project"}} {{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
    expectedContainer,
  ],
  { encoding: "utf8" },
);
if (
  target.status !== 0 ||
  target.stdout.trim() !== project + " " + process.env.POSTGRES_PORT
)
  throw new Error("Integration container identity does not match");

async function startWorkerProcess(barrier = false, compiled = false) {
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          compiled
            ? "../apps/worker/dist/main.js"
            : "../apps/worker/src/main.ts",
          import.meta.url,
        ),
      ),
    ],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: {
        ...process.env,
        NODE_ENV: "test",
        INFRA_TEST_HANDLER_BARRIER: barrier ? "1" : "0",
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  const lines = createInterface({ input: child.stdout! });
  const errorLines = createInterface({ input: child.stderr! });
  const output: string[] = [];
  lines.on("line", (line) => output.push(line));
  errorLines.on("line", (line) => output.push(line));
  const exited = once(child, "exit");
  let startupTimer: NodeJS.Timeout | undefined;
  try {
    const firstLine = await Promise.race([
      once(lines, "line").then(([line]) => line),
      exited.then(([code, signal]) => {
        throw new Error(
          `Worker exited before readiness (${String(code)}, ${String(signal)})`,
        );
      }),
      new Promise<never>((_, reject) => {
        startupTimer = setTimeout(
          () => reject(new Error("Worker did not become ready")),
          5000,
        );
      }),
    ]);
    expect(JSON.parse(firstLine)).toStrictEqual({
      service: "worker",
      event: "ready",
    });
    return { child, lines, errorLines, output, exited };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exited;
    }
    lines.close();
    errorLines.close();
    throw error;
  } finally {
    if (startupTimer) clearTimeout(startupTimer);
  }
}

async function waitForWorkerExit(
  exited: Promise<unknown[]>,
  timeoutMilliseconds: number,
) {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    exited,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(`Worker did not exit within ${timeoutMilliseconds}ms`),
          ),
        timeoutMilliseconds,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

const database = await createInfrastructureDatabase(databaseUrl, 3);
const queue = await createInfrastructureQueue(queueUrl, 3);
const storage = await createLocalStorage(
  process.env.EI_DATA_DIR ?? ".local/test-data",
  1024 * 1024,
);

afterAll(async () => {
  await queue.close();
  await database.close();
});

it("isolated database supports Prisma and pgvector smoke", async () => {
  expect(await database.checkDatabase()).toBe(true);
  expect(await database.checkPgVector()).toBe(true);
  expect(await database.vectorSmoke()).toStrictEqual([1, 2, 3]);
  const heartbeat = await database.upsertHeartbeat(`test-${randomUUID()}`);
  expect(heartbeat).toBeInstanceOf(Date);
});

it("database statement timeout cancels hung probe work", async () => {
  const started = performance.now();
  await expect(database.pool.query("SELECT pg_sleep(5)")).rejects.toMatchObject(
    {
      code: "57014",
    },
  );
  expect(performance.now() - started).toBeLessThan(3500);
});

it("custom application role receives heartbeat DML after init reconciliation", () => {
  const container = process.env.TEST_POSTGRES_CONTAINER;
  if (!container) throw new Error("Test container identity is missing");
  const initPassword = process.env.POSTGRES_PASSWORD;
  const appPassword = process.env.POSTGRES_APP_PASSWORD;
  if (!initPassword || !appPassword)
    throw new Error("Test role credentials are missing");

  const rerun = spawnSync(
    "docker",
    [
      "exec",
      "-e",
      `POSTGRES_DB=${process.env.POSTGRES_DB}`,
      "-e",
      `POSTGRES_USER=${process.env.POSTGRES_USER}`,
      "-e",
      `POSTGRES_PASSWORD=${initPassword}`,
      "-e",
      "POSTGRES_APP_USER=ei_custom",
      "-e",
      `POSTGRES_APP_PASSWORD=${appPassword}`,
      "-e",
      `POSTGRES_MIGRATION_USER=${process.env.POSTGRES_MIGRATION_USER}`,
      "-e",
      `POSTGRES_MIGRATION_PASSWORD=${process.env.POSTGRES_MIGRATION_PASSWORD}`,
      "-e",
      `POSTGRES_QUEUE_USER=${process.env.POSTGRES_QUEUE_USER}`,
      "-e",
      `POSTGRES_QUEUE_PASSWORD=${process.env.POSTGRES_QUEUE_PASSWORD}`,
      "-e",
      `POSTGRES_SHADOW_DB=${process.env.POSTGRES_SHADOW_DB}`,
      container,
      "/bin/sh",
      "/docker-entrypoint-initdb.d/20-infra-init.sh",
    ],
    { encoding: "utf8" },
  );
  expect(rerun.status, `${rerun.stdout ?? ""}\n${rerun.stderr ?? ""}`).toBe(0);

  const insert = spawnSync(
    "docker",
    [
      "exec",
      "-e",
      `PGPASSWORD=${appPassword}`,
      container,
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "ei_custom",
      "-d",
      process.env.POSTGRES_DB!,
      "-c",
      "INSERT INTO infra.worker_heartbeats(instance_id,last_heartbeat_at) VALUES ('custom-role-synthetic',NOW()) ON CONFLICT(instance_id) DO NOTHING;",
    ],
    { encoding: "utf8" },
  );
  expect(insert.status).toBe(0);
});

it("expired worker heartbeat is reported inactive", async () => {
  await database.prisma.infrastructureHeartbeat.deleteMany({});
  const instanceId = `expired-${randomUUID()}`;
  await database.prisma.infrastructureHeartbeat.upsert({
    where: { instanceId },
    create: {
      instanceId,
      lastHeartbeatAt: new Date(Date.now() - 60000),
    },
    update: {
      lastHeartbeatAt: new Date(Date.now() - 60000),
    },
  });
  expect(await database.checkWorkerHeartbeat(1000)).toBe(false);
});

it("queue processes an infrastructure smoke job", async () => {
  await queue.registerSmokeWorker(2);
  const id = await queue.submitSmokeJob({
    source: "infra-smoke",
    nonce: randomUUID(),
  });
  const deadline = Date.now() + 10000;
  let job = null;
  while (Date.now() < deadline) {
    job = await queue.getSmokeJob(id);
    if (job?.state === "completed" || job?.state === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  expect(job?.name).toBe(INFRA_SMOKE_QUEUE);
  expect(job?.state).toBe("completed");
});

it("queue distinguishes retry and terminal failure", async () => {
  expect(INFRA_SMOKE_RETRY_POLICY.retryLimit).toBe(2);
  const retryQueue = "infra.test.retry";
  const terminalQueue = "infra.test.terminal";
  let terminalAttempts = 0;
  await queue.boss.createQueue(retryQueue, {
    ...INFRA_SMOKE_RETRY_POLICY,
  });
  await queue.boss.createQueue(terminalQueue, {
    ...INFRA_SMOKE_RETRY_POLICY,
  });
  await queue.boss.work<{ failOnce: boolean }>(
    retryQueue,
    { localConcurrency: 1, pollingIntervalSeconds: 1, batchSize: 1 },
    async (jobs) => {
      for (const job of jobs) {
        if (job.retryCount === 0) throw new Error("controlled retry");
      }
      return "recovered";
    },
  );
  await queue.boss.work<{ failTerminal: boolean }>(
    terminalQueue,
    { localConcurrency: 1, pollingIntervalSeconds: 1, batchSize: 1 },
    async () => {
      terminalAttempts += 1;
      throw new Error("controlled terminal failure");
    },
  );

  const retryId = await queue.boss.send(retryQueue, { failOnce: true });
  const terminalId = await queue.boss.send(terminalQueue, {
    failTerminal: true,
  });
  if (!retryId || !terminalId) throw new Error("Test jobs were not submitted");

  const deadline = Date.now() + 10000;
  let retryJob = null;
  let terminalJob = null;
  while (Date.now() < deadline) {
    retryJob = await queue.boss.getJobById(retryQueue, retryId);
    terminalJob = await queue.boss.getJobById(terminalQueue, terminalId);
    if (retryJob?.state === "completed" && terminalJob?.state === "failed")
      break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  expect(retryJob?.state).toBe("completed");
  expect(retryJob?.retryCount).toBe(1);
  expect(terminalJob?.state).toBe("failed");
  expect(terminalJob?.retryCount).toBe(2);
  expect(terminalAttempts).toBe(3);
}, 15000);

it("pg-boss graceful stop bounds an active smoke job", async () => {
  const activeQueue = "infra.test.active";
  await queue.boss.createQueue(activeQueue, {
    retryLimit: 1,
    retryDelay: 1,
  });
  let activeHandlerEntered = false;
  await queue.boss.work<{ nonce: string }>(
    activeQueue,
    { localConcurrency: 1, pollingIntervalSeconds: 1, batchSize: 1 },
    async () => {
      activeHandlerEntered = true;
      await new Promise((resolve) => setTimeout(resolve, 500));
      return "active-complete";
    },
  );
  const id = await queue.boss.send(activeQueue, { nonce: randomUUID() });
  if (!id) throw new Error("Active test job was not submitted");
  const deadline = Date.now() + 5000;
  while (!activeHandlerEntered && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  expect(activeHandlerEntered).toBe(true);
  const start = performance.now();
  await queue.boss.stop({ graceful: true, close: true, timeout: 4000 });
  expect(performance.now() - start).toBeLessThanOrEqual(5000);
  await queue.boss.start();
  await queue.boss.createQueue(activeQueue, {
    retryLimit: 1,
    retryDelay: 1,
  });
  const state = await queue.boss.getJobById(activeQueue, id);
  expect(["completed", "active", "retry"]).toContain(state?.state);
}, 15000);

it("pending retry remains available and database disconnection is bounded", async () => {
  const pendingQueue = "infra.test.pending";
  await queue.boss.createQueue(pendingQueue, {
    retryLimit: 2,
    retryDelay: 1,
  });
  await queue.boss.work<{ nonce: string }>(
    pendingQueue,
    { localConcurrency: 1, pollingIntervalSeconds: 1, batchSize: 1 },
    async () => {
      throw new Error("controlled pending retry");
    },
  );
  const id = await queue.boss.send(pendingQueue, {
    nonce: randomUUID(),
  });
  if (!id) throw new Error("Pending retry job was not submitted");
  await new Promise((resolve) => setTimeout(resolve, 500));
  await queue.boss.offWork(pendingQueue);
  const pending = await queue.boss.getJobById(pendingQueue, id);
  expect(["created", "retry", "active", "failed"]).toContain(pending?.state);

  const badDatabase = await createInfrastructureDatabase(
    "postgresql://ei_app:invalid@127.0.0.1:55999/engineering_intelligence_test",
    1,
  );
  expect(await badDatabase.checkDatabase()).toBe(false);
  await badDatabase.close();
});

it("worker process shuts down during a pending retry and resumes it", async () => {
  await queue.boss.offWork(INFRA_SMOKE_QUEUE);
  let worker = await startWorkerProcess();
  try {
    const id = await queue.boss.send(INFRA_SMOKE_QUEUE, {
      source: "invalid-smoke-payload",
      nonce: randomUUID(),
    });
    if (!id) throw new Error("Pending worker job was not submitted");

    const retryDeadline = Date.now() + 8000;
    let job = null;
    while (Date.now() < retryDeadline) {
      job = await queue.boss.getJobById(INFRA_SMOKE_QUEUE, id);
      if (job?.state === "retry") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(job?.state).toBe("retry");

    expect(worker.child.kill("SIGTERM")).toBe(true);
    expect(await waitForWorkerExit(worker.exited, 5000)).toEqual([0, null]);
    expect(worker.output).toContain(
      JSON.stringify({
        service: "worker",
        event: "stopped",
        status: "ok",
      }),
    );
    worker.lines.close();
    worker.errorLines.close();

    worker = await startWorkerProcess();
    const completionDeadline = Date.now() + 8000;
    while (Date.now() < completionDeadline) {
      job = await queue.boss.getJobById(INFRA_SMOKE_QUEUE, id);
      if (job?.state === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(job?.state).toBe("failed");
    expect(job?.retryCount).toBe(2);
  } finally {
    if (worker.child.exitCode === null && worker.child.signalCode === null) {
      worker.child.kill("SIGKILL");
      await worker.exited;
    }
    worker.lines.close();
    worker.errorLines.close();
  }
}, 20000);

it.each([
  [false, "SIGINT"],
  [false, "SIGTERM"],
  [true, "SIGINT"],
  [true, "SIGTERM"],
] as const)(
  "drains entered handler (compiled=%s, signal=%s)",
  async (compiled, signal) => {
    await queue.boss.offWork(INFRA_SMOKE_QUEUE);
    await database.prisma.infrastructureHeartbeat.deleteMany({});
    const worker = await startWorkerProcess(true, compiled);
    try {
      const entered = once(worker.child, "message", {
        signal: AbortSignal.timeout(5000),
      });
      const id = await queue.submitSmokeJob({
        source: "infra-smoke",
        nonce: randomUUID(),
      });
      expect((await entered)[0]).toEqual({ event: "handler_entered", id });
      const started = performance.now();
      const draining = once(worker.child, "message", {
        signal: AbortSignal.timeout(4000),
      });
      expect(worker.child.kill(signal)).toBe(true);
      expect((await draining)[0]).toEqual({ event: "draining" });
      worker.child.send("release");
      expect(await waitForWorkerExit(worker.exited, 5000)).toEqual([0, null]);
      expect(performance.now() - started).toBeLessThan(5000);
      expect((await queue.getSmokeJob(id))?.state).toBe("completed");
      expect(worker.output).toContain(
        JSON.stringify({
          service: "worker",
          event: "stopped",
          status: "ok",
        }),
      );
      expect(await database.prisma.infrastructureHeartbeat.count()).toBe(0);
    } finally {
      if (worker.child.exitCode === null && worker.child.signalCode === null) {
        worker.child.kill("SIGKILL");
        await worker.exited;
      }
      worker.lines.close();
      worker.errorLines.close();
    }
  },
  15000,
);

it("worker process reports bounded cleanup failure during database outage", async () => {
  const container = process.env.TEST_POSTGRES_CONTAINER;
  if (!container) throw new Error("Test container identity is missing");
  const worker = await startWorkerProcess();
  let paused = false;
  try {
    const pause = spawnSync("docker", ["pause", container], {
      encoding: "utf8",
    });
    if (pause.status !== 0)
      throw new Error(`Could not pause test-owned PostgreSQL: ${pause.stderr}`);
    paused = true;

    const shutdownStarted = performance.now();
    expect(worker.child.kill("SIGTERM")).toBe(true);
    const exitResult = await waitForWorkerExit(worker.exited, 5000);
    expect(performance.now() - shutdownStarted).toBeLessThan(5000);
    console.info(
      "outage signal-to-exit ms",
      Math.round(performance.now() - shutdownStarted),
    );
    expect(exitResult).toEqual([1, null]);
    expect(worker.output).toContain(
      JSON.stringify({
        service: "worker",
        event: "cleanup_failed",
        component: "deadline",
      }),
    );
    expect(worker.output).not.toContain(
      JSON.stringify({
        service: "worker",
        event: "stopped",
        status: "ok",
      }),
    );

    const unpause = spawnSync("docker", ["unpause", container], {
      encoding: "utf8",
    });
    if (unpause.status !== 0)
      throw new Error(
        `Could not resume test-owned PostgreSQL: ${unpause.stderr}`,
      );
    paused = false;
    expect(await database.checkDatabase()).toBe(true);
    const recoveryId = await queue.submitSmokeJob({
      source: "infra-smoke",
      nonce: randomUUID(),
    });
    const recoveryJob = await queue.getSmokeJob(recoveryId);
    expect(recoveryJob?.state).toBe("created");
  } finally {
    if (paused) {
      const unpause = spawnSync("docker", ["unpause", container], {
        encoding: "utf8",
      });
      if (unpause.status !== 0)
        throw new Error(
          `Could not resume test-owned PostgreSQL: ${unpause.stderr}`,
        );
    }
    if (worker.child.exitCode === null && worker.child.signalCode === null) {
      worker.child.kill("SIGKILL");
      await worker.exited;
    }
    worker.lines.close();
    worker.errorLines.close();
  }
}, 20000);

it("local storage contains writes and rejects traversal", async () => {
  const temporary = await storage.temporaryDirectory();
  expect(temporary).toContain(process.env.EI_DATA_DIR ?? ".local/test-data");
  const secondStorage = await createLocalStorage(storage.root, 1024 * 1024);
  await expect(
    secondStorage.cleanupTemporaryDirectory(temporary),
  ).rejects.toThrow(/not owned/i);
  await storage.cleanupTemporaryDirectory(temporary);
  await expect(storage.cleanupTemporaryDirectory(temporary)).rejects.toThrow(
    /not owned/i,
  );
  await storage.write("test/infra.txt", "synthetic");
  expect((await storage.read("test/infra.txt")).toString("utf8")).toBe(
    "synthetic",
  );
  expect(await storage.list("test")).toContain("infra.txt");
  await expect(storage.read("../outside")).rejects.toThrow(
    /traversal|invalid/i,
  );
  await storage.delete("test/infra.txt");
});

it("local storage rejects symlinks escaping the root", async () => {
  const testRoot = resolve(process.env.EI_DATA_DIR ?? ".local/test-data");
  const outsideFile = resolve(".local", `test-outside-${randomUUID()}.txt`);
  const linkPath = resolve(testRoot, "test-link");
  await rm(linkPath, { force: true });
  await writeFile(outsideFile, "outside", { mode: 0o600, flag: "wx" });
  await symlink(outsideFile, linkPath);
  try {
    await expect(storage.read("test-link")).rejects.toThrow(/symbolic/i);
  } finally {
    await rm(linkPath, { force: true });
    await rm(outsideFile, { force: true });
  }
});

it("Ollama adapter keeps the service optional", async () => {
  const ollama = createOllamaAdapter({
    baseUrl: "http://127.0.0.1:11434",
    chatModel: "qwen2.5-coder:7b",
    embeddingModel: "nomic-embed-text:latest",
    timeoutMs: 500,
  });
  const status = await ollama.status();
  expect([true, false]).toContain(status.available);
  expect(() => createOllamaAdapter({ baseUrl: "https://example.com" })).toThrow(
    /loopback/i,
  );
});

it("API liveness remains independent and ready returns 503 for degraded state", async () => {
  const app = createApp({
    readiness: async () => ({
      status: "degraded",
      checks: {
        database: "ready",
        pgvector: "ready",
        queue: "ready",
        storage: "ready",
        worker: "unavailable",
        ollama: "available",
        chatModel: "available",
        embeddingModel: "available",
      },
    }),
  });
  try {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toStrictEqual({ status: "ok" });
    const ready = await app.inject({ method: "GET", url: "/ready" });
    expect(ready.statusCode).toBe(503);
    expect(ready.json().checks.worker).toBe("unavailable");
  } finally {
    await app.close();
  }
});

it("heartbeat lifecycle covers multi-worker isolation, abrupt expiry, and 24-hour cleanup", async () => {
  await database.prisma.infrastructureHeartbeat.deleteMany({});
  const workerA = await startWorkerProcess();
  const workerB = await startWorkerProcess();
  try {
    const deadline = Date.now() + 5000;
    while (
      (await database.prisma.infrastructureHeartbeat.count()) < 2 &&
      Date.now() < deadline
    ) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const rows = await database.prisma.infrastructureHeartbeat.findMany();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.instanceId).not.toBe(rows[1]?.instanceId);

    expect(workerA.child.kill("SIGTERM")).toBe(true);
    expect(await waitForWorkerExit(workerA.exited, 5000)).toEqual([0, null]);

    const remainingAfterGraceful =
      await database.prisma.infrastructureHeartbeat.findMany();
    expect(remainingAfterGraceful).toHaveLength(1);
    expect(await database.checkWorkerHeartbeat(15000)).toBe(true);

    expect(workerB.child.kill("SIGKILL")).toBe(true);
    await waitForWorkerExit(workerB.exited, 5000);
    expect(await database.prisma.infrastructureHeartbeat.count()).toBe(1);
    expect(await database.checkWorkerHeartbeat(15000)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await database.checkWorkerHeartbeat(100)).toBe(false);

    const activeId = `active-${randomUUID()}`;
    const staleId = `stale-${randomUUID()}`;
    await database.upsertHeartbeat(activeId);
    await database.prisma.infrastructureHeartbeat.create({
      data: {
        instanceId: staleId,
        lastHeartbeatAt: new Date(Date.now() - 25 * 60 * 60 * 1000),
      },
    });
    const deleted = await database.cleanupStaleHeartbeats(24 * 60 * 60 * 1000);
    expect(deleted).toBe(1);
    expect(await database.readHeartbeat(staleId)).toBeNull();
    expect(await database.readHeartbeat(activeId)).toBeInstanceOf(Date);
  } finally {
    for (const w of [workerA, workerB]) {
      if (w.child.exitCode === null && w.child.signalCode === null) {
        w.child.kill("SIGKILL");
        await w.exited;
      }
      w.lines.close();
      w.errorLines.close();
    }
  }
}, 20000);

it("database role boundaries enforce least privilege and default infra grants", async () => {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL;
  if (!migrationUrl) throw new Error("MIGRATION_DATABASE_URL is missing");
  const migrationDb = await createInfrastructureDatabase(migrationUrl, 1);
  const queueDb = await createInfrastructureDatabase(queueUrl, 1);
  try {
    await migrationDb.pool.query(
      "CREATE TABLE infra.test_default_privs (id INTEGER PRIMARY KEY)",
    );
    await database.pool.query(
      "INSERT INTO infra.test_default_privs (id) VALUES (1)",
    );
    const selected = await database.pool.query(
      "SELECT id FROM infra.test_default_privs",
    );
    expect(selected.rows).toStrictEqual([{ id: 1 }]);
    await database.pool.query("DELETE FROM infra.test_default_privs");

    await expect(
      database.pool.query("CREATE TABLE public.unauth_app (id INTEGER)"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      queueDb.pool.query("SELECT 1 FROM infra.worker_heartbeats"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      queueDb.pool.query("CREATE TABLE public.unauth_queue (id INTEGER)"),
    ).rejects.toMatchObject({ code: "42501" });
    const queueDbCreate = await queueDb.pool.query(
      "SELECT has_database_privilege('ei_queue', current_database(), 'CREATE') AS can_create",
    );
    expect(queueDbCreate.rows[0]?.can_create).toBe(false);
  } finally {
    await migrationDb.pool
      .query("DROP TABLE IF EXISTS infra.test_default_privs")
      .catch(() => undefined);
    await migrationDb.close();
    await queueDb.close();
  }
});
