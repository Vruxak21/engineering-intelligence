import { execFile, spawn, type ChildProcess } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { ParsedFile } from "./analysis.ts";
import { createFrameReader, encodeFrame } from "./frames.ts";
import { parserPackageFolders, type Grammar } from "./grammars.ts";
import {
  MAX_PARSE_BYTES,
  MAX_RESULT_BYTES,
  MAX_RESULT_NODES,
  type ParserLimits,
} from "./limits.ts";
import { checkParsedFile } from "./result-check.ts";

/**
 * Runs the parser in a separate process and bounds everything it can use (ADR 0010):
 *
 * - Memory: a WebAssembly maximum and a V8 heap maximum inside the process, and the
 *   process's resident size, sampled from outside while a file is being parsed.
 * - Time: the process stops itself at the deadline; a process that does not is killed.
 * - Messages: one request at a time, and an answer over the limit ends the process.
 * - Reach: an empty environment and Node's permission mode, which refuses other files, all
 *   writes, child processes, workers and native addons. It does NOT refuse network
 *   connections (Node 24 has no such permission): that a parsed file cannot open one rests
 *   on the WebAssembly sandbox, which gives the parser no such function. Nor does it refuse
 *   signals: code outside that sandbox could end other processes of the same user.
 *
 * Answers are checked before use, because the process handles hostile input.
 */

export type ParseFailure =
  | "timeout"
  | "memory_limit"
  | "parser_crashed"
  | "result_too_large"
  | "not_utf8";

export type ParseOutcome =
  { ok: true; file: ParsedFile } | { ok: false; reason: ParseFailure };

/** The parser cannot run here at all: a problem of the installation, not of a file. */
export class ParserUnavailableError extends Error {
  constructor() {
    super("The parser process could not be started");
    this.name = "ParserUnavailableError";
  }
}

export type ParserSupervisor = {
  parse(
    grammar: Grammar,
    content: Buffer,
    signal?: AbortSignal,
  ): Promise<ParseOutcome>;
  /** Kills the process and refuses further work. Safe to call at any time. */
  close(): Promise<void>;
  readonly stats: { started: number; peakBytes: number };
};

const START_TIMEOUT_MS = 15_000;
const START_ATTEMPTS = 3;
/** How long after its own deadline a process may take to say so before it is killed. */
const KILL_GRACE_MS = 1_000;
const SAMPLE_MS = 200;
const HEAP_MIB = 256;
/** A process is replaced after this many files or bytes, so nothing can build up in it. */
const RECYCLE_FILES = 1_000;
const RECYCLE_BYTES = 64 * 1024 * 1024;
const PS = "/bin/ps";

/** Resident memory of a process in bytes, or null when it cannot be read. */
async function residentBytes(pid: number): Promise<number | null> {
  if (process.platform === "linux") {
    const status = await readFile(`/proc/${pid}/status`, "utf8").catch(
      () => "",
    );
    const match = /^VmRSS:\s+(\d+) kB$/mu.exec(status);
    return match ? Number(match[1]) * 1024 : null;
  }
  return new Promise((resolve) =>
    execFile(
      PS,
      ["-o", "rss=", "-p", String(pid)],
      { env: {} as NodeJS.ProcessEnv, timeout: 5_000 },
      (error, stdout) => {
        const kib = Number(stdout.trim());
        resolve(!error && kib > 0 ? kib * 1024 : null);
      },
    ),
  );
}

type Exchange = {
  resolve(answer: Buffer): void;
  reject(reason: ExchangeEnd): void;
};
/** Why a process ended before it answered. */
type ExchangeEnd = "exited" | "timeout" | "memory_limit" | "result_too_large";

