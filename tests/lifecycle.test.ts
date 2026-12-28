import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { pinPackageManager } from "./helpers/pnpm-workspace.ts";

const INFRASTRUCTURE_URLS = [
  "DATABASE_URL",
  "QUEUE_DATABASE_URL",
  "MIGRATION_DATABASE_URL",
  "SHADOW_DATABASE_URL",
];

/** The developer's shell may export database URLs; these tests exercise infrastructure-free mode. */
function infrastructureFreeEnv() {
  const env = { ...process.env };
  for (const key of INFRASTRUCTURE_URLS) delete env[key];
  return env;
}

beforeAll(() => {
  const built = spawnSync(
    "pnpm",
    ["--filter", "@local/worker", "run", "build"],
    { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8" },
  );
  if (built.status !== 0)
    throw new Error(`Worker build failed: ${built.stderr.trim()}`);
  // Build preparation only, not an application timing contract: the build runs through
  // pnpm, whose pre-run dependency verification was measured at 3.5–5.7 s per invocation
  // while the lockfile fails the supply-chain policy (about 0.3 s once it passes).
}, 30_000);

it.each(["SIGINT", "SIGTERM"] as const)(
  "worker exits cleanly on %s",
  async (signal) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("../apps/worker/src/main.ts", import.meta.url))],
      { env: infrastructureFreeEnv(), stdio: ["ignore", "pipe", "pipe"] },
    );
    const lines = createInterface({ input: child.stdout });
    const exited = once(child, "exit");
    const deadline = setTimeout(() => child.kill("SIGKILL"), 8000);
    try {
      const [line] = await Promise.race([
        once(lines, "line"),
        exited.then(() => {
          throw new Error("Exited before readiness");
        }),
      ]);
      expect(JSON.parse(line)).toEqual({ service: "worker", event: "ready" });
      const start = performance.now();
      expect(child.kill(signal)).toBe(true);
      expect(await exited).toEqual([0, null]);
      expect(performance.now() - start).toBeLessThanOrEqual(5000);
    } finally {
      clearTimeout(deadline);
      lines.close();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    }
  },
  10000,
);

it.each(["SIGINT", "SIGTERM"] as const)(
  "compiled worker exits cleanly on %s",
  async (signal) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("../apps/worker/dist/main.js", import.meta.url))],
      { env: infrastructureFreeEnv(), stdio: ["ignore", "pipe", "pipe"] },
    );
    const lines = createInterface({ input: child.stdout });
    const exited = once(child, "exit");
    const deadline = setTimeout(() => child.kill("SIGKILL"), 8000);
    try {
      const [line] = await Promise.race([
        once(lines, "line"),
        exited.then(() => {
          throw new Error("Exited before readiness");
        }),
      ]);
      expect(JSON.parse(line)).toEqual({ service: "worker", event: "ready" });
      const start = performance.now();
      expect(child.kill(signal)).toBe(true);
      expect(await exited).toEqual([0, null]);
      expect(performance.now() - start).toBeLessThanOrEqual(5000);
    } finally {
      clearTimeout(deadline);
      lines.close();
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await exited;
      }
    }
  },
  10000,
);

it("pnpm worker process group termination remains an intentional wrapper signal", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "worker-wrapper-"));
  onTestFinished(() => rmSync(workspace, { recursive: true, force: true }));
  mkdirSync(join(workspace, "apps/worker"), { recursive: true });
  for (const file of [
    "package.json",
    "pnpm-workspace.yaml",
    "apps/worker/package.json",
  ])
    copyFileSync(resolve(file), join(workspace, file));
  pinPackageManager(workspace);
  symlinkSync(resolve("apps/worker/src"), join(workspace, "apps/worker/src"));
  // The worker's dev script loads ../../.local/infra.env and ../../.env relative to
  // apps/worker. In this test-owned workspace neither file exists, so the developer's
  // infrastructure configuration cannot switch the child into database-backed mode.
  for (const envFile of [".local/infra.env", ".env"])
    expect(existsSync(join(workspace, envFile))).toBe(false);
  const env = infrastructureFreeEnv();
  const child = spawn("pnpm", ["dev:worker"], {
    cwd: workspace,
    env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  const exited = once(child, "exit");
  let output = "";
  const collect = (line: string) => {
    output += `${line}\n`;
  };
  lines.on("line", collect);
  let errors = "";
  child.stderr.on("data", (chunk: Buffer) => {
    errors += chunk.toString();
  });
  const deadline = setTimeout(() => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }, 8000);

  try {
    await Promise.race([
      once(lines, "line").then((args) => {
        const line = String(args[0]);
        expect(JSON.parse(line)).toEqual({
          service: "worker",
          event: "ready",
        });
      }),
      exited.then(() => {
        throw new Error("Worker exited before readiness");
      }),
    ]);
    expect(child.pid).toBeDefined();
    const start = performance.now();
    process.kill(-child.pid!, "SIGTERM");
    const [code, signal] = await exited;
    expect(performance.now() - start).toBeLessThanOrEqual(5000);
    expect(code === 0 || (code === null && signal === "SIGTERM")).toBe(true);
    expect(output).toContain('"event":"stopped"');
    expect(errors).not.toContain("startup_failed");
  } finally {
    clearTimeout(deadline);
    lines.close();
    if (child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      await once(child, "exit").catch(() => undefined);
    }
  }
});
