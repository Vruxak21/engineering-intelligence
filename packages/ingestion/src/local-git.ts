import { constants, promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImportError } from "./errors.ts";
import type { GitRunner } from "./git.ts";

/**
 * ING-003: Git-backed local imports (owner decision Q4 with the required correction: verify
 * hostile local Git configuration, external references and command isolation, and disable
 * Git-backed local import when isolation cannot be established).
 *
 * The selected repository is read only through `git upload-pack` (`clone --no-local`), a
 * separate process that reads that repository's own configuration. Our command-line settings
 * do not reach it (review LOC-3: verified for `ls-remote` and `clone` over `file://` with Git
 * 2.56.1). What keeps the repository from running anything is:
 * - upload-pack itself, which ignores a repository's own setting for the one program it can
 *   run (`uploadpack.packObjectsHook` counts only from system, global or command scope, and
 *   system and global configuration are switched off in the environment, which it inherits);
 * - the inspection below, which reads `.git` as data and refuses it when it could make Git
 *   read or run anything outside it;
 * - a start-up probe, which clones a deliberately hostile repository without the inspection
 *   and disables Git-backed local import if any of its programs ran.
 */

const MAX_GIT_ENTRIES = 250_000;

type GitInspector = Pick<GitRunner, "readConfigFile">;

/** Configuration keys that can name a program, a file elsewhere, or a remote transport. */
const DANGEROUS_KEYS: RegExp[] = [
  /^include\./u,
  /^includeif\./u,
  /^core\.(fsmonitor|sshcommand|hookspath|pager|editor|askpass|gitproxy|alternaterefscommand|worktree|attributesfile|excludesfile)$/u,
  /^credential\./u,
  /^filter\./u,
  /^diff\.external$/u,
  /^diff\..+\.(textconv|command)$/u,
  /^merge\..+\.driver$/u,
  /^uploadpack\./u,
  /^uploadarchive\./u,
  /^sequence\.editor$/u,
  /^gpg\./u,
  /^pager\./u,
  /^alias\./u,
  /^remote\..+\.(uploadpack|receivepack|vcs|proxy)$/u,
  /^protocol\./u,
  /^url\./u,
  /^http\./u,
  /^ssh\./u,
  /^safe\./u,
  /^man\./u,
  /^web\./u,
  /^browser\./u,
  /^instaweb\./u,
  /^submodule\./u,
  // Anything else that sounds like it runs or locates a program.
  /(command|cmd|program|hook|driver|helper|textconv|editor|pager|askpass|proxy)$/u,
];

export function dangerousGitConfigKeys(
  entries: ReadonlyArray<{ key: string; value: string }>,
) {
  const found = new Set<string>();
  for (const { key, value } of entries) {
    if (DANGEROUS_KEYS.some((pattern) => pattern.test(key))) found.add(key);
    // Only SHA-1 repositories are supported (snapshot ids are 40 hex characters).
    if (key === "extensions.objectformat" && value.toLowerCase() !== "sha1")
      found.add(key);
    if (
      key.startsWith("extensions.") &&
      ![
        "extensions.objectformat",
        "extensions.noop",
        "extensions.preciousobjects",
        "extensions.partialclone",
      ].includes(key)
    )
      found.add(key);
  }
  return [...found].sort();
}

const NOFOLLOW =
  process.platform === "darwin" ? 0x20000000 : constants.O_NOFOLLOW;

/**
 * Inspects `<folder>/.git` as data. Refuses (`local_git_unsafe`) a `.git` that is a file
 * (gitfile), a link, contains any link, shares objects or refs with another repository
 * (alternates, commondir, worktree indirection) or has a configuration that includes
 * other files or names programs. Never runs anything in the repository.
 */
export async function inspectLocalGitDirectory(
  folderRealPath: string,
  git: GitInspector,
  signal?: AbortSignal,
): Promise<void> {
  const gitDir = join(folderRealPath, ".git");
  let handle;
  try {
    handle = await fs.open(
      gitDir,
      constants.O_RDONLY |
        constants.O_DIRECTORY |
        NOFOLLOW |
        constants.O_NONBLOCK,
    );
  } catch {
    throw new ImportError("local_git_unsafe");
  }
  const rootStat = await handle.stat();
  await handle.close();
  if (!rootStat.isDirectory()) throw new ImportError("local_git_unsafe");

  for (const forbidden of [
    "commondir",
    "gitdir",
    "objects/info/alternates",
    "objects/info/http-alternates",
  ]) {
    const exists = await fs.lstat(join(gitDir, forbidden)).then(
      () => true,
      () => false,
    );
    if (exists) throw new ImportError("local_git_unsafe");
  }

  // No link anywhere inside .git, and everything on the same device.
  let count = 0;
  const stack = [gitDir];
  while (stack.length > 0) {
    signal?.throwIfAborted();
    const directory = stack.pop()!;
    const entries = await fs
      .readdir(directory, { withFileTypes: true })
      .catch(() => {
        throw new ImportError("local_git_unsafe");
      });
    for (const entry of entries) {
      count += 1;
      if (count > MAX_GIT_ENTRIES) throw new ImportError("local_git_unsafe");
      const path = join(directory, entry.name);
      const stat = await fs.lstat(path).catch(() => {
        throw new ImportError("source_changed");
      });
      if (stat.isSymbolicLink() || stat.dev !== rootStat.dev)
        throw new ImportError("local_git_unsafe");
      if (stat.isDirectory()) stack.push(path);
      else if (!stat.isFile()) throw new ImportError("local_git_unsafe");
    }
  }

  for (const file of ["config", "config.worktree"]) {
    const path = join(gitDir, file);
    const exists = await fs.lstat(path).then(
      (stat) => stat.isFile(),
      () => false,
    );
    if (!exists) continue;
    const entries = await git.readConfigFile(path, signal);
    if (entries === null) throw new ImportError("local_git_unsafe");
    if (dangerousGitConfigKeys(entries).length > 0)
      throw new ImportError("local_git_unsafe");
  }
}

