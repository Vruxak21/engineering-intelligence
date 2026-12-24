import { constants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import {
  isGitMetadataComponent,
  isVendoredDirectoryName,
  type ExclusionReason,
} from "./discovery.ts";
import { ImportError } from "./errors.ts";
import type { ExclusionMatcher } from "./exclusion-patterns.ts";

/**
 * ING-003: reading a local folder the owner selected (owner decisions Q3, Q12, Q13 and the
 * required TOCTOU corrections).
 *
 * - Only folders under explicitly configured roots (IMPORT_LOCAL_ROOTS) can be selected;
 *   with no roots, local import is disabled.
 * - Nothing is ever written to, executed in or modified in the folder.
 * - Symbolic links are never followed, in any path component: on macOS every open uses
 *   O_NOFOLLOW_ANY; on Linux every open is relative to an already-open directory
 *   (/proc/self/fd/N/name with O_NOFOLLOW) and its real path is read back from the
 *   descriptor. Other platforms, or a failed start-up probe, disable local import.
 * - Directory listings are tied to the directory that was opened (Linux: listed through its
 *   descriptor; macOS: identity checked before and after listing). A listed name that then
 *   cannot be opened stops the walk with `source_changed` (retried), so a name from a
 *   swapped-in directory is never recorded.
 * - Other devices (mount points), hard-linked files, devices, FIFOs and sockets are never
 *   read. Revfolio's own data directory and secrets are pruned by device and inode, and
 *   neither they nor anything inside them can be selected or configured as a root.
 */

const O_NOFOLLOW_ANY_DARWIN = 0x20000000;
const MAX_LISTED_ENTRIES_PER_DIRECTORY = 100_000;

export type LocalPlatform = "darwin" | "linux";

export type LocalSourceSupport =
  | { supported: true; platform: LocalPlatform }
  | { supported: false; reason: string };

/** Parses IMPORT_LOCAL_ROOTS: absolute paths separated by the path-list delimiter. */
export function parseLocalRoots(value: string | undefined): string[] {
  if (!value || !value.trim()) return [];
  const roots = value
    .split(/[:\n]/u)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const root of roots) {
    if (!isAbsolute(root) || root.includes("\0"))
      throw new Error("IMPORT_LOCAL_ROOTS entries must be absolute paths");
  }
  return [...new Set(roots)];
}

type Identity = { dev: number; ino: number };

function same(a: Identity, b: Identity) {
  return a.dev === b.dev && a.ino === b.ino;
}

export type LocalRoot = { path: string; dev: number; ino: number };

/** Why a configured root is not used. */
export type RefusedRootReason =
  "missing" | "filesystem_root" | "home_directory" | "protected";

/** Holds a repository folder and its `.git` open, so a replacement can be recognised. */
export type PinnedGitFolder = {
  /** Throws `source_changed` unless both paths still lead to the pinned directories. */
  verify(): Promise<void>;
  close(): Promise<void>;
};

export type LocalSourceAccess = {
  support: LocalSourceSupport;
  roots: LocalRoot[];
  refusedRoots: RefusedRootReason[];
  /**
   * Resolves a path the owner typed or picked to a real directory inside a configured
   * root. Returns null when it is not one (never says why in detail: no probing).
   */
  resolveSelection(
    path: string,
  ): Promise<{ realPath: string; root: LocalRoot } | null>;
  /** Up to `limit` subdirectory names of a selected directory, for the folder picker. */
  listDirectories(
    realPath: string,
    limit: number,
  ): Promise<{ directories: string[]; truncated: boolean; hasGit: boolean }>;
  openWalker(realPath: string): Promise<FolderWalker>;
  /** Pins a selected folder and its `.git` for a Git-backed import (review LOC-2). */
  pinGitFolder(realPath: string): Promise<PinnedGitFolder>;
};

function flagsFor(platform: LocalPlatform, base: number) {
  return platform === "darwin"
    ? base | O_NOFOLLOW_ANY_DARWIN | constants.O_NONBLOCK
    : base | constants.O_NOFOLLOW | constants.O_NONBLOCK;
}

