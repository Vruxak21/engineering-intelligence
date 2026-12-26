import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import type { Writable } from "node:stream";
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
  /**
   * ING-003: streams standard input with backpressure (instead of `stdin`). A rejection
   * stops Git and is rethrown.
   */
  writeStdin?: (stdin: Writable) => Promise<void>;
  /**
   * ING-003: run with the local-source transport policy (file:// only, see
   * {@link localSourceConfigArguments}) instead of the GitHub one.
   */
  localSource?: boolean;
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

/**
 * ING-003: command-line configuration for our own Git process when it reads a local
 * repository the owner selected. Only the file transport is allowed, and every setting that
 * can name a program is forced off or empty. These settings do not reach the `upload-pack`
 * process that reads the source repository (Git clears them when it starts one for another
 * repository); local-git.ts lists what protects that side.
 */
export function localSourceConfigArguments(): string[] {
  const settings = [
    "protocol.allow=never",
    "protocol.file.allow=always",
    "core.hooksPath=/dev/null",
    "core.fsmonitor=false",
    "core.untrackedCache=false",
    "core.symlinks=false",
    "core.askPass=",
    "core.sshCommand=",
    "core.gitProxy=",
    "core.pager=cat",
    "core.editor=" + falseCommand(),
    "core.alternateRefsCommand=",
    "credential.helper=",
    "transfer.fsckObjects=true",
    "fetch.fsckObjects=true",
    "uploadpack.allowFilter=false",
    "uploadpack.allowAnySHA1InWant=false",
    "submodule.recurse=false",
    "fetch.recurseSubmodules=false",
    "safe.bareRepository=explicit",
    "gc.auto=0",
    "maintenance.auto=false",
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
  // ING-003: the local-source policy has its own environment: only file:// is allowed, and
  // only for commands that ask for it.
  const localEnvironment = { ...environment, GIT_ALLOW_PROTOCOL: "file" };
  const localConfigArguments = localSourceConfigArguments();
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
        ...(runOptions.localSource ? localConfigArguments : configArguments),
        ...(runOptions.gitDir ? [`--git-dir=${runOptions.gitDir}`] : []),
        ...args,
      ];
      const child = spawn(options.binary, fullArgs, {
        // Allowlisted environment only; nothing is inherited from the worker process. A
        // credential, when present, is added to this command's copy only (ING-002).
        env: (runOptions.localSource
          ? localEnvironment
          : runOptions.auth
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
      if (runOptions.writeStdin && child.stdin) {
        const stdin = child.stdin;
        runOptions.writeStdin(stdin).then(
          () => stdin.end(),
          (error: unknown) =>
            terminate(
              error instanceof Error ? error : new Error(String(error)),
            ),
        );
      } else if (runOptions.stdin) child.stdin?.end(runOptions.stdin);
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
        throw new ImportError(
          "git_unsupported",
          `${version.major}.${version.minor}.${version.patch}`,
        );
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
   * Streams `git cat-file --batch` for the given blobs, in the order asked for. Content is
   * passed on in pieces as it arrives and never collected here. Only blob SHAs from the
   * snapshot's own tree are requested; gitlink commit SHAs (which have no object here) must
   * never be passed. Anything but exactly the requested blobs is an integrity error.
   */
  async function streamBlobs(
    gitDir: string,
    blobShas: readonly string[],
    sink: {
      /** Starts a blob. */
      blob(sha: string, size: number): void;
      data(piece: Buffer): void;
      /** The current blob is complete. */
      end(): void;
    },
    input: { signal?: AbortSignal; timeoutMs: number },
  ): Promise<void> {
    if (blobShas.length === 0) return;
    for (const sha of blobShas)
      if (!/^[0-9a-f]{40}$/.test(sha))
        throw new ImportError("integrity_failed");

    let pending: Buffer = Buffer.alloc(0);
    /** Bytes left of the current blob, with the newline after it. */
    let remaining: number | undefined;
    let next = 0;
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
        if (remaining === undefined) {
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
          if (!match || match[1] !== blobShas[next]) return failProtocol();
          next += 1;
          remaining = Number(match[3]) + 1;
          sink.blob(match[1]!, remaining - 1);
        }
        const take = Math.min(remaining, pending.length);
        // The last byte is the newline Git adds, not content.
        const content = Math.min(take, remaining - 1);
        if (content > 0) sink.data(pending.subarray(0, content));
        pending = pending.subarray(take);
        remaining -= take;
        if (remaining === 0) {
          remaining = undefined;
          sink.end();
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
      onStdout: (chunk) => {
        try {
          consume(chunk);
        } catch (error) {
          protocolError = true;
          stop.abort(error);
        }
      },
    }).catch((error: unknown) => {
      if (protocolError && !input.signal?.aborted)
        throw stop.signal.reason instanceof Error
          ? stop.signal.reason
          : new ImportError("integrity_failed");
      return mapThrown(error);
    });
    if (
      result.code !== 0 ||
      protocolError ||
      remaining !== undefined ||
      next !== blobShas.length
    )
      throw new ImportError("integrity_failed");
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
    let sha = "";
    // One reusable buffer of at most MAX_SNIFF_BYTES per blob in flight.
    let prefix = Buffer.alloc(0);
    let kept = 0;
    await streamBlobs(
      gitDir,
      blobShas,
      {
        blob(current, size) {
          sha = current;
          prefix = Buffer.allocUnsafe(Math.min(size, MAX_SNIFF_BYTES));
          kept = 0;
        },
        data(piece) {
          if (kept < prefix.length) kept += piece.copy(prefix, kept);
        },
        end() {
          results.set(sha, classify(prefix.subarray(0, kept)));
          input.onBlob?.(results.size);
        },
      },
      input,
    );
    return results;
  }

  // ------------------------------------------------------------ ING-003

  /** Creates an empty bare repository used only as an object store. */
  async function initObjectStore(gitDir: string, signal?: AbortSignal) {
    await checkVersion();
    const result = await run(
      ["init", "--bare", "--quiet", "--template=", "--", gitDir],
      { signal, timeoutMs: 30_000, maxStdoutBytes: 4096 },
    ).catch(mapThrown);
    if (result.code !== 0) throw new ImportError("internal");
  }

  /**
   * Streams blobs into `git fast-import` (blobs only: no commits, no refs, no marks file).
   * `produce` calls `writeBlob` once per included file; each blob's Git SHA-1 is computed
   * here and later proven present by `mktree`, which refuses missing objects.
   */
  async function writeBlobs(
    gitDir: string,
    produce: (writeBlob: (content: Buffer) => Promise<string>) => Promise<void>,
    input: { signal?: AbortSignal; timeoutMs: number },
  ): Promise<void> {
    const result = await run(
      ["fast-import", "--quiet", "--done", "--max-pack-size=0", "--depth=10"],
      {
        gitDir,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
        maxStdoutBytes: 64 * 1024,
        writeStdin: async (stdin) => {
          const write = (chunk: Buffer | string) =>
            new Promise<void>((resolve, reject) => {
              const ok = stdin.write(chunk, (error) => {
                if (error) reject(error);
              });
              if (ok) resolve();
              else stdin.once("drain", resolve);
            });
          await produce(async (content) => {
            await write(`blob\ndata ${content.length}\n`);
            await write(content);
            await write("\n");
            return gitBlobSha(content);
          });
          await write("done\n");
        },
      },
    ).catch(mapThrown);
    if (result.code !== 0) throw new ImportError("integrity_failed");
  }

  /**
   * Writes trees with `git mktree -z --batch`, children before parents. Returns the tree
   * SHAs in input order. `mktree` verifies that every entry's object exists with its type.
   */
  async function makeTrees(
    gitDir: string,
    trees: readonly Buffer[],
    input: { signal?: AbortSignal; timeoutMs: number },
  ): Promise<string[]> {
    if (trees.length === 0) return [];
    // An empty record separates batch trees, so an empty tree (a snapshot with nothing
    // included) is written on its own; only a root can be empty.
    const single = trees.length === 1;
    const result = await run(
      single ? ["mktree", "-z"] : ["mktree", "-z", "--batch"],
      {
        gitDir,
        signal: input.signal,
        timeoutMs: input.timeoutMs,
        maxStdoutBytes: trees.length * 41 + 64,
        writeStdin: async (stdin) => {
          for (const [index, tree] of trees.entries()) {
            if (index > 0) stdin.write("\0");
            if (!stdin.write(tree))
              await new Promise((done) => stdin.once("drain", done));
          }
        },
      },
    ).catch(mapThrown);
    const lines = result.stdout.toString("latin1").split("\n").filter(Boolean);
    if (
      result.code !== 0 ||
      lines.length !== trees.length ||
      !lines.every((line) => /^[0-9a-f]{40}$/.test(line))
    )
      throw new ImportError("integrity_failed");
    return lines;
  }

  /** Points `refs/revfolio/snapshot` at a source snapshot's root tree (no commit exists). */
  async function setSnapshotTreeRef(
    gitDir: string,
    treeSha: string,
    signal?: AbortSignal,
  ) {
    if (!/^[0-9a-f]{40}$/.test(treeSha))
      throw new ImportError("integrity_failed");
    const result = await run(
      ["update-ref", "--no-deref", "refs/revfolio/snapshot", treeSha],
      { gitDir, signal, timeoutMs: 30_000, maxStdoutBytes: 4096 },
    ).catch(mapThrown);
    if (result.code !== 0) throw new ImportError("integrity_failed");
  }

  /** Reads a configuration file as data (no includes are followed). */
  async function readConfigFile(path: string, signal?: AbortSignal) {
    const result = await run(
      ["config", "--file", path, "--no-includes", "--list", "--null"],
      { signal, timeoutMs: 10_000, maxStdoutBytes: 256 * 1024 },
    ).catch(mapThrown);
    if (result.code !== 0) return null;
    const entries: Array<{ key: string; value: string }> = [];
    for (const record of result.stdout.toString("utf8").split("\0")) {
      if (!record) continue;
      const newline = record.indexOf("\n");
      entries.push(
        newline === -1
          ? { key: record.toLowerCase(), value: "" }
          : {
              key: record.slice(0, newline).toLowerCase(),
              value: record.slice(newline + 1),
            },
      );
    }
    return entries;
  }

  function localUrl(realPath: string) {
    if (!realPath.startsWith("/") || /[\0\n\r]/.test(realPath))
      throw new Error("Refusing a local path that is not absolute");
    return `file://${encodeURI(realPath).replaceAll("#", "%23").replaceAll("?", "%3F")}`;
  }

  /** Branches of a local repository, through upload-pack (never its working tree). */
  async function listLocalBranches(
    realPath: string,
    input: { signal?: AbortSignal; maxBranches: number },
  ): Promise<{
    head: string | null;
    branches: Array<{ name: string; sha: string }>;
  }> {
    await checkVersion();
    const result = await run(
      [
        "ls-remote",
        "--symref",
        "--",
        localUrl(realPath),
        "HEAD",
        "refs/heads/*",
      ],
      {
        localSource: true,
        signal: input.signal,
        timeoutMs: 30_000,
        maxStdoutBytes: input.maxBranches * 400 + 4096,
      },
    ).catch((error: unknown) => {
      if (error instanceof GitOutputLimitError)
        throw new ImportError("too_many_files");
      return mapThrown(error);
    });
    if (result.code !== 0) throw new ImportError("local_git_unsafe");
    const text = result.stdout.toString("utf8");
    const head =
      /^ref: refs\/heads\/([^\t\n]+)\tHEAD$/m.exec(text)?.[1] ?? null;
    const branches: Array<{ name: string; sha: string }> = [];
    for (const match of text.matchAll(
      /^([0-9a-f]{40})\trefs\/heads\/([^\n]+)$/gm,
    )) {
      const name = match[2]!;
      if (isSafeBranchName(name)) branches.push({ name, sha: match[1]! });
      if (branches.length >= input.maxBranches) break;
    }
    return { head: head && isSafeBranchName(head) ? head : null, branches };
  }

  /**
   * Depth-1 bare clone of one branch of a local repository through upload-pack
   * (`--no-local`: objects are transferred and checked, never hard-linked or copied).
   */
  async function cloneLocalBare(input: {
    realPath: string;
    branch: string;
    destination: string;
    signal?: AbortSignal;
    timeoutMs: number;
    maxBytes: number;
    hasFreeSpace?: () => Promise<boolean>;
  }): Promise<void> {
    if (!isSafeBranchName(input.branch))
      throw new ImportError("integrity_failed");
    await checkVersion();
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
    }, 1000);
    try {
      const result = await run(
        [
          "clone",
          "--bare",
          "--no-local",
          "--template=",
          "--single-branch",
          "--branch",
          input.branch,
          "--depth",
          "1",
          "--no-tags",
          "--",
          localUrl(input.realPath),
          input.destination,
        ],
        {
          localSource: true,
          signal: combined,
          timeoutMs: input.timeoutMs,
          maxStdoutBytes: 1024 * 1024,
        },
      ).catch(mapThrown);
      if (result.code !== 0) {
        if (stopCode) throw new ImportError(stopCode);
        const code = classifyGitFailure(result.stderrTail);
        throw new ImportError(
          code === "integrity_failed" ? code : "source_unavailable",
        );
      }
      if (
        (await directorySize(input.destination, input.maxBytes)) >
        input.maxBytes
      )
        throw new ImportError("too_large");
      if (input.hasFreeSpace && !(await input.hasFreeSpace()))
        throw new ImportError("disk_space");
    } finally {
      clearInterval(sizeTimer);
    }
  }

  /**
   * Start-up isolation probe only: a one-commit working repository built by Revfolio itself
   * (never imported content), which the probe then makes hostile.
   */
  async function buildProbeRepository(directory: string) {
    await checkVersion();
    const init = await run(
      [
        "init",
        "--quiet",
        "--template=",
        "--initial-branch=main",
        "--",
        directory,
      ],
      { timeoutMs: 30_000, maxStdoutBytes: 4096 },
    ).catch(mapThrown);
    if (init.code !== 0) throw new ImportError("internal");
    const gitDir = `${directory}/.git`;
    const content = "probe\n";
    const stream =
      `blob\nmark :1\ndata ${Buffer.byteLength(content)}\n${content}\n` +
      "commit refs/heads/main\n" +
      "committer Revfolio probe <probe@invalid> 0 +0000\n" +
      "data 6\nprobe\n" +
      "M 100644 :1 probe.txt\n\ndone\n";
    const imported = await run(["fast-import", "--quiet", "--done"], {
      gitDir,
      stdin: Buffer.from(stream),
      timeoutMs: 30_000,
      maxStdoutBytes: 4096,
    }).catch(mapThrown);
    if (imported.code !== 0) throw new ImportError("internal");
  }

  return {
    buildProbeRepository,
    initObjectStore,
    writeBlobs,
    makeTrees,
    setSnapshotTreeRef,
    readConfigFile,
    listLocalBranches,
    cloneLocalBare,
    checkVersion,
    lsRemoteHead,
    cloneBare,
    resolveCommit,
    isBareRepository,
    listTree,
    classifyBlobs,
    streamBlobs,
    /** Exposed for tests: the exact arguments and environment used for every command. */
    describeInvocation: () => ({
      environment: { ...environment },
      configArguments: [...configArguments],
      localEnvironment: { ...localEnvironment },
      localConfigArguments: [...localConfigArguments],
    }),
  };
}

/** Git's SHA-1 object id of a blob. */
export function gitBlobSha(content: Buffer): string {
  return createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}
