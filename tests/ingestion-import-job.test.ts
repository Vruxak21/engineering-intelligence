import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLocalStorage,
  type LocalStorage,
} from "../packages/storage/src/index.ts";
import {
  createGitRunner,
  buildGitEnvironment,
} from "../packages/ingestion/src/git.ts";
import { ImportError } from "../packages/ingestion/src/errors.ts";
import {
  isPatchedGitVersion,
  parseGitVersion,
} from "../packages/ingestion/src/git-version.ts";
import {
  runRepositoryImport,
  snapshotDirectory,
  TEMPORARY_DIRECTORY,
  type ImportJobDependencies,
} from "../packages/ingestion/src/import-job.ts";
import {
  createGitFixture,
  findGitBinary,
  type GitFixture,
} from "./helpers/git-fixture.ts";
import { createFakeImportStore } from "./helpers/fake-import-store.ts";
import { removeTree } from "./helpers/remove-tree.ts";

const GIT = findGitBinary();
const NON_UTF8 = Buffer.from([0x62, 0x61, 0x64, 0xff, 0xfe, 0x2e, 0x74, 0x73]); // "bad\xff\xfe.ts"
const LATIN1_LOOKALIKE = Buffer.from("bad\\xff\\xfe.ts", "utf8"); // literal backslashes
const GITLINK_SHA = "1234567890abcdef1234567890abcdef12345678";
const SECRET = "API_TOKEN=synthetic-not-a-real-secret\n";

let fixture: GitFixture;
let dataRoot: string;
let storage: LocalStorage;
let gitHome: string;

function standardEntries() {
  return [
    {
      kind: "blob" as const,
      path: "src/index.ts",
      content: "export const answer = 42;\n",
    },
    { kind: "blob" as const, path: "README.md", content: "# Fixture\n" },
    { kind: "blob" as const, path: ".env", content: SECRET },
    {
      kind: "blob" as const,
      path: "keys/deploy.pem",
      content: "-----BEGIN KEY-----\n",
    },
    {
      kind: "blob" as const,
      path: "node_modules/pkg/index.js",
      content: "module.exports = 1;\n",
    },
    {
      kind: "blob" as const,
      path: "pnpm-lock.yaml",
      content: "lockfileVersion: 9\n",
    },
    {
      kind: "blob" as const,
      path: "assets/logo.png",
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    },
    {
      kind: "blob" as const,
      path: "data/blob.txt",
      content: Buffer.from([0x41, 0x00, 0x42]),
    },
    {
      kind: "blob" as const,
      path: "media/video.txt",
      content:
        "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 10\n",
    },
    { kind: "blob" as const, path: "big.txt", content: "x".repeat(4096) },
    { kind: "blob" as const, path: NON_UTF8, content: "// non-utf8 name\n" },
    {
      kind: "blob" as const,
      path: LATIN1_LOOKALIKE,
      content: "// lookalike\n",
    },
    {
      kind: "blob" as const,
      path: "scripts/run.sh",
      content: "#!/bin/sh\necho hi\n",
      mode: "100755" as const,
    },
    { kind: "symlink" as const, path: "link-to-etc", target: "/etc/passwd" },
    { kind: "gitlink" as const, path: "vendor-sub", commit: GITLINK_SHA },
  ];
}

function dependencies(
  store: ImportJobDependencies["store"],
  overrides: Partial<ImportJobDependencies> = {},
): ImportJobDependencies {
  return {
    store,
    git: createGitRunner({
      binary: GIT,
      homeDirectory: gitHome,
      allowFileRemotesForTests: true,
      allowUnpatchedGitForLocalFixtures: true,
    }),
    storage,
    verifyStorage: async () => true,
    workerId: "worker-a",
    limits: {
      cloneTimeoutMs: 60_000,
      maxCloneBytes: 64 * 1024 * 1024,
      minFreeBytes: 0,
      maxTreeEntries: 1000,
      maxTreePathBytes: 64 * 1024 * 1024,
      maxFileBytes: 1024,
    },
    remoteUrlFor: () => fixture.remoteUrl,
    heartbeatIntervalMs: 20,
    ...overrides,
  };
}

async function listTree(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    out.push(full);
    if (entry.isDirectory()) out.push(...(await listTree(full)));
  }
  return out;
}

