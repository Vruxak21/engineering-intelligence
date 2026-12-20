import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { setPriority } from "node:os";
import { dirname } from "node:path";
import { isCanonicalGitHubRemote } from "./github-url.ts";
import { ImportError, type ImportErrorCode } from "./errors.ts";
import { MAX_SNIFF_BYTES } from "./discovery.ts";
import {
  isPatchedGitVersion,
  parseGitVersion,
  type GitVersion,
} from "./git-version.ts";
import { createCloneProgressParser, type CloneProgress } from "./progress.ts";
import { directorySize } from "./fs-utils.ts";
import { basicAuthorizationHeader } from "./credentials.ts";

/**
 * Hardened, non-executing Git client.
 *
 * Only a fixed set of read-only plumbing commands and a bare clone are ever run. There is
 * no checkout, so smudge/clean filters, hooks, LFS and submodules never execute, and no
 * working tree (with its symlinks or crafted paths) is written to disk. System and global
 * Git configuration are ignored, the environment is an allowlist, the only network
 * protocol is HTTPS to github.com, and redirects are refused.
 */

export type GitRunnerOptions = {
  /** Absolute path to the Git executable, resolved once at startup. */
  binary: string;
  /** Empty, private directory used as HOME for Git processes. */
  homeDirectory: string;
  /**
   * Explicitly configured trusted HTTPS proxy (IMPORT_HTTPS_PROXY). Ambient
   * HTTP(S)_PROXY/ALL_PROXY variables are never inherited.
   */
  httpsProxy?: string;
  niceness?: number;
  /**
   * TEST ONLY. Allows file:// remotes so tests can clone fixture repositories they built
   * themselves. Never set by the API or worker.
   */
  allowFileRemotesForTests?: boolean;
  /**
   * TEST ONLY (ING-002). Allows plain-HTTP remotes on 127.0.0.1 so tests can clone through
   * an authenticating local fixture server. Never set by the API or worker.
   */
  allowLoopbackHttpRemotesForTests?: boolean;
  /**
   * TEST ONLY. Skips the minimum-version gate. Accepted only together with
   * allowFileRemotesForTests, so production GitHub imports always enforce the gate.
   */
  allowUnpatchedGitForLocalFixtures?: boolean;
};

export type GitRunResult = {
  code: number | null;
  stdout: Buffer;
  stderrTail: string;
};

export type GitRunOptions = {
  gitDir?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxStdoutBytes?: number;
  stdin?: Buffer;
  onStderr?: (chunk: string) => void;
  onStdout?: (chunk: Buffer) => void;
  /** Collect stdout into the result (default true). */
  collectStdout?: boolean;
  /**
   * ING-002: HTTP credentials for one remote origin. Passed only through Git's
   * environment-based configuration (GIT_CONFIG_COUNT/KEY/VALUE), never as an argument,
   * in a URL or in a file, and scoped to that origin.
   */
  auth?: GitAuth;
  /** Origin the credential is scoped to; derived from the remote URL. */
  authScope?: string;
};

/** A GitHub connection's token for one command. Never logged or stored by the runner. */
export type GitAuth = {
  token: string;
  /** The connection's token version when decrypted (review R-04); never sent anywhere. */
  tokenVersion?: number;
};

const BASE_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const KILL_GRACE_MS = 3000;
const MAX_BRANCH_NAME_LENGTH = 255;

export class GitTimeoutError extends Error {
  constructor() {
    super("Git command exceeded its time limit");
    this.name = "GitTimeoutError";
  }
}

export class GitOutputLimitError extends Error {
  constructor() {
    super("Git command output exceeded its limit");
    this.name = "GitOutputLimitError";
  }
}

function falseCommand() {
  return existsSync("/usr/bin/false") ? "/usr/bin/false" : "/bin/false";
}

export function buildGitEnvironment(
  options: Pick<
    GitRunnerOptions,
    | "binary"
    | "homeDirectory"
    | "httpsProxy"
    | "allowFileRemotesForTests"
    | "allowLoopbackHttpRemotesForTests"
  >,
): Record<string, string> {
  const environment: Record<string, string> = {
    PATH: `${dirname(options.binary)}:${BASE_PATH}`,
    HOME: options.homeDirectory,
    XDG_CONFIG_HOME: options.homeDirectory,
    LANG: "C",
    LC_ALL: "C",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: falseCommand(),
    GIT_ALLOW_PROTOCOL: options.allowFileRemotesForTests
      ? "file"
      : options.allowLoopbackHttpRemotesForTests
        ? "http"
        : "https",
    GIT_PROTOCOL_FROM_USER: "0",
    GIT_LFS_SKIP_SMUDGE: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
  };
  if (options.httpsProxy) environment.HTTPS_PROXY = options.httpsProxy;
  return environment;
}

