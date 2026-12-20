import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APP_ORDER,
  COMPOSE_PROJECT,
  acquireLock,
  composeArgs,
  devPaths,
  down,
  nodeFs,
  parseArgs,
  parsePsOutput,
  parseWorkerLine,
  prepareLog,
  readState,
  releaseLock,
  resolveConfig,
  status,
  up,
  validatePort,
  writeState,
} from "../scripts/dev-lib.mjs";
import {
  composeProject,
  projectContainersArgs,
  selectProject,
} from "../scripts/compose-project.mjs";
import type {
  DevDeps,
  DevFs,
  DevState,
  ExecResult,
  Flags,
  ProcRecord,
} from "../scripts/dev-lib.mjs";

const ROOT = "/repo";
const SELF_PID = 500;
const SELF = { startTime: "T500", command: "node scripts/dev.mjs up" };

type Identity = { startTime: string; command: string };

function memoryFs(initial: string[] = []) {
  const files = new Map<string, string>();
  const modes = new Map<string, number>();
  for (const path of initial) files.set(path, "");
  const fs: DevFs = {
    exists: (path) =>
      files.has(path) ||
      [...files.keys()].some((f) => f.startsWith(`${path}/`)),
    readFile(path) {
      const value = files.get(path);
      if (value === undefined) throw new Error(`ENOENT ${path}`);
      return value;
    },
    writeFile(path, data, mode) {
      files.set(path, data);
      modes.set(path, mode);
    },
    appendFile(path, data, mode) {
      files.set(path, (files.get(path) ?? "") + data);
      if (!modes.has(path)) modes.set(path, mode);
    },
    createExclusive(path, data, mode) {
      if (files.has(path)) return false;
      files.set(path, data);
      modes.set(path, mode);
      return true;
    },
    mkdir(path, mode) {
      modes.set(path, mode);
    },
    rm(path) {
      files.delete(path);
    },
    size: (path) => (files.has(path) ? (files.get(path) ?? "").length : null),
    rename(from, to) {
      const value = files.get(from);
      if (value === undefined) throw new Error(`ENOENT ${from}`);
      files.set(to, value);
      files.delete(from);
    },
  };
  return { fs, files, modes };
}

function createWorld(
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    files?: string[];
  } = {},
) {
  const memory = memoryFs([
    `${ROOT}/node_modules`,
    `${ROOT}/packages/database/generated/prisma`,
    `${ROOT}/.local/infra.env`,
    "/Applications/Docker.app",
    ...(options.files ?? []),
  ]);
  const world = {
    clock: 0,
    nextPid: 1000,
    dockerRunning: true,
    dockerLaunched: false,
    dockerBootPolls: 2,
    dockerNeverStarts: false,
    dockerContext: "desktop-linux",
    systemdEnabled: false,
    infraRunning: false,
    projectContainers: false,
    /** Number of processInfo calls per new pid that still show the parent (fork before exec). */
    preExecReads: 0,
    preExecSeen: new Map<number, number>(),
    /** Reads per new pid that show pnpm's shell wrapper before it execs the real binary. */
    wrapperReads: 0,
    wrapperSeen: new Map<number, number>(),
    ollamaQuitStatus: 0,
    composeStopHangs: false,
    spawnEnvs: [] as NodeJS.ProcessEnv[],
    infraUpStatus: 0,
    migrateStatus: 0,
    ollamaReachable: true,
    ollamaStartsOnLaunch: true,
    models: ["qwen2.5-coder:7b", "nomic-embed-text:latest"],
    busyPorts: new Set<number>(),
    alive: new Map<number, Identity>(),
    ignoreSigterm: new Set<number>(),
    onPath: new Set<string>(),
    workerLine: '{"service":"worker","event":"ready"}',
    apiReady: true,
    events: [] as string[],
    execCalls: [] as Array<{ command: string; args: string[] }>,
    kills: [] as Array<{ pid: number; signal: string }>,
    logs: [] as string[],
    signalHandlers: [] as Array<(signal: NodeJS.Signals) => void>,
    tails: new Map<string, Array<(line: string) => void>>(),
    pendingLines: new Map<string, string[]>(),
    exitListeners: new Map<
      number,
      Array<(code: number | null, signal: string | null) => void>
    >(),
    memory,
  };

  const deliver = (file: string) => {
    const lines = world.pendingLines.get(file) ?? [];
    world.pendingLines.delete(file);
    for (const line of lines)
      for (const listener of world.tails.get(file) ?? []) listener(line);
  };

  const result = (status: number, stdout = ""): ExecResult => ({
    status,
    stdout,
    stderr: "",
  });

  const exec: DevDeps["exec"] = async (command, args) => {
    world.execCalls.push({ command, args });
    world.events.push(`exec ${command} ${args.join(" ")}`);
    const joined = args.join(" ");
    if (command === "docker" && joined === "info") {
      if (
        !world.dockerRunning &&
        world.dockerLaunched &&
        !world.dockerNeverStarts
      ) {
        world.dockerBootPolls -= 1;
        if (world.dockerBootPolls <= 0) world.dockerRunning = true;
      }
      return result(world.dockerRunning ? 0 : 1);
    }
    if (command === "docker" && joined === "context show")
      return result(0, `${world.dockerContext}\n`);
    if (command === "open" && joined === "-g -a Docker") {
      world.dockerLaunched = true;
      return result(0);
    }
    if (command === "open" && joined === "-g -a Ollama") {
      world.ollamaReachable = world.ollamaStartsOnLaunch;
      return result(0);
    }
    if (command === "powershell.exe") {
      if (joined.includes("Docker Desktop.exe")) world.dockerLaunched = true;
      if (joined.includes("ollama app.exe"))
        world.ollamaReachable = world.ollamaStartsOnLaunch;
      return result(0);
    }
    if (
      command === "systemctl" &&
      joined === "--user is-enabled docker-desktop"
    )
      return result(world.systemdEnabled ? 0 : 1);
    if (command === "systemctl" && joined === "--user start docker-desktop") {
      world.dockerLaunched = true;
      return result(0);
    }
    if (command === "osascript" && joined.includes("Ollama")) {
      if (world.ollamaQuitStatus === 0) world.ollamaReachable = false;
      return result(world.ollamaQuitStatus);
    }
    if (command === "docker" && args[0] === "ps" && args.includes("-a"))
      return result(0, world.projectContainers ? "c0ffee\n" : "");
    if (command === "docker" && args[0] === "compose") {
      if (args.includes("ps"))
        return result(0, world.infraRunning ? "abc\n" : "");
      if (args.includes("stop")) {
        if (world.composeStopHangs) return new Promise<ExecResult>(() => {});
        world.infraRunning = false;
      }
      return result(0);
    }
    if (args.some((arg) => arg.endsWith("infra.mjs"))) {
      if (world.infraUpStatus === 0) world.infraRunning = true;
      return result(world.infraUpStatus);
    }
    if (args.includes("migrate") && args.includes("status"))
      return result(
        1,
        "1 migration found\nFollowing migration have not yet been applied: x",
      );
    if (args.includes("db:migrate:deploy")) return result(world.migrateStatus);
    return result(0);
  };

  const deps: DevDeps = {
    root: ROOT,
    env: options.env ?? {},
    platform: options.platform ?? "darwin",
    nodeVersion: "v24.24.0",
    execPath: "/usr/bin/node",
    pid: SELF_PID,
    exec,
    spawn(command, args, spawnOptions) {
      const pid = world.nextPid++;
      world.alive.set(pid, {
        startTime: `T${pid}`,
        command: `${command} ${args.join(" ")}`,
      });
      world.events.push(`spawn ${args.join(" ")}`);
      world.spawnEnvs.push(spawnOptions.env);
      if (args.includes("@local/worker"))
        world.pendingLines.set(spawnOptions.logFile, [
          "> @local/worker dev",
          world.workerLine,
        ]);
      if (args[0] === "serve" && world.ollamaStartsOnLaunch)
        world.ollamaReachable = true;
      return {
        pid,
        onExit(listener) {
          world.exitListeners.set(pid, [
            ...(world.exitListeners.get(pid) ?? []),
            listener,
          ]);
        },
      };
    },
    async fetch(url) {
      world.events.push(`fetch ${url}`);
      const path = new URL(url).pathname;
      if (url.includes(":11434") || url.includes(":11999")) {
        if (!world.ollamaReachable) return null;
        if (path === "/api/tags")
          return {
            status: 200,
            body: JSON.stringify({
              models: world.models.map((name) => ({ name })),
            }),
          };
        return { status: 200, body: '{"version":"0.9.0"}' };
      }
      if (path === "/ready")
        return world.apiReady
          ? { status: 200, body: '{"status":"ready"}' }
          : { status: 503, body: '{"status":"degraded"}' };
      return { status: 200, body: "ok" };
    },
    kill(pid, signal) {
      world.kills.push({ pid, signal });
      const target = Math.abs(pid);
      if (signal === "SIGKILL" || !world.ignoreSigterm.has(target)) {
        world.alive.delete(target);
        for (const listener of world.exitListeners.get(target) ?? [])
          listener(null, signal);
      }
      return true;
    },
    isAlive: (pid) => world.alive.has(Math.abs(pid)),
    async processInfo(pid) {
      if (pid === SELF_PID) return SELF;
      const seen = world.preExecSeen.get(pid) ?? 0;
      if (world.alive.has(pid) && seen < world.preExecReads) {
        world.preExecSeen.set(pid, seen + 1);
        return { startTime: `T${pid}`, command: SELF.command };
      }
      const identity = world.alive.get(pid);
      const wrapped = world.wrapperSeen.get(pid) ?? 0;
      if (identity && wrapped < world.wrapperReads) {
        world.wrapperSeen.set(pid, wrapped + 1);
        return {
          startTime: identity.startTime,
          command: identity.command.replace(
            /^\S+/,
            "/bin/sh /home/u/pnpm/bin/pnpm",
          ),
        };
      }
      return identity ?? null;
    },
    which: (name) => (world.onPath.has(name) ? `/usr/local/bin/${name}` : null),
    tail(file, onLine) {
      world.tails.set(file, [...(world.tails.get(file) ?? []), onLine]);
      void Promise.resolve().then(() => deliver(file));
      return () => {
        world.tails.set(
          file,
          (world.tails.get(file) ?? []).filter((item) => item !== onLine),
        );
      };
    },
    onSignal(handler) {
      world.signalHandlers.push(handler);
      return () => {
        world.signalHandlers = world.signalHandlers.filter(
          (item) => item !== handler,
        );
      };
    },
    fs: memory.fs,
    now: () => world.clock,
    async sleep(ms) {
      world.clock += ms;
      await new Promise((resolve) => setImmediate(resolve));
    },
    async portFree(port) {
      return !world.busyPorts.has(port);
    },
    log: (line) => world.logs.push(line),
  };
  return { world, deps };
}

