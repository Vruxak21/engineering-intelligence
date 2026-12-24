import { rm } from "node:fs/promises";
import { newestModification } from "./fs-utils.ts";
import {
  REPOSITORIES_DIRECTORY,
  TEMPORARY_DIRECTORY,
  snapshotDirectory,
  type RepositoryDirectoryStorage,
} from "./import-job.ts";
import type { ProcessGuard } from "./process-guard.ts";
import { uploadPath } from "./source-inspection.ts";
import {
  isOwnershipVerified,
  StorageOwnershipError,
  type StorageOwnership,
} from "./storage-ownership.ts";

/**
 * Repository deletion and periodic maintenance. Every step is idempotent and re-checks the
 * database under the store's own locks, so overlapping runs (two workers, or a retry after
 * a crash) are safe.
 *
 * Filesystem deletion is guarded three ways (ING-001 F-02, F-03):
 * - storage ownership must be verified for this database, or no directory is deleted;
 * - no live process may name the directory (orphaned Git processes are stopped first for
 *   temporary clones and staging snapshots; an unreadable process table blocks deletion);
 * - temporary and staging directories must also be quiet (nothing modified recently),
 *   which covers writers whose command line does not name the directory.
 *
 * Directories that no row of this database references (unknown storage, unknown snapshots,
 * temporary clones of unknown imports) are never deleted automatically: a restored or
 * copied database can legitimately not know them (review A-1). They are counted as
 * `unreferenced` so an operator can inspect them.
 */

export type DeletionStore = {
  getDeletionTarget(
    repositoryId: string,
  ): Promise<{ storageId: string; deleting: boolean } | null>;
  isDeletionBlocked(repositoryId: string, staleMs: number): Promise<boolean>;
  deleteRepositoryRows(
    repositoryId: string,
    staleMs: number,
  ): Promise<"deleted" | "missing" | "blocked">;
  /** Ids of every import of the repository (temporary clones are named after them). */
  listImportIds(repositoryId: string): Promise<string[]>;
  /**
   * ING-003 (T3-01): ids of the repository's uploaded archives. Their rows go with the
   * repository (cascade), so their files are removed here rather than by source release.
   */
  listArchiveSourceIds?(repositoryId: string): Promise<string[]>;
};

export type StorageGuards = {
  /** Verifies (or claims empty) storage for this database; see storage-ownership.ts. */
  ownership: () => Promise<StorageOwnership>;
  processes: ProcessGuard;
};

export class DeletionBlockedError extends Error {
  constructor() {
    super("Repository deletion is waiting for an active import or reader");
    this.name = "DeletionBlockedError";
  }
}

/**
 * Deletes a repository marked `deleting`: storage first, then rows. Throws
 * {@link DeletionBlockedError} while an import is still running, a reader holds a lease or
 * a process still uses the storage, and {@link StorageOwnershipError} while storage
 * ownership is unverified, so the queue retries later.
 */
export async function runRepositoryDeletion(
  deps: {
    store: DeletionStore;
    storage: RepositoryDirectoryStorage;
    staleMs: number;
    quietMs?: number;
    now?: () => number;
  } & StorageGuards,
  repositoryId: string,
): Promise<"deleted" | "missing"> {
  const target = await deps.store.getDeletionTarget(repositoryId);
  if (!target || !target.deleting) return "missing";
  if (await deps.store.isDeletionBlocked(repositoryId, deps.staleMs))
    throw new DeletionBlockedError();
  const ownership = await deps.ownership();
  if (!isOwnershipVerified(ownership))
    throw new StorageOwnershipError(ownership);
  const relative = `${REPOSITORIES_DIRECTORY}/${target.storageId}`;
  const absolute = await deps.storage.resolveDirectory(relative);
  if ((await deps.processes.status(absolute)) !== "idle")
    throw new DeletionBlockedError();
  // Temporary clones left by crashed imports of this repository. Once its rows are gone
  // they would be unreferenced and kept forever (review N-1 of the A-1 correction), so
  // they are removed now, under the same guards as maintenance; any doubt retries later.
  const imports = new Set(
    (await deps.store.listImportIds(repositoryId)).map((id) =>
      id.toLowerCase(),
    ),
  );
  const now = deps.now ?? Date.now;
  for (const name of await deps.storage.listSubdirectories(
    TEMPORARY_DIRECTORY,
  )) {
    if (!imports.has((name.split(".")[0] ?? "").toLowerCase())) continue;
    const temporary = `${TEMPORARY_DIRECTORY}/${name}`;
    const path = await deps.storage.resolveDirectory(temporary);
    if ((await deps.processes.stopGitProcesses(path)) !== "idle")
      throw new DeletionBlockedError();
    if (
      now() - (await newestModification(path)) <
      (deps.quietMs ?? DEFAULT_QUIET_MS)
    )
      throw new DeletionBlockedError();
    await deps.storage.removeDirectoryTree(temporary);
  }
  await deps.storage.removeDirectoryTree(relative);
  const archives =
    (await deps.store.listArchiveSourceIds?.(repositoryId)) ?? [];
  const result = await deps.store.deleteRepositoryRows(
    repositoryId,
    deps.staleMs,
  );
  if (result === "blocked") throw new DeletionBlockedError();
  // After the rows: an archive must not disappear while a row still promises it. If this
  // process stops in between, maintenance sweeps the orphaned files (T3-01).
  for (const id of archives) {
    const path = await uploadPath(deps.storage, id);
    await rm(path, { force: true });
    await rm(`${path}.part`, { force: true });
  }
  return result;
}

