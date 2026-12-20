// Orchestration logic for `pnpm dev:up`, `dev:down`, `dev:status` and `dev:logs`.
// Every side effect goes through the injected `deps` object so that the logic can be
// unit-tested with fakes (tests/dev-orchestrator.test.ts). scripts/dev.mjs wires real deps.
import { randomUUID } from "node:crypto";
import { basename, join, win32 } from "node:path";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { parseEnv } from "node:util";
import {
  DEFAULT_COMPOSE_PROJECT,
  foreignContainersMessage,
  projectContainersArgs,
  selectProject,
} from "./compose-project.mjs";

/** The default project; `EI_COMPOSE_PROJECT` selects an isolated one (scripts/compose-project.mjs). */
export const COMPOSE_PROJECT = DEFAULT_COMPOSE_PROJECT;
/** @type {readonly AppName[]} */
export const APP_ORDER = ["worker", "api", "web"];
export const LOG_NAMES = ["api", "worker", "web", "ollama"];
export const MAX_LOG_BYTES = 10 * 1024 * 1024;
/** Node's `--watch` line after the watched entry point crashed. */
export const WATCH_CRASH = /^Failed running '[^']+'/;

/** @typedef {"api" | "worker" | "web"} AppName */
/** @typedef {{ status: number | null, stdout: string, stderr: string, error?: Error, timedOut?: boolean }} ExecResult */
/** @typedef {{ timeoutMs?: number, inherit?: boolean, cwd?: string, env?: NodeJS.ProcessEnv }} ExecOptions */
/** @typedef {{ pid: number, onExit: (listener: (code: number | null, signal: string | null) => void) => void }} ChildHandle */
/** @typedef {{ cwd: string, env: NodeJS.ProcessEnv, logFile: string, keepAlive: boolean }} SpawnOptions */
/** @typedef {{ startTime: string, command: string }} ProcessIdentity */
/** @typedef {{ status: number, body: string }} FetchResult */

/**
 * @typedef {object} DevFs
 * @property {(path: string) => boolean} exists
 * @property {(path: string) => string} readFile
 * @property {(path: string, data: string, mode: number) => void} writeFile Atomic replace with the given mode.
 * @property {(path: string, data: string, mode: number) => void} appendFile Creates with the given mode.
 * @property {(path: string, data: string, mode: number) => boolean} createExclusive False when the file exists.
 * @property {(path: string, mode: number) => void} mkdir Recursive; enforces the mode on the leaf.
 * @property {(path: string) => void} rm Ignores a missing file.
 * @property {(path: string) => number | null} size Null when missing.
 * @property {(from: string, to: string) => void} rename
 */

/**
 * @typedef {object} DevDeps
 * @property {string} root Repository root.
 * @property {NodeJS.ProcessEnv} env Original process environment (passed to children unchanged).
 * @property {NodeJS.Platform} platform
 * @property {string} nodeVersion
 * @property {string} execPath
 * @property {number} pid
 * @property {(command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>} exec
 * @property {(command: string, args: string[], options: SpawnOptions) => ChildHandle} spawn
 * @property {(url: string, timeoutMs: number) => Promise<FetchResult | null>} fetch
 * @property {(pid: number, signal: NodeJS.Signals) => boolean} kill Negative pid signals a process group.
 * @property {(pid: number) => boolean} isAlive Negative pid checks a process group.
 * @property {(pid: number) => Promise<ProcessIdentity | null>} processInfo
 * @property {(name: string) => string | null} which
 * @property {(file: string, onLine: (line: string) => void, options: { offset: number | "end" }) => () => void} tail
 * @property {(handler: (signal: NodeJS.Signals) => void) => () => void} onSignal
 * @property {DevFs} fs
 * @property {() => number} now
 * @property {(ms: number) => Promise<void>} sleep
 * @property {(port: number) => Promise<boolean>} portFree
 * @property {(line: string) => void} log
 */

/**
 * `marker` is the stable end of the command line (`--filter @local/api run dev`). Launchers
 * such as pnpm's shell wrapper `exec` the real binary under the same pid and start time, so
 * the executable part of the command changes; identity then rests on pid, exact start time
 * and this marker.
 * @typedef {{ name: AppName, pid: number, pgid: number, startTime: string, command: string, marker?: string, logFile: string }} ProcRecord
 */
/** @typedef {{ wasRunning: boolean, startedByUs: boolean, method: string | null }} DockerState */
/** @typedef {{ wasRunning: boolean, startedByUs: boolean, method: "app" | "serve" | null, pid?: number, startTime?: string, command?: string, marker?: string }} OllamaState */
/** @typedef {{ wasRunning: boolean, startedByUs: boolean }} InfraState */
/**
 * @typedef {object} DevState
 * @property {1} version
 * @property {string} sessionId
 * @property {"foreground" | "detached"} mode
 * @property {number | null} supervisorPid
 * @property {string} [supervisorStartTime]
 * @property {string} [supervisorCommand]
 * @property {DockerState} docker
 * @property {OllamaState} ollama
 * @property {InfraState} infra
 * @property {ProcRecord[]} processes
 * @property {string} [project] Compose project used by dev:up; teardown always uses it
 * @property {{ web: number, api: number }} [ports] Ports the session's apps listen on
 */

/**
 * @typedef {object} Flags
 * @property {boolean} detach
 * @property {boolean} skipMigrate
 * @property {boolean} exitOnCrash
 * @property {boolean} infra
 * @property {boolean} quitOllama
 * @property {boolean} quitDocker
 * @property {boolean} follow
 * @property {string | null} target
 */

/**
 * @typedef {object} Config
 * @property {number} apiPort
 * @property {number} webPort
 * @property {number} postgresPort
 * @property {string} ollamaBaseUrl
 * @property {string} chatModel
 * @property {string} embedModel
 * @property {string} project Compose project (EI_COMPOSE_PROJECT or the default)
 */

/**
 * @typedef {object} UpContext
 * @property {DevDeps} deps
 * @property {Flags} flags
 * @property {Config} cfg
 * @property {DevState} state
 * @property {DevState | null} previous
 * @property {boolean} aborted
 * @property {{ docker: boolean, ollamaApp: boolean, ollamaServe: boolean, infra: boolean, apps: ProcRecord[] }} started
 * @property {Set<string>} alreadyRunning
 * @property {string} aiStatus
 * @property {Array<() => void>} tails
 * @property {((name: AppName, code: number | null, signal: string | null) => void) | null} onAppExit
 */

/**
 * The real filesystem adapter (injected by scripts/dev.mjs; tests use it with a temporary root).
 * @type {DevFs}
 */
export const nodeFs = {
  exists: (path) => existsSync(path),
  readFile: (path) => readFileSync(path, "utf8"),
  writeFile(path, data, mode) {
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, data, { mode });
    chmodSync(temporary, mode);
    renameSync(temporary, path);
  },
  appendFile(path, data, mode) {
    appendFileSync(path, data, { mode });
    chmodSync(path, mode);
  },
  createExclusive(path, data, mode) {
    let fd;
    try {
      fd = openSync(path, "wx", mode);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EEXIST")
        return false;
      throw error;
    }
    try {
      writeSync(fd, data);
    } finally {
      closeSync(fd);
    }
    return true;
  },
  mkdir(path, mode) {
    mkdirSync(path, { recursive: true, mode });
    chmodSync(path, mode);
  },
  rm: (path) => rmSync(path, { force: true }),
  size(path) {
    try {
      return statSync(path).size;
    } catch {
      return null;
    }
  },
  rename: (from, to) => renameSync(from, to),
};

export class DevError extends Error {
  /**
   * @param {string} message
   * @param {number} [exitCode]
   */
  constructor(message, exitCode = 1) {
    super(message);
    this.name = "DevError";
    this.exitCode = exitCode;
  }
}

export const USAGE = `Usage: node scripts/dev.mjs <command> [options]

Commands:
  up       Start Docker, Ollama (optional), PostgreSQL, migrations, worker, API and web
  down     Stop what dev:up started
  status   Show the state of each component
  logs     Show logs: logs [api|worker|web|ollama] [-f]

up options:
  -d, --detach      Return after everything is ready; logs go to .local/dev/logs only
  --skip-migrate    Do not run \`pnpm db:migrate:deploy\`
  --exit-on-crash   Stop everything if one app exits unexpectedly (foreground)

down options:
  --infra           Also stop PostgreSQL when it was already running before dev:up
  --quit-ollama     Also quit the Ollama app if dev:up opened it
  --quit-docker     Also quit Docker Desktop if dev:up started it

logs options:
  -f, --follow      Keep printing new lines`;

/**
 * @param {string[]} argv
 * @returns {{ command: string, flags: Flags }}
 */