/** Wraps cloneBare so it waits for the job's abort signal before running. */
function holdCloneUntilAborted(
  deps: ImportJobDependencies,
): ImportJobDependencies {
  return {
    ...deps,
    git: {
      ...deps.git,
      cloneBare: async (input) => {
        await new Promise<void>((resolve) => {
          if (input.signal?.aborted) return resolve();
          input.signal?.addEventListener("abort", () => resolve(), {
            once: true,
          });
          setTimeout(resolve, 10_000);
        });
        return deps.git.cloneBare(input);
      },
    },
  };
}

async function temporaryEntries() {
  return readdir(join(storage.root, TEMPORARY_DIRECTORY)).catch(() => []);
}

beforeEach(async () => {
  fixture = await createGitFixture();
  dataRoot = await mkdtemp(join(tmpdir(), "ei-import-data-"));
  storage = await createLocalStorage(dataRoot);
  gitHome = await storage.ensureDirectory("repositories/git-home");
});

afterEach(async () => {
  await rm(fixture.root, { recursive: true, force: true });
  await removeTree(dataRoot);
});

describe("repository import job (local fixtures, real Git)", () => {
  it("publishes a snapshot and classifies every entry, including non-UTF-8 paths and gitlinks", async () => {
    const commitSha = fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "succeeded", unchanged: false });
    expect(fake.state.import.status).toBe("succeeded");
    expect(fake.state.metadata.defaultBranch).toBe("main");

    const [snapshotId, snapshot] = [...fake.state.snapshots.entries()][0]!;
    expect(snapshot.status).toBe("published");
    expect(snapshot.commitSha).toBe(commitSha);
    // F-04: final counters are written even though this import beats the 1 s heartbeat.
    expect(fake.state.import.filesDiscovered).toBe(snapshot.files.length);
    const packs = execFileSync("find", [
      join(
        dataRoot,
        snapshotDirectory(fake.storageId, snapshotId),
        "objects",
        "pack",
      ),
      "-name",
      "*.pack",
      "-type",
      "f",
    ])
      .toString()
      .trim()
      .split("\n");
    const packTotal = (
      await Promise.all(packs.map((path) => stat(path)))
    ).reduce((total, info) => total + info.size, 0);
    expect(packTotal).toBeGreaterThan(0);
    expect(fake.state.import.receivedBytes).toBe(packTotal);
    const byPath = new Map(
      snapshot.files.map((file) => [file.displayPath, file]),
    );
    const reason = (path: string) =>
      byPath.get(path)?.exclusionReason ?? "included";

    expect(reason("src/index.ts")).toBe("included");
    expect(byPath.get("src/index.ts")?.language).toBe("typescript");
    expect(reason("README.md")).toBe("included");
    expect(reason("scripts/run.sh")).toBe("included");
    expect(reason(".env")).toBe("sensitive");
    expect(reason("keys/deploy.pem")).toBe("sensitive");
    expect(reason("node_modules/pkg/index.js")).toBe("vendored_or_generated");
    expect(reason("pnpm-lock.yaml")).toBe("lockfile_or_minified");
    expect(reason("assets/logo.png")).toBe("binary_extension");
    expect(reason("data/blob.txt")).toBe("binary_content");
    expect(reason("media/video.txt")).toBe("lfs_pointer");
    expect(reason("big.txt")).toBe("too_large");
    expect(reason("link-to-etc")).toBe("symlink");

    // Gitlink: recorded as a submodule entry without a size, never read as a blob.
    const gitlink = byPath.get("vendor-sub")!;
    expect(gitlink.objectType).toBe("commit");
    expect(gitlink.mode).toBe("160000");
    expect(gitlink.objectSha).toBe(GITLINK_SHA);
    expect(gitlink.sizeBytes).toBeNull();
    expect(gitlink.exclusionReason).toBe("submodule");

    // Non-UTF-8 path: raw bytes preserved, display escaped, no collision with a path whose
    // literal text equals the escaped form.
    const nonUtf8 = snapshot.files.find((file) =>
      file.pathBytes.equals(NON_UTF8),
    )!;
    const lookalike = snapshot.files.find((file) =>
      file.pathBytes.equals(LATIN1_LOOKALIKE),
    )!;
    expect(nonUtf8.pathUtf8).toBe(false);
    expect(nonUtf8.displayPath).toBe("bad\\xff\\xfe.ts");
    expect(nonUtf8.displayPath).not.toContain("�");
    expect(nonUtf8.exclusionReason).toBe("invalid_path");
    expect(lookalike.pathUtf8).toBe(true);
    // A literal backslash is unsafe, and its display form is escaped so it cannot be
    // mistaken for the non-UTF-8 path above.
    expect(lookalike.exclusionReason).toBe("invalid_path");
    expect(lookalike.displayPath).toBe("bad\\\\xff\\\\xfe.ts");
    expect(lookalike.displayPath).not.toBe(nonUtf8.displayPath);
    expect(lookalike.pathSha256.equals(nonUtf8.pathSha256)).toBe(false);
    expect(
      new Set(snapshot.files.map((file) => file.pathSha256.toString("hex")))
        .size,
    ).toBe(snapshot.files.length);
    expect(snapshot.files.map((file) => file.ordinal)).toEqual(
      snapshot.files.map((_, index) => index),
    );

    // Bare clone storage is private to the owner because it contains excluded blobs.
    const directory = join(
      storage.root,
      snapshotDirectory(fake.storageId, snapshotId),
    );
    for (const path of [directory, ...(await listTree(directory))]) {
      const info = await stat(path);
      expect(info.mode & 0o077, path).toBe(0);
    }
    // Excluded secrets are not in snapshot_files as included content but ARE present in the
    // bare clone's object store; this is the documented residual exposure.
    const envSha = byPath.get(".env")!.objectSha!;
    expect(() =>
      execFileSync(GIT, [`--git-dir=${directory}`, "cat-file", "-e", envSha], {
        env: {
          PATH: "/usr/bin:/bin",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      }),
    ).not.toThrow();
    // No working tree, no hooks directory content was created.
    expect(await readdir(directory)).not.toContain("index");
    expect(await temporaryEntries()).toEqual([]);
  });

  it("short-circuits as unchanged when the commit and rules version already match", async () => {
    const commitSha = fixture.commit(standardEntries());
    const current = "00000000-0000-4000-8000-000000000001";
    const fake = createFakeImportStore({
      currentSnapshot: { id: current, commitSha, rulesVersion: 1 },
    });
    // The current snapshot's storage is present (a real bare repository).
    const directory = join(
      dataRoot,
      snapshotDirectory(fake.storageId, current),
    );
    execFileSync(GIT, ["init", "--bare", "--quiet", directory]);
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "succeeded", unchanged: true });
    expect(fake.state.snapshots.size).toBe(0);
  });

  it("rebuilds the snapshot when the current snapshot's storage is missing (review A-3)", async () => {
    const commitSha = fixture.commit(standardEntries());
    const current = "00000000-0000-4000-8000-000000000002";
    const fake = createFakeImportStore({
      currentSnapshot: { id: current, commitSha, rulesVersion: 1 },
    });
    const events: string[] = [];
    // A directory that exists but is not a Git repository counts as missing too.
    await storage.ensureDirectory(snapshotDirectory(fake.storageId, current));
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        onEvent: (event) => events.push(String(event.event)),
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "succeeded", unchanged: false });
    expect(events).toContain("snapshot_storage_missing");
    const [snapshotId, snapshot] = [...fake.state.snapshots.entries()][0]!;
    expect(snapshot.status).toBe("published");
    expect(snapshot.commitSha).toBe(commitSha);
    await stat(join(dataRoot, snapshotDirectory(fake.storageId, snapshotId)));
  });

  it("keeps a snapshot whose publication committed even though the call failed (review A-3)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    fake.state.publishThrowsAfterCommit = true;
    const events: Record<string, unknown>[] = [];
    const result = await runRepositoryImport(
      dependencies(fake.store, { onEvent: (event) => events.push(event) }),
      fake.importId,
    );
    // The failure is reported, but the published snapshot and its storage survive.
    expect(result.outcome).not.toBe("succeeded");
    const [snapshotId, snapshot] = [...fake.state.snapshots.entries()][0]!;
    expect(snapshot.status).toBe("published");
    await stat(join(dataRoot, snapshotDirectory(fake.storageId, snapshotId)));
    expect(events).toContainEqual({
      event: "snapshot_kept_after_error",
      state: "published",
    });
    expect(await temporaryEntries()).toEqual([]);
  });

  it("stops cat-file and buffers nothing more on unexpected output (follow-up review)", async () => {
    const commitSha = fixture.commit(standardEntries());
    const blobs = fixture
      .git(["ls-tree", "-r", commitSha])
      .toString()
      .split("\n")
      .filter((line) => line.includes(" blob "))
      .map((line) => line.split(/\s+/)[2]!);
    expect(blobs.length).toBeGreaterThan(0);
    const git = dependencies(createFakeImportStore().store).git;
    let classified = 0;
    // A commit object yields a "commit" header, which is a protocol error.
    await expect(
      git.classifyBlobs(
        fixture.bareDirectory,
        [commitSha, ...blobs],
        () => {
          classified += 1;
          return null;
        },
        { timeoutMs: 30_000 },
      ),
    ).rejects.toMatchObject({ code: "integrity_failed" });
    expect(classified).toBe(0);
    // Well-formed requests still classify every blob.
    const results = await git.classifyBlobs(
      fixture.bareDirectory,
      blobs,
      (prefix) => prefix.length,
      { timeoutMs: 30_000 },
    );
    expect(results.size).toBe(new Set(blobs).size);
  });

  it("removes nothing after a publication error even while the snapshot still reads as staging", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    // The COMMIT may still complete on the server after the client saw the error.
    fake.state.publishThrowsBeforeVisible = true;
    const events: Record<string, unknown>[] = [];
    await runRepositoryImport(
      dependencies(fake.store, { onEvent: (event) => events.push(event) }),
      fake.importId,
    );
    const [snapshotId, snapshot] = [...fake.state.snapshots.entries()][0]!;
    expect(snapshot.status).toBe("staging");
    await stat(join(dataRoot, snapshotDirectory(fake.storageId, snapshotId)));
    expect(events).toContainEqual({
      event: "snapshot_kept_after_error",
      state: "staging",
    });
    expect(await temporaryEntries()).toEqual([]);
  });

  it("keeps the staged snapshot when its state cannot be read after a publication error (review A-3)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    fake.state.publishThrowsAfterCommit = true;
    fake.state.snapshotStateUnavailable = true;
    await runRepositoryImport(dependencies(fake.store), fake.importId);
    const [snapshotId] = [...fake.state.snapshots.keys()];
    // Nothing is deleted on uncertainty; maintenance decides later from the row's state.
    expect(fake.state.snapshots.has(snapshotId!)).toBe(true);
    await stat(join(dataRoot, snapshotDirectory(fake.storageId, snapshotId!)));
  });

  it("stops discovery at the cumulative path-byte limit (review A-4)", async () => {
    fixture.commit(
      Array.from({ length: 20 }, (_, index) => ({
        kind: "blob" as const,
        path: `${"d".repeat(60)}-${index}.ts`,
        content: "x\n",
      })),
    );
    const fake = createFakeImportStore();
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        limits: {
          cloneTimeoutMs: 60_000,
          maxCloneBytes: 64 * 1024 * 1024,
          minFreeBytes: 0,
          maxTreeEntries: 1000,
          maxTreePathBytes: 600,
          maxFileBytes: 1024,
        },
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "too_many_files" });
    expect(fake.state.snapshots.size).toBe(0);
    expect(await temporaryEntries()).toEqual([]);
  });

  it("stops a clone when free space falls below the floor while cloning (review A-5)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    let checks = 0;
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        limits: {
          cloneTimeoutMs: 60_000,
          maxCloneBytes: 64 * 1024 * 1024,
          minFreeBytes: 1000,
          maxTreeEntries: 1000,
          maxTreePathBytes: 64 * 1024 * 1024,
          maxFileBytes: 1024,
        },
        // Enough space at the start check, none afterwards.
        freeBytesOf: async () => (checks++ === 0 ? 10_000 : 0),
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "disk_space" });
    expect(await temporaryEntries()).toEqual([]);
  });

  it("claims with a fresh fencing token per attempt (review B-1)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const tokens: string[] = [];
    const claim = fake.store.claimImport.bind(fake.store);
    fake.store.claimImport = async (id, token) => {
      tokens.push(token);
      return claim(id, token);
    };
    await runRepositoryImport(dependencies(fake.store), fake.importId);
    fake.state.import.status = "queued";
    await runRepositoryImport(dependencies(fake.store), fake.importId);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toMatch(/^worker-a:[0-9a-f]{16}$/);
    expect(tokens[1]).not.toBe(tokens[0]);
  });

  it("ends as cancelled, not lost, when a cancellation refuses a fenced write (review B-6)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const update = fake.store.updateRepositoryMetadata.bind(fake.store);
    fake.store.updateRepositoryMetadata = async (...args) => {
      fake.state.import.status = "cancel_requested";
      return update(...args);
    };
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "cancelled" });
    expect(fake.state.import.status).toBe("cancelled");
  });

  it("ignores duplicate or stale deliveries (claim is compare-and-set)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    await runRepositoryImport(dependencies(fake.store), fake.importId);
    const again = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(again).toEqual({ outcome: "skipped" });
  });

  it("cancels during cloning, removing temporary data and staging rows", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    fake.state.onProgress = (phase) => {
      if (phase === "cloning") fake.state.import.status = "cancel_requested";
    };
    const result = await runRepositoryImport(
      holdCloneUntilAborted(dependencies(fake.store)),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "cancelled" });
    expect(fake.state.import.status).toBe("cancelled");
    expect(fake.state.snapshots.size).toBe(0);
    expect(await temporaryEntries()).toEqual([]);
  });

  it("reports cancellation that arrives just before publication", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    fake.state.beforePublish = () => {
      fake.state.import.status = "cancel_requested";
    };
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "cancelled" });
    expect(fake.state.import.status).toBe("cancelled");
    expect(fake.state.snapshots.size).toBe(0);
    expect(
      await readdir(join(storage.root, "repositories", fake.storageId)),
    ).toEqual([]);
  });

  it("removes its snapshot when the repository is deleted during publication", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    fake.state.beforePublish = () => {
      fake.state.lifecycle = "deleting";
    };
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "cancelled" });
    expect(fake.state.snapshots.size).toBe(0);
    expect(
      await readdir(join(storage.root, "repositories", fake.storageId)),
    ).toEqual([]);
  });

  it("stops without writing results when another worker took over the import", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    fake.state.beforePublish = () => {
      fake.state.import.workerId = "worker-b";
    };
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "lost" });
    expect(fake.state.import.outcome).toBeNull();
    expect(fake.state.snapshots.size).toBe(0);
    expect(
      await readdir(join(storage.root, "repositories", fake.storageId)),
    ).toEqual([]);
  });

  it("requeues without using an attempt when the worker shuts down mid-import", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const shutdown = new AbortController();
    fake.state.onProgress = (phase) => {
      if (phase === "cloning") shutdown.abort();
    };
    const result = await runRepositoryImport(
      holdCloneUntilAborted(
        dependencies(fake.store, { shutdownSignal: shutdown.signal }),
      ),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "interrupted" });
    expect(fake.state.import.status).toBe("queued");
    expect(fake.state.import.freeRequeues).toBe(1);
    expect(fake.state.import.consumedRequeues).toBe(0);
    expect(fake.state.import.attempt).toBe(0);
    expect(await temporaryEntries()).toEqual([]);
  });

  it("gives an interrupted import back before a slow clean-up (review DB-3)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const shutdown = new AbortController();
    const events: string[] = [];
    fake.state.onProgress = (phase) => {
      if (phase === "cloning") shutdown.abort();
    };
    let finishCleanup = () => undefined as void;
    const cleanupHeld = new Promise<void>((done) => (finishCleanup = done));
    let handedOver = () => undefined as void;
    const handover = new Promise<void>((done) => (handedOver = done));
    const deps = holdCloneUntilAborted(
      dependencies(fake.store, {
        shutdownSignal: shutdown.signal,
        onInterrupted: async (importId) => {
          expect(importId).toBe(fake.importId);
          events.push("handed over");
          handedOver();
        },
      }),
    );
    const running = runRepositoryImport(
      {
        ...deps,
        storage: new Proxy(deps.storage, {
          get(target, key) {
            if (key === "removeDirectoryTree")
              return async (relative: string) => {
                events.push("cleaning");
                await cleanupHeld;
                return target.removeDirectoryTree(relative);
              };
            const value = Reflect.get(target, key) as unknown;
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      },
      fake.importId,
    );
    await handover;
    // The clean-up has not finished, yet the next worker can already claim the import, with
    // the attempt given back. A worker killed now loses nothing.
    expect(fake.state.import).toMatchObject({
      status: "queued",
      attempt: 0,
      freeRequeues: 1,
      consumedRequeues: 0,
    });
    const next = await fake.store.claimImport(fake.importId, "next-worker");
    expect(next?.attempt).toBe(1);
    finishCleanup();
    expect(await running).toEqual({ outcome: "interrupted" });
    expect(events[0]).toBe("handed over");
    // The old attempt's unwinding did not disturb the new owner.
    expect(fake.state.import).toMatchObject({
      status: "running",
      workerId: "next-worker",
    });
    expect(await temporaryEntries()).toEqual([]);
  });

  it("requeues after the clean-up when the database refused the first try (review DB-3)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const shutdown = new AbortController();
    fake.state.onProgress = (phase) => {
      if (phase === "cloning") shutdown.abort();
    };
    let tries = 0;
    const store: typeof fake.store = {
      ...fake.store,
      requeueImport: async (...args) => {
        tries += 1;
        if (tries === 1) throw new Error("connection lost");
        return fake.store.requeueImport(...args);
      },
    };
    const result = await runRepositoryImport(
      holdCloneUntilAborted(
        dependencies(store, { shutdownSignal: shutdown.signal }),
      ),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "interrupted" });
    expect(tries).toBe(2);
    expect(fake.state.import).toMatchObject({ status: "queued", attempt: 0 });
  });

  it("finishes as cancelled when cancellation races a shutdown requeue", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const shutdown = new AbortController();
    fake.state.onProgress = (phase) => {
      if (phase === "cloning") {
        fake.state.import.status = "cancel_requested";
        shutdown.abort();
      }
    };
    const result = await runRepositoryImport(
      holdCloneUntilAborted(
        dependencies(fake.store, { shutdownSignal: shutdown.signal }),
      ),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "cancelled" });
    expect(fake.state.import.status).toBe("cancelled");
  });

  it.each([
    ["too_large", { maxCloneBytes: 1 }],
    ["too_many_files", { maxTreeEntries: 3 }],
    ["disk_space", { minFreeBytes: Number.MAX_SAFE_INTEGER }],
  ] as const)("fails permanently with %s", async (code, limits) => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    const base = dependencies(fake.store);
    const result = await runRepositoryImport(
      { ...base, limits: { ...base.limits, ...limits } },
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code });
    expect(fake.state.import.errorCode).toBe(code);
    expect(fake.state.snapshots.size).toBe(0);
    expect(await temporaryEntries()).toEqual([]);
  });

  it("fails an empty repository with a clear code", async () => {
    const fake = createFakeImportStore();
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "empty_repository" });
  });

  it("fails without touching storage when storage ownership is not verified (F-03)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    let remoteContacted = false;
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        verifyStorage: async () => false,
        remoteUrlFor: () => {
          remoteContacted = true;
          return fixture.remoteUrl;
        },
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "storage_unverified" });
    expect(remoteContacted).toBe(false);
    expect(fake.state.snapshots.size).toBe(0);
    expect(
      await readdir(join(dataRoot, TEMPORARY_DIRECTORY)).catch(() => []),
    ).toEqual([]);
  });

  it("rejects a repository larger than the limit from metadata before cloning", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore();
    let cloned = false;
    const base = dependencies(fake.store);
    const result = await runRepositoryImport(
      {
        ...base,
        git: {
          ...base.git,
          cloneBare: async () => {
            cloned = true;
          },
        },
        fetchMetadata: async () => ({
          status: "ok",
          metadata: {
            description: "d",
            archived: false,
            sizeKb: 10_000_000,
            defaultBranch: "main",
            visibility: "public",
          },
        }),
      },
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "too_large" });
    expect(cloned).toBe(false);
  });

  it("retries transient failures until the attempt limit, then fails", async () => {
    const failing = (attempt: number, maxAttempts: number) => {
      const fake = createFakeImportStore({ attempt, maxAttempts });
      const base = dependencies(fake.store);
      return {
        fake,
        deps: {
          ...base,
          git: {
            ...base.git,
            lsRemoteHead: async () => {
              throw new ImportError("network");
            },
          },
        },
      };
    };
    const first = failing(1, 3);
    expect(await runRepositoryImport(first.deps, first.fake.importId)).toEqual({
      outcome: "requeued",
      code: "network",
    });
    expect(first.fake.state.import.status).toBe("queued");
    expect(first.fake.state.import.consumedRequeues).toBe(1);

    const last = failing(3, 3);
    expect(await runRepositoryImport(last.deps, last.fake.importId)).toEqual({
      outcome: "failed",
      code: "network",
    });
  });
});

