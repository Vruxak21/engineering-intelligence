import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { beforeAll, expect, it } from "vitest";

beforeAll(() => {
  const built = spawnSync(
    "pnpm",
    ["--filter", "@local/worker", "run", "build"],
    { cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8" },
  );
  if (built.status !== 0)
    throw new Error(`Worker build failed: ${built.stderr.trim()}`);
});

it.each(["SIGINT", "SIGTERM"] as const)(
  "worker exits cleanly on %s",
  async (signal) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("../apps/worker/src/main.ts", import.meta.url))],
      { stdio: ["ignore", "pipe", "pipe"] },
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
      { stdio: ["ignore", "pipe", "pipe"] },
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
  const child = spawn("pnpm", ["dev:worker"], {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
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