function flags(overrides: Partial<Flags> = {}): Flags {
  return {
    detach: true,
    skipMigrate: false,
    exitOnCrash: false,
    infra: false,
    quitOllama: false,
    quitDocker: false,
    follow: false,
    target: null,
    ...overrides,
  };
}

const statePath = devPaths(ROOT).state;

function storedState(deps: DevDeps) {
  return readState(deps);
}

function aliveRecord(
  world: ReturnType<typeof createWorld>["world"],
  name: ProcRecord["name"],
): ProcRecord {
  const pid = world.nextPid++;
  const identity = { startTime: `T${pid}`, command: `pnpm ${name}` };
  world.alive.set(pid, identity);
  return {
    name,
    pid,
    pgid: pid,
    ...identity,
    logFile: `${ROOT}/.local/dev/logs/${name}.log`,
  };
}

function baseState(overrides: Partial<DevState> = {}): DevState {
  return {
    version: 1,
    sessionId: "s1",
    mode: "detached",
    supervisorPid: null,
    docker: { wasRunning: true, startedByUs: false, method: null },
    ollama: { wasRunning: true, startedByUs: false, method: null },
    infra: { wasRunning: false, startedByUs: true },
    processes: [],
    ...overrides,
  };
}

function composeCalls(world: ReturnType<typeof createWorld>["world"]) {
  return world.execCalls.filter(
    (call) => call.command === "docker" && call.args[0] === "compose",
  );
}

