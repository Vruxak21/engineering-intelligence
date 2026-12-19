import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { basename } from "node:path";

/**
 * Finds and stops Git processes that still use a storage directory (ING-001 F-02).
 *
 * Git runs in its own process group, so it can outlive a worker that is killed. Before
 * maintenance removes a directory it checks the live process table:
 *
 * - A process is tied to a directory only by its current command line, which names the
 *   directory (`clone … <dir>/repo.git`, `--git-dir=<dir>`). Directory names contain
 *   random or UUID components, so the match identifies the process.
 * - No PID is stored and reused later. Signals go only to processes seen in a fresh
 *   snapshot taken immediately before; a second snapshot re-verifies before SIGKILL.
 * - Only Git executables are signalled; their process group is signalled only when its
 *   leader is a verified Git process. Any other process naming the directory just blocks.
 * - If the process table cannot be read, every directory counts as busy (fail closed).
 * - `ps` does not print every byte verbatim: macOS `ps` vis-encodes non-ASCII bytes and
 *   procps prints `?`. A path is matched only when `ps` is known to print its characters
 *   verbatim: printable ASCII (except the backslash) always, any other character only
 *   after a probe process with those characters in its arguments was seen verbatim in the
 *   live table. Otherwise the result is "unknown" (fail closed; ING-001 review A-2).
 *
 * Residual risk: a PID could be recycled in the milliseconds between a snapshot and the
 * signal. Portable Node has no pidfd; the window is bounded to one snapshot-to-signal gap.
 */

export type ProcessEntry = { pid: number; pgid: number; command: string };
/** Reads the live process table, or null when it cannot be read. */
export type ProcessTable = () => Promise<ProcessEntry[] | null>;

export type ProcessGuard = {
  /**
   * Whether any live process names `path`; "unknown" when the table is unreadable or
   * cannot show `path` verbatim.
   */
  status(path: string): Promise<"idle" | "busy" | "unknown">;
  /** Stops verified Git processes naming `path`, then reports what remains. */
  stopGitProcesses(path: string): Promise<"idle" | "busy" | "unknown">;
  /** Why checks for paths like `path` would be "unknown", for a start-up log (A-8). */
  diagnose(
    path: string,
  ): Promise<"ok" | "process_table_unavailable" | "path_not_representable">;
};

/** Characters every supported `ps` prints verbatim in a command line. */
const VERBATIM_CHARACTER = /^[\x20-\x5b\x5d-\x7e]$/;

/** The characters of `path` that `ps` might not print verbatim, sorted and unique. */
export function unverifiedCharacters(path: string): string {
  return [...new Set(Array.from(path))]
    .filter((character) => !VERBATIM_CHARACTER.test(character))
    .sort()
    .join("");
}

const PS_CANDIDATES = ["/bin/ps", "/usr/bin/ps"];
const GIT_EXECUTABLE = /^git(?:-[a-z0-9-]+)?$/;

function findPs(): string | undefined {
  for (const candidate of PS_CANDIDATES) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // try the next location
    }
  }
  return undefined;
}

export function parseProcessTable(output: string): ProcessEntry[] {
  const entries: ProcessEntry[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!match) continue;
    entries.push({
      pid: Number(match[1]),
      pgid: Number(match[2]),
      command: match[3] ?? "",
    });
  }
  return entries;
}

/** `ps` with full-width command lines (macOS and Linux procps). */
// A minimal, fixed environment for ps; nothing from the worker's environment is passed.
// A UTF-8 locale lets ps print valid UTF-8 verbatim where it can; whether it does is never
// assumed, but verified by a probe (see createProcessGuard). If the locale is missing, ps
// falls back to escaping and the probe fails, so checks stay "unknown".
const PS_ENVIRONMENT = {
  PATH: "/usr/bin:/bin",
  LC_ALL: process.platform === "darwin" ? "en_US.UTF-8" : "C.UTF-8",
} as Record<string, string> as NodeJS.ProcessEnv;

export function createProcessTable(psPath = findPs()): ProcessTable {
  return () =>
    new Promise((resolve) => {
      if (!psPath) {
        resolve(null);
        return;
      }
      execFile(
        psPath,
        ["-A", "-ww", "-o", "pid=", "-o", "pgid=", "-o", "command="],
        {
          env: PS_ENVIRONMENT,
          encoding: "utf8",
          timeout: 10_000,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout) => {
          if (error) {
            resolve(null);
            return;
          }
          const entries = parseProcessTable(stdout);
          // An empty table cannot be right (ps itself was running): treat as unreadable.
          resolve(entries.length > 0 ? entries : null);
        },
      );
    });
}

/** True when `command` names `path` exactly or a path inside it. */
export function commandReferencesPath(command: string, path: string): boolean {
  if (!path.startsWith("/") || path.length < 2) return false;
  const target = path.endsWith("/") ? path.slice(0, -1) : path;
  let index = command.indexOf(target);
  while (index !== -1) {
    const before = index === 0 ? " " : command[index - 1]!;
    const after = command[index + target.length];
    const startsArgument = before === " " || before === "=" || before === "\t";
    const endsPath =
      after === undefined || after === "/" || after === " " || after === "\t";
    if (startsArgument && endsPath) return true;
    index = command.indexOf(target, index + 1);
  }
  return false;
}

