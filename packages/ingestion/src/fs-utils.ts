import { chmod, lstat, opendir, statfs } from "node:fs/promises";
import { join } from "node:path";

/**
 * Sums regular-file sizes under a directory without following symlinks. Stops early once
 * the total passes `stopAfterBytes` so a size check never walks an unbounded tree.
 */
export async function directorySize(
  root: string,
  stopAfterBytes = Number.POSITIVE_INFINITY,
): Promise<number> {
  let total = 0;
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    let directory;
    try {
      directory = await opendir(current);
    } catch {
      continue;
    }
    for await (const entry of directory) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        try {
          total += (await lstat(path)).size;
        } catch {
          // The file disappeared during the walk (Git renames temporary packs).
        }
        if (total > stopAfterBytes) return total;
      }
    }
  }
  return total;
}

/**
 * Restricts a stored repository to the service account: directories 0700, files keep
 * only their owner bits. Symlinks are never followed or modified. A bare clone contains
 * every blob of the commit, including files excluded from analysis (for example secret
 * files committed by mistake), so the storage must not be readable by other local users.
 */
export async function restrictToOwner(root: string): Promise<void> {
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    await chmod(current, 0o700);
    const directory = await opendir(current);
    for await (const entry of directory) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) {
        const stat = await lstat(path);
        await chmod(path, stat.mode & 0o700);
      }
    }
  }
}

/**
 * Plan 5.7: a published snapshot is read-only: directories 0500, files 0400. Links are
 * never followed (and a snapshot store holds none). Storage deletion restores owner write
 * permission on directories before removing a tree (packages/storage removeDirectoryTree).
 */
export async function sealReadOnly(root: string): Promise<void> {
  const directories: string[] = [];
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    directories.push(current);
    const directory = await opendir(current);
    for await (const entry of directory) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) await chmod(path, 0o400);
    }
  }
  // Deepest first, so every directory is still writable while its children change.
  for (const directory of directories.reverse()) await chmod(directory, 0o500);
}

export async function freeBytes(path: string): Promise<number> {
  const stats = await statfs(path);
  return Number(stats.bavail) * Number(stats.bsize);
}

/**
 * Newest modification time (ms) of any entry under `root`, without following symlinks.
 * Used to avoid deleting a directory that something is still writing into (ING-001
 * F-02). Returns +Infinity when the walk exceeds `maxEntries` or an entry cannot be read
 * for a reason other than disappearing, so callers treat an unknown state as "recent".
 */
export async function newestModification(
  root: string,
  maxEntries = 200_000,
): Promise<number> {
  let newest = 0;
  let visited = 0;
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    try {
      newest = Math.max(newest, (await lstat(current)).mtimeMs);
    } catch (error) {
      if (isMissing(error)) continue;
      return Number.POSITIVE_INFINITY;
    }
    let directory;
    try {
      directory = await opendir(current);
    } catch (error) {
      if (isMissing(error)) continue;
      return Number.POSITIVE_INFINITY;
    }
    for await (const entry of directory) {
      visited += 1;
      if (visited > maxEntries) return Number.POSITIVE_INFINITY;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      try {
        newest = Math.max(newest, (await lstat(path)).mtimeMs);
      } catch (error) {
        if (!isMissing(error)) return Number.POSITIVE_INFINITY;
      }
    }
  }
  return newest;
}

function isMissing(error: unknown) {
  return Boolean(
    error &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ENOENT",
  );
}
