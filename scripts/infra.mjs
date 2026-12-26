import { randomBytes, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
  existsSync,
} from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseEnv } from "node:util";
import {
  foreignContainersMessage,
  projectContainersArgs,
  selectProject,
} from "./compose-project.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const localDir = new URL("../.local/", import.meta.url);
const envFile = new URL("../.local/infra.env", import.meta.url);

/** @type {string} */
let project;
try {
  project = selectProject(
    process.env,
    existsSync(fileURLToPath(envFile))
      ? parseEnv(readFileSync(fileURLToPath(envFile), "utf8"))
      : null,
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

/**
 * A checkout without .local/infra.env would generate new credentials. Refuse when the project
 * already has containers (created from another checkout): recreating them with new
 * credentials, or `down` from here, would disrupt that checkout's database.
 */
function refuseForeignContainers() {
  const result = spawnSync("docker", projectContainersArgs(project), {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0)
    throw new Error(
      "Could not list Docker containers; is Docker running? Nothing was changed.",
    );
  if (result.stdout.trim() !== "")
    throw new Error(foreignContainersMessage(project));
}

function secret() {
  return randomBytes(24).toString("hex");
}

function ensureLocalEnv() {
  if (existsSync(fileURLToPath(envFile))) {
    const line = readFileSync(fileURLToPath(envFile), "utf8")
      .split(/\r?\n/)
      .find((item) => item.startsWith("POSTGRES_PORT="));
    const port = line?.slice("POSTGRES_PORT=".length) ?? "5432";
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
      throw new Error(
        "POSTGRES_PORT must be a decimal integer between 1 and 65535",
      );
    return;
  }
  refuseForeignContainers();
  mkdirSync(fileURLToPath(localDir), { recursive: true, mode: 0o700 });
  const port = process.env.POSTGRES_PORT ?? "5432";
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new Error(
      "POSTGRES_PORT must be a decimal integer between 1 and 65535",
    );
  const db = process.env.POSTGRES_DB ?? "engineering_intelligence";
  const initPassword = process.env.POSTGRES_PASSWORD ?? secret();
  const appPassword = process.env.POSTGRES_APP_PASSWORD ?? secret();
  const migrationPassword = process.env.POSTGRES_MIGRATION_PASSWORD ?? secret();
  const queuePassword = process.env.POSTGRES_QUEUE_PASSWORD ?? secret();
  const shadowDb =
    process.env.POSTGRES_SHADOW_DB ?? "engineering_intelligence_shadow";
  const env = [
    `EI_COMPOSE_PROJECT=${project}`,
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
    "EI_DATA_DIR=.local/data",
    "WORKER_CONCURRENT_JOBS=2",
    "JOB_TIMEOUT_MS=30000",
    "HEARTBEAT_INTERVAL_MS=5000",
    "HEARTBEAT_LEASE_MS=15000",
    "LOG_LEVEL=info",
  ].join("\n");
  writeFileSync(fileURLToPath(envFile), `${env}\n`, { mode: 0o600 });
  chmodSync(fileURLToPath(envFile), 0o600);
  mkdirSync(fileURLToPath(new URL("../.local/data/", import.meta.url)), {
    recursive: true,
    mode: 0o700,
  });
}

/** @param {string[]} extra */
function composeArgs(extra = []) {
  return [
    "compose",
    "-p",
    project,
    "--env-file",
    fileURLToPath(envFile),
    "-f",
    "compose.yaml",
    ...extra,
  ];
}

/** @param {string[]} args */
function run(args) {
  const result = spawnSync("docker", args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** @param {string[]} args */
function runNode(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** @param {string} name */
function envValue(name) {
  const line = readFileSync(fileURLToPath(envFile), "utf8")
    .split(/\r?\n/)
    .find((item) => item.startsWith(`${name}=`));
  if (!line)
    throw new Error(`${name} is missing from local infrastructure config`);
  return line.slice(name.length + 1);
}

const command = process.argv[2] ?? "";

if (
  ["up", "down", "status", "logs", "backup", "restore-test", "smoke"].includes(
    command,
  )
) {
  try {
    ensureLocalEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

switch (command) {
  case "up":
    run(composeArgs(["up", "-d", "--wait"]));
    run(
      composeArgs([
        "exec",
        "-T",
        "postgres",
        "/bin/sh",
        "/docker-entrypoint-initdb.d/20-infra-init.sh",
      ]),
    );
    break;
  case "down":
    run(composeArgs(["down"]));
    break;
  case "status":
    run(composeArgs(["ps"]));
    break;
  case "logs":
    run(composeArgs(["logs", "--tail", "200", "postgres"]));
    break;
  case "backup": {
    const backupDir = new URL("../.local/backups/", import.meta.url);
    mkdirSync(fileURLToPath(backupDir), { recursive: true, mode: 0o700 });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const output = fileURLToPath(
      new URL(
        `../.local/backups/engineering-intelligence-${timestamp}.dump`,
        import.meta.url,
      ),
    );
    const db = envValue("POSTGRES_DB");
    const user = envValue("POSTGRES_USER");
    const result = spawnSync(
      "docker",
      composeArgs([
        "exec",
        "-T",
        "postgres",
        "pg_dump",
        "--format=custom",
        `--dbname=${db}`,
        `--username=${user}`,
      ]),
      { cwd: root, encoding: null },
    );
    if (result.error) throw result.error;
    if (result.status !== 0) process.exit(result.status ?? 1);
    writeFileSync(output, result.stdout, { mode: 0o600 });
    chmodSync(output, 0o600);
    console.log(
      JSON.stringify({ service: "infra", event: "backup_created", output }),
    );
    break;
  }
  case "restore-test": {
    const backupArgument = process.argv[3];
    if (!backupArgument) {
      console.error(
        "infra:restore:test requires an explicitly supplied .dump backup path",
      );
      process.exit(2);
    }
    const backupPath = backupArgument.startsWith("/")
      ? backupArgument
      : fileURLToPath(new URL(`../${backupArgument}`, import.meta.url));
    if (!existsSync(backupPath)) {
      console.error("The supplied backup file does not exist");
      process.exit(2);
    }
    const initRole = envValue("POSTGRES_USER");
    const migrationRole = envValue("POSTGRES_MIGRATION_USER");
    const testDatabase = `engineering_intelligence_restore_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const exists = spawnSync(
      "docker",
      composeArgs([
        "exec",
        "-T",
        "postgres",
        "psql",
        "-U",
        initRole,
        "-d",
        "postgres",
        "-tAc",
        `SELECT 1 FROM pg_database WHERE datname='${testDatabase}'`,
      ]),
      { cwd: root, encoding: "utf8" },
    );
    if (exists.status !== 0) process.exit(exists.status ?? 1);
    if (exists.stdout.trim() === "1") {
      console.error(
        "The isolated restore-test database already exists; refusing to overwrite it",
      );
      process.exit(2);
    }
    const create = spawnSync(
      "docker",
      composeArgs([
        "exec",
        "-T",
        "postgres",
        "createdb",
        "-U",
        initRole,
        "-O",
        migrationRole,
        testDatabase,
      ]),
      { cwd: root },
    );
    if (create.status !== 0) process.exit(create.status ?? 1);
    try {
      const restore = spawnSync(
        "docker",
        composeArgs([
          "exec",
          "-T",
          "postgres",
          "pg_restore",
          "-U",
          initRole,
          "-d",
          testDatabase,
          "--no-owner",
          "--no-privileges",
        ]),
        { cwd: root, input: readFileSync(backupPath) },
      );
      if (restore.status !== 0) throw new Error("Synthetic restore failed");
      const verify = spawnSync(
        "docker",
        composeArgs([
          "exec",
          "-T",
          "postgres",
          "psql",
          "-U",
          initRole,
          "-d",
          testDatabase,
          "-tAc",
          "SELECT to_regclass('infra.worker_heartbeats') IS NOT NULL;",
        ]),
        { cwd: root, encoding: "utf8" },
      );
      if (verify.status !== 0) throw new Error("Restore verification failed");
      if (verify.stdout.trim() !== "t") {
        throw new Error("Restored infrastructure table verification failed");
      }
      console.log(
        JSON.stringify({
          service: "infra",
          event: "restore_test_verified",
          database: testDatabase,
        }),
      );
    } finally {
      const drop = spawnSync(
        "docker",
        composeArgs([
          "exec",
          "-T",
          "postgres",
          "dropdb",
          "-U",
          initRole,
          "--if-exists",
          testDatabase,
        ]),
        { cwd: root, stdio: "inherit" },
      );
      if (drop.status !== 0)
        throw new Error("Synthetic restore cleanup failed");
    }
    break;
  }
  case "smoke":
    runNode(["scripts/infra-smoke.mjs"]);
    break;
  case "integration":
    runNode(["scripts/infra-integration.mjs", ...process.argv.slice(3)]);
    break;
  default:
    throw new Error(`Unknown infra command: ${command}`);
}