function isGitCommand(command: string) {
  const executable = command.split(/\s+/, 1)[0] ?? "";
  return GIT_EXECUTABLE.test(basename(executable));
}

/**
 * Starts a short-lived process whose arguments contain `text` and reports whether the
 * process table shows it verbatim. The probe runs this Node binary with a fixed inline
 * timer and is always killed afterwards.
 */
const PROBE_ENVIRONMENT = {
  PATH: "/usr/bin:/bin",
} as Record<string, string> as NodeJS.ProcessEnv;

export async function probeVerbatim(
  table: ProcessTable,
  text: string,
  sleep: (ms: number) => Promise<void>,
): Promise<boolean> {
  const marker = `ei-ps-probe-${randomBytes(6).toString("hex")}-${text}`;
  const probe = spawn(
    process.execPath,
    ["-e", "setTimeout(() => {}, 15000)", marker],
    { stdio: "ignore", env: PROBE_ENVIRONMENT },
  );
  const exited = new Promise<void>((done) => {
    probe.once("exit", () => done());
    probe.once("error", () => done());
  });
  try {
    if (probe.pid === undefined) return false;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const entries = await table();
      if (!entries) return false;
      const own = entries.find((entry) => entry.pid === probe.pid);
      if (own?.command.includes(marker)) return true;
      // Seen, but not verbatim (not yet exec'd shows the parent's command: retry).
      if (own && own.command.includes("ei-ps-probe-")) return false;
      await sleep(50);
    }
    return false;
  } finally {
    probe.kill("SIGKILL");
    await exited;
  }
}

export function createProcessGuard(
  options: {
    table?: ProcessTable;
    graceMs?: number;
    signal?: (pid: number, signal: NodeJS.Signals) => void;
    selfPid?: number;
    sleep?: (ms: number) => Promise<void>;
    /** Verifies that `ps` prints these characters verbatim (tests may replace it). */
    probe?: (characters: string) => Promise<boolean>;
  } = {},
): ProcessGuard {
  const table = options.table ?? createProcessTable();
  const graceMs = options.graceMs ?? 2000;
  const send = options.signal ?? ((pid, signal) => process.kill(pid, signal));
  const selfPid = options.selfPid ?? process.pid;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const probe =
    options.probe ??
    ((characters: string) => probeVerbatim(table, characters, sleep));
  // Results per character set; a storage root needs one probe for its whole lifetime.
  const verified = new Map<string, Promise<boolean>>();

  /** Whether `ps` output can show `path` verbatim, so absence from it means idle. */
  async function representable(path: string) {
    const characters = unverifiedCharacters(path);
    if (characters === "") return true;
    // Control characters are never printed verbatim by ps.
    if (/[\u0000-\u001f\u007f-\u009f]/.test(characters)) return false;
    let result = verified.get(characters);
    if (!result) {
      result = probe(characters).catch(() => false);
      verified.set(characters, result);
      // A failed probe may be transient (for example a busy table read): retry later.
      void result.then((ok) => {
        if (!ok) verified.delete(characters);
      });
    }
    return result;
  }

  function users(entries: ProcessEntry[], path: string) {
    return entries.filter(
      (entry) =>
        entry.pid !== selfPid && commandReferencesPath(entry.command, path),
    );
  }

  /** Git processes naming `path`, plus members of groups led by one of them. */
  function gitTargets(entries: ProcessEntry[], path: string) {
    const leaders = users(entries, path).filter((entry) =>
      isGitCommand(entry.command),
    );
    const groups = new Set(
      leaders
        .filter((entry) => entry.pid === entry.pgid)
        .map((entry) => entry.pgid),
    );
    const targets = new Map<number, ProcessEntry>();
    for (const leader of leaders) targets.set(leader.pid, leader);
    for (const entry of entries)
      if (groups.has(entry.pgid) && entry.pid !== selfPid)
        targets.set(entry.pid, entry);
    return [...targets.values()];
  }

  function signalAll(targets: ProcessEntry[], signal: NodeJS.Signals) {
    for (const target of targets)
      try {
        send(target.pid, signal);
      } catch {
        // Already exited.
      }
  }

  async function status(path: string) {
    if (!(await representable(path))) return "unknown" as const;
    const entries = await table();
    if (!entries) return "unknown" as const;
    return users(entries, path).length > 0
      ? ("busy" as const)
      : ("idle" as const);
  }

  async function stopGitProcesses(path: string) {
    if (!(await representable(path))) return "unknown" as const;
    const first = await table();
    if (!first) return "unknown" as const;
    const initial = gitTargets(first, path);
    if (initial.length > 0) {
      signalAll(initial, "SIGTERM");
      await sleep(graceMs);
      const second = await table();
      if (!second) return "unknown" as const;
      // Re-verified from the new snapshot, never from the PIDs seen earlier.
      const remaining = gitTargets(second, path);
      if (remaining.length > 0) {
        signalAll(remaining, "SIGKILL");
        await sleep(Math.min(graceMs, 500));
      }
    }
    return status(path);
  }

  async function diagnose(path: string) {
    if (!(await table())) return "process_table_unavailable" as const;
    if (!(await representable(path))) return "path_not_representable" as const;
    return "ok" as const;
  }

  return { status, stopGitProcesses, diagnose };
}
