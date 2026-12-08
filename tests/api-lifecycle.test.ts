import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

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
      cwd: fileURLToPath(new URL("../", import.meta.url)),
      env: { ...process.env, API_PORT: value },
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
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, API_PORT: String(address.port) },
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

it("pnpm dev:api starts hot reload and cleans up on SIGTERM", async () => {
  const port = await freePort();
  const child = spawn("pnpm", ["dev:api"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: { ...process.env, API_PORT: String(port) },
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const sourceUrl = new URL("../apps/api/src/main.ts", import.meta.url);
  const originalSource = await readFile(sourceUrl, "utf8");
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

  try {
    await listening;
    await writeFile(sourceUrl, `${originalSource}\n`);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("API hot reload did not restart")),
        5000,
      );
      child.stdout?.on("data", (chunk) => {
        listeningCount +=
          chunk.toString().split('"event":"listening"').length - 1;
        if (listeningCount >= 2) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
  } finally {
    await writeFile(sourceUrl, originalSource);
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
});