describe("dev:up", () => {
  it("runs the steps in order and starts worker, api, then web", async () => {
    const { world, deps } = createWorld();
    expect(await up(deps, flags())).toBe(0);
    expect(world.logs.filter((line) => line.startsWith("==> "))).toEqual([
      "==> Preflight",
      "==> Checking for a running session",
      "==> Docker",
      "==> Ollama (optional)",
      "==> PostgreSQL",
      "==> Database",
      "==> Ports",
      "==> Apps",
      "==> Access",
    ]);
    const index = (prefix: string) =>
      world.events.findIndex((event) => event.startsWith(prefix));
    expect(index("exec docker info")).toBeLessThan(
      index("fetch http://127.0.0.1:11434"),
    );
    expect(index("fetch http://127.0.0.1:11434")).toBeLessThan(
      index("exec /usr/bin/node /repo/scripts/infra.mjs up"),
    );
    expect(index("exec /usr/bin/node /repo/scripts/infra.mjs up")).toBeLessThan(
      index("exec pnpm db:migrate:deploy"),
    );
    expect(index("exec pnpm db:migrate:deploy")).toBeLessThan(
      index("spawn --filter @local/worker"),
    );
    expect(index("spawn --filter @local/worker")).toBeLessThan(
      index("spawn --filter @local/api"),
    );
    expect(index("spawn --filter @local/api")).toBeLessThan(
      index("spawn --filter @local/web"),
    );
    const state = storedState(deps);
    expect(state?.processes.map((p) => p.name)).toEqual([...APP_ORDER]);
    expect(state?.infra).toEqual({ wasRunning: false, startedByUs: true });
    expect(state?.supervisorPid).toBeNull();
    expect(world.logs).toContain("Revfolio is running.");
    expect(world.logs.join("\n")).not.toMatch(/password|secret/i);
  });

  it("pins every compose call to the project and never destroys data", async () => {
    const { world, deps } = createWorld();
    await up(deps, flags());
    world.infraRunning = true;
    await down(deps, flags({ infra: true }));
    const calls = composeCalls(world);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.args.slice(0, 3)).toEqual(["compose", "-p", COMPOSE_PROJECT]);
      for (const forbidden of [
        "-v",
        "down",
        "reset",
        "--remove-orphans",
        "--volumes",
      ])
        expect(call.args).not.toContain(forbidden);
    }
    for (const call of world.execCalls)
      expect(call.args.join(" ")).not.toMatch(
        /migrate (reset|dev)|\bdown -v\b/,
      );
    expect(composeArgs("/x", ["stop"])).toEqual([
      "compose",
      "-p",
      "engineering-intelligence",
      "--env-file",
      "/x/.local/infra.env",
      "-f",
      "/x/compose.yaml",
      "stop",
    ]);
  });

  it("does not launch Docker when it is already running", async () => {
    const { world, deps } = createWorld();
    await up(deps, flags());
    expect(world.execCalls.some((call) => call.command === "open")).toBe(false);
    expect(storedState(deps)?.docker).toEqual({
      wasRunning: true,
      startedByUs: false,
      method: null,
    });
  });

  it("opens Docker Desktop on macOS and polls until it is ready", async () => {
    const { world, deps } = createWorld();
    world.dockerRunning = false;
    expect(await up(deps, flags())).toBe(0);
    expect(world.execCalls).toContainEqual({
      command: "open",
      args: ["-g", "-a", "Docker"],
    });
    expect(storedState(deps)?.docker).toEqual({
      wasRunning: false,
      startedByUs: true,
      method: "app",
    });
  });

  it("starts Docker Desktop through systemd --user on Linux, never sudo", async () => {
    const { world, deps } = createWorld({ platform: "linux" });
    world.dockerRunning = false;
    world.systemdEnabled = true;
    expect(await up(deps, flags())).toBe(0);
    expect(world.execCalls).toContainEqual({
      command: "systemctl",
      args: ["--user", "start", "docker-desktop"],
    });
    expect(world.execCalls.some((call) => call.command === "sudo")).toBe(false);
  });

  it("only hints on Linux without a docker-desktop user unit", async () => {
    const { world, deps } = createWorld({ platform: "linux" });
    world.dockerRunning = false;
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain("sudo systemctl start docker");
    expect(world.execCalls.some((call) => call.command === "sudo")).toBe(false);
  });

  it("starts Docker Desktop.exe on Windows", async () => {
    const { world, deps } = createWorld({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files" },
      files: ["C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"],
    });
    world.dockerRunning = false;
    world.onPath.add("ollama");
    expect(await up(deps, flags())).toBe(0);
    expect(
      world.execCalls.some(
        (call) =>
          call.command === "powershell.exe" &&
          call.args.join(" ").includes("Docker Desktop.exe"),
      ),
    ).toBe(true);
  });

  it("fails with a timeout when Docker never becomes ready, and rolls back nothing else", async () => {
    const { world, deps } = createWorld();
    world.dockerRunning = false;
    world.dockerNeverStarts = true;
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain(
      "Docker did not become ready within 180 s",
    );
    expect(world.clock).toBeGreaterThanOrEqual(180_000);
    expect(world.events.some((event) => event.startsWith("spawn"))).toBe(false);
    expect(world.logs).toContain(
      "Docker Desktop started by this run is left running.",
    );
    expect(world.execCalls.some((call) => call.command === "osascript")).toBe(
      false,
    );
    expect(world.memory.files.has(devPaths(ROOT).lock)).toBe(false);
  });

  it("does not launch an app for a non-default Docker context", async () => {
    const { world, deps } = createWorld();
    world.dockerRunning = false;
    world.dockerContext = "colima";
    expect(await up(deps, flags())).toBe(1);
    expect(world.execCalls.some((call) => call.command === "open")).toBe(false);
    expect(world.logs.join("\n")).toContain('the "colima" context');
  });

  it("leaves a reachable Ollama alone", async () => {
    const { world, deps } = createWorld();
    await up(deps, flags());
    expect(storedState(deps)?.ollama).toEqual({
      wasRunning: true,
      startedByUs: false,
      method: null,
    });
    expect(world.execCalls.some((call) => call.args.includes("Ollama"))).toBe(
      false,
    );
  });

  it("opens the Ollama app on macOS when it is installed", async () => {
    const { world, deps } = createWorld({
      files: ["/Applications/Ollama.app"],
    });
    world.ollamaReachable = false;
    await up(deps, flags());
    expect(world.execCalls).toContainEqual({
      command: "open",
      args: ["-g", "-a", "Ollama"],
    });
    expect(storedState(deps)?.ollama.method).toBe("app");
  });

  it("falls back to `ollama serve` and records its identity", async () => {
    const { world, deps } = createWorld();
    world.ollamaReachable = false;
    world.onPath.add("ollama");
    await up(deps, flags());
    const ollama = storedState(deps)?.ollama;
    expect(ollama?.method).toBe("serve");
    expect(ollama?.startedByUs).toBe(true);
    expect(typeof ollama?.pid).toBe("number");
    expect(ollama?.startTime).toBe(`T${ollama?.pid}`);
  });

  it("only warns when Ollama cannot start", async () => {
    const { world, deps } = createWorld();
    world.ollamaReachable = false;
    expect(await up(deps, flags())).toBe(0);
    expect(world.logs.some((line) => line.startsWith("WARN: Ollama"))).toBe(
      true,
    );
    expect(storedState(deps)?.processes).toHaveLength(3);
  });

  it("stops its own `ollama serve` when it never answers, and still continues", async () => {
    const { world, deps } = createWorld();
    world.ollamaReachable = false;
    world.ollamaStartsOnLaunch = false;
    world.onPath.add("ollama");
    expect(await up(deps, flags())).toBe(0);
    expect(
      world.kills.some(
        (kill) => kill.pid === -1000 && kill.signal === "SIGTERM",
      ),
    ).toBe(true);
    expect(storedState(deps)?.ollama.startedByUs).toBe(false);
  });

  it("refuses a non-loopback OLLAMA_BASE_URL without contacting it", async () => {
    const { world, deps } = createWorld({
      env: { OLLAMA_BASE_URL: "http://192.168.1.5:11434" },
    });
    expect(await up(deps, flags())).toBe(0);
    expect(world.events.some((event) => event.includes("192.168.1.5"))).toBe(
      false,
    );
    expect(world.logs.join("\n")).toContain("not a loopback");
  });

  it("warns about missing models with a pull hint, never pulling", async () => {
    const { world, deps } = createWorld();
    world.models = ["qwen2.5-coder:7b"];
    expect(await up(deps, flags())).toBe(0);
    expect(world.logs).toContain(
      'WARN: Ollama model "nomic-embed-text:latest" is not pulled. Run: ollama pull nomic-embed-text:latest',
    );
    expect(world.execCalls.some((call) => call.args.includes("pull"))).toBe(
      false,
    );
  });

  it("refuses a busy POSTGRES_PORT without touching other projects", async () => {
    const { world, deps } = createWorld();
    world.busyPorts.add(5432);
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain("Port 5432 (POSTGRES_PORT)");
    expect(world.kills).toEqual([]);
    expect(world.events.some((event) => event.includes("infra.mjs"))).toBe(
      false,
    );
  });

  it("fails on a busy API port without killing the occupant", async () => {
    const { world, deps } = createWorld();
    world.busyPorts.add(3001);
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain("Port 3001 (API_PORT)");
    expect(world.kills).toEqual([]);
    expect(world.events.some((event) => event.startsWith("spawn"))).toBe(false);
    // infra was started by this run, so the rollback stops it.
    expect(composeCalls(world).some((call) => call.args.includes("stop"))).toBe(
      true,
    );
  });

  it("skips migrations with --skip-migrate", async () => {
    const { world, deps } = createWorld();
    await up(deps, flags({ skipMigrate: true }));
    expect(world.events.some((event) => event.includes("migrate"))).toBe(false);
    expect(world.logs).toContain("Skipping migrations (--skip-migrate).");
  });

  it("stops before the apps when migration fails", async () => {
    const { world, deps } = createWorld();
    world.migrateStatus = 1;
    expect(await up(deps, flags())).toBe(1);
    expect(world.events.some((event) => event.startsWith("spawn"))).toBe(false);
    expect(world.logs.join("\n")).toContain("db:migrate:deploy` failed");
  });

  it("rolls back only what this run started, never Docker or the Ollama app", async () => {
    const { world, deps } = createWorld({
      files: ["/Applications/Ollama.app"],
    });
    world.dockerRunning = false;
    world.ollamaReachable = false;
    world.workerLine =
      '{"service":"worker","event":"startup_failed","reason":"infrastructure"}';
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain("reported startup_failed");
    expect(world.kills).toEqual([{ pid: -1000, signal: "SIGTERM" }]);
    expect(composeCalls(world).some((call) => call.args.includes("stop"))).toBe(
      true,
    );
    expect(world.execCalls.some((call) => call.command === "osascript")).toBe(
      false,
    );
    expect(world.logs).toContain(
      "Docker Desktop started by this run is left running.",
    );
    expect(world.logs).toContain(
      "The Ollama app opened by this run is left running.",
    );
    const state = storedState(deps);
    expect(state?.processes).toEqual([]);
    expect(state?.docker.startedByUs).toBe(true);
    expect(state?.infra.startedByUs).toBe(false);
  });

  it("does not stop infra on rollback when it was already running", async () => {
    const { world, deps } = createWorld();
    world.infraRunning = true;
    world.workerLine = '{"service":"worker","event":"startup_failed"}';
    expect(await up(deps, flags())).toBe(1);
    expect(composeCalls(world).some((call) => call.args.includes("stop"))).toBe(
      false,
    );
    expect(world.memory.files.has(statePath)).toBe(false);
  });

  it("is a no-op when everything recorded is still alive", async () => {
    const { world, deps } = createWorld();
    world.infraRunning = true;
    const processes = APP_ORDER.map((name) => aliveRecord(world, name));
    writeState(deps, baseState({ processes }));
    expect(await up(deps, flags())).toBe(0);
    expect(world.logs).toContain(
      "Revfolio is already running (nothing to do).",
    );
    expect(
      world.events.filter(
        (event) =>
          event.startsWith("spawn") ||
          event.includes("infra.mjs") ||
          event.includes("migrate"),
      ),
    ).toEqual([]);
    expect(world.memory.files.has(devPaths(ROOT).lock)).toBe(false);
  });

  it("starts only the missing apps when some records are stale", async () => {
    const { world, deps } = createWorld();
    world.infraRunning = true;
    const worker = aliveRecord(world, "worker");
    const api = aliveRecord(world, "api");
    const web = aliveRecord(world, "web");
    world.alive.delete(web.pid);
    writeState(deps, baseState({ processes: [worker, api, web] }));
    expect(await up(deps, flags())).toBe(0);
    const spawns = world.events.filter((event) => event.startsWith("spawn"));
    expect(spawns).toEqual(["spawn --filter @local/web run dev"]);
    const state = storedState(deps);
    expect(state?.processes.map((p) => p.name).sort()).toEqual([
      "api",
      "web",
      "worker",
    ]);
    // infra ownership from the earlier session is kept
    expect(state?.infra.startedByUs).toBe(true);
  });

  it("refuses to start missing apps while another foreground supervisor is alive", async () => {
    const { world, deps } = createWorld();
    world.alive.set(700, {
      startTime: "T700",
      command: "node scripts/dev.mjs up",
    });
    const worker = aliveRecord(world, "worker");
    const state = baseState({
      mode: "foreground",
      supervisorPid: 700,
      supervisorStartTime: "T700",
      supervisorCommand: "node scripts/dev.mjs up",
      processes: [worker],
    });
    writeState(deps, state);
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain("still supervising");
    expect(world.kills).toEqual([]);
    expect(world.events.some((event) => event.startsWith("spawn"))).toBe(false);
    expect(storedState(deps)).toEqual(state);
  });

  it("never signals a reused pid (identity mismatch) and prunes it", async () => {
    const { world, deps } = createWorld();
    const record = aliveRecord(world, "api");
    world.alive.set(record.pid, {
      startTime: "other",
      command: "/usr/bin/vim",
    });
    writeState(deps, baseState({ processes: [record] }));
    expect(await down(deps, flags())).toBe(0);
    expect(
      world.kills.filter((kill) => Math.abs(kill.pid) === record.pid),
    ).toEqual([]);
    expect(world.logs.join("\n")).toContain("not signalling it");
  });

  it("recovers a stale lock whose pid is dead", async () => {
    const { world, deps } = createWorld();
    world.memory.files.set(
      devPaths(ROOT).lock,
      JSON.stringify({ pid: 4242, startedAt: "x" }),
    );
    expect(await up(deps, flags())).toBe(0);
    expect(world.logs).toContain("Recovered a stale dev lock.");
  });

  it("refuses to run while a live process holds the lock", async () => {
    const { world, deps } = createWorld();
    world.alive.set(4243, { startTime: "a", command: "b" });
    world.memory.files.set(
      devPaths(ROOT).lock,
      JSON.stringify({ pid: 4243, startedAt: "x" }),
    );
    await expect(acquireLock(deps, 0)).rejects.toThrow(
      /in progress \(pid 4243\)/,
    );
  });

  it("tears down on SIGINT in foreground mode", async () => {
    const { world, deps } = createWorld();
    const running = up(deps, flags({ detach: false }));
    for (
      let i = 0;
      i < 200 && !world.logs.includes("Revfolio is running.");
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    expect(storedState(deps)?.supervisorPid).toBe(SELF_PID);
    expect(world.logs).toContain(
      '[worker] {"service":"worker","event":"ready"}',
    );
    for (const handler of [...world.signalHandlers]) handler("SIGINT");
    expect(await running).toBe(0);
    expect(
      world.kills
        .filter((kill) => kill.signal === "SIGTERM")
        .map((kill) => kill.pid)
        .sort(),
    ).toEqual([-1002, -1001, -1000].sort());
    expect(world.memory.files.has(statePath)).toBe(false);
  });
});