/** The origin prefix ("https://github.com/") that an extra header is scoped to. */
export function remoteHeaderScope(url: string): string {
  const parsed = new URL(url);
  return `${parsed.protocol}//${parsed.host}/`;
}

/**
 * Adds a URL-scoped Authorization header to a copy of the Git environment. Git reads
 * GIT_CONFIG_COUNT/GIT_CONFIG_KEY_n/GIT_CONFIG_VALUE_n as command-scoped configuration
 * (Git 2.31+), so the credential is never in the process arguments, the remote URL or
 * any configuration file. The header applies only to URLs under `scope`.
 */
export function withAuthorizationHeader(
  environment: Record<string, string>,
  auth: GitAuth,
  scope: string,
): Record<string, string> {
  return {
    ...environment,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${scope}.extraHeader`,
    GIT_CONFIG_VALUE_0: basicAuthorizationHeader(auth.token),
  };
}

export function gitConfigArguments(
  options: Pick<
    GitRunnerOptions,
    "allowFileRemotesForTests" | "allowLoopbackHttpRemotesForTests"
  >,
): string[] {
  const settings = [
    "protocol.allow=never",
    options.allowFileRemotesForTests
      ? "protocol.file.allow=always"
      : options.allowLoopbackHttpRemotesForTests
        ? "protocol.http.allow=always"
        : "protocol.https.allow=always",
    "http.followRedirects=false",
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.symlinks=false",
    "core.askPass=",
    "credential.helper=",
    "transfer.fsckObjects=true",
    "fetch.fsckObjects=true",
    "submodule.recurse=false",
    "fetch.recurseSubmodules=false",
    "safe.bareRepository=explicit",
    "gc.auto=0",
    "maintenance.auto=false",
    "http.lowSpeedLimit=1000",
    "http.lowSpeedTime=60",
  ];
  return settings.flatMap((setting) => ["-c", setting]);
}

/** Conservative branch-name check applied to the remote's advertised default branch. */
export function isSafeBranchName(name: string) {
  if (!name || name.length > MAX_BRANCH_NAME_LENGTH) return false;

  if (/[\x00-\x20\x7f~^:?*[\\]/.test(name)) return false;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/"))
    return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{"))
    return false;
  if (name.endsWith(".") || name.endsWith(".lock")) return false;
  return name
    .split("/")
    .every((component) => component !== "" && !component.startsWith("."));
}

/**
 * Signals Git's process group, but only while the group leader has not been reaped
 * (ING-001 review A-7). After the leader is reaped its PID, and so the group id, can be
 * reused once the group is empty, so a later group signal could reach an unrelated
 * process group. Helpers that outlive the leader are handled by the maintenance guard.
 */
function killGroup(child: ChildProcess, signal: NodeJS.Signals) {
  if (
    child.pid === undefined ||
    child.exitCode !== null ||
    child.signalCode !== null ||
    reaped.has(child)
  )
    return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already exited.
    }
  }
}

const reaped = new WeakSet<ChildProcess>();

/**
 * Maps Git stderr to an import error code. The text itself is never exposed. With a
 * connection's token (ING-002), a rejected token and a token without access are told apart
 * from a repository that does not exist publicly.
 */
export function classifyGitFailure(
  stderr: string,
  authenticated = false,
): ImportErrorCode {
  const text = stderr.toLowerCase();
  // Git's own wording for an HTTP 404 when the server sends no message of its own:
  // "fatal: repository '<url>/' not found" (T2-01). GitHub adds
  // "remote: Repository not found.", but the classification must not depend on it.
  const missingRepository = /repository '[^']*' not found/.test(text);
  if (authenticated) {
    if (
      text.includes("authentication failed") ||
      text.includes("invalid username or password") ||
      text.includes("could not read username") ||
      text.includes("terminal prompts disabled") ||
      /returned error: 401/.test(text)
    )
      return "credential_invalid";
    if (
      text.includes("repository not found") ||
      missingRepository ||
      text.includes("permission") ||
      /returned error: 40[34]/.test(text)
    )
      return "access_denied";
  }
  if (
    text.includes("repository not found") ||
    missingRepository ||
    text.includes("could not read username") ||
    text.includes("authentication failed") ||
    text.includes("terminal prompts disabled") ||
    /returned error: 40[134]/.test(text)
  )
    return "not_found_or_private";
  // T2-06: an HTTP 429 from GitHub is a rate limit, not a network failure. It stays
  // transient, so the import is retried exactly as before; only the message differs.
  if (/returned error: 429/.test(text)) return "rate_limited";
  if (text.includes("redirect") || /returned error: 30[1278]/.test(text))
    return "repository_moved";
  if (text.includes("remote branch") && text.includes("not found"))
    return "ref_changed";
  if (
    text.includes("could not resolve host") ||
    text.includes("failed to connect") ||
    text.includes("connection timed out") ||
    text.includes("connection refused") ||
    text.includes("operation too slow") ||
    text.includes("early eof") ||
    text.includes("the remote end hung up") ||
    text.includes("rpc failed") ||
    text.includes("ssl") ||
    text.includes("tls") ||
    text.includes("proxy") ||
    /returned error: 5\d\d/.test(text)
  )
    return "network";
  if (
    text.includes("fsck") ||
    text.includes("bad object") ||
    text.includes("did not receive expected object") ||
    text.includes("index-pack failed") ||
    text.includes("invalid")
  )
    return "integrity_failed";
  return "internal";
}

export type GitRunner = ReturnType<typeof createGitRunner>;

export function createGitRunner(options: GitRunnerOptions) {
  if (
    options.allowUnpatchedGitForLocalFixtures &&
    !options.allowFileRemotesForTests &&
    !options.allowLoopbackHttpRemotesForTests
  )
    throw new Error(
      "The Git version gate can only be skipped for local test fixtures",
    );
  if (!options.binary.startsWith("/"))
    throw new Error("GIT_BINARY must be an absolute path");

  const environment = buildGitEnvironment(options);
  const configArguments = gitConfigArguments(options);
  let checkedVersion: Promise<GitVersion> | undefined;

  function assertRemote(url: string) {
    if (isCanonicalGitHubRemote(url)) return;
    if (options.allowFileRemotesForTests && url.startsWith("file:///")) return;
    if (
      options.allowLoopbackHttpRemotesForTests &&
      /^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9._/-]+$/.test(url)
    )
      return;
    throw new Error("Refusing a non-canonical Git remote");
  }

  function run(args: string[], runOptions: GitRunOptions = {}) {
    return new Promise<GitRunResult>((resolve, reject) => {
      runOptions.signal?.throwIfAborted();
      const fullArgs = [
        ...configArguments,
        ...(runOptions.gitDir ? [`--git-dir=${runOptions.gitDir}`] : []),
        ...args,
      ];
      const child = spawn(options.binary, fullArgs, {
        // Allowlisted environment only; nothing is inherited from the worker process. A
        // credential, when present, is added to this command's copy only (ING-002).
        env: (runOptions.auth
          ? withAuthorizationHeader(
              environment,
              runOptions.auth,
              runOptions.authScope ?? "https://github.com/",
            )
          : environment) as NodeJS.ProcessEnv,
        cwd: options.homeDirectory,
        detached: true,
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });
      child.once("exit", () => reaped.add(child));
      if (child.pid !== undefined && options.niceness)
        try {
          setPriority(child.pid, options.niceness);
        } catch {
          // Lowering priority is best effort.
        }

      const stdoutChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrTail = "";
      let failure: Error | undefined;
      let killTimer: NodeJS.Timeout | undefined;
      const collect = runOptions.collectStdout ?? true;

      function terminate(error: Error) {
        if (failure) return;
        failure = error;
        killGroup(child, "SIGTERM");
        killTimer = setTimeout(
          () => killGroup(child, "SIGKILL"),
          KILL_GRACE_MS,
        );
        killTimer.unref();
      }

      const onAbort = () =>
        terminate(
          runOptions.signal?.reason instanceof Error
            ? runOptions.signal.reason
            : new DOMException("Git command cancelled", "AbortError"),
        );
      runOptions.signal?.addEventListener("abort", onAbort, { once: true });
      const timeout =
        runOptions.timeoutMs !== undefined
          ? setTimeout(
              () => terminate(new GitTimeoutError()),
              runOptions.timeoutMs,
            )
          : undefined;

      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (
          runOptions.maxStdoutBytes !== undefined &&
          stdoutBytes > runOptions.maxStdoutBytes
        ) {
          terminate(new GitOutputLimitError());
          return;
        }
        if (collect) stdoutChunks.push(chunk);
        runOptions.onStdout?.(chunk);
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        stderrTail = (stderrTail + chunk).slice(-8192);
        runOptions.onStderr?.(chunk);
      });
      child.stdin?.on("error", () => {
        // EPIPE when Git exits before reading all input; the exit code reports the failure.
      });
      if (runOptions.stdin) child.stdin?.end(runOptions.stdin);
      else child.stdin?.end();

      child.once("error", (error) => {
        if (!failure) failure = error;
      });
      child.once("close", (code) => {
        if (timeout) clearTimeout(timeout);
        if (killTimer) clearTimeout(killTimer);
        runOptions.signal?.removeEventListener("abort", onAbort);
        // The leader is reaped by now, so its group is not signalled again here (A-7).
        if (failure) reject(failure);
        else resolve({ code, stdout: Buffer.concat(stdoutChunks), stderrTail });
      });
    });
  }

  async function checkVersion(): Promise<GitVersion> {
    checkedVersion ??= (async () => {
      let result: GitRunResult;
      try {
        result = await run(["--version"], { timeoutMs: 10_000 });
      } catch {
        throw new ImportError("git_unavailable");
      }
      const version = parseGitVersion(result.stdout.toString("utf8"));
      if (result.code !== 0 || !version)
        throw new ImportError("git_unavailable");
      if (
        !isPatchedGitVersion(version) &&
        !options.allowUnpatchedGitForLocalFixtures
      )
        throw new ImportError("git_unsupported");
      return version;
    })();
    try {
      return await checkedVersion;
    } catch (error) {
      checkedVersion = undefined;
      throw error;
    }
  }

  function failureFrom(
    result: GitRunResult,
    authenticated = false,
  ): ImportError {
    return new ImportError(
      classifyGitFailure(result.stderrTail, authenticated),
    );
  }

  function mapThrown(error: unknown): never {
    if (error instanceof GitTimeoutError) throw new ImportError("timeout");
    throw error;
  }

  /** Resolves the remote's default branch and its commit without downloading objects. */
  async function lsRemoteHead(
    url: string,
    runOptions: {
      signal?: AbortSignal;
      timeoutMs?: number;
      auth?: GitAuth;
    } = {},
  ): Promise<{ branch: string; sha: string }> {
    assertRemote(url);
    await checkVersion();
    const result = await run(["ls-remote", "--symref", "--", url, "HEAD"], {
      signal: runOptions.signal,
      timeoutMs: runOptions.timeoutMs ?? 60_000,
      maxStdoutBytes: 64 * 1024,
      auth: runOptions.auth,
      authScope: runOptions.auth ? remoteHeaderScope(url) : undefined,
    }).catch(mapThrown);
    if (result.code !== 0)
      throw failureFrom(result, runOptions.auth !== undefined);
    const text = result.stdout.toString("utf8");
    if (!text.trim()) throw new ImportError("empty_repository");
    const symref = /^ref: refs\/heads\/([^\t\n]+)\tHEAD$/m.exec(text);
    const head = /^([0-9a-f]{40})\tHEAD$/m.exec(text);
    if (!symref || !head) throw new ImportError("empty_repository");
    const branch = symref[1]!;
    if (!isSafeBranchName(branch)) throw new ImportError("integrity_failed");
    return { branch, sha: head[1]! };
  }

  /**
   * Bare, single-branch, depth-1 clone. Clone size is polled during the transfer and the
   * process group is killed if it passes `maxBytes`.
   */
  async function cloneBare(input: {
    url: string;
    branch: string;
    destination: string;
    signal?: AbortSignal;
    timeoutMs: number;
    maxBytes: number;
    /** Re-checked with the size poll; false stops the clone with `disk_space` (A-5). */
    hasFreeSpace?: () => Promise<boolean>;
    onProgress?: (progress: CloneProgress) => void;
    /** ING-002: the connection's token for a private repository. */
    auth?: GitAuth;
  }): Promise<void> {
    assertRemote(input.url);
    if (!isSafeBranchName(input.branch))
      throw new ImportError("integrity_failed");
    await checkVersion();
    const parser = createCloneProgressParser();
    const sizeController = new AbortController();
    const combined = input.signal
      ? AbortSignal.any([input.signal, sizeController.signal])
      : sizeController.signal;
    let stopCode: "too_large" | "disk_space" | undefined;
    let checking = false;
    const sizeTimer = setInterval(() => {
      if (checking) return;
      checking = true;
      void Promise.all([
        directorySize(input.destination, input.maxBytes),
        input.hasFreeSpace ? input.hasFreeSpace() : Promise.resolve(true),
      ])
        .then(([size, enoughSpace]) => {
          if (stopCode) return;
          if (size > input.maxBytes) stopCode = "too_large";
          else if (!enoughSpace) stopCode = "disk_space";
          if (stopCode) sizeController.abort(new ImportError(stopCode));
        })
        .catch(() => undefined)
        .finally(() => {
          checking = false;
        });
    }, 2000);
    try {
      const result = await run(
        [
          "clone",
          "--bare",
          "--template=",
          "--single-branch",
          "--branch",
          input.branch,
          "--depth",
          "1",
          "--no-tags",
          "--progress",
          "--",
          input.url,
          input.destination,
        ],
        {
          signal: combined,
          timeoutMs: input.timeoutMs,
          maxStdoutBytes: 1024 * 1024,
          onStderr: (chunk) => input.onProgress?.(parser.push(chunk)),
          auth: input.auth,
          authScope: input.auth ? remoteHeaderScope(input.url) : undefined,
        },
      ).catch(mapThrown);
      if (result.code !== 0) {
        if (stopCode) throw new ImportError(stopCode);
        throw failureFrom(result, input.auth !== undefined);
      }
      if (
        (await directorySize(input.destination, input.maxBytes)) >
        input.maxBytes
      )
        throw new ImportError("too_large");
      // A clone that finished between polls is checked once more (review A-5).
      if (input.hasFreeSpace && !(await input.hasFreeSpace()))
        throw new ImportError("disk_space");
    } finally {
      clearInterval(sizeTimer);
    }
  }

  async function resolveCommit(
    gitDir: string,
    branch: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!isSafeBranchName(branch)) throw new ImportError("integrity_failed");
    const result = await run(
      [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `refs/heads/${branch}^{commit}`,
      ],
      { gitDir, signal, timeoutMs: 30_000, maxStdoutBytes: 4096 },
    ).catch(mapThrown);
    const sha = result.stdout.toString("utf8").trim();
    if (result.code !== 0 || !/^[0-9a-f]{40}$/.test(sha))
      throw new ImportError("integrity_failed");
    return sha;
  }

  async function isBareRepository(gitDir: string) {
    const result = await run(["rev-parse", "--is-bare-repository"], {
      gitDir,
      timeoutMs: 30_000,
      maxStdoutBytes: 64,
    });
    return (
      result.code === 0 && result.stdout.toString("utf8").trim() === "true"
    );
  }

  /**
   * Streams `ls-tree -r -z -l` into `onChunk` without buffering the output (review A-4).
   * An error thrown by `onChunk` (a parse or limit error) stops Git and is rethrown.
   */
  async function listTree(
    gitDir: string,
    commitSha: string,
    input: {
      signal?: AbortSignal;
      maxOutputBytes: number;
      timeoutMs: number;
      onChunk: (chunk: Buffer) => void;
    },
  ): Promise<void> {
    if (!/^[0-9a-f]{40}$/.test(commitSha))
      throw new ImportError("integrity_failed");
    const stop = new AbortController();
    let consumerError: unknown;
    let result: GitRunResult;
    try {
      result = await run(
        ["ls-tree", "-r", "-z", "--full-tree", "-l", commitSha],
        {
          gitDir,
          signal: input.signal
            ? AbortSignal.any([input.signal, stop.signal])
            : stop.signal,
          timeoutMs: input.timeoutMs,
          maxStdoutBytes: input.maxOutputBytes,
          collectStdout: false,
          onStdout: (chunk) => {
            if (consumerError !== undefined) return;
            try {
              input.onChunk(chunk);
            } catch (error) {
              consumerError = error;
              stop.abort(error);
            }
          },
        },
      );
    } catch (error) {
      if (consumerError !== undefined) throw consumerError;
      if (error instanceof GitOutputLimitError)
        throw new ImportError("too_many_files");
      mapThrown(error);
    }
    if (consumerError !== undefined) throw consumerError;
    if (result.code !== 0) throw new ImportError("integrity_failed");
  }

  /**
   * Streams `git cat-file --batch` and classifies each blob from at most its first
   * {@link MAX_SNIFF_BYTES}, as soon as the blob is complete. Only the classification is
   * kept, never the bytes, so memory does not grow with the number of blobs (review A-4).
   * Only blob SHAs from the snapshot's own tree are requested; gitlink commit SHAs (which
   * have no object here) must never be passed.
   */
  async function classifyBlobs<T>(
    gitDir: string,
    blobShas: string[],
    classify: (prefix: Buffer) => T,
    input: {
      signal?: AbortSignal;
      timeoutMs: number;
      onBlob?: (count: number) => void;
    },
  ): Promise<Map<string, T>> {
    const results = new Map<string, T>();
    if (blobShas.length === 0) return results;
    for (const sha of blobShas)
      if (!/^[0-9a-f]{40}$/.test(sha))
        throw new ImportError("integrity_failed");

    let pending: Buffer = Buffer.alloc(0);
    let current:
      | {
          sha: string;
          size: number;
          remaining: number;
          prefix: Buffer;
          kept: number;
        }
      | undefined;
    let protocolError = false;
    // Unexpected output stops Git at once and nothing more is buffered (follow-up review).
    const stop = new AbortController();
    function failProtocol() {
      protocolError = true;
      pending = Buffer.alloc(0);
      stop.abort(new ImportError("integrity_failed"));
    }

    function consume(chunk: Buffer) {
      if (protocolError) return;
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length > 0 && !protocolError) {
        if (!current) {
          const newline = pending.indexOf(0x0a);
          if (newline === -1) {
            if (pending.length > 256) return failProtocol();
            // Keep only the partial header, never a larger chunk it came from.
            pending = Buffer.from(pending);
            return;
          }
          const header = pending.subarray(0, newline).toString("latin1");
          pending = pending.subarray(newline + 1);
          const match = /^([0-9a-f]{40}) (blob) (\d+)$/.exec(header);
          if (!match) return failProtocol();
          const size = Number(match[3]);
          current = {
            sha: match[1]!,
            size,
            remaining: size + 1,
            // One reusable buffer of at most MAX_SNIFF_BYTES per blob in flight.
            prefix: Buffer.allocUnsafe(Math.min(size, MAX_SNIFF_BYTES)),
            kept: 0,
          };
        }
        const take = Math.min(current.remaining, pending.length);
        const piece = pending.subarray(0, take);
        pending = pending.subarray(take);
        current.remaining -= take;
        if (current.kept < current.prefix.length)
          current.kept += piece.copy(current.prefix, current.kept);
        if (current.remaining === 0) {
          results.set(
            current.sha,
            classify(current.prefix.subarray(0, current.kept)),
          );
          current = undefined;
          input.onBlob?.(results.size);
        }
      }
      if (pending.length === 0) pending = Buffer.alloc(0);
    }

    const result = await run(["cat-file", "--batch", "--buffer"], {
      gitDir,
      signal: input.signal
        ? AbortSignal.any([input.signal, stop.signal])
        : stop.signal,
      timeoutMs: input.timeoutMs,
      stdin: Buffer.from(`${blobShas.join("\n")}\n`, "latin1"),
      collectStdout: false,
      onStdout: consume,
    }).catch((error: unknown) => {
      if (protocolError && !input.signal?.aborted)
        throw new ImportError("integrity_failed");
      return mapThrown(error);
    });
    if (result.code !== 0 || protocolError || current)
      throw new ImportError("integrity_failed");
    return results;
  }

  return {
    checkVersion,
    lsRemoteHead,
    cloneBare,
    resolveCommit,
    isBareRepository,
    listTree,
    classifyBlobs,
    /** Exposed for tests: the exact arguments and environment used for every command. */
    describeInvocation: () => ({
      environment: { ...environment },
      configArguments: [...configArguments],
    }),
  };
}