/** Start-up probe: proves that a symlinked parent component is refused on this system. */
export async function probeLocalSupport(
  platform: NodeJS.Platform = process.platform,
): Promise<LocalSourceSupport> {
  if (platform !== "darwin" && platform !== "linux")
    return { supported: false, reason: "unsupported_platform" };
  const scratch = await fs.mkdtemp(join(tmpdir(), "revfolio-nofollow-"));
  try {
    await fs.mkdir(join(scratch, "real"));
    await fs.writeFile(join(scratch, "real", "file"), "x");
    await fs.symlink(join(scratch, "real"), join(scratch, "link"));
    if (platform === "darwin") {
      try {
        const handle = await fs.open(
          join(scratch, "link", "file"),
          flagsFor("darwin", constants.O_RDONLY),
        );
        await handle.close();
        return { supported: false, reason: "nofollow_any_ignored" };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ELOOP")
          return { supported: false, reason: "nofollow_any_unavailable" };
      }
      return { supported: true, platform: "darwin" };
    }
    // Linux: descriptor-relative opens must work and report their real path.
    const directory = await fs.open(
      join(scratch, "real"),
      flagsFor("linux", constants.O_RDONLY | constants.O_DIRECTORY),
    );
    try {
      const real = await fs.readlink(`/proc/self/fd/${directory.fd}`);
      if (real !== join(await fs.realpath(scratch), "real"))
        return { supported: false, reason: "proc_fd_mismatch" };
      try {
        const handle = await fs.open(
          `/proc/self/fd/${directory.fd}/../link`,
          flagsFor("linux", constants.O_RDONLY),
        );
        await handle.close();
        return { supported: false, reason: "nofollow_ignored" };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ELOOP")
          return { supported: false, reason: "nofollow_unavailable" };
      }
    } finally {
      await directory.close();
    }
    return { supported: true, platform: "linux" };
  } catch {
    return { supported: false, reason: "probe_failed" };
  } finally {
    await fs
      .rm(scratch, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

export async function createLocalSourceAccess(input: {
  roots: readonly string[];
  /** Paths Revfolio owns (data directory, secrets): pruned wherever they appear. */
  protectedPaths: readonly string[];
  support?: LocalSourceSupport;
  /** Home directories, which cannot be roots themselves (default: this user's). */
  homeDirectories?: readonly string[];
}): Promise<LocalSourceAccess> {
  const support = input.support ?? (await probeLocalSupport());
  const roots: LocalRoot[] = [];
  const refusedRoots: RefusedRootReason[] = [];
  const homes = await identitiesOf(
    input.homeDirectories ?? defaultHomeDirectories(),
  );
  // macOS shows the same home under its data volume, whose own folders are not above "/Users".
  if (support.supported && support.platform === "darwin")
    for (const home of homes)
      home.chain.push(...(await dataVolumeAncestors(home)));
  if (support.supported) {
    const protectedNow = await identitiesOf(input.protectedPaths);
    for (const configured of input.roots) {
      try {
        const real = await fs.realpath(configured);
        const stat = await fs.stat(real);
        if (real === "/" || real === sep) refusedRoots.push("filesystem_root");
        else if (!stat.isDirectory()) refusedRoots.push("missing");
        // Review LOC-8 (plan Q3): not a home directory, nor a folder that contains one.
        else if (
          homes.some((home) => home.chain.some((item) => same(item, stat)))
        )
          refusedRoots.push("home_directory");
        else if (
          isInside([stat, ...(await ancestorIdentities(real))], protectedNow)
        )
          refusedRoots.push("protected");
        else roots.push({ path: real, dev: stat.dev, ino: stat.ino });
      } catch {
        // A missing root is skipped; the status endpoint reports none configured.
        refusedRoots.push("missing");
      }
    }
  }
  const platform = support.supported ? support.platform : "linux";

  function rootFor(realPath: string) {
    return roots.find(
      (root) =>
        realPath === root.path || realPath.startsWith(`${root.path}${sep}`),
    );
  }

  async function openDirectoryByPath(path: string): Promise<FileHandle> {
    return fs.open(
      path,
      flagsFor(platform, constants.O_RDONLY | constants.O_DIRECTORY),
    );
  }

  /** Opens a directory by its real path; on Linux the path is read back from the kernel. */
  async function openExactDirectory(path: string): Promise<FileHandle> {
    const handle = await openDirectoryByPath(path);
    try {
      if (
        platform === "linux" &&
        (await fs.readlink(`/proc/self/fd/${handle.fd}`)) !== path
      )
        throw new Error("The directory is not at its path");
      return handle;
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  async function resolveSelection(path: string) {
    if (!support.supported || roots.length === 0) return null;
    if (
      typeof path !== "string" ||
      !isAbsolute(path) ||
      path.length > 4096 ||
      /[\0\n\r]/u.test(path)
    )
      return null;
    let real: string;
    try {
      real = await fs.realpath(resolve(path));
    } catch {
      return null;
    }
    const root = rootFor(real);
    if (!root) return null;
    // The real path itself must open without following anything and still be inside.
    let handle: FileHandle | undefined;
    try {
      handle = await openExactDirectory(real);
      const stat = await handle.stat();
      if (!stat.isDirectory()) return null;
      // Review LOC-1: a protected folder protects everything inside it, so every folder
      // above the selection is checked too. Looked up now, not only at start-up: the data
      // or secrets folder may have been created since.
      const chain = [
        { dev: stat.dev, ino: stat.ino },
        ...(await ancestorIdentities(real)),
      ];
      if (isInside(chain, await identitiesOf(input.protectedPaths)))
        return null;
      return { realPath: real, root };
    } catch {
      return null;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }

  async function listDirectories(realPath: string, limit: number) {
    const selection = await resolveSelection(realPath);
    if (!selection || selection.realPath !== realPath)
      throw new ImportError("source_missing");
    const walker = await openWalker(realPath);
    try {
      const listing = await walker.listDirectoryNames(Buffer.alloc(0), limit);
      return listing;
    } finally {
      await walker.close();
    }
  }

  async function openWalker(realPath: string): Promise<FolderWalker> {
    const selection = await resolveSelection(realPath);
    if (!selection || selection.realPath !== realPath)
      throw new ImportError("source_missing");
    const protectedIdentities = await identitiesOf(input.protectedPaths);
    const rootHandle = await openExactDirectory(realPath).catch(() => {
      throw new ImportError("source_missing");
    });
    const rootStat = await rootHandle.stat();
    return new FolderWalker({
      platform,
      realPath,
      rootHandle,
      rootIdentity: { dev: rootStat.dev, ino: rootStat.ino },
      protectedIdentities,
    });
  }

  async function pinGitFolder(realPath: string): Promise<PinnedGitFolder> {
    const selection = await resolveSelection(realPath);
    if (!selection || selection.realPath !== realPath)
      throw new ImportError("source_missing");
    const paths = [realPath, join(realPath, ".git")];
    // The descriptors stay open until close(): a deleted directory's inode number cannot be
    // given to its replacement while something still holds it.
    const handles: FileHandle[] = [];
    const identities: Identity[] = [];
    const close = async () => {
      for (const handle of handles.splice(0))
        await handle.close().catch(() => undefined);
    };
    try {
      for (const path of paths) {
        const handle = await openExactDirectory(path).catch(() => {
          // A `.git` that is a file or a link is refused, as the inspection does.
          throw new ImportError(
            path === realPath ? "source_missing" : "local_git_unsafe",
          );
        });
        handles.push(handle);
        const { dev, ino } = await handle.stat();
        identities.push({ dev, ino });
      }
    } catch (error) {
      await close();
      throw error;
    }
    return {
      async verify() {
        for (const [index, path] of paths.entries()) {
          const handle = await openExactDirectory(path).catch(changed);
          try {
            if (!same(await handle.stat(), identities[index]!)) changed();
          } finally {
            await handle.close();
          }
        }
      },
      close,
    };
  }

  return {
    support,
    roots,
    refusedRoots,
    resolveSelection,
    listDirectories,
    openWalker,
    pinGitFolder,
  };
}

function defaultHomeDirectories(): string[] {
  const homes = [homedir()];
  try {
    homes.push(userInfo().homedir);
  } catch {
    // No password-database entry (some containers): HOME alone.
  }
  return [...new Set(homes.filter(Boolean))];
}

/** Device and inode of every folder above `realPath`, nearest first, up to "/". */
async function ancestorIdentities(realPath: string): Promise<Identity[]> {
  const found: Identity[] = [];
  for (let path = dirname(realPath); ; path = dirname(path)) {
    const { dev, ino } = await fs.stat(path);
    found.push({ dev, ino });
    if (path === dirname(path)) return found;
  }
}

type PathIdentity = Identity & {
  path: string;
  /** The path itself and every folder above it. */
  chain: Identity[];
};

/** Identities of the paths that exist now. */
async function identitiesOf(paths: readonly string[]): Promise<PathIdentity[]> {
  const found: PathIdentity[] = [];
  for (const path of paths) {
    try {
      const real = await fs.realpath(path);
      const { dev, ino } = await fs.stat(real);
      found.push({
        dev,
        ino,
        path: real,
        chain: [{ dev, ino }, ...(await ancestorIdentities(real))],
      });
    } catch {
      // Not present: nothing to protect.
    }
  }
  return found;
}

const MACOS_DATA_VOLUME = "/System/Volumes/Data";

/** The folders above a home directory's second path on macOS, if it has one. */
async function dataVolumeAncestors(home: PathIdentity): Promise<Identity[]> {
  const alias = `${MACOS_DATA_VOLUME}${home.path}`;
  try {
    if (!same(await fs.stat(alias), home)) return [];
    return await ancestorIdentities(alias);
  } catch {
    return [];
  }
}

function isInside(chain: readonly Identity[], folders: readonly Identity[]) {
  return chain.some((item) => folders.some((folder) => same(item, folder)));
}

/** What must not change between the walk, the start of a read and its end. */
type FileIdentity = Identity & {
  size: number;
  mtimeMs: number;
  ctimeMs: number;
};

/** One entry found by a walk, before classification. */
export type FolderEntry = {
  pathBytes: Buffer;
  /** "directory": a pruned directory, recorded as one tree row and never entered. */
  kind: "file" | "symlink" | "special" | "directory";
  sizeBytes: number | null;
  executable: boolean;
  /** Set when the walk itself decides the reason (pruned directories, unreadable files). */
  walkReason: ExclusionReason | null;
  identity: FileIdentity | null;
};

export type WalkLimits = {
  maxEntries: number;
  maxPathBytes: number;
  maxDepth: number;
  signal?: AbortSignal;
  onCount?: (count: number) => void;
};

type DirectoryHandle = {
  handle: FileHandle;
  pathBytes: Buffer;
  identity: Identity;
};

function changed(): never {
  throw new ImportError("source_changed");
}

/**
 * A walk of one selected folder. Paths are relative byte strings ("src/a.ts"); the folder
 * itself is never modified. All handles are closed by `close()`.
 */
export class FolderWalker {
  readonly realPath: string;
  private readonly platform: LocalPlatform;
  private readonly rootHandle: FileHandle;
  private readonly rootIdentity: Identity;
  private readonly protectedIdentities: Identity[];

  constructor(input: {
    platform: LocalPlatform;
    realPath: string;
    rootHandle: FileHandle;
    rootIdentity: Identity;
    protectedIdentities: Identity[];
  }) {
    this.platform = input.platform;
    this.realPath = input.realPath;
    this.rootHandle = input.rootHandle;
    this.rootIdentity = input.rootIdentity;
    this.protectedIdentities = input.protectedIdentities;
  }

  async close() {
    await this.rootHandle.close().catch(() => undefined);
  }

  private absolute(relative: Buffer): Buffer {
    return relative.length === 0
      ? Buffer.from(this.realPath)
      : Buffer.concat([Buffer.from(this.realPath), Buffer.from("/"), relative]);
  }

  /** Opens `name` inside an open directory without following any link. */
  private async openChild(
    parent: DirectoryHandle,
    name: Buffer,
    flags: number,
  ): Promise<FileHandle> {
    const relative =
      parent.pathBytes.length === 0
        ? name
        : Buffer.concat([parent.pathBytes, Buffer.from("/"), name]);
    if (this.platform === "linux") {
      const viaParent = Buffer.concat([
        Buffer.from(`/proc/self/fd/${parent.handle.fd}/`),
        name,
      ]);
      const handle = await fs.open(viaParent, flagsFor("linux", flags));
      try {
        const actual = await fs.readlink(`/proc/self/fd/${handle.fd}`, {
          encoding: "buffer",
        });
        if (!actual.equals(this.absolute(relative))) changed();
      } catch (error) {
        await handle.close().catch(() => undefined);
        throw error;
      }
      return handle;
    }
    return fs.open(this.absolute(relative), flagsFor("darwin", flags));
  }

  /** Lists a directory's entries as raw names, tied to the directory that was opened. */
  private async list(directory: DirectoryHandle) {
    if (this.platform === "linux") {
      return fs.readdir(`/proc/self/fd/${directory.handle.fd}`, {
        encoding: "buffer",
        withFileTypes: true,
      });
    }
    // macOS: the listing is by path, so the directory's identity is checked around it.
    const path = this.absolute(directory.pathBytes);
    const before = await fs
      .open(
        path,
        flagsFor("darwin", constants.O_RDONLY | constants.O_DIRECTORY),
      )
      .catch(changed);
    try {
      if (!same(await before.stat(), directory.identity)) changed();
    } finally {
      await before.close();
    }
    const entries = await fs
      .readdir(path, { encoding: "buffer", withFileTypes: true })
      .catch(changed);
    const after = await fs
      .open(
        path,
        flagsFor("darwin", constants.O_RDONLY | constants.O_DIRECTORY),
      )
      .catch(changed);
    try {
      if (!same(await after.stat(), directory.identity)) changed();
    } finally {
      await after.close();
    }
    return entries;
  }

  /** For the folder picker: subdirectory names (UTF-8 only, no links), sorted. */
  async listDirectoryNames(relative: Buffer, limit: number) {
    const root: DirectoryHandle = {
      handle: this.rootHandle,
      pathBytes: Buffer.alloc(0),
      identity: this.rootIdentity,
    };
    if (relative.length !== 0)
      throw new Error("Only the selected folder can be listed");
    const entries = await this.list(root);
    const directories: string[] = [];
    let hasGit = false;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      let name: string;
      try {
        name = decoder.decode(entry.name);
      } catch {
        continue;
      }
      if (name === ".git") {
        hasGit = true;
        continue;
      }
      if (/[\0-\x1f\x7f/]/u.test(name)) continue;
      directories.push(name);
    }
    directories.sort();
    return {
      directories: directories.slice(0, limit),
      truncated: directories.length > limit,
      hasGit,
    };
  }

  /**
   * Walks the folder. `pruneReason` decides, for a directory, whether it is recorded as a
   * single excluded tree row instead of being entered.
   */
  async walk(
    limits: WalkLimits,
    pruneReason: (
      relativePath: string | null,
      name: string | null,
    ) => ExclusionReason | null,
  ): Promise<FolderEntry[]> {
    const results: FolderEntry[] = [];
    let pathBytesTotal = 0;
    const push = (entry: FolderEntry) => {
      results.push(entry);
      pathBytesTotal += entry.pathBytes.length;
      if (results.length > limits.maxEntries)
        throw new ImportError("too_many_files");
      if (pathBytesTotal > limits.maxPathBytes)
        throw new ImportError("too_many_files");
      if (results.length % 500 === 0) limits.onCount?.(results.length);
    };
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const stack: Array<DirectoryHandle & { depth: number; owned: boolean }> = [
      {
        handle: this.rootHandle,
        pathBytes: Buffer.alloc(0),
        identity: this.rootIdentity,
        depth: 0,
        owned: false,
      },
    ];
    try {
      while (stack.length > 0) {
        limits.signal?.throwIfAborted();
        const directory = stack.pop()!;
        try {
          const entries = await this.list(directory);
          if (entries.length > MAX_LISTED_ENTRIES_PER_DIRECTORY)
            throw new ImportError("too_many_files");
          for (const entry of entries) {
            limits.signal?.throwIfAborted();
            const name = entry.name;
            const relative =
              directory.pathBytes.length === 0
                ? name
                : Buffer.concat([directory.pathBytes, Buffer.from("/"), name]);
            let text: string | null = null;
            try {
              text = decoder.decode(relative);
            } catch {
              text = null;
            }
            const baseName =
              text === null ? null : text.slice(text.lastIndexOf("/") + 1);
            // Non-UTF-8 or unusable names are recorded without being opened.
            if (text === null || /[\0-\x1f\x7f]/u.test(text)) {
              push({
                pathBytes: relative,
                kind: entry.isDirectory() ? "directory" : "file",
                sizeBytes: entry.isDirectory() ? null : 0,
                executable: false,
                walkReason: "invalid_path",
                identity: null,
              });
              continue;
            }
            if (entry.isSymbolicLink()) {
              push({
                pathBytes: relative,
                kind: "symlink",
                sizeBytes: 0,
                executable: false,
                walkReason: null,
                identity: null,
              });
              continue;
            }
            if (entry.isDirectory()) {
              const reason =
                baseName !== null && isGitMetadataComponent(baseName)
                  ? "vcs_metadata"
                  : directory.depth + 1 >= limits.maxDepth
                    ? "invalid_path"
                    : pruneReason(text, baseName);
              if (reason) {
                push({
                  pathBytes: relative,
                  kind: "directory",
                  sizeBytes: null,
                  executable: false,
                  walkReason: reason,
                  identity: null,
                });
                continue;
              }
              const handle = await this.openChild(
                directory,
                name,
                constants.O_RDONLY | constants.O_DIRECTORY,
              ).catch((error: NodeJS.ErrnoException) => {
                if (error instanceof ImportError) throw error;
                if (error.code === "EACCES" || error.code === "EPERM")
                  return null;
                return changed();
              });
              if (!handle) {
                push({
                  pathBytes: relative,
                  kind: "directory",
                  sizeBytes: null,
                  executable: false,
                  walkReason: "unreadable",
                  identity: null,
                });
                continue;
              }
              const stat = await handle.stat();
              const prune: ExclusionReason | null = !stat.isDirectory()
                ? changed()
                : stat.dev !== this.rootIdentity.dev
                  ? "outside_root"
                  : this.protectedIdentities.some((item) => same(item, stat))
                    ? "outside_root"
                    : null;
              if (prune) {
                await handle.close();
                push({
                  pathBytes: relative,
                  kind: "directory",
                  sizeBytes: null,
                  executable: false,
                  walkReason: prune,
                  identity: null,
                });
                continue;
              }
              stack.push({
                handle,
                pathBytes: relative,
                identity: { dev: stat.dev, ino: stat.ino },
                depth: directory.depth + 1,
                owned: true,
              });
              continue;
            }
            if (!entry.isFile()) {
              push({
                pathBytes: relative,
                kind: "special",
                sizeBytes: 0,
                executable: false,
                walkReason: null,
                identity: null,
              });
              continue;
            }
            // A regular file (by the listing): confirmed through its own descriptor.
            const handle = await this.openChild(
              directory,
              name,
              constants.O_RDONLY,
            ).catch((error: NodeJS.ErrnoException) => {
              if (error instanceof ImportError) throw error;
              if (error.code === "EACCES" || error.code === "EPERM")
                return null;
              return changed();
            });
            if (!handle) {
              push({
                pathBytes: relative,
                kind: "file",
                sizeBytes: 0,
                executable: false,
                walkReason: "unreadable",
                identity: null,
              });
              continue;
            }
            try {
              const stat = await handle.stat();
              let walkReason: ExclusionReason | null = null;
              let kind: FolderEntry["kind"] = "file";
              if (stat.isSymbolicLink()) kind = "symlink";
              else if (!stat.isFile()) kind = "special";
              else if (stat.dev !== this.rootIdentity.dev)
                walkReason = "outside_root";
              else if (stat.nlink !== 1)
                walkReason = "special_file"; // Q13: hard links
              else if (
                this.protectedIdentities.some((item) => same(item, stat))
              )
                walkReason = "outside_root";
              push({
                pathBytes: relative,
                kind,
                sizeBytes: kind === "file" ? stat.size : 0,
                executable: kind === "file" && (stat.mode & 0o111) !== 0,
                walkReason,
                identity:
                  kind === "file"
                    ? {
                        dev: stat.dev,
                        ino: stat.ino,
                        size: stat.size,
                        mtimeMs: stat.mtimeMs,
                        ctimeMs: stat.ctimeMs,
                      }
                    : null,
              });
            } finally {
              await handle.close();
            }
          }
        } finally {
          if (directory.owned)
            await directory.handle.close().catch(() => undefined);
        }
      }
    } finally {
      for (const directory of stack)
        if (directory.owned)
          await directory.handle.close().catch(() => undefined);
    }
    limits.onCount?.(results.length);
    results.sort((a, b) => Buffer.compare(a.pathBytes, b.pathBytes));
    return results;
  }

  /**
   * Reads one walked file in full (callers only read files within the per-file limit). The
   * file must be the walked file, unchanged, before and after the read (review LOC-4: a
   * rewrite in place during the read keeps the size but not the times), or the import stops
   * with `source_changed`.
   */
  async readFile(entry: FolderEntry, maxBytes: number): Promise<Buffer> {
    if (entry.kind !== "file" || !entry.identity)
      throw new Error("Not a readable file");
    if (entry.identity.size > maxBytes) throw new ImportError("too_large");
    const handle = await fs
      .open(
        this.absolute(entry.pathBytes),
        flagsFor(this.platform, constants.O_RDONLY),
      )
      .catch(changed);
    try {
      if (this.platform === "linux") {
        const actual = await fs.readlink(`/proc/self/fd/${handle.fd}`, {
          encoding: "buffer",
        });
        if (!actual.equals(this.absolute(entry.pathBytes))) changed();
      }
      const expected = entry.identity;
      const requireUnchanged = async () => {
        const stat = await handle.stat();
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          !same(stat, expected) ||
          stat.size !== expected.size ||
          stat.mtimeMs !== expected.mtimeMs ||
          stat.ctimeMs !== expected.ctimeMs
        )
          changed();
      };
      await requireUnchanged();
      const buffer = Buffer.allocUnsafe(entry.identity.size + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          offset,
          buffer.length - offset,
          offset,
        );
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== entry.identity.size) changed();
      await requireUnchanged();
      return buffer.subarray(0, offset);
    } finally {
      await handle.close();
    }
  }

  /** Re-checks the selected folder is still the one that was opened. */
  async verifyRoot() {
    const handle = await fs
      .open(
        this.realPath,
        flagsFor(this.platform, constants.O_RDONLY | constants.O_DIRECTORY),
      )
      .catch(changed);
    try {
      if (!same(await handle.stat(), this.rootIdentity)) changed();
      if (
        this.platform === "linux" &&
        (await fs.readlink(`/proc/self/fd/${handle.fd}`)) !== this.realPath
      )
        changed();
    } finally {
      await handle.close();
    }
  }
}

/** For directories a walk prunes: vendored names and user patterns (directory-only too). */
export function folderPruneReason(matcher: ExclusionMatcher | undefined) {
  return (
    relativePath: string | null,
    name: string | null,
  ): ExclusionReason | null => {
    if (relativePath === null || name === null) return "invalid_path";
    if (isVendoredDirectoryName(name)) return "vendored_or_generated";
    if (matcher?.matches(relativePath, true)) return "user_excluded";
    return null;
  };
}