describe("Git runner isolation", () => {
  it("never inherits ambient Git, proxy or credential configuration", async () => {
    const saved = { ...process.env };
    try {
      process.env.GIT_CONFIG_PARAMETERS =
        "'url.file:///nonexistent/.insteadOf'='file://'";
      process.env.GIT_DIR = "/nonexistent";
      process.env.HTTPS_PROXY = "http://127.0.0.1:9";
      process.env.GIT_SSH_COMMAND = "touch /tmp/should-not-run";
      const environment = buildGitEnvironment({
        binary: GIT,
        homeDirectory: gitHome,
      });
      for (const key of [
        "GIT_CONFIG_PARAMETERS",
        "GIT_DIR",
        "HTTPS_PROXY",
        "GIT_SSH_COMMAND",
        "SSH_AUTH_SOCK",
      ])
        expect(environment[key], key).toBeUndefined();
      expect(environment.GIT_CONFIG_GLOBAL).toBe("/dev/null");
      expect(environment.GIT_CONFIG_NOSYSTEM).toBe("1");
      expect(environment.GIT_TERMINAL_PROMPT).toBe("0");
      expect(environment.GIT_ALLOW_PROTOCOL).toBe("https");

      fixture.commit(standardEntries());
      const fake = createFakeImportStore();
      const result = await runRepositoryImport(
        dependencies(fake.store),
        fake.importId,
      );
      expect(result.outcome).toBe("succeeded");
    } finally {
      process.env = saved;
    }
  });

  it("passes only an explicitly configured proxy", () => {
    const environment = buildGitEnvironment({
      binary: GIT,
      homeDirectory: gitHome,
      httpsProxy: "http://127.0.0.1:3128",
    });
    expect(environment.HTTPS_PROXY).toBe("http://127.0.0.1:3128");
  });

  it("enforces the patched Git version policy on the real binary", async () => {
    const versionText = execFileSync(GIT, ["--version"]).toString();
    const patched = isPatchedGitVersion(parseGitVersion(versionText)!);
    const runner = createGitRunner({ binary: GIT, homeDirectory: gitHome });
    if (patched) await expect(runner.checkVersion()).resolves.toBeTruthy();
    else
      await expect(runner.checkVersion()).rejects.toMatchObject({
        code: "git_unsupported",
      });
  });

  it("only allows skipping the version gate together with local fixture remotes", () => {
    expect(() =>
      createGitRunner({
        binary: GIT,
        homeDirectory: gitHome,
        allowUnpatchedGitForLocalFixtures: true,
      }),
    ).toThrow();
    expect(() =>
      createGitRunner({ binary: "git", homeDirectory: gitHome }),
    ).toThrow();
  });

  it("refuses non-canonical remotes in production mode", async () => {
    fixture.commit(standardEntries());
    const runner = createGitRunner({ binary: GIT, homeDirectory: gitHome });
    for (const remote of [
      fixture.remoteUrl,
      "https://github.com/octo/repo",
      "ext::sh -c id",
      "--upload-pack=id",
    ])
      await expect(runner.lsRemoteHead(remote)).rejects.toThrow(
        "non-canonical",
      );
  });
});