export type MaintenanceStore = DeletionStore & {
  reconcileStaleImports(staleMs: number): Promise<{
    cancelled: number;
    failed: number;
    requeued: string[];
  }>;
  listImportsToEnqueue(resendAfterMs: number): Promise<string[]>;
  markEnqueued(importId: string): Promise<void>;
  listDeletingRepositoryIds(): Promise<string[]>;
  listOrphanStagingSnapshots(
    staleMs: number,
  ): Promise<{ snapshotId: string; storageId: string }[]>;
  claimPrunableSnapshots(
    graceMs: number,
  ): Promise<{ snapshotId: string; storageId: string }[]>;
  deleteSnapshotRow(snapshotId: string): Promise<void>;
  freshActiveImportIds(ids: string[], staleMs: number): Promise<Set<string>>;
  existingStorageIds(ids: string[]): Promise<Set<string>>;
  existingImportIds(ids: string[]): Promise<Set<string>>;
  existingSnapshotIds(ids: string[]): Promise<Set<string>>;
};

export type MaintenanceJobs = {
  sendImport(importId: string): Promise<void>;
  sendDelete(repositoryId: string): Promise<void>;
};

export type MaintenanceOptions = {
  /** An import without a heartbeat for this long is treated as abandoned. */
  staleMs: number;
  /** Re-send a queued import whose job may have been lost after this long. */
  resendAfterMs: number;
  /** Superseded snapshots are kept at least this long for in-flight readers. */
  pruneGraceMs: number;
  /** Temporary and staging directories modified this recently are kept. */
  quietMs?: number;
};

export const DEFAULT_QUIET_MS = 15_000;

