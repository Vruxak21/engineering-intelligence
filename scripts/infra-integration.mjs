import { randomBytes, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  readdirSync,
  unlinkSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { open, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const runId = randomUUID();
const shortRunId = runId.replaceAll("-", "").slice(0, 12);
const lockContents = `${process.pid}\n${runId}\n`;
const projectName = `engineering-intelligence-test-${shortRunId}`;
const testEnvFile = fileURLToPath(
  new URL(`../.local/test-${shortRunId}.env`, import.meta.url),
);
const lockFile = fileURLToPath(
  new URL("../.local/test-integration.lock", import.meta.url),
);

mkdirSync(fileURLToPath(new URL("../.local/", import.meta.url)), {
  recursive: true,
  mode: 0o700,
});

function secret() {
  return randomBytes(24).toString("hex");
}

async function acquireLock() {
  let handle;
  try {
    handle = await open(lockFile, "wx", 0o600);
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error)) throw error;
    if (error.code !== "EEXIST") throw error;

    let active = false;
    try {
      const owner = await readFile(lockFile, "utf8");
      const previousPid = Number(owner.split(/\r?\n/, 1)[0]);
      if (Number.isInteger(previousPid) && previousPid > 0) {
        try {
          process.kill(previousPid, 0);
          active = true;
        } catch (probeError) {
          if (
            !probeError ||
            typeof probeError !== "object" ||
            !("code" in probeError) ||
            probeError.code !== "ESRCH"
          )
            active = true;
        }
      }
    } catch (readError) {
      if (
        !readError ||
        typeof readError !== "object" ||
        !("code" in readError) ||
        readError.code !== "ENOENT"
      )
        throw readError;
    }

    if (active) {
      console.error(
        "An INFRA-001 integration invocation already owns the lock",
      );
      throw new Error("Integration lock is active");
    }
    console.error(
      "The INFRA-001 integration lock may be stale; verify its owner before removing it",
    );
    throw new Error(
      "Integration lock requires manual stale-owner verification",
    );
  }
  try {
    await handle.writeFile(lockContents);
  } finally {
    await handle.close();
  }
}