type Running = {
  child: ChildProcess;
  files: number;
  bytes: number;
  exited: Promise<void>;
  exchange(
    request: Buffer | undefined,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<Buffer>;
  kill(): void;
};

export function createParserSupervisor(
  limits: ParserLimits,
  options: {
    entry?: string;
    /** Tests replace the sampler to check the limit without using the memory. */
    sample?: (pid: number) => Promise<number | null>;
  } = {},
): ParserSupervisor {
  const entry =
    options.entry ??
    fileURLToPath(new URL("./parser-process.ts", import.meta.url));
  const sample = options.sample ?? residentBytes;
  const folders = parserPackageFolders();
  // This package (its code and the links to its two dependencies) and those two packages.
  const readable = [
    dirname(entry),
    fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/u, ""),
    folders.runtime,
    dirname(folders.grammars),
  ];
  const stats = { started: 0, peakBytes: 0 };
  let running: Running | undefined;
  /** Started, but not ready yet: `close` must be able to end it too. */
  let starting: Running | undefined;
  let closed = false;
  let queue: Promise<unknown> = Promise.resolve();

  function launch(): Running {
    stats.started += 1;
    const child = spawn(
      process.execPath,
      [
        "--permission",
        ...readable.map((path) => `--allow-fs-read=${path}/*`),
        `--max-old-space-size=${HEAP_MIB}`,
        "--no-addons",
        "--disallow-code-generation-from-strings",
        entry,
        String(limits.wasmBytes),
      ],
      {
        cwd: dirname(entry),
        // Nothing of the worker's environment: no database URL, no key paths, no proxy.
        env: {} as NodeJS.ProcessEnv,
        // Its error output could quote source text, so it is not even read.
        stdio: ["pipe", "pipe", "ignore"],
        shell: false,
        windowsHide: true,
      },
    );
    // Before anything that can throw: without file descriptors the error comes later, as an
    // event, and an event nobody listens to would end the worker.
    let failed = false;
    const exited = new Promise<void>((done) => {
      child.once("error", () => {
        failed = true;
        end("exited");
        done();
      });
      child.once("close", () => {
        end("exited");
        done();
      });
    });
    const frames = createFrameReader(MAX_RESULT_BYTES);
    let waiting: Exchange | undefined;
    const end = (reason: ExchangeEnd) => {
      const exchange = waiting;
      waiting = undefined;
      child.kill("SIGKILL");
      exchange?.reject(reason);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      try {
        for (const frame of frames.push(chunk)) {
          // An answer nobody asked for is not a protocol this process speaks.
          if (!waiting) return end("exited");
          const exchange = waiting;
          waiting = undefined;
          exchange.resolve(frame);
        }
      } catch {
        end("result_too_large");
      }
    });
    child.stdin?.on("error", () => undefined);
    child.stdout?.on("error", () => undefined);
    return {
      child,
      files: 0,
      bytes: 0,
      exited,
      kill: () => end("exited"),
      exchange(request, timeoutMs, signal) {
        return new Promise<Buffer>((resolve, reject) => {
          if (
            failed ||
            !child.stdin ||
            !child.stdout ||
            child.exitCode !== null ||
            child.signalCode !== null
          )
            return reject("exited" satisfies ExchangeEnd);
          const onAbort = () => end("exited");
          const deadline = setTimeout(() => end("timeout"), timeoutMs);
          let sampling = false;
          const sampler = setInterval(() => {
            if (sampling || child.pid === undefined) return;
            sampling = true;
            void sample(child.pid)
              .then((bytes) => {
                if (bytes === null) return;
                stats.peakBytes = Math.max(stats.peakBytes, bytes);
                if (bytes > limits.processBytes && waiting === exchange)
                  end("memory_limit");
              })
              // Not read this time; the next sample tries again.
              .catch(() => undefined)
              .finally(() => (sampling = false));
          }, SAMPLE_MS);
          const settle = () => {
            clearTimeout(deadline);
            clearInterval(sampler);
            signal?.removeEventListener("abort", onAbort);
          };
          const exchange: Exchange = {
            resolve: (answer) => {
              settle();
              resolve(answer);
            },
            reject: (reason) => {
              settle();
              reject(reason);
            },
          };
          waiting = exchange;
          signal?.addEventListener("abort", onAbort, { once: true });
          if (signal?.aborted) return onAbort();
          if (request) child.stdin.write(request);
        });
      },
    };
  }

  /** A process that has started and answered its first message. */
  async function ready(signal?: AbortSignal): Promise<Running> {
    if (
      running &&
      (running.files >= RECYCLE_FILES || running.bytes >= RECYCLE_BYTES)
    )
      await discard();
    for (let attempt = 1; !running; attempt += 1) {
      signal?.throwIfAborted();
      if (closed || attempt > START_ATTEMPTS)
        throw new ParserUnavailableError();
      let started: Running | undefined;
      try {
        started = starting = launch();
        await started.exchange(undefined, START_TIMEOUT_MS, signal);
        // Closed in the meantime: nothing may keep it.
        if (closed) throw new ParserUnavailableError();
        running = started;
      } catch {
        started?.kill();
        await started?.exited;
      } finally {
        starting = undefined;
      }
    }
    return running;
  }

  async function discard() {
    const old = running;
    running = undefined;
    old?.kill();
    await old?.exited;
  }

  async function parseNow(
    grammar: Grammar,
    content: Buffer,
    signal?: AbortSignal,
  ): Promise<ParseOutcome> {
    const target = await ready(signal);
    const header = Buffer.from(
      JSON.stringify({ grammar, timeoutMs: limits.parseTimeoutMs }),
    );
    const headerLength = Buffer.allocUnsafe(4);
    headerLength.writeUInt32BE(header.length);
    let answer: Buffer;
    try {
      answer = await target.exchange(
        encodeFrame(headerLength, header, content),
        limits.parseTimeoutMs + KILL_GRACE_MS,
        signal,
      );
    } catch (error) {
      await discard();
      signal?.throwIfAborted();
      const reason = error as ExchangeEnd;
      return {
        ok: false,
        reason: reason === "exited" ? "parser_crashed" : reason,
      };
    }
    target.files += 1;
    target.bytes += content.length;
    const outcome = readAnswer(answer, grammar, content.length, limits);
    if (!outcome.ok && outcome.reason !== "not_utf8") await discard();
    return outcome;
  }

  return {
    stats,
    parse(grammar, content, signal) {
      if (content.length > Math.min(limits.maxFileBytes, MAX_PARSE_BYTES))
        return Promise.reject(new RangeError("The file is too large to parse"));
      const result = queue.then(async () => {
        const outcome = await parseNow(grammar, content, signal);
        // A process can die for reasons that are not the file's (it was killed while idle, or
        // the system ran out of memory). The outcome is stored for this content, so the file
        // is blamed only if a fresh process dies on it too.
        return outcome.ok || outcome.reason !== "parser_crashed" || closed
          ? outcome
          : parseNow(grammar, content, signal);
      });
      queue = result.catch(() => undefined);
      return result;
    },
    async close() {
      closed = true;
      starting?.kill();
      await discard();
      await queue;
      await discard();
    },
  };
}