export function parseArgs(argv) {
  /** @type {Flags} */
  const flags = {
    detach: false,
    skipMigrate: false,
    exitOnCrash: false,
    infra: false,
    quitOllama: false,
    quitDocker: false,
    follow: false,
    target: null,
  };
  const [first, ...rest] = argv;
  if (!first || first === "-h" || first === "--help" || first === "help")
    return { command: "help", flags };
  if (!["up", "down", "status", "logs"].includes(first))
    throw new DevError(`Unknown command "${first}".\n\n${USAGE}`, 2);
  /** @type {Record<string, Record<string, keyof Flags>>} */
  const allowed = {
    up: {
      "-d": "detach",
      "--detach": "detach",
      "--skip-migrate": "skipMigrate",
      "--exit-on-crash": "exitOnCrash",
    },
    down: {
      "--infra": "infra",
      "--quit-ollama": "quitOllama",
      "--quit-docker": "quitDocker",
    },
    status: {},
    logs: { "-f": "follow", "--follow": "follow" },
  };
  for (const argument of rest) {
    if (argument === "--") continue;
    if (argument === "-h" || argument === "--help")
      return { command: "help", flags };
    const key = allowed[first]?.[argument];
    if (key) {
      Object.assign(flags, { [key]: true });
    } else if (
      first === "logs" &&
      !argument.startsWith("-") &&
      flags.target === null
    ) {
      if (!LOG_NAMES.includes(argument))
        throw new DevError(
          `Unknown log "${argument}". Use one of: ${LOG_NAMES.join(", ")}.`,
          2,
        );
      flags.target = argument;
    } else {
      throw new DevError(`Unknown option "${argument}" for ${first}.`, 2);
    }
  }
  return { command: first, flags };
}

/**
 * @param {string} name
 * @param {string} value
 */
export function validatePort(name, value) {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535)
    throw new DevError(`${name} must be a decimal integer between 1 and 65535`);
  return Number(value);
}

/**
 * Returns the normalized loopback base URL, or null when the URL is invalid or not loopback.
 * @param {string} value
 */
export function loopbackBaseUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (!["127.0.0.1", "localhost", "::1"].includes(hostname)) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  return `${url.protocol}//${url.host}`;
}

/** @param {string} root */
export function devPaths(root) {
  const dir = join(root, ".local", "dev");
  return {
    dir,
    lock: join(dir, "lock"),
    state: join(dir, "state.json"),
    logs: join(dir, "logs"),
    infraEnv: join(root, ".local", "infra.env"),
    dotEnv: join(root, ".env"),
  };
}

/**
 * Every compose call is pinned to this project's name, env file and compose file.
 * @param {string} root
 * @param {string[]} extra
 * @param {string} [project]
 */
export function composeArgs(root, extra, project = COMPOSE_PROJECT) {
  return [
    "compose",
    "-p",
    project,
    "--env-file",
    devPaths(root).infraEnv,
    "-f",
    join(root, "compose.yaml"),
    ...extra,
  ];
}

/**
 * The Compose project for this checkout (scripts/compose-project.mjs `selectProject`),
 * as a DevError when EI_COMPOSE_PROJECT is invalid or contradicts .local/infra.env.
 * @param {DevDeps} deps
 */
