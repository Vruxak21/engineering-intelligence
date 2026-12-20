// One-command local stack: `pnpm dev:up | dev:down | dev:status | dev:logs`.
// This file only wires real side effects; the logic lives in scripts/dev-lib.mjs.
import { spawn } from "node:child_process";
import { closeSync, openSync, readSync, statSync } from "node:fs";
import { connect, createServer } from "node:net";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DevError,
  USAGE,
  nodeFs as fs,
  down,
  logs,
  parseArgs,
  parsePsOutput,
  status,
  up,
} from "./dev-lib.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

/**
 * @param {string} command
 * @param {string[]} args
 * @param {import("./dev-lib.mjs").ExecOptions} [options]
 * @returns {Promise<import("./dev-lib.mjs").ExecResult>}
 */
function exec(command, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const child = spawn(command, args, {
      cwd: options.cwd ?? root,
      env: options.env ?? process.env,
      stdio: options.inherit ? "inherit" : ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout?.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    /** @type {NodeJS.Timeout | undefined} */
    let timer;
    if (options.timeoutMs)
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => child.kill("SIGKILL"), 2000).unref();
      }, options.timeoutMs);
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      resolve({ status: null, stdout, stderr, error, timedOut });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ status: timedOut ? null : code, stdout, stderr, timedOut });
    });
  });
}

/** @type {import("./dev-lib.mjs").DevDeps["spawn"]} */
function spawnApp(command, args, options) {
  const fd = openSync(options.logFile, "a", 0o600);
  let child;
  try {
    // Own process group; output goes straight to the log so the app never depends on us.
    child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
  } finally {
    closeSync(fd);
  }
  if (!child.pid)
    throw new DevError(`Could not start ${command}; is it installed?`);
  child.on("error", () => undefined);
  if (options.keepAlive) child.unref();
  const pid = child.pid;
  return {
    pid,
    onExit(listener) {
      child.on("exit", (code, signal) => listener(code, signal));
    },
  };
}

/** @type {import("./dev-lib.mjs").DevDeps["processInfo"]} */
async function processInfo(pid) {
  if (process.platform === "win32") {
    const result = await exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}"; if ($p) { $p.CreationDate.ToString('o'); $p.CommandLine }`,
      ],
      { timeoutMs: 10_000 },
    );
    const [startTime, command] = result.stdout.trim().split(/\r?\n/);
    return result.status === 0 && startTime && command
      ? { startTime: startTime.trim(), command: command.trim() }
      : null;
  }
  const result = await exec(
    "ps",
    ["-ww", "-o", "lstart=,command=", "-p", String(Number(pid))],
    { timeoutMs: 5000, env: { ...process.env, LC_ALL: "C" } },
  );
  return result.status === 0 ? parsePsOutput(result.stdout) : null;
}

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** @param {string} name */
function which(name) {
  const extensions =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD").split(";")
      : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = join(dir, `${name}${extension}`);
      try {
        if (statSync(candidate).isFile()) return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

/** @type {import("./dev-lib.mjs").DevDeps["tail"]} */
function tail(file, onLine, options) {
  let position =
    options.offset === "end" ? (fs.size(file) ?? 0) : options.offset;
  let pending = "";
  const timer = setInterval(() => {
    const size = fs.size(file);
    if (size === null) return;
    if (size < position) position = 0; // rotated
    if (size === position) return;
    const fd = openSync(file, "r");
    try {
      const length = Math.min(size - position, 1024 * 1024);
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, position);
      position += read;
      pending += buffer.subarray(0, read).toString("utf8");
    } finally {
      closeSync(fd);
    }
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) onLine(line);
  }, 150);
  return () => clearInterval(timer);
}

/** @type {import("./dev-lib.mjs").DevDeps["onSignal"]} */
function onSignal(handler) {
  /** @param {NodeJS.Signals} signal */
  const listener = (signal) => handler(signal);
  // SIGHUP: the terminal was closed. Stop like Ctrl+C rather than orphan the apps.
  process.on("SIGINT", listener);
  process.on("SIGTERM", listener);
  process.on("SIGHUP", listener);
  return () => {
    process.off("SIGINT", listener);
    process.off("SIGTERM", listener);
    process.off("SIGHUP", listener);
  };
}

/** @param {number} port */
async function portFree(port) {
  const accepting = await new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(500);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
  if (accepting) return false;
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () =>
      server.close(() => resolve(true)),
    );
  });
}

/** @type {import("./dev-lib.mjs").DevDeps} */
const deps = {
  root,
  env: process.env,
  platform: process.platform,
  nodeVersion: process.version,
  execPath: process.execPath,
  pid: process.pid,
  exec,
  spawn: spawnApp,
  async fetch(url, timeoutMs) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        redirect: "manual",
      });
      return { status: response.status, body: await response.text() };
    } catch {
      return null;
    }
  },
  kill(pid, signal) {
    try {
      process.kill(pid, signal);
      return true;
    } catch {
      return false;
    }
  },
  isAlive,
  processInfo,
  which,
  tail,
  onSignal,
  fs,
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  portFree,
  log: (line) => console.log(line),
};

// A closed stdout or terminal (piped to `head`, window closed) must not crash the CLI.
process.stdout.on("error", () => undefined);
process.stderr.on("error", () => undefined);

let exitCode = 0;
try {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (command === "help") console.log(USAGE);
  else if (command === "up") exitCode = await up(deps, flags);
  else if (command === "down") exitCode = await down(deps, flags);
  else if (command === "status") exitCode = await status(deps);
  else exitCode = await logs(deps, flags);
} catch (error) {
  if (!(error instanceof DevError)) throw error;
  console.error(`ERROR: ${error.message}`);
  exitCode = error.exitCode;
}
process.exit(exitCode);