/** Objects and lists in JSON text, without decoding it. */
function nodesIn(json: Buffer): number {
  let nodes = 0;
  let quoted = false;
  for (let at = 0; at < json.length; at += 1) {
    const byte = json[at];
    if (byte === 0x22) quoted = !quoted;
    else if (quoted) {
      if (byte === 0x5c) at += 1;
    } else if (byte === 0x7b || byte === 0x5b) nodes += 1;
  }
  return nodes;
}

function readAnswer(
  answer: Buffer,
  grammar: Grammar,
  contentLength: number,
  limits: ParserLimits,
): ParseOutcome {
  let value: Record<string, unknown>;
  if (nodesIn(answer) > MAX_RESULT_NODES)
    return { ok: false, reason: "parser_crashed" };
  try {
    value = JSON.parse(answer.toString("utf8")) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: "parser_crashed" };
  }
  if (value?.ok === true) {
    const file = checkParsedFile(value.file, grammar, contentLength);
    return file ? { ok: true, file } : { ok: false, reason: "parser_crashed" };
  }
  switch (value?.reason) {
    case "timeout":
    case "not_utf8":
    case "result_too_large":
      return { ok: false, reason: value.reason };
    case "aborted":
      // Growth fails in steps, so an abort near the maximum is the memory limit.
      return {
        ok: false,
        reason:
          Number(value.wasmBytes) >= limits.wasmBytes / 2
            ? "memory_limit"
            : "parser_crashed",
      };
    default:
      return { ok: false, reason: "parser_crashed" };
  }
}
