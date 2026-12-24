import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLocalStorage,
  type LocalStorage,
} from "../packages/storage/src/index.ts";
import {
  DeletionBlockedError,
  runRepositoryDeletion,
  runRepositoryMaintenance,
  type MaintenanceStore,
} from "../packages/ingestion/src/maintenance.ts";
import type { ProcessGuard } from "../packages/ingestion/src/process-guard.ts";
import {
  StorageOwnershipError,
  type StorageOwnership,
} from "../packages/ingestion/src/storage-ownership.ts";
import { removeTree } from "./helpers/remove-tree.ts";

const INSTALLATION = randomUUID();
const IDLE_PROCESSES: ProcessGuard = {
  status: async () => "idle",
  stopGitProcesses: async () => "idle",
  diagnose: async () => "ok",
};
const VERIFIED = async (): Promise<StorageOwnership> => ({
  state: "verified",
  installationId: INSTALLATION,
});
const GUARDS = { ownership: VERIFIED, processes: IDLE_PROCESSES };

let root: string;
let storage: LocalStorage;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "ei-maint-"));
  storage = await createLocalStorage(root);
});
afterEach(async () => {
  await removeTree(root);
});

function fakeStore(overrides: Partial<MaintenanceStore> = {}) {
  const calls: string[] = [];
  const store: MaintenanceStore = {
    getDeletionTarget: async () => null,
    isDeletionBlocked: async () => false,
    deleteRepositoryRows: async () => "deleted",
    listImportIds: async () => [],
    reconcileStaleImports: async () => ({
      cancelled: 0,
      failed: 0,
      requeued: [],
    }),
    listImportsToEnqueue: async () => [],
    markEnqueued: async (id) => {
      calls.push(`marked:${id}`);
    },
    listDeletingRepositoryIds: async () => [],
    listOrphanStagingSnapshots: async () => [],
    claimPrunableSnapshots: async () => [],
    deleteSnapshotRow: async (id) => {
      calls.push(`deleted-row:${id}`);
    },
    freshActiveImportIds: async () => new Set(),
    existingStorageIds: async () => new Set(),
    existingSnapshotIds: async () => new Set(),
    // By default every temporary clone belongs to an import this database knows.
    existingImportIds: async (ids) => new Set(ids),
    ...overrides,
  };
  return { store, calls };
}

const jobs = (sent: string[]) => ({
  sendImport: async (id: string) => {
    sent.push(`import:${id}`);
  },
  sendDelete: async (id: string) => {
    sent.push(`delete:${id}`);
  },
});

const OPTIONS = {
  staleMs: 60_000,
  resendAfterMs: 300_000,
  pruneGraceMs: 900_000,
  // Directories in these tests were just created; quietness has its own test below.
  quietMs: 0,
};