describe("dev:down", () => {
  it("is a no-op without state", async () => {
    const { world, deps } = createWorld();
    expect(await down(deps, flags())).toBe(0);
    expect(world.logs).toContain("Nothing started by dev:up.");
    expect(world.kills).toEqual([]);
    expect(world.execCalls).toEqual([]);
  });

  it("signals only the live supervisor when one is recorded", async () => {
    const { world, deps } = createWorld();
    world.alive.set(700, {
      startTime: "T700",
      command: "node scripts/dev.mjs up",
    });
    const processes = APP_ORDER.map((name) => aliveRecord(world, name));
    writeState(
      deps,
      baseState({
        mode: "foreground",
        supervisorPid: 700,
        supervisorStartTime: "T700",
        supervisorCommand: "node scripts/dev.mjs up",
        processes,
      }),
    );
    // A supervisor that stops normally removes the state itself.
    const kill = deps.kill;
    deps.kill = (pid, signal) => {
      if (pid === 700) world.memory.files.delete(devPaths(ROOT).state);
      return kill(pid, signal);
    };
    expect(await down(deps, flags())).toBe(0);
    expect(world.kills).toEqual([{ pid: 700, signal: "SIGTERM" }]);
    expect(composeCalls(world).some((call) => call.args.includes("stop"))).toBe(
      false,
    );
  });

  it("stops apps by group with SIGKILL fallback, then infra it started", async () => {
    const { world, deps } = createWorld();
    const processes = APP_ORDER.map((name) => aliveRecord(world, name));
    const api = processes.find((p) => p.name === "api");
    world.ignoreSigterm.add(api?.pid ?? 0);
    writeState(deps, baseState({ processes }));
    expect(await down(deps, flags())).toBe(0);
    expect(world.kills).toContainEqual({
      pid: -(api?.pid ?? 0),
      signal: "SIGKILL",
    });
    const workerIndex = world.kills.findIndex(
      (kill) => kill.pid === -(processes[0]?.pid ?? 0),
    );
    expect(workerIndex).toBe(world.kills.length - 1);
    expect(composeCalls(world).some((call) => call.args.includes("stop"))).toBe(
      true,
    );
    expect(world.memory.files.has(statePath)).toBe(false);
    expect(world.memory.files.has(devPaths(ROOT).lock)).toBe(false);
  });

  it("respects infra.wasRunning: leaves pre-existing PostgreSQL unless --infra", async () => {
    const { world, deps } = createWorld();
    writeState(
      deps,
      baseState({ infra: { wasRunning: true, startedByUs: false } }),
    );
    await down(deps, flags());
    expect(composeCalls(world)).toEqual([]);
    expect(world.logs.join("\n")).toContain("use --infra to stop it");

    writeState(
      deps,
      baseState({ infra: { wasRunning: true, startedByUs: false } }),
    );
    await down(deps, flags({ infra: true }));
    expect(composeCalls(world).map((call) => call.args.slice(-2))).toEqual([
      ["stop", "postgres"],
    ]);
  });

  it("never quits Docker or the Ollama app with default flags", async () => {
    const { world, deps } = createWorld();
    writeState(
      deps,
      baseState({
        docker: { wasRunning: false, startedByUs: true, method: "app" },
        ollama: { wasRunning: false, startedByUs: true, method: "app" },
      }),
    );
    await down(deps, flags());
    expect(world.execCalls.some((call) => call.command === "osascript")).toBe(
      false,
    );
  });

  it("quits Docker with --quit-docker only when dev:up started it", async () => {
    const first = createWorld();
    writeState(first.deps, baseState());
    await down(first.deps, flags({ quitDocker: true }));
    expect(
      first.world.execCalls.some((call) => call.command === "osascript"),
    ).toBe(false);
    expect(first.world.logs).toContain(
      "Docker was not started by dev:up; leaving it running.",
    );

    const second = createWorld();
    writeState(
      second.deps,
      baseState({
        docker: { wasRunning: false, startedByUs: true, method: "app" },
      }),
    );
    await down(second.deps, flags({ quitDocker: true }));
    expect(second.world.execCalls).toContainEqual({
      command: "osascript",
      args: ["-e", 'quit app "Docker"'],
    });
  });

  it("stops a verified `ollama serve` it started", async () => {
    const { world, deps } = createWorld();
    world.alive.set(900, { startTime: "T900", command: "ollama serve" });
    writeState(
      deps,
      baseState({
        ollama: {
          wasRunning: false,
          startedByUs: true,
          method: "serve",
          pid: 900,
          startTime: "T900",
          command: "ollama serve",
        },
      }),
    );
    await down(deps, flags());
    expect(world.kills).toContainEqual({ pid: -900, signal: "SIGTERM" });
  });
});