describe("ING-002 private repository imports", () => {
  const CONNECTION = "22222222-2222-4222-8222-222222222222";
  // Test-only token-shaped string; not a real credential.
  const TOKEN = `github_pat_${"J0b5".repeat(20)}`;

  it("never fetches a disconnected private repository anonymously", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore({
      access: { mode: "connection", connectionId: null },
    });
    let gitCalls = 0;
    const base = dependencies(fake.store);
    const result = await runRepositoryImport(
      {
        ...base,
        git: {
          ...base.git,
          lsRemoteHead: async (...args) => {
            gitCalls += 1;
            return base.git.lsRemoteHead(...args);
          },
        },
        resolveCredential: async () => ({ token: TOKEN }),
      },
      fake.importId,
    );
    expect(result.outcome).toBe("failed");
    expect(fake.state.import.errorCode).toBe("connection_missing");
    expect(gitCalls).toBe(0);
  });

  it("refuses a private import when no credential resolver is configured", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore({
      access: { mode: "connection", connectionId: CONNECTION },
    });
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result.outcome).toBe("failed");
    expect(fake.state.import.errorCode).toBe("credential_unavailable");
  });

  it("passes the resolved credential to every GitHub call", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore({
      access: { mode: "connection", connectionId: CONNECTION },
    });
    const base = dependencies(fake.store);
    const seen: string[] = [];
    const result = await runRepositoryImport(
      {
        ...base,
        git: {
          ...base.git,
          lsRemoteHead: async (url, options = {}) => {
            seen.push(`ls:${options.auth?.token === TOKEN}`);
            // The local fixture remote needs no credentials.
            return base.git.lsRemoteHead(url, { ...options, auth: undefined });
          },
          cloneBare: async (input) => {
            seen.push(`clone:${input.auth?.token === TOKEN}`);
            return base.git.cloneBare({ ...input, auth: undefined });
          },
        },
        fetchMetadata: async (_owner, _repo, _signal, auth) => {
          seen.push(`metadata:${auth?.token === TOKEN}`);
          return { status: "unavailable", reason: "network" };
        },
        resolveCredential: async (id) => {
          seen.push(`resolve:${id}`);
          return { token: TOKEN };
        },
      },
      fake.importId,
    );
    expect(result).toEqual({ outcome: "succeeded", unchanged: false });
    expect(seen).toEqual([
      `resolve:${CONNECTION}`,
      "ls:true",
      "metadata:true",
      "clone:true",
    ]);
  });

  it("reports a rejected token to the connection store, without the token", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore({
      access: { mode: "connection", connectionId: CONNECTION },
    });
    const base = dependencies(fake.store);
    const rejected: string[] = [];
    const events: string[] = [];
    const result = await runRepositoryImport(
      {
        ...base,
        git: {
          ...base.git,
          lsRemoteHead: async () => {
            throw new ImportError("credential_invalid");
          },
        },
        resolveCredential: async () => ({ token: TOKEN, tokenVersion: 3 }),
        onCredentialRejected: async (id, version) => {
          rejected.push(`${id}@${version}`);
        },
        onEvent: (event) => events.push(JSON.stringify(event)),
      },
      fake.importId,
    );
    expect(result.outcome).toBe("failed");
    expect(fake.state.import.errorCode).toBe("credential_invalid");
    // R-04: the rejection carries the token version the attempt used.
    expect(rejected).toEqual([`${CONNECTION}@3`]);
    expect(events.join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(fake.state)).not.toContain(TOKEN);
  });

  it("does not report a rejected token once the import is no longer its own (R-04)", async () => {
    fixture.commit(standardEntries());
    const fake = createFakeImportStore({
      access: { mode: "connection", connectionId: CONNECTION },
    });
    const base = dependencies(fake.store);
    const rejected: string[] = [];
    const result = await runRepositoryImport(
      {
        ...base,
        git: {
          ...base.git,
          lsRemoteHead: async () => {
            // Maintenance reassigned the stalled import before the 401 arrived.
            fake.state.import.workerId = "another-worker";
            throw new ImportError("credential_invalid");
          },
        },
        resolveCredential: async () => ({ token: TOKEN, tokenVersion: 3 }),
        onCredentialRejected: async (id, version) => {
          rejected.push(`${id}@${version}`);
        },
      },
      fake.importId,
    );
    expect(result.outcome).toBe("lost");
    expect(rejected).toEqual([]);
  });
});