export type MaintenanceReport = {
  reconciled: { cancelled: number; failed: number; requeued: number };
  enqueued: number;
  deletionsScheduled: number;
  /** "verified" or "claimed" when filesystem cleanup ran; otherwise why it was skipped. */
  storage: string;
  stagingRemoved: number;
  snapshotsPruned: number;
  temporaryRemoved: number;
  /**
   * Repository, snapshot and temporary directories no row of this database refers to.
   * Their ownership is uncertain, so they are reported and never deleted (review A-1).
   */
  unreferenced: number;
  /** Directories kept because a process used them, the process table was unreadable or they were not quiet. */
  deferred: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function runRepositoryMaintenance(
  deps: {
    store: MaintenanceStore;
    storage: RepositoryDirectoryStorage;
    jobs: MaintenanceJobs;
    now?: () => number;
  } & StorageGuards,
  options: MaintenanceOptions,
): Promise<MaintenanceReport> {
  const now = deps.now ?? Date.now;
  const quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
  const report: MaintenanceReport = {
    reconciled: { cancelled: 0, failed: 0, requeued: 0 },
    enqueued: 0,
    deletionsScheduled: 0,
    storage: "not_checked",
    stagingRemoved: 0,
    snapshotsPruned: 0,
    temporaryRemoved: 0,
    unreferenced: 0,
    deferred: 0,
  };

  // Database-only steps run regardless of storage ownership.

  // 1. Abandoned imports (worker crashed or was killed).
  const reconciled = await deps.store.reconcileStaleImports(options.staleMs);
  report.reconciled = {
    cancelled: reconciled.cancelled,
    failed: reconciled.failed,
    requeued: reconciled.requeued.length,
  };

  // 2. Queued imports whose job was never sent or may have been lost.
  for (const importId of await deps.store.listImportsToEnqueue(
    options.resendAfterMs,
  )) {
    try {
      await deps.jobs.sendImport(importId);
      await deps.store.markEnqueued(importId);
      report.enqueued += 1;
    } catch {
      // Retried on the next maintenance pass.
    }
  }

  // 3. Deletions in progress (idempotent jobs; they re-check ownership themselves).
  for (const repositoryId of await deps.store.listDeletingRepositoryIds()) {
    try {
      await deps.jobs.sendDelete(repositoryId);
      report.deletionsScheduled += 1;
    } catch {
      // Retried on the next maintenance pass.
    }
  }

  // Filesystem steps need verified ownership (F-03). Nothing below runs otherwise.
  const ownership = await deps.ownership();
  if (!isOwnershipVerified(ownership)) {
    report.storage =
      ownership.state === "unverified"
        ? `unverified:${ownership.reason}`
        : "unverified";
    return report;
  }
  report.storage = ownership.state;

  /** True once no process uses the directory and, when required, it is quiet. */
  async function removable(
    relative: string,
    mode: { stopGit: boolean; quiet: boolean },
  ) {
    const absolute = await deps.storage.resolveDirectory(relative);
    const processes = mode.stopGit
      ? await deps.processes.stopGitProcesses(absolute)
      : await deps.processes.status(absolute);
    if (processes !== "idle") {
      report.deferred += 1;
      return false;
    }
    if (mode.quiet && now() - (await newestModification(absolute)) < quietMs) {
      report.deferred += 1;
      return false;
    }
    return true;
  }

  // 4. Staging snapshots left by a crashed or stopped import.
  for (const orphan of await deps.store.listOrphanStagingSnapshots(
    options.staleMs,
  )) {
    const relative = snapshotDirectory(orphan.storageId, orphan.snapshotId);
    if (!(await removable(relative, { stopGit: true, quiet: true }))) continue;
    await deps.storage.removeDirectoryTree(relative);
    await deps.store.deleteSnapshotRow(orphan.snapshotId);
    report.stagingRemoved += 1;
  }

  // 5. Superseded snapshots with no remaining references or readers.
  for (const prunable of await deps.store.claimPrunableSnapshots(
    options.pruneGraceMs,
  )) {
    const relative = snapshotDirectory(prunable.storageId, prunable.snapshotId);
    if (!(await removable(relative, { stopGit: false, quiet: false })))
      continue;
    await deps.storage.removeDirectoryTree(relative);
    await deps.store.deleteSnapshotRow(prunable.snapshotId);
    report.snapshotsPruned += 1;
  }

  // 6. Temporary clone directories whose import is no longer actively running. A Git
  //    process orphaned by a killed worker may still be writing into one: stop it first.
  const temporary = await deps.storage.listSubdirectories(TEMPORARY_DIRECTORY);
  const temporaryImports = temporary.map((name) => ({
    name,
    importId: name.split(".")[0] ?? "",
  }));
  const active = await deps.store.freshActiveImportIds(
    temporaryImports.map((item) => item.importId),
    options.staleMs,
  );
  const knownImports = await deps.store.existingImportIds(
    temporaryImports.map((item) => item.importId).filter((id) => UUID.test(id)),
  );
  for (const item of temporaryImports) {
    if (active.has(item.importId)) continue;
    // Only clones of imports this database knows are removed (review A-1).
    if (!knownImports.has(item.importId.toLowerCase())) {
      report.unreferenced += 1;
      continue;
    }
    const relative = `${TEMPORARY_DIRECTORY}/${item.name}`;
    if (!(await removable(relative, { stopGit: true, quiet: true }))) continue;
    await deps.storage.removeDirectoryTree(relative);
    report.temporaryRemoved += 1;
  }

  // 7. Storage that no database row references. Rows are always created before their
  //    directories and deleted after them, so such a directory belongs to another database
  //    (a copy, restore or different installation) or was changed by hand. Its ownership is
  //    uncertain, so it is counted for the operator and never deleted (review A-1).
  const storageDirectories = (
    await deps.storage.listSubdirectories(REPOSITORIES_DIRECTORY)
  ).filter((name) => UUID.test(name));
  const knownStorage = await deps.store.existingStorageIds(storageDirectories);
  for (const name of storageDirectories) {
    if (!knownStorage.has(name)) {
      report.unreferenced += 1;
      continue;
    }
    const snapshots = (
      await deps.storage.listSubdirectories(`${REPOSITORIES_DIRECTORY}/${name}`)
    ).filter((entry) => /^[0-9a-f-]{36}\.git$/i.test(entry));
    const knownSnapshots = await deps.store.existingSnapshotIds(
      snapshots.map((entry) => entry.slice(0, -4)),
    );
    for (const entry of snapshots)
      if (!knownSnapshots.has(entry.slice(0, -4).toLowerCase()))
        report.unreferenced += 1;
  }
  return report;
}