describe("helpers", () => {
  it("applies shell > .env > .local/infra.env precedence and validates ports", () => {
    const { world, deps } = createWorld({ env: { API_PORT: "4001" } });
    world.memory.files.set(`${ROOT}/.env`, "API_PORT=5001\nWEB_PORT=5000\n");
    world.memory.files.set(
      `${ROOT}/.local/infra.env`,
      "WEB_PORT=6000\nPOSTGRES_PORT=6543\nOLLAMA_CHAT_MODEL=x:1\n",
    );
    expect(resolveConfig(deps)).toMatchObject({
      apiPort: 4001,
      webPort: 5000,
      postgresPort: 6543,
      chatModel: "x:1",
    });
    const defaults = createWorld();
    defaults.world.memory.files.delete(`${ROOT}/.local/infra.env`);
    expect(resolveConfig(defaults.deps)).toMatchObject({
      apiPort: 3001,
      webPort: 3000,
      postgresPort: 5432,
    });
    for (const value of ["", "0", "65536", "1.5", " 80", "abc"])
      expect(() => validatePort("API_PORT", value)).toThrow(
        "API_PORT must be a decimal integer between 1 and 65535",
      );
    expect(validatePort("WEB_PORT", "65535")).toBe(65535);
  });

  it("parses worker ready and startup_failed lines", () => {
    expect(parseWorkerLine('{"service":"worker","event":"ready"}')).toBe(
      "ready",
    );
    expect(
      parseWorkerLine(
        '{"service":"worker","event":"startup_failed","reason":"infrastructure"}',
      ),
    ).toBe("failed");
    expect(parseWorkerLine('{"service":"api","event":"ready"}')).toBeNull();
    expect(parseWorkerLine("Restarting 'src/main.ts'")).toBeNull();
    expect(parseWorkerLine("{not json")).toBeNull();
  });

  it("parses ps lstart output", () => {
    expect(
      parsePsOutput(
        "Mon Dec  1 09:00:00 2026     node /x/pnpm.cjs --filter @local/api run dev\n",
      ),
    ).toEqual({
      startTime: "Mon Dec 1 09:00:00 2026",
      command: "node /x/pnpm.cjs --filter @local/api run dev",
    });
    expect(parsePsOutput("")).toBeNull();
  });

  it("parses arguments per command", () => {
    expect(parseArgs(["up", "-d", "--skip-migrate"]).flags).toMatchObject({
      detach: true,
      skipMigrate: true,
    });
    expect(parseArgs(["logs", "api", "-f"]).flags).toMatchObject({
      target: "api",
      follow: true,
    });
    expect(() => parseArgs(["down", "--detach"])).toThrow(/Unknown option/);
    expect(() => parseArgs(["logs", "db"])).toThrow(/Unknown log/);
    expect(parseArgs([]).command).toBe("help");
  });

  it("rotates logs over 10 MB", () => {
    const { world, deps } = createWorld();
    const file = `${ROOT}/.local/dev/logs/api.log`;
    world.memory.files.set(file, "x".repeat(10 * 1024 * 1024 + 1));
    prepareLog(deps, "api", "s2");
    expect(world.memory.files.get(`${file}.1`)?.length).toBe(
      10 * 1024 * 1024 + 1,
    );
    expect(world.memory.files.get(file)).toContain("dev:up session s2");
  });
});