describe("repository maintenance", () => {
  it("removes stale temporary clones but never storage this database does not reference (review A-1)", async () => {
    const activeImport = randomUUID();
    const staleImport = randomUUID();
    const knownStorage = randomUUID();
    const orphanStorage = randomUUID();
    const knownSnapshot = randomUUID();
    const orphanSnapshot = randomUUID();
    await storage.ensureDirectory(`repositories/tmp/${activeImport}.aaaa`);
    await storage.ensureDirectory(`repositories/tmp/${staleImport}.bbbb`);
    await storage.ensureDirectory("repositories/git-home");
    await storage.ensureDirectory(
      `repositories/${knownStorage}/${knownSnapshot}.git`,
    );
    await storage.ensureDirectory(
      `repositories/${knownStorage}/${orphanSnapshot}.git`,
    );
    await storage.ensureDirectory(
      `repositories/${orphanStorage}/${randomUUID()}.git`,
    );
    // A planted symlink must never be followed or deleted through.
    const outside = await mkdtemp(join(tmpdir(), "ei-maint-outside-"));
    await writeFile(join(outside, "keep.txt"), "keep");
    await symlink(outside, join(storage.root, "repositories", randomUUID()));

    // A temporary clone of an import this database has never seen (another database's).
    const foreignImport = randomUUID();
    await storage.ensureDirectory(`repositories/tmp/${foreignImport}.cccc`);

    const { store } = fakeStore({
      freshActiveImportIds: async (ids) =>
        new Set(ids.filter((id) => id === activeImport)),
      existingImportIds: async (ids) =>
        new Set(ids.filter((id) => id !== foreignImport)),
      existingStorageIds: async (ids) =>
        new Set(ids.filter((id) => id === knownStorage)),
      existingSnapshotIds: async (ids) =>
        new Set(ids.filter((id) => id === knownSnapshot)),
    });
    const report = await runRepositoryMaintenance(
      { store, storage, jobs: jobs([]), ...GUARDS },
      OPTIONS,
    );

    expect(
      (await readdir(join(storage.root, "repositories/tmp"))).sort(),
    ).toEqual([`${activeImport}.aaaa`, `${foreignImport}.cccc`].sort());
    expect(
      (await readdir(join(storage.root, "repositories", knownStorage))).sort(),
    ).toEqual([`${knownSnapshot}.git`, `${orphanSnapshot}.git`].sort());
    const remaining = await readdir(join(storage.root, "repositories"));
    expect(remaining).toContain("git-home");
    expect(remaining).toContain(orphanStorage);
    expect(await readdir(outside)).toEqual(["keep.txt"]);
    expect(report.temporaryRemoved).toBe(1);
    // Unknown storage, the unknown snapshot and the foreign clone: reported, kept.
    expect(report.unreferenced).toBe(3);
    await rm(outside, { recursive: true, force: true });
  });

  it("re-sends queued imports and deletions, and prunes claimed snapshots", async () => {
    const importId = randomUUID();
    const repositoryId = randomUUID();
    const storageId = randomUUID();
    const pruned = randomUUID();
    await storage.ensureDirectory(`repositories/${storageId}/${pruned}.git`);
    const { store, calls } = fakeStore({
      listImportsToEnqueue: async () => [importId],
      listDeletingRepositoryIds: async () => [repositoryId],
      claimPrunableSnapshots: async () => [{ snapshotId: pruned, storageId }],
      existingStorageIds: async (ids) => new Set(ids),
    });
    const sent: string[] = [];
    const report = await runRepositoryMaintenance(
      { store, storage, jobs: jobs(sent), ...GUARDS },
      OPTIONS,
    );
    expect(sent).toEqual([`import:${importId}`, `delete:${repositoryId}`]);
    expect(calls).toContain(`marked:${importId}`);
    expect(calls).toContain(`deleted-row:${pruned}`);
    expect(report.snapshotsPruned).toBe(1);
    expect(
      await readdir(join(storage.root, "repositories", storageId)),
    ).toEqual([]);
  });

  it("leaves an import queued when its job cannot be sent", async () => {
    const importId = randomUUID();
    const { store, calls } = fakeStore({
      listImportsToEnqueue: async () => [importId],
    });
    const report = await runRepositoryMaintenance(
      {
        store,
        storage,
        ...GUARDS,
        jobs: {
          sendImport: async () => {
            throw new Error("queue down");
          },
          sendDelete: async () => undefined,
        },
      },
      OPTIONS,
    );
    expect(report.enqueued).toBe(0);
    expect(calls).not.toContain(`marked:${importId}`);
  });
});

