import { chmod, readdir, rm } from "node:fs/promises";
import { join } from "node:path";

/**
 * Removes a test data directory that may hold published snapshots, which are read-only
 * (directories 0500, plan 5.7): owner write is restored on every real directory first
 * (links are never followed), as the storage package does before it deletes a snapshot.
 */
export async function removeTree(root: string): Promise<void> {
  const pending = [root];
  while (pending.length > 0) {
    const current = pending.pop()!;
    try {
      await chmod(current, 0o700);
      for (const entry of await readdir(current, { withFileTypes: true }))
        if (entry.isDirectory()) pending.push(join(current, entry.name));
    } catch {
      // Gone, or not a directory: rm below handles what is left.
    }
  }
  await rm(root, { recursive: true, force: true });
}