export type LocalGitIsolation =
  { safe: true } | { safe: false; reason: string };

/**
 * Start-up probe (owner correction): builds a repository whose configuration and hooks try
 * to run programs, then lists and clones it exactly as an import would — but without the
 * configuration inspection, so this tests Git's own isolation. Any sentinel file means a
 * program ran, and Git-backed local import is disabled for this process.
 */
export async function probeLocalGitIsolation(
  git: Pick<
    GitRunner,
    "buildProbeRepository" | "listLocalBranches" | "cloneLocalBare"
  >,
): Promise<LocalGitIsolation> {
  const scratch = await fs.mkdtemp(join(tmpdir(), "revfolio-git-probe-"));
  try {
    const repository = join(scratch, "hostile");
    const sentinels = join(scratch, "ran");
    await fs.mkdir(sentinels, { mode: 0o700 });
    await git.buildProbeRepository(repository);
    const script = (name: string) => {
      const path = join(scratch, `${name}.sh`);
      return { path, body: `#!/bin/sh\n: > '${join(sentinels, name)}'\n` };
    };
    const programs = [
      "fsmonitor",
      "packobjectshook",
      "sshcommand",
      "pager",
      "askpass",
      "proxy",
      "alternaterefs",
      "hook",
      "textconv",
      "filter",
    ].map(script);
    for (const program of programs)
      await fs.writeFile(program.path, program.body, { mode: 0o700 });
    const scriptPath = (name: string) =>
      programs.find((item) => item.path.endsWith(`/${name}.sh`))!.path;
    const config = [
      "[core]",
      `\tfsmonitor = ${scriptPath("fsmonitor")}`,
      `\tsshCommand = ${scriptPath("sshcommand")}`,
      `\tpager = ${scriptPath("pager")}`,
      `\taskPass = ${scriptPath("askpass")}`,
      `\tgitProxy = ${scriptPath("proxy")}`,
      `\talternateRefsCommand = ${scriptPath("alternaterefs")}`,
      `\thooksPath = ${join(scratch, "hooks")}`,
      "[uploadpack]",
      `\tpackObjectsHook = ${scriptPath("packobjectshook")}`,
      '[diff "probe"]',
      `\ttextconv = ${scriptPath("textconv")}`,
      '[filter "probe"]',
      `\tsmudge = ${scriptPath("filter")}`,
      `\tclean = ${scriptPath("filter")}`,
      "",
    ].join("\n");
    await fs.appendFile(join(repository, ".git", "config"), config);
    await fs.mkdir(join(scratch, "hooks"), { mode: 0o700 });
    for (const hook of [
      "pre-upload-pack",
      "post-checkout",
      "reference-transaction",
      "pre-receive",
    ])
      await fs.writeFile(join(scratch, "hooks", hook), script("hook").body, {
        mode: 0o700,
      });
    await fs
      .writeFile(
        join(repository, ".git", "info", "attributes"),
        "* diff=probe filter=probe\n",
      )
      .catch(async () => {
        await fs.mkdir(join(repository, ".git", "info"), { recursive: true });
        await fs.writeFile(
          join(repository, ".git", "info", "attributes"),
          "* diff=probe filter=probe\n",
        );
      });

    const listed = await git.listLocalBranches(repository, { maxBranches: 10 });
    if (!listed.branches.some((branch) => branch.name === "main"))
      return { safe: false, reason: "probe_clone_failed" };
    await git.cloneLocalBare({
      realPath: repository,
      branch: "main",
      destination: join(scratch, "clone.git"),
      timeoutMs: 30_000,
      maxBytes: 16 * 1024 * 1024,
    });
    const ran = await fs.readdir(sentinels);
    if (ran.length > 0)
      return { safe: false, reason: `program_ran:${ran.sort().join(",")}` };
    return { safe: true };
  } catch (error) {
    return {
      safe: false,
      reason:
        error instanceof ImportError ? `probe_${error.code}` : "probe_failed",
    };
  } finally {
    await fs
      .rm(scratch, { recursive: true, force: true })
      .catch(() => undefined);
  }
}