describe("storage guards (F-02, F-03)", () => {
  async function plantDirectories() {
    const staleImport = randomUUID();
    const orphanStorage = randomUUID();
    await storage.ensureDirectory(`repositories/tmp/${staleImport}.cccc`);
    await storage.ensureDirectory(
      `repositories/${orphanStorage}/${randomUUID()}.git`,
    );
    return { tmp: `${staleImport}.cccc`, orphanStorage };
  }

  it.each([
    "storage_not_empty",
    "marker_mismatch",
    "marker_invalid",
    "database_unavailable",
  ] as const)(
    "deletes nothing on disk when ownership is unverified (%s) but still runs database steps",
    async (reason) => {
      const planted = await plantDirectories();
      const importId = randomUUID();
      const prunable = randomUUID();
      const { store, calls } = fakeStore({
        listImportsToEnqueue: async () => [importId],
        claimPrunableSnapshots: async () => [
          { snapshotId: prunable, storageId: planted.orphanStorage },
        ],
        listOrphanStagingSnapshots: async () => [
          { snapshotId: randomUUID(), storageId: planted.orphanStorage },
        ],
      });
      const sent: string[] = [];
      const report = await runRepositoryMaintenance(
        {
          store,
          storage,
          jobs: jobs(sent),
          processes: IDLE_PROCESSES,
          ownership: async () => ({ state: "unverified", reason }),
        },
        OPTIONS,
      );
      expect(report.storage).toBe(`unverified:${reason}`);
      expect(sent).toEqual([`import:${importId}`]);
      expect(calls.filter((call) => call.startsWith("deleted-row"))).toEqual(
        [],
      );
      expect(await readdir(join(storage.root, "repositories/tmp"))).toEqual([
        planted.tmp,
      ]);
      expect(await readdir(join(storage.root, "repositories"))).toContain(
        planted.orphanStorage,
      );
    },
  );

  it.each(["busy", "unknown"] as const)(
    "defers directories while the process check reports %s",
    async (state) => {
      const planted = await plantDirectories();
      const checked: string[] = [];
      const processes: ProcessGuard = {
        status: async (path) => {
          checked.push(`status:${path}`);
          return state;
        },
        stopGitProcesses: async (path) => {
          checked.push(`stop:${path}`);
          return state;
        },
        diagnose: async () => "ok",
      };
      const prunable = randomUUID();
      await storage.ensureDirectory(
        `repositories/${planted.orphanStorage}/${prunable}.git`,
      );
      const report = await runRepositoryMaintenance(
        {
          store: fakeStore({
            claimPrunableSnapshots: async () => [
              { snapshotId: prunable, storageId: planted.orphanStorage },
            ],
            existingStorageIds: async (ids) => new Set(ids),
            existingSnapshotIds: async (ids) => new Set(ids),
          }).store,
          storage,
          jobs: jobs([]),
          ownership: VERIFIED,
          processes,
        },
        OPTIONS,
      );
      expect(report.temporaryRemoved).toBe(0);
      expect(report.snapshotsPruned).toBe(0);
      expect(report.deferred).toBe(2);
      // Temporary clones get orphaned Git stopped first; snapshots are only checked.
      expect(checked).toContain(
        `stop:${join(storage.root, "repositories/tmp", planted.tmp)}`,
      );
      expect(checked).toContain(
        `status:${join(storage.root, "repositories", planted.orphanStorage, `${prunable}.git`)}`,
      );
      expect(await readdir(join(storage.root, "repositories/tmp"))).toEqual([
        planted.tmp,
      ]);
    },
  );

  it("keeps recently modified temporary clones until they are quiet", async () => {
    const planted = await plantDirectories();
    const base = {
      store: fakeStore().store,
      storage,
      jobs: jobs([]),
      ...GUARDS,
    };
    const fresh = await runRepositoryMaintenance(base, {
      ...OPTIONS,
      quietMs: 15_000,
    });
    expect(fresh.deferred).toBe(1);
    expect(await readdir(join(storage.root, "repositories/tmp"))).toEqual([
      planted.tmp,
    ]);
    const later = await runRepositoryMaintenance(
      { ...base, now: () => Date.now() + 16_000 },
      { ...OPTIONS, quietMs: 15_000 },
    );
    expect(later.temporaryRemoved).toBe(1);
    // Unreferenced storage is reported, never removed, however quiet it is.
    expect(later.unreferenced).toBe(1);
    expect(await readdir(join(storage.root, "repositories"))).toContain(
      planted.orphanStorage,
    );
  });
});