export function currentProject(deps) {
  const file = devPaths(deps.root).infraEnv;
  try {
    return selectProject(
      deps.env,
      deps.fs.exists(file) ? parseEnv(deps.fs.readFile(file)) : null,
    );
  } catch (error) {
    throw new DevError(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Port and Ollama settings, resolved like the launchers do: shell, then .env, then .local/infra.env.
 * POSTGRES_PORT comes from .local/infra.env when it exists, because that file pins the published port.
 * @param {DevDeps} deps
 * @returns {Config}
 */
export function resolveConfig(deps) {
  const paths = devPaths(deps.root);
  /** @param {string} file */
  const load = (file) =>
    deps.fs.exists(file) ? parseEnv(deps.fs.readFile(file)) : {};
  const dotEnv = load(paths.dotEnv);
  const infraExists = deps.fs.exists(paths.infraEnv);
  const infraEnv = infraExists ? load(paths.infraEnv) : {};
  /**
   * @param {string} name
   * @param {string} fallback
   */
  const pick = (name, fallback) =>
    deps.env[name] ?? dotEnv[name] ?? infraEnv[name] ?? fallback;
  const postgresPort = infraExists
    ? (infraEnv.POSTGRES_PORT ?? "5432")
    : (deps.env.POSTGRES_PORT ?? "5432");
  const project = currentProject(deps);
  return {
    project,
    apiPort: validatePort("API_PORT", pick("API_PORT", "3001")),
    webPort: validatePort("WEB_PORT", pick("WEB_PORT", "3000")),
    postgresPort: validatePort("POSTGRES_PORT", postgresPort),
    ollamaBaseUrl: pick("OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
    chatModel: pick("OLLAMA_CHAT_MODEL", "qwen2.5-coder:7b"),
    embedModel: pick("OLLAMA_EMBED_MODEL", "nomic-embed-text:latest"),
  };
}

/**
 * Recognizes the worker's JSON lifecycle lines.
 * @param {string} line
 * @returns {"ready" | "failed" | null}
 */
export function parseWorkerLine(line) {
  const start = line.indexOf("{");
  if (start === -1) return null;
  let value;
  try {
    value = JSON.parse(line.slice(start));
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || value.service !== "worker")
    return null;
  if (value.event === "ready") return "ready";
  if (value.event === "startup_failed") return "failed";
  return null;
}

/**
 * Parses `ps -o lstart=,command=` output.
 * @param {string} output
 * @returns {ProcessIdentity | null}
 */
export function parsePsOutput(output) {
  const match =
    /^\s*(\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(
      output.split(/\r?\n/).find((line) => line.trim()) ?? "",
    );
  if (!match?.[1] || !match[2]) return null;
  return { startTime: match[1].replace(/\s+/g, " "), command: match[2] };
}

/**
 * How to run pnpm: the pnpm that launched us (npm_execpath), else pnpm on PATH.
 * @param {DevDeps} deps
 * @param {string[]} args
 */
export function pnpmInvocation(deps, args) {
  const execPath = deps.env.npm_execpath;
  if (execPath && /pnpm/i.test(basename(execPath))) {
    if (/\.[cm]?js$/.test(execPath))
      return { command: deps.execPath, args: [execPath, ...args] };
    return { command: execPath, args };
  }
  if (deps.platform === "win32")
    return { command: "cmd.exe", args: ["/d", "/s", "/c", "pnpm", ...args] };
  return { command: "pnpm", args };
}

/**
 * Redacts credentials in URLs before echoing tool output.
 * @param {string} text
 */
function redact(text) {
  return text.replace(/\/\/[^@\s/]+@/g, "//***@");
}

/** @param {unknown} error */
function isEnoent(error) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * @param {DevDeps} deps
 * @param {{ aborted?: boolean }} ctx
 * @param {number} timeoutMs
 * @param {number} intervalMs
 * @param {() => Promise<boolean>} check
 * @param {string} message
 */
async function waitFor(deps, ctx, timeoutMs, intervalMs, check, message) {
  const deadline = deps.now() + timeoutMs;
  for (;;) {
    if (ctx.aborted) throw new DevError("Interrupted.", 130);
    if (await check()) return;
    if (deps.now() >= deadline) throw new DevError(message);
    await deps.sleep(intervalMs);
  }
}

// ---------------------------------------------------------------- state and lock

/** @param {DevDeps} deps */
function ensureDevDir(deps) {
  const paths = devPaths(deps.root);
  deps.fs.mkdir(paths.dir, 0o700);
  deps.fs.mkdir(paths.logs, 0o700);
}

/**
 * @param {DevDeps} deps
 * @returns {DevState | null}
 */
export function readState(deps) {
  const file = devPaths(deps.root).state;
  if (!deps.fs.exists(file)) return null;
  try {
    const value = JSON.parse(deps.fs.readFile(file));
    if (value && value.version === 1 && Array.isArray(value.processes))
      return /** @type {DevState} */ (value);
  } catch {
    // fall through
  }
  deps.log("Ignoring an unreadable .local/dev/state.json.");
  return null;
}

/**
 * @param {DevDeps} deps
 * @param {DevState} state
 */
export function writeState(deps, state) {
  ensureDevDir(deps);
  deps.fs.writeFile(
    devPaths(deps.root).state,
    `${JSON.stringify(state, null, 2)}\n`,
    0o600,
  );
}

/** @param {DevDeps} deps */
function removeState(deps) {
  deps.fs.rm(devPaths(deps.root).state);
}

/**
 * True when the lock's holder is gone: no valid pid, a dead pid, or a pid that now belongs
 * to a process started at another time (pid reuse).
 * @param {DevDeps} deps
 * @param {{ pid: number | null, startTime: string | null }} holder
 */
async function lockHolderGone(deps, holder) {
  if (holder.pid === null) return true;
  if (holder.pid === deps.pid) return false;
  if (!deps.isAlive(holder.pid)) return true;
  if (!holder.startTime) return false;
  const info = await deps.processInfo(holder.pid);
  return info !== null && info.startTime !== holder.startTime;
}

/** @param {string} body */
function parseLock(body) {
  try {
    const value = JSON.parse(body);
    return {
      pid: Number.isInteger(value?.pid) && value.pid > 0 ? value.pid : null,
      startTime: typeof value?.startTime === "string" ? value.startTime : null,
    };
  } catch {
    return { pid: null, startTime: null };
  }
}

/**
 * Takes `.local/dev/lock` with O_EXCL. A lock whose holder is gone is stale and is recovered:
 * it is first renamed to a name only this process uses, and deleted only if it is still the
 * lock judged stale, so two recovering processes cannot delete each other's fresh lock.
 * @param {DevDeps} deps
 * @param {number} waitMs
 */
export async function acquireLock(deps, waitMs) {
  ensureDevDir(deps);
  const { lock } = devPaths(deps.root);
  const deadline = deps.now() + waitMs;
  const self = await deps.processInfo(deps.pid);
  for (;;) {
    const body = JSON.stringify({
      pid: deps.pid,
      startTime: self?.startTime ?? null,
      startedAt: new Date(deps.now()).toISOString(),
    });
    if (deps.fs.createExclusive(lock, body, 0o600)) return;
    /** @type {string | null} */
    let seen = null;
    try {
      seen = deps.fs.readFile(lock);
    } catch {
      continue; // released in the meantime
    }
    const holder = parseLock(seen);
    if (await lockHolderGone(deps, holder)) {
      const claimed = `${lock}.stale-${deps.pid}`;
      try {
        deps.fs.rename(lock, claimed);
      } catch {
        continue; // another process recovered it first
      }
      let taken = "";
      try {
        taken = deps.fs.readFile(claimed);
      } catch {
        taken = "";
      }
      if (taken === seen) {
        deps.log("Recovered a stale dev lock.");
        deps.fs.rm(claimed);
      } else {
        // A fresh lock was taken between our read and the rename: give it back.
        if (!deps.fs.createExclusive(lock, taken, 0o600))
          deps.log(
            `WARN: a dev lock changed hands during recovery; if commands overlap, wait for them and remove ${lock}.`,
          );
        deps.fs.rm(claimed);
      }
      continue;
    }
    if (deps.now() >= deadline)
      throw new DevError(
        `Another dev:up or dev:down is in progress (pid ${holder.pid}). Wait for it to finish. If no such command is running, remove ${lock}.`,
      );
    await deps.sleep(500);
  }
}

/** @param {DevDeps} deps */
export function releaseLock(deps) {
  const { lock } = devPaths(deps.root);
  try {
    const value = JSON.parse(deps.fs.readFile(lock));
    if (value?.pid !== deps.pid) return;
  } catch {
    return;
  }
  deps.fs.rm(lock);
}

/**
 * The identity of a process this run has just spawned. Right after spawn the child can
 * still show its parent's command line (fork before exec); recording that would make every
 * later identity check fail and leave the process running. So wait until its command
 * contains `expected`. Returns null when it exits or never shows the expected command; the
 * caller then stops it through the handle it already owns.
 * @param {DevDeps} deps
 * @param {number} pid
 * @param {string} expected
 * @returns {Promise<ProcessIdentity | null>}
 */
export async function spawnedIdentity(deps, pid, expected) {
  const deadline = deps.now() + 5000;
  for (;;) {
    const info = await deps.processInfo(pid);
    if (info === null) return null;
    if (info.command.includes(expected)) return info;
    if (deps.now() >= deadline) return null;
    await deps.sleep(50);
  }
}

/**
 * Stops a process group this run spawned but could not identify. Safe without an identity
 * check: the pid comes from our own live child handle, not from a stored record.
 * @param {DevDeps} deps
 * @param {number} pid
 */
async function stopUnidentified(deps, pid) {
  const target = deps.platform === "win32" ? pid : -pid;
  deps.kill(target, "SIGTERM");
  if (!(await waitGone(deps, target, 5000))) deps.kill(target, "SIGKILL");
}

/**
 * True only when the pid is alive AND still the same program we recorded.
 * @param {DevDeps} deps
 * @param {{ pid?: number | null, startTime?: string, command?: string, marker?: string }} record
 */
export async function verifyIdentity(deps, record) {
  const { pid, startTime, command, marker } = record;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1)
    return false;
  if (pid === deps.pid || !startTime || !command) return false;
  if (!deps.isAlive(pid)) return false;
  const info = await deps.processInfo(pid);
  if (info === null || info.startTime !== startTime) return false;
  return marker ? info.command.endsWith(marker) : info.command === command;
}

// ---------------------------------------------------------------- logs

/**
 * Rotates the log over 10 MB (one .1 kept) and appends a session header.
 * @param {DevDeps} deps
 * @param {string} name
 * @param {string} sessionId
 */
export function prepareLog(deps, name, sessionId) {
  ensureDevDir(deps);
  const file = join(devPaths(deps.root).logs, `${name}.log`);
  const size = deps.fs.size(file);
  if (size !== null && size > MAX_LOG_BYTES) {
    deps.fs.rm(`${file}.1`);
    deps.fs.rename(file, `${file}.1`);
  }
  deps.fs.appendFile(
    file,
    `\n===== dev:up session ${sessionId} ${new Date(deps.now()).toISOString()} =====\n`,
    0o600,
  );
  return file;
}

// ---------------------------------------------------------------- process control

/**
 * @param {DevDeps} deps
 * @param {number} pid
 * @param {number} timeoutMs
 */
async function waitGone(deps, pid, timeoutMs) {
  const deadline = deps.now() + timeoutMs;
  while (deps.isAlive(pid)) {
    if (deps.now() >= deadline) return false;
    await deps.sleep(200);
  }
  return true;
}

/**
 * Stops one recorded app process group after verifying its identity. Never signals a mismatch.
 * @param {DevDeps} deps
 * @param {ProcRecord} record
 * @param {number} graceMs
 */
export async function stopGroup(deps, record, graceMs) {
  if (!(await verifyIdentity(deps, record))) {
    deps.log(
      `[${record.name}] pid ${record.pid} has exited or now belongs to another program; not signalling it.`,
    );
    return "pruned";
  }
  deps.log(`[${record.name}] stopping (pid ${record.pid})`);
  if (deps.platform === "win32") {
    await deps.exec("taskkill", ["/PID", String(record.pid), "/T"], {
      timeoutMs: 10_000,
    });
    if (await waitGone(deps, record.pid, graceMs)) return "stopped";
    await deps.exec("taskkill", ["/PID", String(record.pid), "/T", "/F"], {
      timeoutMs: 10_000,
    });
    await waitGone(deps, record.pid, 2000);
    return "killed";
  }
  const group = record.pgid > 1 ? -record.pgid : record.pid;
  deps.kill(group, "SIGTERM");
  if (await waitGone(deps, group, graceMs)) return "stopped";
  deps.log(`[${record.name}] did not stop within ${graceMs / 1000} s; killing`);
  deps.kill(group, "SIGKILL");
  await waitGone(deps, group, 2000);
  return "killed";
}

/**
 * @param {DevDeps} deps
 * @param {ProcRecord[]} records
 */
async function stopApps(deps, records) {
  const first = records.filter((r) => r.name === "web" || r.name === "api");
  await Promise.all(first.map((record) => stopGroup(deps, record, 8000)));
  for (const record of records.filter((r) => r.name === "worker"))
    await stopGroup(deps, record, 10_000);
}

/**
 * @param {DevDeps} deps
 * @param {OllamaState} ollama
 */
async function stopOllamaServe(deps, ollama) {
  const record = {
    pid: ollama.pid,
    startTime: ollama.startTime,
    command: ollama.command,
    marker: ollama.marker,
  };
  if (!(await verifyIdentity(deps, record)) || typeof ollama.pid !== "number") {
    deps.log(
      "Ollama (ollama serve) has exited or its pid was reused; not signalling it.",
    );
    return;
  }
  deps.log(`Stopping ollama serve (pid ${ollama.pid})`);
  if (deps.platform === "win32") {
    await deps.exec("taskkill", ["/PID", String(ollama.pid), "/T"], {
      timeoutMs: 10_000,
    });
    if (!(await waitGone(deps, ollama.pid, 5000)))
      await deps.exec("taskkill", ["/PID", String(ollama.pid), "/T", "/F"], {
        timeoutMs: 10_000,
      });
    return;
  }
  // dev:up spawned it detached, so its pid is also its process group: its runners go too.
  const group = -ollama.pid;
  deps.kill(group, "SIGTERM");
  if (!(await waitGone(deps, group, 5000))) deps.kill(group, "SIGKILL");
}

/**
 * The project a session was started with: teardown must act on that one, never on whatever
 * EI_COMPOSE_PROJECT says now (an unset variable would otherwise address the default stack).
 * @param {DevDeps} deps
 * @param {DevState | null} state
 */
function sessionProject(deps, state) {
  return state?.project ?? currentProject(deps);
}

/**
 * @param {DevDeps} deps
 * @param {string} project
 */
async function composeStop(deps, project) {
  if (!deps.fs.exists(devPaths(deps.root).infraEnv)) {
    deps.log("PostgreSQL: no .local/infra.env, nothing to stop.");
    return;
  }
  deps.log(
    `Stopping PostgreSQL (docker compose stop, project ${project}; data volume kept)`,
  );
  const result = await deps.exec(
    "docker",
    composeArgs(deps.root, ["stop", "postgres"], project),
    {
      cwd: deps.root,
      timeoutMs: 60_000,
      inherit: true,
    },
  );
  if (result.status !== 0)
    deps.log(
      "WARN: docker compose stop failed; check `pnpm infra:status` and stop it yourself if needed.",
    );
}

/**
 * @param {DevDeps} deps
 * @param {string} url
 * @param {number} timeoutMs
 */
async function waitUntilUnreachable(deps, url, timeoutMs) {
  const deadline = deps.now() + timeoutMs;
  for (;;) {
    if ((await deps.fetch(url, 1000)) === null) return true;
    if (deps.now() >= deadline) return false;
    await deps.sleep(500);
  }
}

/** @param {DevDeps} deps */
async function quitOllamaApp(deps) {
  if (deps.platform === "darwin") {
    deps.log("Quitting the Ollama app");
    const result = await deps.exec("osascript", ["-e", 'quit app "Ollama"'], {
      timeoutMs: 15_000,
    });
    // The app may decline an Apple Events quit (error -128). Nothing is ever stopped by
    // name, so report it rather than claim success.
    let base = null;
    try {
      base = loopbackBaseUrl(resolveConfig(deps).ollamaBaseUrl);
    } catch {
      base = null;
    }
    let stopped = result.status === 0;
    if (stopped && base)
      stopped = await waitUntilUnreachable(deps, `${base}/api/version`, 10_000);
    if (!stopped)
      deps.log(
        "WARN: the Ollama app did not quit (it declined the request). Quit it from its menu bar icon if you want it stopped.",
      );
  } else {
    deps.log(
      "Quit the Ollama app from its tray icon; dev:down cannot quit it here.",
    );
  }
}

/**
 * @param {DevDeps} deps
 * @param {DockerState} docker
 */
async function quitDocker(deps, docker) {
  if (deps.platform === "darwin") {
    deps.log("Quitting Docker Desktop");
    const result = await deps.exec("osascript", ["-e", 'quit app "Docker"'], {
      timeoutMs: 30_000,
    });
    if (result.status !== 0)
      deps.log(
        "WARN: Docker Desktop did not quit (it declined the request). Quit it from its menu bar icon if you want it stopped.",
      );
  } else if (deps.platform === "linux" && docker.method === "systemd-user") {
    deps.log("Stopping Docker Desktop (systemctl --user stop docker-desktop)");
    await deps.exec("systemctl", ["--user", "stop", "docker-desktop"], {
      timeoutMs: 60_000,
    });
  } else {
    deps.log(
      "Quit Docker Desktop from its tray icon; dev:down cannot quit it here.",
    );
  }
}

/**
 * Tears down everything recorded in the state, honouring the down flags.
 * @param {DevDeps} deps
 * @param {DevState} state
 * @param {Pick<Flags, "infra" | "quitOllama" | "quitDocker">} flags
 */
export async function teardown(deps, state, flags) {
  await stopApps(deps, state.processes);
  state.processes = [];
  await teardownServices(deps, state, flags, {
    ollamaServe: true,
    infra: true,
  });
}

/**
 * @param {DevDeps} deps
 * @param {DevState} state
 * @param {Pick<Flags, "infra" | "quitOllama" | "quitDocker">} flags
 * @param {{ ollamaServe: boolean, infra: boolean }} owned Whether this call owns serve/infra stops.
 */
async function teardownServices(deps, state, flags, owned) {
  const { ollama, infra, docker } = state;
  if (ollama.startedByUs && ollama.method === "serve") {
    if (owned.ollamaServe) await stopOllamaServe(deps, ollama);
  } else if (ollama.startedByUs && ollama.method === "app") {
    if (flags.quitOllama) await quitOllamaApp(deps);
    else
      deps.log(
        "Ollama app was opened by dev:up and is left running (use --quit-ollama to quit it).",
      );
  } else if (ollama.wasRunning) {
    deps.log("Ollama was already running before dev:up; left as is.");
  }

  const project = sessionProject(deps, state);
  if (infra.startedByUs && owned.infra) await composeStop(deps, project);
  else if (flags.infra && !infra.startedByUs) await composeStop(deps, project);
  else if (!infra.startedByUs)
    deps.log(
      "PostgreSQL was already running before dev:up; left running (use --infra to stop it).",
    );

  if (flags.quitDocker && docker.startedByUs) await quitDocker(deps, docker);
  else if (flags.quitDocker)
    deps.log("Docker was not started by dev:up; leaving it running.");
  else
    deps.log(
      docker.startedByUs
        ? "Docker was started by dev:up and is left running (use --quit-docker to quit it)."
        : "Docker is left running.",
    );
}

// ---------------------------------------------------------------- up

/**
 * @param {DevDeps} deps
 * @param {Flags} flags
 * @returns {Promise<number>}
 */
export async function up(deps, flags) {
  const major = Number(/^v?(\d+)\./.exec(deps.nodeVersion)?.[1] ?? 0);
  if (major !== 24)
    throw new DevError(
      `Node.js 24 is required (found ${deps.nodeVersion}). Select it with \`fnm use\` and rerun.`,
    );
  if (!deps.fs.exists(join(deps.root, "node_modules")))
    throw new DevError(
      "Dependencies are not installed. Run `pnpm install --frozen-lockfile` first.",
    );

  step(deps, "Preflight");
  await acquireLock(deps, 0);
  /** @type {UpContext | null} */
  let ctx = null;
  /** @type {{ aborted: boolean }} */
  const signals = { aborted: false };
  /** @type {(value: "forced") => void} */
  let forceStartup = () => undefined;
  /** @type {Promise<"forced">} */
  const forcedStartup = new Promise((resolve) => (forceStartup = resolve));
  let forcing = false;
  const removeSignal = deps.onSignal(() => {
    if (signals.aborted && ctx && !forcing) {
      forcing = true;
      const current = ctx;
      deps.log("Forcing: sending SIGKILL to the apps this run started.");
      void forceKill(deps, current.started.apps).finally(() => {
        current.state.processes = current.state.processes.filter(
          (record) => !current.started.apps.includes(record),
        );
        keepOwnedRecords(deps, current.state);
        forceStartup("forced");
      });
      return;
    }
    signals.aborted = true;
    if (ctx) ctx.aborted = true;
  });
  try {
    const cfg = resolveConfig(deps);
    const previous = readState(deps);
    if (previous && sessionProject(deps, previous) !== cfg.project)
      throw new DevError(
        `A dev:up session for Compose project "${sessionProject(deps, previous)}" is recorded, but EI_COMPOSE_PROJECT now selects "${cfg.project}". Run \`pnpm dev:down\` with the same EI_COMPOSE_PROJECT as before, then rerun.`,
      );
    if (
      previous?.ports &&
      (previous.ports.web !== cfg.webPort || previous.ports.api !== cfg.apiPort)
    ) {
      deps.log(
        `A dev:up session is recorded on web ${previous.ports.web} and API ${previous.ports.api}; keeping those ports for this session.`,
      );
      cfg.webPort = previous.ports.web;
      cfg.apiPort = previous.ports.api;
    }
    const sessionId = randomUUID();
    const supervisor = flags.detach ? null : await deps.processInfo(deps.pid);
    /** @type {DevState} */
    const state = {
      version: 1,
      sessionId,
      mode: flags.detach ? "detached" : "foreground",
      supervisorPid: flags.detach ? null : deps.pid,
      ...(supervisor
        ? {
            supervisorStartTime: supervisor.startTime,
            supervisorCommand: supervisor.command,
          }
        : {}),
      docker: previous?.docker ?? {
        wasRunning: false,
        startedByUs: false,
        method: null,
      },
      ollama: previous?.ollama ?? {
        wasRunning: false,
        startedByUs: false,
        method: null,
      },
      infra: previous?.infra ?? { wasRunning: false, startedByUs: false },
      processes: [],
      project: cfg.project,
      ports: { web: cfg.webPort, api: cfg.apiPort },
    };
    ctx = {
      deps,
      flags,
      cfg,
      state,
      previous,
      aborted: signals.aborted,
      started: {
        docker: false,
        ollamaApp: false,
        ollamaServe: false,
        infra: false,
        apps: [],
      },
      alreadyRunning: new Set(),
      aiStatus: "not checked",
      tails: [],
      onAppExit: null,
    };

    step(deps, "Checking for a running session");
    if (previous) {
      const outcome = await adoptPrevious(ctx, previous);
      if (outcome === "running") {
        printUrls(deps, cfg);
        deps.log("Revfolio is already running (nothing to do).");
        removeSignal();
        releaseLock(deps);
        return 0;
      }
    }

    step(deps, "Docker");
    await ensureDocker(ctx);
    writeState(deps, state);

    step(deps, "Ollama (optional)");
    try {
      await ensureOllama(ctx);
    } catch (error) {
      if (error instanceof DevError && error.exitCode === 130) throw error;
      ctx.aiStatus = "offline";
      deps.log(
        `WARN: Ollama: ${error instanceof Error ? error.message : String(error)} AI features stay offline; continuing.`,
      );
    }
    writeState(deps, state);

    step(deps, "PostgreSQL");
    await ensureInfra(ctx);
    writeState(deps, state);

    step(deps, "Database");
    await ensureDatabase(ctx);

    step(deps, "Ports");
    await checkPorts(ctx);

    step(deps, "Apps");
    for (const name of APP_ORDER) {
      if (ctx.alreadyRunning.has(name)) {
        deps.log(`[${name}] already running`);
        if (!flags.detach) followExisting(ctx, name);
        continue;
      }
      await startApp(ctx, name);
    }

    step(deps, "Access");
    if (deps.fs.exists(join(deps.root, "scripts", "auth-key.mjs")))
      deps.log(
        `Unlock at http://127.0.0.1:${cfg.webPort}/unlock; get the key with \`pnpm auth:key\`.`,
      );
    else deps.log("No access key is configured for this build.");

    printSummary(ctx);
  } catch (error) {
    if (ctx) {
      const outcome = await Promise.race([rollback(ctx), forcedStartup]);
      if (outcome === "forced") {
        releaseLock(deps);
        removeSignal();
        deps.log("ERROR: stopped by a second interrupt.");
        return 130;
      }
    }
    releaseLock(deps);
    removeSignal();
    if (error instanceof DevError) {
      deps.log(`ERROR: ${error.message}`);
      return error.exitCode;
    }
    throw error;
  }
  removeSignal();
  releaseLock(deps);
  if (flags.detach) {
    for (const stop of ctx.tails) stop();
    ctx.tails = [];
    deps.log("Detached. Stop everything with `pnpm dev:down`.");
    return 0;
  }
  return supervise(ctx);
}

/**
 * @param {DevDeps} deps
 * @param {string} title
 */
function step(deps, title) {
  deps.log(`==> ${title}`);
}

/**
 * @param {UpContext} ctx
 * @param {DevState} previous
 * @returns {Promise<"running" | "partial">}
 */
async function adoptPrevious(ctx, previous) {
  const { deps } = ctx;
  /** @type {ProcRecord[]} */
  const alive = [];
  for (const record of previous.processes) {
    if (await verifyIdentity(deps, record)) alive.push(record);
    else
      deps.log(
        `[${record.name}] recorded pid ${record.pid} is no longer ours; pruning it.`,
      );
  }
  const names = new Set(alive.map((record) => record.name));
  if (APP_ORDER.every((name) => names.has(name))) {
    const docker = await deps.exec("docker", ["info"], { timeoutMs: 5000 });
    if (docker.status === 0 && (await infraRunning(deps))) return "running";
    deps.log(
      "The apps are running but Docker or PostgreSQL is not; restoring the infrastructure.",
    );
  }
  const supervisorAlive =
    previous.supervisorPid !== null &&
    (await verifyIdentity(deps, {
      pid: previous.supervisorPid,
      startTime: previous.supervisorStartTime,
      command: previous.supervisorCommand,
    }));
  if (supervisorAlive)
    throw new DevError(
      `A foreground dev:up (pid ${previous.supervisorPid}) is still supervising. Stop it with \`pnpm dev:down\` first.`,
    );
  ctx.state.processes = alive;
  for (const record of alive) ctx.alreadyRunning.add(record.name);
  if (previous.ollama.method === "serve" && previous.ollama.startedByUs) {
    const serveAlive = await verifyIdentity(deps, {
      pid: previous.ollama.pid,
      startTime: previous.ollama.startTime,
      command: previous.ollama.command,
      marker: previous.ollama.marker,
    });
    if (!serveAlive)
      ctx.state.ollama = {
        wasRunning: false,
        startedByUs: false,
        method: null,
      };
  }
  writeState(deps, ctx.state);
  return "partial";
}

/** @param {UpContext} ctx */
async function dockerReachable(ctx) {
  const result = await ctx.deps.exec("docker", ["info"], { timeoutMs: 5000 });
  if (result.error && isEnoent(result.error))
    throw new DevError(
      "The docker CLI was not found. Install Docker Desktop, OrbStack or Colima, then rerun.",
    );
  return result.status === 0;
}

/** @param {UpContext} ctx */
async function ensureDocker(ctx) {
  const { deps, state, previous } = ctx;
  if (await dockerReachable(ctx)) {
    if (!previous)
      state.docker = { wasRunning: true, startedByUs: false, method: null };
    deps.log("Docker is running.");
    return;
  }
  let context = deps.env.DOCKER_CONTEXT ?? "";
  if (!context) {
    const shown = await deps.exec("docker", ["context", "show"], {
      timeoutMs: 5000,
    });
    context = shown.status === 0 ? shown.stdout.trim() : "";
  }
  if (
    deps.env.DOCKER_HOST ||
    (context && !["default", "desktop-linux"].includes(context))
  )
    throw new DevError(
      `Docker is not reachable through ${deps.env.DOCKER_HOST ? "DOCKER_HOST" : `the "${context}" context`}. dev:up only starts Docker Desktop; start that engine yourself (for example \`colima start\` or OrbStack) and rerun.`,
    );

  /** @type {string} */
  let method;
  if (deps.platform === "darwin") {
    if (!deps.fs.exists("/Applications/Docker.app"))
      throw new DevError(
        "Docker is not running and Docker Desktop is not in /Applications. Start Docker Desktop, OrbStack or Colima (`colima start`), then rerun.",
      );
    deps.log("Opening Docker Desktop");
    await deps.exec("open", ["-g", "-a", "Docker"], { timeoutMs: 15_000 });
    method = "app";
  } else if (deps.platform === "linux") {
    const enabled = await deps.exec(
      "systemctl",
      ["--user", "is-enabled", "docker-desktop"],
      { timeoutMs: 5000 },
    );
    if (enabled.status !== 0)
      throw new DevError(
        "Docker is not running. Start it with `sudo systemctl start docker` (dev:up never uses sudo), then rerun.",
      );
    deps.log("Starting Docker Desktop (systemctl --user start docker-desktop)");
    const started = await deps.exec(
      "systemctl",
      ["--user", "start", "docker-desktop"],
      { timeoutMs: 60_000 },
    );
    if (started.status !== 0)
      throw new DevError("systemctl --user start docker-desktop failed.");
    method = "systemd-user";
  } else if (deps.platform === "win32") {
    const exe = win32.join(
      deps.env.ProgramFiles ?? "C:\\Program Files",
      "Docker",
      "Docker",
      "Docker Desktop.exe",
    );
    if (!deps.fs.exists(exe))
      throw new DevError(
        "Docker is not running and Docker Desktop was not found. Start your Docker engine, then rerun.",
      );
    deps.log("Starting Docker Desktop");
    await deps.exec(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `Start-Process -FilePath '${exe.replace(/'/g, "''")}'`,
      ],
      { timeoutMs: 15_000 },
    );
    method = "app";
  } else {
    throw new DevError("Docker is not running. Start it, then rerun.");
  }
  state.docker = {
    wasRunning: false,
    startedByUs: true,
    method,
  };
  ctx.started.docker = true;
  writeState(deps, state);
  deps.log("Waiting for Docker (up to 180 s)");
  await waitFor(
    deps,
    ctx,
    180_000,
    2000,
    () => dockerReachable(ctx),
    "Docker did not become ready within 180 s. Check Docker Desktop, then rerun.",
  );
  deps.log("Docker is running.");
}

/**
 * @param {string} model
 */
function normalizeModel(model) {
  return model.includes(":") ? model : `${model}:latest`;
}

/** @param {UpContext} ctx */
async function ensureOllama(ctx) {
  const { deps, cfg, state } = ctx;
  const base = loopbackBaseUrl(cfg.ollamaBaseUrl);
  if (!base) {
    ctx.aiStatus = "refused (non-loopback OLLAMA_BASE_URL)";
    deps.log(
      "WARN: OLLAMA_BASE_URL is not a loopback http(s) URL; refusing to contact it. AI features stay offline.",
    );
    return;
  }
  const reachable = async () => {
    const response = await deps.fetch(`${base}/api/version`, 2000);
    return response !== null && response.status === 200;
  };
  if (await reachable()) {
    if (!state.ollama.startedByUs)
      state.ollama = { wasRunning: true, startedByUs: false, method: null };
    deps.log("Ollama is running.");
    await checkModels(ctx, base);
    return;
  }
  const url = new URL(base);
  const appPath =
    deps.platform === "darwin"
      ? "/Applications/Ollama.app"
      : deps.platform === "win32"
        ? win32.join(
            deps.env.LOCALAPPDATA ?? "",
            "Programs",
            "Ollama",
            "ollama app.exe",
          )
        : null;
  // The desktop app always listens on 11434; any other port needs `ollama serve`.
  const defaultPort = (url.port || "11434") === "11434";
  if (appPath && defaultPort && deps.fs.exists(appPath)) {
    deps.log("Opening the Ollama app");
    if (deps.platform === "darwin")
      await deps.exec("open", ["-g", "-a", "Ollama"], { timeoutMs: 15_000 });
    else
      await deps.exec(
        "powershell.exe",
        [
          "-NoProfile",
          "-Command",
          `Start-Process -FilePath '${appPath.replace(/'/g, "''")}'`,
        ],
        { timeoutMs: 15_000 },
      );
    state.ollama = { wasRunning: false, startedByUs: true, method: "app" };
    ctx.started.ollamaApp = true;
  } else {
    const binary = deps.which("ollama");
    if (!binary)
      throw new DevError(
        "Ollama is not running and was not found. Install it from https://ollama.com or start it yourself.",
      );
    const logFile = prepareLog(deps, "ollama", state.sessionId);
    const host = url.hostname === "localhost" ? "127.0.0.1" : url.hostname;
    const port = url.port || "11434";
    deps.log(`Starting ollama serve (log: ${logFile})`);
    const handle = deps.spawn(binary, ["serve"], {
      cwd: deps.root,
      env: { ...deps.env, OLLAMA_HOST: `${host}:${port}` },
      logFile,
      keepAlive: true,
    });
    const info = await spawnedIdentity(deps, handle.pid, "serve");
    if (!info) {
      await stopUnidentified(deps, handle.pid);
      throw new DevError(
        `ollama serve exited immediately or could not be identified; see ${logFile}.`,
      );
    }
    state.ollama = {
      wasRunning: false,
      startedByUs: true,
      method: "serve",
      pid: handle.pid,
      startTime: info.startTime,
      command: info.command,
      marker: "serve",
    };
    ctx.started.ollamaServe = true;
  }
  writeState(deps, state);
  try {
    await waitFor(
      deps,
      ctx,
      60_000,
      1000,
      reachable,
      "Ollama did not respond within 60 s.",
    );
  } catch (error) {
    if (ctx.started.ollamaServe) {
      await stopOllamaServe(deps, state.ollama);
      ctx.started.ollamaServe = false;
      state.ollama = { wasRunning: false, startedByUs: false, method: null };
    }
    throw error;
  }
  deps.log("Ollama is running.");
  await checkModels(ctx, base);
}

/**
 * Warns about missing models; never pulls.
 * @param {UpContext} ctx
 * @param {string} base
 */
async function checkModels(ctx, base) {
  const { deps, cfg } = ctx;
  const response = await deps.fetch(`${base}/api/tags`, 3000);
  /** @type {Set<string>} */
  const names = new Set();
  try {
    const value = JSON.parse(response?.body ?? "");
    for (const model of Array.isArray(value?.models) ? value.models : [])
      if (model && typeof model.name === "string")
        names.add(normalizeModel(model.name));
  } catch {
    ctx.aiStatus = "available (model list unreadable)";
    deps.log("WARN: could not read the Ollama model list.");
    return;
  }
  const missing = [cfg.chatModel, cfg.embedModel].filter(
    (model) => !names.has(normalizeModel(model)),
  );
  for (const model of missing)
    deps.log(
      `WARN: Ollama model "${model}" is not pulled. Run: ollama pull ${model}`,
    );
  ctx.aiStatus = missing.length
    ? `available, missing ${missing.join(", ")}`
    : "available, models ready";
}

/**
 * @param {DevDeps} deps
 * @param {string} [project] Defaults to this checkout's selected project.
 */
export async function infraRunning(deps, project) {
  if (!deps.fs.exists(devPaths(deps.root).infraEnv)) return false;
  const result = await deps.exec(
    "docker",
    composeArgs(
      deps.root,
      ["ps", "--status", "running", "-q", "postgres"],
      project ?? currentProject(deps),
    ),
    { cwd: deps.root, timeoutMs: 15_000 },
  );
  return result.status === 0 && result.stdout.trim() !== "";
}

/** @param {UpContext} ctx */
async function ensureInfra(ctx) {
  const { deps, cfg, state, previous } = ctx;
  if (await infraRunning(deps)) {
    if (!previous) state.infra = { wasRunning: true, startedByUs: false };
    deps.log("PostgreSQL is already running.");
    return;
  }
  if (!deps.fs.exists(devPaths(deps.root).infraEnv)) {
    // Without this checkout's infra.env, scripts/infra.mjs would generate new credentials.
    const project = currentProject(deps);
    const existing = await deps.exec("docker", projectContainersArgs(project), {
      cwd: deps.root,
      timeoutMs: 15_000,
    });
    if (existing.status !== 0)
      throw new DevError(
        "Could not list Docker containers. Nothing was started.",
      );
    if (existing.stdout.trim() !== "")
      throw new DevError(foreignContainersMessage(project));
  }
  if (!(await deps.portFree(cfg.postgresPort)))
    throw new DevError(
      `Port ${cfg.postgresPort} (POSTGRES_PORT) is in use by another program, and this project's PostgreSQL container is not running. dev:up never stops other programs or Compose projects. Free the port or choose another POSTGRES_PORT, then rerun.`,
    );
  state.infra = {
    wasRunning: previous?.infra.wasRunning ?? false,
    startedByUs: true,
  };
  ctx.started.infra = true;
  writeState(deps, state);
  deps.log("Starting PostgreSQL (node scripts/infra.mjs up)");
  const result = await deps.exec(
    deps.execPath,
    [join(deps.root, "scripts", "infra.mjs"), "up"],
    { cwd: deps.root, inherit: true, timeoutMs: 900_000 },
  );
  if (result.status !== 0)
    throw new DevError(
      result.timedOut
        ? "PostgreSQL did not start within 15 minutes."
        : "`node scripts/infra.mjs up` failed; see the output above.",
    );
}

/** @param {UpContext} ctx */
async function ensureDatabase(ctx) {
  const { deps, flags } = ctx;
  const databaseDir = join(deps.root, "packages", "database");
  if (!deps.fs.exists(join(databaseDir, "generated", "prisma"))) {
    deps.log("Generating the Prisma client (pnpm db:generate)");
    const generate = pnpmInvocation(deps, ["db:generate"]);
    const result = await deps.exec(generate.command, generate.args, {
      cwd: deps.root,
      inherit: true,
      timeoutMs: 300_000,
    });
    if (result.status !== 0)
      throw new DevError("`pnpm db:generate` failed; apps were not started.");
  }
  if (flags.skipMigrate) {
    deps.log("Skipping migrations (--skip-migrate).");
    return;
  }
  const status = await deps.exec(
    deps.execPath,
    [
      "--env-file-if-exists=../../.local/infra.env",
      "node_modules/prisma/build/index.js",
      "migrate",
      "status",
      "--config",
      "prisma7.config.ts",
    ],
    { cwd: databaseDir, timeoutMs: 60_000 },
  );
  if (status.status !== 0) {
    const text = redact(`${status.stdout}\n${status.stderr}`)
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .slice(-15);
    if (text.length) deps.log(text.map((line) => `  ${line}`).join("\n"));
  }
  deps.log("Applying migrations (pnpm db:migrate:deploy)");
  const migrate = pnpmInvocation(deps, ["db:migrate:deploy"]);
  const result = await deps.exec(migrate.command, migrate.args, {
    cwd: deps.root,
    inherit: true,
    timeoutMs: 300_000,
  });
  if (result.status !== 0)
    throw new DevError(
      "`pnpm db:migrate:deploy` failed; apps were not started. dev:up never resets the database. Fix the error above and rerun.",
    );
}

/** @param {UpContext} ctx */
async function checkPorts(ctx) {
  const { deps, cfg } = ctx;
  /** @type {Array<[AppName, string, number]>} */
  const wanted = [
    ["api", "API_PORT", cfg.apiPort],
    ["web", "WEB_PORT", cfg.webPort],
  ];
  for (const [name, variable, port] of wanted) {
    if (ctx.alreadyRunning.has(name)) continue;
    if (!(await deps.portFree(port)))
      throw new DevError(
        `Port ${port} (${variable}) on 127.0.0.1 is already in use. dev:up never stops other programs. Free it or set ${variable} in .env, then rerun.`,
      );
  }
}

/**
 * Prints an already-running app's new log lines in foreground mode.
 * @param {UpContext} ctx
 * @param {AppName} name
 */
function followExisting(ctx, name) {
  const record = ctx.state.processes.find((item) => item.name === name);
  if (!record) return;
  ctx.tails.push(
    ctx.deps.tail(record.logFile, (line) => ctx.deps.log(`[${name}] ${line}`), {
      offset: "end",
    }),
  );
}

/**
 * @param {UpContext} ctx
 * @param {AppName} name
 */
async function startApp(ctx, name) {
  const { deps, flags, cfg, state } = ctx;
  const logFile = prepareLog(deps, name, state.sessionId);
  const offset = deps.fs.size(logFile) ?? 0;
  const invocation = pnpmInvocation(deps, [
    "--filter",
    `@local/${name}`,
    "run",
    "dev",
  ]);
  deps.log(`[${name}] starting (log: ${logFile})`);
  // The apps read WEB_PORT / API_PORT themselves (shell before .env): pass the ports this
  // session waits on, so a recorded session's ports and the children always agree.
  const handle = deps.spawn(invocation.command, invocation.args, {
    cwd: deps.root,
    env: {
      ...deps.env,
      WEB_PORT: String(ctx.cfg.webPort),
      API_PORT: String(ctx.cfg.apiPort),
    },
    logFile,
    keepAlive: flags.detach,
  });
  const marker = `--filter @local/${name} run dev`;
  const info = await spawnedIdentity(deps, handle.pid, marker);
  if (!info) {
    await stopUnidentified(deps, handle.pid);
    throw new DevError(
      `[${name}] exited immediately or could not be identified; see ${logFile}.`,
    );
  }
  /** @type {ProcRecord} */
  const record = {
    name,
    pid: handle.pid,
    pgid: handle.pid,
    startTime: info.startTime,
    command: info.command,
    marker,
    logFile,
  };
  state.processes.push(record);
  ctx.started.apps.push(record);
  writeState(deps, state);

  /** @type {{ code: number | null, signal: string | null } | null} */
  let exited = null;
  handle.onExit((code, signal) => {
    exited = { code, signal };
    ctx.onAppExit?.(name, code, signal);
  });
  /** @type {"ready" | "failed" | null} */
  let workerState = null;
  /** `node --watch` keeps a crashed app alive, waiting for file changes. */
  let crashedUnderWatch = false;
  ctx.tails.push(
    deps.tail(
      logFile,
      (line) => {
        if (!flags.detach) deps.log(`[${name}] ${line}`);
        if (name === "worker" && workerState === null)
          workerState = parseWorkerLine(line);
        if (WATCH_CRASH.test(line)) crashedUnderWatch = true;
      },
      { offset },
    ),
  );
  const assertRunning = () => {
    if (crashedUnderWatch)
      throw new DevError(`[${name}] crashed during startup; see ${logFile}.`);
    if (exited)
      throw new DevError(
        `[${name}] exited during startup (${exited.code ?? exited.signal}); see ${logFile}.`,
      );
  };

  if (name === "worker") {
    await waitFor(
      deps,
      ctx,
      60_000,
      250,
      async () => {
        if (workerState === "failed")
          throw new DevError(
            `[worker] reported startup_failed; see ${logFile}.`,
          );
        assertRunning();
        return workerState === "ready";
      },
      `[worker] did not report ready within 60 s; see ${logFile}.`,
    );
  } else if (name === "api") {
    const origin = `http://127.0.0.1:${cfg.apiPort}`;
    await waitFor(
      deps,
      ctx,
      60_000,
      500,
      async () => {
        assertRunning();
        const response = await deps.fetch(`${origin}/health`, 2000);
        return response?.status === 200;
      },
      `[api] /health did not respond within 60 s; see ${logFile}.`,
    );
    /** @type {{ last: FetchResult | null }} */
    const probe = { last: null };
    try {
      await waitFor(
        deps,
        ctx,
        60_000,
        1000,
        async () => {
          assertRunning();
          probe.last = await deps.fetch(`${origin}/ready`, 5000);
          return probe.last?.status === 200;
        },
        "degraded",
      );
    } catch (error) {
      if (!(error instanceof DevError) || error.message !== "degraded")
        throw error;
      deps.log(
        `WARN: [api] /ready is still degraded after 60 s: ${probe.last?.body ?? "no response"}`,
      );
    }
  } else {
    await waitFor(
      deps,
      ctx,
      180_000,
      1000,
      async () => {
        assertRunning();
        const response = await deps.fetch(
          `http://127.0.0.1:${cfg.webPort}/`,
          5000,
        );
        return response !== null;
      },
      `[web] did not respond within 180 s; see ${logFile}.`,
    );
  }
  deps.log(`[${name}] ready`);
}

/**
 * @param {DevDeps} deps
 * @param {{ webPort: number, apiPort: number }} cfg
 */
function printUrls(deps, cfg) {
  deps.log(`  Web: http://127.0.0.1:${cfg.webPort}/`);
  deps.log(`  API: http://127.0.0.1:${cfg.apiPort}/health`);
}

/** @param {UpContext} ctx */
function printSummary(ctx) {
  const { deps, cfg, state, started } = ctx;
  const logs = devPaths(deps.root).logs;
  deps.log("");
  deps.log("Revfolio is running.");
  printUrls(deps, cfg);
  deps.log(
    `  Docker: ${started.docker ? "started by dev:up" : "already running"}`,
  );
  deps.log(
    `  PostgreSQL: ${started.infra ? "started by dev:up" : "already running"} (127.0.0.1:${cfg.postgresPort})`,
  );
  deps.log(
    `  Ollama: ${ctx.aiStatus}${started.ollamaApp ? " (app opened by dev:up)" : started.ollamaServe ? " (ollama serve started by dev:up)" : ""}`,
  );
  const fresh = started.apps.map((record) => record.name);
  const kept = [...ctx.alreadyRunning];
  deps.log(
    `  Apps: ${fresh.length ? `started ${fresh.join(", ")}` : "none started"}${kept.length ? `; already running ${kept.join(", ")}` : ""}`,
  );
  deps.log(`  Logs: ${logs} (pnpm dev:logs [api|worker|web|ollama] [-f])`);
  deps.log(
    state.mode === "foreground"
      ? "  Stop: Ctrl+C here, or `pnpm dev:down`"
      : "  Stop: `pnpm dev:down`",
  );
}

/**
 * Stops, in reverse order, only what this run started. Docker and the Ollama app stay running.
 * @param {UpContext} ctx
 */
async function rollback(ctx) {
  const { deps, state, started } = ctx;
  for (const stop of ctx.tails) stop();
  ctx.tails = [];
  ctx.onAppExit = null;
  const anything =
    started.apps.length > 0 ||
    started.infra ||
    started.ollamaServe ||
    started.docker ||
    started.ollamaApp;
  // Nothing of ours to undo: leave any earlier session's state exactly as it was.
  if (!anything) return;
  deps.log("Rolling back what this run started");
  for (const record of [...started.apps].reverse())
    await stopGroup(deps, record, record.name === "worker" ? 10_000 : 8000);
  state.processes = state.processes.filter(
    (record) => !started.apps.includes(record),
  );
  if (started.infra) {
    await composeStop(deps, state.project ?? ctx.cfg.project);
    state.infra = { ...state.infra, startedByUs: false };
  }
  if (started.ollamaServe) {
    await stopOllamaServe(deps, state.ollama);
    state.ollama = { wasRunning: false, startedByUs: false, method: null };
  }
  if (started.ollamaApp)
    deps.log("The Ollama app opened by this run is left running.");
  if (started.docker)
    deps.log("Docker Desktop started by this run is left running.");
  state.supervisorPid = null;
  state.mode = "detached";
  const owned =
    state.processes.length > 0 ||
    state.infra.startedByUs ||
    state.ollama.startedByUs ||
    state.docker.startedByUs;
  if (owned) writeState(deps, state);
  else removeState(deps);
}

/**
 * Foreground supervision: waits for a signal or a crash, then tears down.
 * @param {UpContext} ctx
 * @returns {Promise<number>}
 */
function supervise(ctx) {
  const { deps, state, flags } = ctx;
  return new Promise((resolve) => {
    let stopping = false;
    let forced = false;
    /** @param {number} code */
    const finish = async (code) => {
      for (const stop of ctx.tails) stop();
      ctx.tails = [];
      try {
        await teardown(deps, state, {
          infra: false,
          quitOllama: false,
          quitDocker: false,
        });
      } finally {
        if (!forced) {
          removeState(deps);
          removeSignal();
          resolve(code);
        }
      }
    };
    const removeSignal = deps.onSignal((signal) => {
      if (!stopping) {
        stopping = true;
        deps.log(`Received ${signal}; stopping (press Ctrl+C again to force).`);
        void finish(0).catch((error) => {
          deps.log(`ERROR: teardown failed: ${String(error)}`);
          resolve(1);
        });
        return;
      }
      if (forced) return;
      forced = true;
      deps.log("Forcing: sending SIGKILL to the recorded process groups.");
      void forceKill(deps, state.processes).finally(() => {
        keepOwnedRecords(deps, state);
        removeSignal();
        resolve(130);
      });
    });
    ctx.onAppExit = (name, code, signal) => {
      if (stopping) return;
      const record = state.processes.find((item) => item.name === name);
      deps.log(
        `[${name}] exited unexpectedly (${code ?? signal}). See ${record?.logFile ?? "its log"}.`,
      );
      state.processes = state.processes.filter((item) => item.name !== name);
      writeState(deps, state);
      if (flags.exitOnCrash || state.processes.length === 0) {
        stopping = true;
        deps.log("Stopping everything.");
        void finish(1).catch(() => resolve(1));
      }
    };
  });
}

/**
 * After a forced stop the apps are gone, but `ollama serve` or PostgreSQL started by dev:up
 * may still run: keep their records so a later `pnpm dev:down` can stop them.
 * @param {DevDeps} deps
 * @param {DevState} state
 */
function keepOwnedRecords(deps, state) {
  state.processes = [];
  state.supervisorPid = null;
  state.mode = "detached";
  if (state.infra.startedByUs || state.ollama.startedByUs) {
    writeState(deps, state);
    deps.log(
      "PostgreSQL or ollama serve started by dev:up may still be running; `pnpm dev:down` stops them.",
    );
  } else removeState(deps);
}

/**
 * @param {DevDeps} deps
 * @param {ProcRecord[]} records
 */
async function forceKill(deps, records) {
  for (const record of records) {
    if (!(await verifyIdentity(deps, record))) continue;
    if (deps.platform === "win32")
      await deps.exec("taskkill", ["/PID", String(record.pid), "/T", "/F"], {
        timeoutMs: 10_000,
      });
    else deps.kill(record.pgid > 1 ? -record.pgid : record.pid, "SIGKILL");
  }
}

// ---------------------------------------------------------------- down

/**
 * @param {DevDeps} deps
 * @param {Flags} flags
 * @returns {Promise<number>}
 */
export async function down(deps, flags) {
  await acquireLock(deps, 30_000);
  try {
    const state = readState(deps);
    if (!state) {
      deps.log("Nothing started by dev:up.");
      return 0;
    }
    const supervisorAlive =
      state.supervisorPid !== null &&
      (await verifyIdentity(deps, {
        pid: state.supervisorPid,
        startTime: state.supervisorStartTime,
        command: state.supervisorCommand,
      }));
    if (supervisorAlive && state.supervisorPid !== null) {
      deps.log(`Stopping the foreground dev:up (pid ${state.supervisorPid})`);
      deps.kill(state.supervisorPid, "SIGTERM");
      // Its own teardown can take up to ~110 s (apps, ollama serve, compose stop).
      let gone = await waitGone(deps, state.supervisorPid, 150_000);
      if (!gone) {
        deps.log(
          "WARN: the foreground dev:up is still stopping after 150 s; forcing it.",
        );
        deps.kill(state.supervisorPid, "SIGTERM");
        gone = await waitGone(deps, state.supervisorPid, 15_000);
      }
      if (!gone) {
        deps.log(
          `ERROR: the foreground dev:up (pid ${state.supervisorPid}) did not exit; nothing else was stopped. Stop it from its terminal, then rerun \`pnpm dev:down\`.`,
        );
        return 1;
      }
      if (!readState(deps)) {
        await teardownServices(deps, state, flags, {
          ollamaServe: false,
          infra: false,
        });
        removeState(deps);
        deps.log("Stopped.");
        return 0;
      }
    }
    const current = readState(deps) ?? state;
    await teardown(deps, current, flags);
    removeState(deps);
    deps.log("Stopped. Logs are kept in .local/dev/logs.");
    return 0;
  } finally {
    releaseLock(deps);
  }
}

// ---------------------------------------------------------------- status

/**
 * @param {DevDeps} deps
 * @returns {Promise<number>}
 */
export async function status(deps) {
  /** @type {Config | null} */
  let cfg = null;
  try {
    cfg = resolveConfig(deps);
  } catch (error) {
    deps.log(`Config: ${error instanceof Error ? error.message : error}`);
  }
  const docker = await deps.exec("docker", ["info"], { timeoutMs: 5000 });
  deps.log(`Docker:     ${docker.status === 0 ? "running" : "not reachable"}`);
  const base = cfg ? loopbackBaseUrl(cfg.ollamaBaseUrl) : null;
  if (cfg && !base)
    deps.log("Ollama:     refused (non-loopback OLLAMA_BASE_URL)");
  else if (base) {
    const response = await deps.fetch(`${base}/api/version`, 2000);
    deps.log(
      `Ollama:     ${response?.status === 200 ? "running" : "not reachable"}`,
    );
  }
  const state = readState(deps);
  /** @type {string | null} */
  let project = state?.project ?? null;
  if (!project)
    try {
      project = currentProject(deps);
    } catch (error) {
      deps.log(
        `PostgreSQL: unknown (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  if (project) {
    const infra =
      docker.status === 0 ? await infraRunning(deps, project) : false;
    deps.log(
      `PostgreSQL: ${infra ? "running" : "not running"} (Compose project ${project})`,
    );
  }
  if (!state) {
    deps.log("Apps:       not started by dev:up");
  } else {
    const supervisor =
      state.supervisorPid !== null &&
      (await verifyIdentity(deps, {
        pid: state.supervisorPid,
        startTime: state.supervisorStartTime,
        command: state.supervisorCommand,
      }));
    deps.log(
      `Session:    ${state.mode}${state.mode === "foreground" ? (supervisor ? ` (supervisor pid ${state.supervisorPid})` : " (supervisor gone)") : ""}`,
    );
    for (const name of APP_ORDER) {
      const record = state.processes.find((item) => item.name === name);
      const alive = record ? await verifyIdentity(deps, record) : false;
      deps.log(
        `${`${name}:`.padEnd(12)}${record ? (alive ? `running (pid ${record.pid})` : "stale") : "not running"}`,
      );
    }
    deps.log(
      `Started by dev:up: docker=${state.docker.startedByUs}, ollama=${state.ollama.startedByUs ? state.ollama.method : false}, postgres=${state.infra.startedByUs}`,
    );
  }
  if (state?.ports)
    printUrls(deps, { webPort: state.ports.web, apiPort: state.ports.api });
  else if (cfg) printUrls(deps, cfg);
  deps.log(`Logs: ${devPaths(deps.root).logs}`);
  return 0;
}

// ---------------------------------------------------------------- logs

/**
 * @param {DevDeps} deps
 * @param {Flags} flags
 * @returns {Promise<number>}
 */
export async function logs(deps, flags) {
  const names = flags.target ? [flags.target] : LOG_NAMES;
  const lines = flags.target ? 200 : 40;
  const dir = devPaths(deps.root).logs;
  for (const name of names) {
    const file = join(dir, `${name}.log`);
    if (!deps.fs.exists(file)) {
      deps.log(`[${name}] (no log yet)`);
      continue;
    }
    const tail = deps.fs.readFile(file).split(/\r?\n/);
    if (tail.at(-1) === "") tail.pop();
    for (const line of tail.slice(-lines))
      deps.log(names.length > 1 ? `[${name}] ${line}` : line);
  }
  if (!flags.follow) return 0;
  return new Promise((resolve) => {
    const stops = names.map((name) =>
      deps.tail(
        join(dir, `${name}.log`),
        (line) => deps.log(names.length > 1 ? `[${name}] ${line}` : line),
        { offset: "end" },
      ),
    );
    const remove = deps.onSignal(() => {
      for (const stop of stops) stop();
      remove();
      resolve(0);
    });
  });
}