async function reserveLoopbackPort() {
  const server = createServer();
  /** @type {Promise<void>} */
  const listening = new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  await listening;
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not reserve a test-owned loopback port");
  const port = address.port;
  /** @type {Promise<void>} */
  const closed = new Promise((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  await closed;
  return port;
}

let interrupted = false;
/** @type {import("node:child_process").ChildProcess | undefined} */
let running;
function interrupt() {
  interrupted = true;
  running?.kill("SIGTERM");
}
process.on("SIGINT", interrupt);
process.on("SIGTERM", interrupt);

/** @param {string} command @param {string[]} args @param {string} cwd @param {NodeJS.ProcessEnv} env */
async function execute(command, args, cwd, env) {
  if (interrupted) throw new Error("Integration interrupted");
  const child = spawn(command, args, { cwd, env, stdio: "inherit" });
  running = child;
  try {
    return await new Promise(
      /** @param {(value:{status:number|null})=>void} resolve */ (
        resolve,
        reject,
      ) => {
        child.once("error", reject);
        child.once("close", (code) => resolve({ status: code }));
      },
    );
  } finally {
    running = undefined;
  }
}

const compose = [
  "compose",
  "-p",
  projectName,
  "--env-file",
  testEnvFile,
  "-f",
  "compose.yaml",
  "-f",
  "compose.test.yaml",
];

let exitCode = 0;
let testDataDir = `.local/test-data-${shortRunId}`;
let ownsLock = false;
let composeAttempted = false;
try {
  await acquireLock();
  ownsLock = true;
  const port = await reserveLoopbackPort();
  const db = `engineering_intelligence_test_${shortRunId}`;
  const shadowDb = `${db}_shadow`;
  const initPassword = secret();
  const appPassword = secret();
  const migrationPassword = secret();
  const queuePassword = secret();
  const lines = [
    `TEST_COMPOSE_PROJECT=${projectName}`,
    `TEST_POSTGRES_CONTAINER=${projectName}-postgres-1`,
    `POSTGRES_PORT=${port}`,
    `POSTGRES_DB=${db}`,
    "POSTGRES_USER=ei_init",
    `POSTGRES_PASSWORD=${initPassword}`,
    "POSTGRES_APP_USER=ei_app",
    `POSTGRES_APP_PASSWORD=${appPassword}`,
    "POSTGRES_MIGRATION_USER=ei_migrate",
    `POSTGRES_MIGRATION_PASSWORD=${migrationPassword}`,
    "POSTGRES_QUEUE_USER=ei_queue",
    `POSTGRES_QUEUE_PASSWORD=${queuePassword}`,
    `POSTGRES_SHADOW_DB=${shadowDb}`,
    `DATABASE_URL=postgresql://ei_app:${appPassword}@127.0.0.1:${port}/${db}`,
    `MIGRATION_DATABASE_URL=postgresql://ei_migrate:${migrationPassword}@127.0.0.1:${port}/${db}`,
    `QUEUE_DATABASE_URL=postgresql://ei_queue:${queuePassword}@127.0.0.1:${port}/${db}`,
    `SHADOW_DATABASE_URL=postgresql://ei_migrate:${migrationPassword}@127.0.0.1:${port}/${shadowDb}`,
    "OLLAMA_BASE_URL=http://127.0.0.1:11434",
    "OLLAMA_CHAT_MODEL=qwen2.5-coder:7b",
    "OLLAMA_EMBED_MODEL=nomic-embed-text:latest",
    `EI_DATA_DIR=${testDataDir}`,
    "WORKER_CONCURRENT_JOBS=2",
    "JOB_TIMEOUT_MS=30000",
    "HEARTBEAT_INTERVAL_MS=5000",
    "HEARTBEAT_LEASE_MS=15000",
    "LOG_LEVEL=error",
  ];
  writeFileSync(testEnvFile, `${lines.join("\n")}\n`, { mode: 0o600 });
  chmodSync(testEnvFile, 0o600);

  const testEnv = Object.fromEntries(
    readFileSync(testEnvFile, "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );

  const isolatedEnv = { ...process.env, ...testEnv };
  composeAttempted = true;
  const up = await execute(
    "docker",
    [...compose, "up", "-d", "--wait"],
    root,
    isolatedEnv,
  );
  if (up.status !== 0) throw new Error("Test PostgreSQL did not become ready");
  const migrate = await execute(
    process.execPath,
    [
      "node_modules/prisma/build/index.js",
      "migrate",
      "deploy",
      "--config",
      "prisma7.config.ts",
    ],
    fileURLToPath(new URL("../packages/database/", import.meta.url)),
    isolatedEnv,
  );
  if (migrate.status !== 0) throw new Error("Test migration failed");

  const test = await execute(
    process.execPath,
    [
      fileURLToPath(
        new URL("../node_modules/vitest/vitest.mjs", import.meta.url),
      ),
      "run",
      "--config",
      "vitest.integration.config.ts",
      "tests/infrastructure.test.ts",
      "tests/ingestion-integration.test.ts",
      "tests/ingestion-pipeline.test.ts",
      "tests/ing002-integration.test.ts",
      "tests/ing002-pipeline.test.ts",
      "tests/ing003-pipeline.test.ts",
      "tests/idx001-pipeline.test.ts",
    ],
    root,
    isolatedEnv,
  );
  exitCode = test.status ?? 1;
} catch (error) {
  exitCode = 1;
  console.error(
    JSON.stringify({
      service: "infra",
      event: "integration_failed",
      reason: error instanceof Error ? "exception" : "unknown",
    }),
  );
} finally {
  if (composeAttempted) {
    const down = spawnSync(
      "docker",
      [...compose, "down", "-v", "--remove-orphans"],
      { cwd: root, stdio: "inherit" },
    );
    if (down.status !== 0 && exitCode === 0) exitCode = down.status ?? 1;
  }
  if (ownsLock) {
    if (existsSync(testEnvFile)) unlinkSync(testEnvFile);
    try {
      if (readFileSync(lockFile, "utf8") === lockContents) unlinkSync(lockFile);
    } catch (error) {
      if (
        !error ||
        typeof error !== "object" ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    }
    const testData = fileURLToPath(
      new URL(`../${testDataDir}/`, import.meta.url),
    );
    // Published snapshots are read-only (directories 0500): restore owner write first.
    makeRemovable(testData);
    rmSync(testData, { recursive: true, force: true });
  }
  process.exitCode = exitCode;
}

/**
 * Gives the owner write permission on every real directory (links are not followed).
 * @param {string} root
 */
function makeRemovable(root) {
  const pending = [root];
  while (pending.length > 0) {
    const current = /** @type {string} */ (pending.pop());
    try {
      chmodSync(current, 0o700);
      for (const entry of readdirSync(current, { withFileTypes: true }))
        if (entry.isDirectory()) pending.push(join(current, entry.name));
    } catch {
      // Gone or unreadable: rmSync reports what cannot be removed.
    }
  }
}