describe("repository deletion", () => {
  it("waits for verified storage ownership and idle processes before deleting", async () => {
    const storageId = randomUUID();
    await storage.ensureDirectory(
      `repositories/${storageId}/${randomUUID()}.git`,
    );
    const { store } = fakeStore({
      getDeletionTarget: async () => ({ storageId, deleting: true }),
    });
    await expect(
      runRepositoryDeletion(
        {
          store,
          storage,
          staleMs: 60_000,
          processes: IDLE_PROCESSES,
          ownership: async () => ({
            state: "unverified",
            reason: "marker_mismatch",
          }),
        },
        randomUUID(),
      ),
    ).rejects.toBeInstanceOf(StorageOwnershipError);
    await expect(
      runRepositoryDeletion(
        {
          store,
          storage,
          staleMs: 60_000,
          ownership: VERIFIED,
          processes: { ...IDLE_PROCESSES, status: async () => "busy" },
        },
        randomUUID(),
      ),
    ).rejects.toBeInstanceOf(DeletionBlockedError);
    expect(await readdir(join(storage.root, "repositories"))).toEqual([
      storageId,
    ]);
  });

  it("removes the repository's leftover temporary clones before its rows (review N-1)", async () => {
    const storageId = randomUUID();
    const ownImport = randomUUID();
    const otherImport = randomUUID();
    await storage.ensureDirectory(
      `repositories/${storageId}/${randomUUID()}.git`,
    );
    await storage.ensureDirectory(`repositories/tmp/${ownImport}.aaaa`);
    await storage.ensureDirectory(`repositories/tmp/${otherImport}.bbbb`);
    const deleted: string[] = [];
    const { store } = fakeStore({
      getDeletionTarget: async () => ({ storageId, deleting: true }),
      listImportIds: async () => [ownImport],
      deleteRepositoryRows: async (id) => {
        deleted.push(id);
        return "deleted";
      },
    });
    const repositoryId = randomUUID();
    const deps = {
      store,
      storage,
      staleMs: 60_000,
      ownership: VERIFIED,
      processes: IDLE_PROCESSES,
    };
    // A clone that changed recently defers the whole deletion; no rows are removed.
    await expect(
      runRepositoryDeletion(deps, repositoryId),
    ).rejects.toBeInstanceOf(DeletionBlockedError);
    expect(deleted).toEqual([]);
    expect(
      (await readdir(join(storage.root, "repositories/tmp"))).sort(),
    ).toEqual([`${ownImport}.aaaa`, `${otherImport}.bbbb`].sort());
    // A busy clone defers it too.
    await expect(
      runRepositoryDeletion(
        {
          ...deps,
          now: () => Date.now() + 60_000,
          processes: {
            ...IDLE_PROCESSES,
            stopGitProcesses: async () => "unknown",
          },
        },
        repositoryId,
      ),
    ).rejects.toBeInstanceOf(DeletionBlockedError);
    expect(deleted).toEqual([]);
    // Once quiet and idle, the repository's own clone goes first, then the rows.
    expect(
      await runRepositoryDeletion(
        { ...deps, now: () => Date.now() + 60_000 },
        repositoryId,
      ),
    ).toBe("deleted");
    expect(deleted).toEqual([repositoryId]);
    expect(await readdir(join(storage.root, "repositories/tmp"))).toEqual([
      `${otherImport}.bbbb`,
    ]);
  });

  it("waits while an import is running or a reader holds a lease", async () => {
    const { store } = fakeStore({
      getDeletionTarget: async () => ({
        storageId: randomUUID(),
        deleting: true,
      }),
      isDeletionBlocked: async () => true,
    });
    await expect(
      runRepositoryDeletion(
        { store, storage, staleMs: 60_000, ...GUARDS },
        randomUUID(),
      ),
    ).rejects.toBeInstanceOf(DeletionBlockedError);
  });

  it("removes storage before rows and is idempotent", async () => {
    const storageId = randomUUID();
    await storage.ensureDirectory(
      `repositories/${storageId}/${randomUUID()}.git`,
    );
    let deleted = false;
    const { store } = fakeStore({
      getDeletionTarget: async () =>
        deleted ? null : { storageId, deleting: true },
      deleteRepositoryRows: async () => {
        deleted = true;
        return "deleted";
      },
    });
    const id = randomUUID();
    expect(
      await runRepositoryDeletion(
        { store, storage, staleMs: 60_000, ...GUARDS },
        id,
      ),
    ).toBe("deleted");
    expect(await readdir(join(storage.root, "repositories"))).toEqual([]);
    expect(
      await runRepositoryDeletion(
        { store, storage, staleMs: 60_000, ...GUARDS },
        id,
      ),
    ).toBe("missing");
  });

  it("never deletes an active repository", async () => {
    const storageId = randomUUID();
    await storage.ensureDirectory(`repositories/${storageId}`);
    const { store } = fakeStore({
      getDeletionTarget: async () => ({ storageId, deleting: false }),
    });
    expect(
      await runRepositoryDeletion(
        { store, storage, staleMs: 60_000, ...GUARDS },
        randomUUID(),
      ),
    ).toBe("missing");
    expect(await readdir(join(storage.root, "repositories"))).toEqual([
      storageId,
    ]);
  });
});

describe("contained storage directory operations", () => {
  it("rejects traversal, symlinked parents and the storage root", async () => {
    await expect(storage.reserveDirectory("../escape")).rejects.toThrow();
    await expect(storage.removeDirectoryTree("")).rejects.toThrow();
    await expect(storage.removeDirectoryTree(".")).rejects.toThrow();
    const outside = await mkdtemp(join(tmpdir(), "ei-storage-outside-"));
    try {
      await symlink(outside, join(storage.root, "linked"));
      await expect(storage.reserveDirectory("linked/child")).rejects.toThrow();
      await expect(storage.removeDirectoryTree("linked")).rejects.toThrow();
      expect(await readdir(outside)).toEqual([]);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("promotes only into a path that does not exist yet", async () => {
    await storage.reserveDirectory("a/source");
    await storage.reserveDirectory("a/target");
    await expect(
      storage.promoteDirectory("a/source", "a/target"),
    ).rejects.toThrow();
    await expect(storage.reserveDirectory("a/source")).rejects.toThrow();
    await storage.promoteDirectory("a/source", "b/final");
    expect(await readdir(join(storage.root, "b"))).toEqual(["final"]);
  });
});
