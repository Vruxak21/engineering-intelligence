import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { pinPackageManager } from "./helpers/pnpm-workspace.ts";

const INFRASTRUCTURE_URLS = [
  "DATABASE_URL",
  "QUEUE_DATABASE_URL",
  "MIGRATION_DATABASE_URL",
  "SHADOW_DATABASE_URL",
];

/**
 * `pnpm dev:api` runs scripts/api.mjs, which loads ../.local/infra.env and ../.env
 * relative to its own location. A developer's (possibly unreachable) infrastructure
 * configuration there makes the dev API wait for the database before listening, so
 * these launcher tests run in a test-owned workspace without those files. The launcher
 * and the API source are copied, never linked: Node resolves a linked entry script to its
 * real path, and the hot-reload test edits the source, which must never touch the
 * checkout (T2-02). Only the API's dependency directory is linked, so the real
 * dependencies run (pnpm refuses a linked root node_modules).
 */
function apiWorkspace() {
  const workspace = mkdtempSync(join(tmpdir(), "api-wrapper-"));
  onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, "apps/api"), { recursive: true });
  mkdirSync(join(workspace, "scripts"));
  for (const file of [
    "package.json",
    "pnpm-workspace.yaml",
    "apps/api/package.json",
    "scripts/api.mjs",
  ])
    copyFileSync(resolve(file), join(workspace, file));
  const pins = pinPackageManager(workspace);
  cpSync(resolve("apps/api/src"), join(workspace, "apps/api/src"), {
    recursive: true,
  });
  symlinkSync(
    resolve("apps/api/node_modules"),
    join(workspace, "apps/api/node_modules"),
  );
  for (const envFile of [".local/infra.env", ".env"])
    expect(existsSync(join(workspace, envFile))).toBe(false);
  // pnpm would have added to it, had it asked the registry.
  onTestFinished(() => expect(pins.unchanged()).toBe(true));
  return workspace;
}

/** The developer's shell may export database URLs; these tests exercise infrastructure-free mode. */
function launcherEnv(apiPort: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, API_PORT: apiPort };
  for (const key of INFRASTRUCTURE_URLS) delete env[key];
  return env;
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not allocate test-owned port");
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

async function exitWithin(
  child: ReturnType<typeof spawn>,
  milliseconds: number,
) {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    once(child, "exit"),
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(new Error(`Process did not exit within ${milliseconds}ms`)),
        milliseconds,
      );
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

it.each(["", "0", "65536", "1.5", "credential-sentinel"])(
  "pnpm dev:api rejects invalid API_PORT %j",
  async (value) => {
    const child = spawn("pnpm", ["dev:api"], {
      cwd: apiWorkspace(),
      env: launcherEnv(value),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    const [code] = await exitWithin(child, 5000);
    expect(code).toBe(1);
    expect(stderr).toContain(
      "API_PORT must be a decimal integer between 1 and 65535",
    );
    if (value === "credential-sentinel") expect(stderr).not.toContain(value);
  },
);

it("pnpm dev:api exits nonzero when the test-owned port is occupied", async () => {
  const occupied = createServer();
  await new Promise<void>((resolve, reject) => {
    occupied.once("error", reject);
    occupied.listen(0, "127.0.0.1", resolve);
  });
  const address = occupied.address();
  if (!address || typeof address === "string")
    throw new Error("Could not identify occupied test port");

  const child = spawn("pnpm", ["dev:api"], {
    cwd: apiWorkspace(),
    env: launcherEnv(String(address.port)),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  try {
    const [code] = await exitWithin(child, 5000);
    expect(code).toBe(1);
    expect(stderr).toContain("startup_failed");
  } finally {
    await new Promise<void>((resolve, reject) =>
      occupied.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

// The application must announce startup, restart after an edit and exit, each within
// 5 s; the test's own limit covers all three windows plus process start-up (T2-02).
it(
  "pnpm dev:api starts hot reload and cleans up on SIGTERM",
  { timeout: 20_000 },
  async () => {
    const port = await freePort();
    const workspace = apiWorkspace();
    const child = spawn("pnpm", ["dev:api"], {
      cwd: workspace,
      env: launcherEnv(String(port)),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    // The workspace's own copy of the source; the checkout is never edited.
    const sourcePath = join(workspace, "apps/api/src/main.ts");
    const originalSource = await readFile(sourcePath, "utf8");
    let listeningCount = 0;

    const listening = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("API did not announce initial startup")),
        5000,
      );
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk) => {
        listeningCount +=
          chunk.toString().split('"event":"listening"').length - 1;
        if (listeningCount >= 1) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    let retouch: NodeJS.Timeout | undefined;
    try {
      await listening;
      // T3-14: the restart must still follow within 5 s of the first edit. The edit is
      // repeated (with new content) every second inside that window, because macOS file
      // events are occasionally not delivered for a write made just after the watcher
      // starts; a watcher that never restarts still fails every repetition. It ends with
      // the first restart: where the API needs more than a second to start, the next edit
      // would stop it before it announces itself, and so on until the time is up.
      let edits = 1;
      await writeFile(sourcePath, `${originalSource}\n`);
      retouch = setInterval(() => {
        edits += 1;
        void writeFile(sourcePath, `${originalSource}${"\n".repeat(edits)}`);
      }, 1000);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("API hot reload did not restart")),
          5000,
        );
        child.stdout?.on("data", (chunk) => {
          if (chunk.toString().includes("Restarting")) clearInterval(retouch);
          listeningCount +=
            chunk.toString().split('"event":"listening"').length - 1;
          if (listeningCount >= 2) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
    } finally {
      if (retouch) clearInterval(retouch);
      try {
        process.kill(-child.pid!, "SIGTERM");
      } catch {
        if (child.exitCode === null) child.kill("SIGTERM");
      }
      await exitWithin(child, 5000).catch(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      });
    }

    expect(listeningCount).toBeGreaterThanOrEqual(2);
  },
);

it("API readiness clears its deadline timer before SIGTERM shutdown", async () => {
  const port = await freePort();
  const dataDirectory = resolve(".local", `api-lifecycle-${randomUUID()}`);
  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    API_PORT: String(port),
    EI_DATA_DIR: dataDirectory,
  };
  delete childEnv.DATABASE_URL;
  delete childEnv.QUEUE_DATABASE_URL;
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../apps/api/src/main.ts", import.meta.url))],
    {
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: childEnv,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const lines = createInterface({ input: child.stdout });
  const exited = once(child, "exit");
  const startupDeadline = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    const [line] = await Promise.race([
      once(lines, "line"),
      exited.then(() => {
        throw new Error("API exited before listening");
      }),
    ]);
    expect(JSON.parse(line)).toMatchObject({
      service: "api",
      event: "listening",
    });

    const response = await fetch(`http://127.0.0.1:${port}/ready`);
    expect(response.status).toBe(503);

    const start = performance.now();
    expect(child.kill("SIGTERM")).toBe(true);
    expect(await exitWithin(child, 1500)).toEqual([0, null]);
    expect(performance.now() - start).toBeLessThan(1500);
  } finally {
    clearTimeout(startupDeadline);
    lines.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
      await exited;
    }
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