describe("real filesystem adapter", () => {
  let dir = "";
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("writes state 0600 inside a 0700 directory and takes the lock exclusively", async () => {
    dir = mkdtempSync(join(tmpdir(), "dev-orchestrator-"));
    const { deps } = createWorld();
    const real: DevDeps = { ...deps, root: dir, fs: nodeFs };
    writeState(real, baseState());
    const paths = devPaths(dir);
    expect(statSync(paths.dir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.state).mode & 0o777).toBe(0o600);
    expect(readState(real)?.sessionId).toBe("s1");
    await acquireLock(real, 0);
    expect(statSync(paths.lock).mode & 0o777).toBe(0o600);
    expect(nodeFs.createExclusive(paths.lock, "{}", 0o600)).toBe(false);
    releaseLock(real);
    expect(nodeFs.exists(paths.lock)).toBe(false);
    const log = prepareLog(real, "web", "s3");
    expect(statSync(log).mode & 0o777).toBe(0o600);
  });
});

describe("Compose project isolation", () => {
  const ISOLATED = "engineering-intelligence-devtest";

  it("accepts only engineering-intelligence and its suffixed names", () => {
    expect(composeProject({})).toBe("engineering-intelligence");
    expect(composeProject({ EI_COMPOSE_PROJECT: "" })).toBe(
      "engineering-intelligence",
    );
    expect(composeProject({ EI_COMPOSE_PROJECT: ISOLATED })).toBe(ISOLATED);
    for (const bad of [
      "simms-local",
      "engineering-intelligence-",
      "engineering-intelligence--x",
      "engineering-intelligence-X",
      "engineering-intelligence-a b",
      `engineering-intelligence-${"a".repeat(60)}`,
    ])
      expect(() => composeProject({ EI_COMPOSE_PROJECT: bad })).toThrow(
        /EI_COMPOSE_PROJECT/,
      );
    expect(selectProject({}, null)).toBe("engineering-intelligence");
    expect(selectProject({}, {})).toBe("engineering-intelligence");
    expect(selectProject({}, { EI_COMPOSE_PROJECT: ISOLATED })).toBe(ISOLATED);
    expect(selectProject({ EI_COMPOSE_PROJECT: ISOLATED }, null)).toBe(
      ISOLATED,
    );
    expect(() => selectProject({ EI_COMPOSE_PROJECT: ISOLATED }, {})).toThrow(
      /belongs to Compose project "engineering-intelligence"/,
    );
    expect(() =>
      selectProject({}, { EI_COMPOSE_PROJECT: "simms-local" }),
    ).toThrow(/EI_COMPOSE_PROJECT must be/);
    expect(projectContainersArgs(ISOLATED)).toEqual([
      "ps",
      "-a",
      "-q",
      "--filter",
      `label=com.docker.compose.project=${ISOLATED}`,
    ]);
  });

  const INFRA_ENV = `${ROOT}/.local/infra.env`;
  function isolatedCheckout(env: NodeJS.ProcessEnv = {}) {
    const world = createWorld({ env });
    world.world.memory.files.set(
      INFRA_ENV,
      `EI_COMPOSE_PROJECT=${ISOLATED}\nPOSTGRES_PORT=55432\n`,
    );
    return world;
  }

  it("pins compose calls to EI_COMPOSE_PROJECT and records it", async () => {
    const { world, deps } = isolatedCheckout({
      EI_COMPOSE_PROJECT: ISOLATED,
    });
    expect(await up(deps, flags())).toBe(0);
    for (const call of composeCalls(world))
      expect(call.args.slice(0, 3)).toEqual(["compose", "-p", ISOLATED]);
    expect(storedState(deps)?.project).toBe(ISOLATED);
  });

  it("uses the project recorded in this checkout's infra.env when the variable is unset", async () => {
    const { world, deps } = isolatedCheckout();
    expect(await up(deps, flags())).toBe(0);
    expect(composeCalls(world).length).toBeGreaterThan(0);
    for (const call of composeCalls(world))
      expect(call.args.slice(0, 3)).toEqual(["compose", "-p", ISOLATED]);
  });

  it("refuses an EI_COMPOSE_PROJECT that contradicts this checkout's infra.env", async () => {
    const { world, deps } = isolatedCheckout({
      EI_COMPOSE_PROJECT: "engineering-intelligence-other",
    });
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain(
      `This checkout's .local/infra.env belongs to Compose project "${ISOLATED}"`,
    );
    expect(composeCalls(world)).toEqual([]);
  });

  it("dev:down stops the recorded project even if infra.env now selects another", async () => {
    const { world, deps } = isolatedCheckout();
    expect(await up(deps, flags())).toBe(0);
    // The file is replaced by one for the default project (no EI_COMPOSE_PROJECT line).
    world.memory.files.set(INFRA_ENV, "POSTGRES_PORT=5432\n");
    world.execCalls.length = 0;
    expect(await down(deps, flags())).toBe(0);
    const stops = composeCalls(world).filter((call) =>
      call.args.includes("stop"),
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]?.args.slice(0, 3)).toEqual(["compose", "-p", ISOLATED]);
  });

  it("refuses to start a different project while a session is recorded", async () => {
    const { world, deps } = isolatedCheckout();
    expect(await up(deps, flags())).toBe(0);
    world.memory.files.set(INFRA_ENV, "POSTGRES_PORT=5432\n");
    world.execCalls.length = 0;
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain(
      `A dev:up session for Compose project "${ISOLATED}" is recorded`,
    );
    expect(composeCalls(world)).toEqual([]);
  });

  it("refuses to recreate another checkout's containers when this checkout has no infra.env", async () => {
    const { world, deps } = createWorld();
    world.memory.files.delete(`${ROOT}/.local/infra.env`);
    world.projectContainers = true;
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain(
      'Compose project "engineering-intelligence" already has containers, but this checkout has no .local/infra.env',
    );
    expect(
      world.execCalls.some((call) =>
        call.args.some((arg) => arg.endsWith("infra.mjs")),
      ),
    ).toBe(false);
  });

  it("reports an invalid EI_COMPOSE_PROJECT as an error, without a stack trace", async () => {
    const { world, deps } = createWorld({
      env: { EI_COMPOSE_PROJECT: "simms-local" },
    });
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toMatch(/ERROR: EI_COMPOSE_PROJECT must be/);
    expect(composeCalls(world)).toEqual([]);
  });

  it("dev:status prints the session's recorded ports, not the current defaults", async () => {
    const { world, deps } = createWorld({
      env: { WEB_PORT: "3210", API_PORT: "3211" },
    });
    expect(await up(deps, flags())).toBe(0);
    expect(storedState(deps)?.ports).toEqual({ web: 3210, api: 3211 });
    deps.env = {};
    world.logs.length = 0;
    expect(await status(deps)).toBe(0);
    const text = world.logs.join("\n");
    expect(text).toContain("http://127.0.0.1:3210/");
    expect(text).toContain("http://127.0.0.1:3211/health");
    expect(text).not.toContain(":3000/");
  });

  it("--quit-ollama reports an Ollama app that declines to quit, and stops nothing by name", async () => {
    for (const declined of [true, false]) {
      const { world, deps } = createWorld();
      world.ollamaQuitStatus = declined ? 1 : 0;
      writeState(
        deps,
        baseState({
          ollama: { wasRunning: false, startedByUs: true, method: "app" },
        }),
      );
      expect(await down(deps, flags({ quitOllama: true }))).toBe(0);
      expect(world.logs.join("\n").includes("did not quit")).toBe(declined);
      expect(world.kills).toEqual([]);
    }
  });

  it("records an app's identity only after it shows its own command (fork-before-exec race)", async () => {
    const { world, deps } = createWorld();
    world.preExecReads = 2;
    expect(await up(deps, flags())).toBe(0);
    const records = storedState(deps)?.processes ?? [];
    expect(records).toHaveLength(3);
    for (const record of records)
      expect(record.command).toContain(`@local/${record.name}`);
    // Teardown therefore signals every app.
    expect(await down(deps, flags())).toBe(0);
    for (const record of records)
      expect(world.kills).toContainEqual({
        pid: -record.pid,
        signal: "SIGTERM",
      });
    expect(world.logs.join("\n")).not.toContain("belongs to another program");
  });

  it("fails fast and rolls back when an app crashes under node --watch", async () => {
    const { world, deps } = createWorld();
    world.workerLine =
      "Failed running 'src/main.ts'. Waiting for file changes before restarting...";
    const started = Date.now();
    expect(await up(deps, flags())).toBe(1);
    expect(world.logs.join("\n")).toContain("[worker] crashed during startup");
    expect(world.clock).toBeLessThan(5000);
    expect(Date.now() - started).toBeLessThan(5000);
    const worker = world.kills.find((kill) => kill.signal === "SIGTERM");
    expect(worker?.pid).toBeLessThan(0);
    expect(world.memory.files.has(statePath)).toBe(false);
  });

  it("runs `ollama serve` instead of the app for a non-default Ollama port", async () => {
    const { world, deps } = createWorld({
      env: { OLLAMA_BASE_URL: "http://127.0.0.1:11999" },
      files: ["/Applications/Ollama.app"],
    });
    world.ollamaReachable = false;
    world.onPath.add("ollama");
    await up(deps, flags());
    expect(
      world.execCalls.some(
        (call) => call.command === "open" && call.args.includes("Ollama"),
      ),
    ).toBe(false);
    expect(world.events.some((event) => event === "spawn serve")).toBe(true);
    expect(storedState(deps)?.ollama.method).toBe("serve");
  });

  it("still stops apps whose launcher exec'd into another binary (pnpm shell wrapper)", async () => {
    const { world, deps } = createWorld();
    world.wrapperReads = 1;
    expect(await up(deps, flags())).toBe(0);
    const records = storedState(deps)?.processes ?? [];
    expect(
      records.every((record) => record.command.startsWith("/bin/sh")),
    ).toBe(true);
    expect(await down(deps, flags())).toBe(0);
    for (const record of records)
      expect(world.kills).toContainEqual({
        pid: -record.pid,
        signal: "SIGTERM",
      });
    expect(world.logs.join("\n")).not.toContain("belongs to another program");
  });

  it("does not accept a reused pid whose start time differs, even with the same arguments", async () => {
    const { world, deps } = createWorld();
    expect(await up(deps, flags())).toBe(0);
    const records = storedState(deps)?.processes ?? [];
    for (const record of records)
      world.alive.set(record.pid, {
        startTime: "later",
        command: `pnpm --filter @local/${record.name} run dev`,
      });
    expect(await down(deps, flags())).toBe(0);
    expect(world.kills).toEqual([]);
  });

  it("passes the session's ports to the apps it starts (M1)", async () => {
    const { world, deps } = createWorld({ env: { WEB_PORT: "3100" } });
    world.infraRunning = true;
    const worker = aliveRecord(world, "worker");
    writeState(
      deps,
      baseState({ processes: [worker], ports: { web: 3210, api: 3211 } }),
    );
    expect(await up(deps, flags())).toBe(0);
    expect(world.spawnEnvs.length).toBe(2);
    for (const env of world.spawnEnvs)
      expect(env).toMatchObject({ WEB_PORT: "3210", API_PORT: "3211" });
  });

  it("keeps records of PostgreSQL it started after a forced foreground stop (M3)", async () => {
    const { world, deps } = createWorld();
    const running = up(deps, flags({ detach: false }));
    for (
      let i = 0;
      i < 200 && !world.logs.includes("Revfolio is running.");
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    for (const pid of [1000, 1001, 1002]) world.ignoreSigterm.add(pid);
    for (const handler of [...world.signalHandlers]) handler("SIGINT");
    for (const handler of [...world.signalHandlers]) handler("SIGINT");
    expect(await running).toBe(130);
    const state = storedState(deps);
    expect(state?.infra.startedByUs).toBe(true);
    expect(state?.processes).toEqual([]);
    expect(state?.supervisorPid).toBeNull();
  });

  it("forces out of a hanging rollback on a second interrupt (L5)", async () => {
    const { world, deps } = createWorld();
    world.apiReady = false;
    world.composeStopHangs = true;
    const running = up(deps, flags({ detach: false }));
    for (
      let i = 0;
      i < 500 && !world.logs.some((line) => line.startsWith("[api] starting"));
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    for (const handler of [...world.signalHandlers]) handler("SIGINT");
    for (
      let i = 0;
      i < 2000 &&
      !composeCalls(world).some((call) => call.args.includes("stop"));
      i++
    )
      await new Promise((resolve) => setImmediate(resolve));
    for (const handler of [...world.signalHandlers]) handler("SIGINT");
    expect(await running).toBe(130);
    expect(world.logs).toContain("ERROR: stopped by a second interrupt.");
    expect(storedState(deps)?.infra.startedByUs).toBe(true);
    expect(world.memory.files.has(devPaths(ROOT).lock)).toBe(false);
  });

  it("restores PostgreSQL instead of reporting 'already running' when it is down (L6)", async () => {
    const { world, deps } = createWorld();
    const processes = APP_ORDER.map((name) => aliveRecord(world, name));
    writeState(deps, baseState({ processes }));
    expect(await up(deps, flags())).toBe(0);
    expect(world.logs).not.toContain(
      "Revfolio is already running (nothing to do).",
    );
    expect(world.events.some((event) => event.includes("infra.mjs"))).toBe(
      true,
    );
    expect(world.events.filter((event) => event.startsWith("spawn"))).toEqual(
      [],
    );
  });

  it("status reports an invalid project instead of crashing, and prefers the session's project (L7)", async () => {
    const bad = createWorld({ env: { EI_COMPOSE_PROJECT: "simms-local" } });
    expect(await status(bad.deps)).toBe(0);
    expect(bad.world.logs.join("\n")).toContain("PostgreSQL: unknown");

    const { world, deps } = createWorld();
    writeState(
      deps,
      baseState({ project: "engineering-intelligence-devtest" }),
    );
    expect(await status(deps)).toBe(0);
    expect(world.logs.join("\n")).toContain(
      "Compose project engineering-intelligence-devtest",
    );
  });

  it("escalates to SIGKILL for a spawned process it could not identify (L9)", async () => {
    const { world, deps } = createWorld();
    world.preExecReads = 10_000;
    world.ignoreSigterm.add(1000);
    expect(await up(deps, flags())).toBe(1);
    expect(world.kills).toContainEqual({ pid: -1000, signal: "SIGTERM" });
    expect(world.kills).toContainEqual({ pid: -1000, signal: "SIGKILL" });
  });

  it("stops only the postgres service (L11)", async () => {
    const { world, deps } = createWorld();
    expect(await up(deps, flags())).toBe(0);
    expect(await down(deps, flags())).toBe(0);
    const stops = composeCalls(world).filter((call) =>
      call.args.includes("stop"),
    );
    expect(stops.map((call) => call.args.slice(-2))).toEqual([
      ["stop", "postgres"],
    ]);
  });

  it("stops what a supervisor left behind when it exits without cleaning up (L4)", async () => {
    const { world, deps } = createWorld();
    world.alive.set(700, {
      startTime: "T700",
      command: "node scripts/dev.mjs up",
    });
    const processes = APP_ORDER.map((name) => aliveRecord(world, name));
    writeState(
      deps,
      baseState({
        mode: "foreground",
        supervisorPid: 700,
        supervisorStartTime: "T700",
        supervisorCommand: "node scripts/dev.mjs up",
        processes,
      }),
    );
    expect(await down(deps, flags())).toBe(0);
    for (const record of processes)
      expect(world.kills).toContainEqual({
        pid: -record.pid,
        signal: "SIGTERM",
      });
  });

  it("never stops anything alongside a supervisor that will not exit (L4)", async () => {
    const { world, deps } = createWorld();
    world.alive.set(700, {
      startTime: "T700",
      command: "node scripts/dev.mjs up",
    });
    world.ignoreSigterm.add(700);
    const processes = APP_ORDER.map((name) => aliveRecord(world, name));
    writeState(
      deps,
      baseState({
        mode: "foreground",
        supervisorPid: 700,
        supervisorStartTime: "T700",
        supervisorCommand: "node scripts/dev.mjs up",
        processes,
      }),
    );
    expect(await down(deps, flags())).toBe(1);
    expect(world.kills).toEqual([
      { pid: 700, signal: "SIGTERM" },
      { pid: 700, signal: "SIGTERM" },
    ]);
    expect(composeCalls(world)).toEqual([]);
  });

  it("recovers a lock whose pid now belongs to another program, and names the lock otherwise (L2)", async () => {
    const { world, deps } = createWorld();
    const lock = devPaths(ROOT).lock;
    world.alive.set(600, { startTime: "T-new", command: "vim" });
    world.memory.files.set(
      lock,
      JSON.stringify({ pid: 600, startTime: "T-old" }),
    );
    await acquireLock(deps, 0);
    expect(JSON.parse(world.memory.files.get(lock) ?? "{}").pid).toBe(SELF_PID);
    releaseLock(deps);

    world.memory.files.set(
      lock,
      JSON.stringify({ pid: 600, startTime: "T-new" }),
    );
    await expect(acquireLock(deps, 0)).rejects.toThrow(lock);
  });

  it("does not delete a fresh lock taken while it recovers a stale one (L1)", async () => {
    const { world, deps } = createWorld();
    const lock = devPaths(ROOT).lock;
    const fresh = JSON.stringify({ pid: 600, startTime: "T600" });
    world.alive.set(600, {
      startTime: "T600",
      command: "node scripts/dev.mjs up",
    });
    world.memory.files.set(
      lock,
      JSON.stringify({ pid: 4242, startTime: "T1" }),
    );
    const rename = deps.fs.rename;
    let raced = false;
    deps.fs = {
      ...deps.fs,
      rename(from, to) {
        if (!raced && from === lock) {
          raced = true;
          // Another process recovered the stale lock and took a fresh one meanwhile.
          world.memory.files.set(lock, fresh);
        }
        rename(from, to);
      },
    };
    await expect(acquireLock(deps, 0)).rejects.toThrow("pid 600");
    expect(world.memory.files.get(lock)).toBe(fresh);
  });
});
