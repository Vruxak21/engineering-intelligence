import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createLocalStorage,
  type LocalStorage,
} from "../packages/storage/src/index.ts";
import { createGitRunner } from "../packages/ingestion/src/git.ts";
import {
  runRepositoryImport,
  snapshotDirectory,
  TEMPORARY_DIRECTORY,
  type ImportJobDependencies,
} from "../packages/ingestion/src/import-job.ts";
import { exclusionPatternsDigest } from "../packages/ingestion/src/exclusion-patterns.ts";
import { createLocalSourceAccess } from "../packages/ingestion/src/local-source.ts";
import {
  listArchive,
  previewDigestOf,
  sha256OfFile,
} from "../packages/ingestion/src/source-import.ts";
import {
  runSourceInspection,
  uploadPath,
} from "../packages/ingestion/src/source-inspection.ts";
import { createFakeImportStore } from "./helpers/fake-import-store.ts";
import { buildZip, S_IFLNK } from "./helpers/zip-fixture.ts";
import { removeTree } from "./helpers/remove-tree.ts";

/**
 * ING-003: archive and folder imports through the shared import job, with real Git as the
 * object store and an in-memory store. Set TEST_GIT_BINARY to a patched Git.
 */
const GIT = process.env.TEST_GIT_BINARY || "/usr/bin/git";
let dataRoot: string;
let storage: LocalStorage;
let gitHome: string;

beforeEach(async () => {
  dataRoot = realpathSync(await mkdtemp(join(tmpdir(), "ing003-source-")));
  storage = await createLocalStorage(join(dataRoot, "data"));
  gitHome = await storage.ensureDirectory("repositories/git-home");
  await storage.ensureDirectory(TEMPORARY_DIRECTORY);
});
afterEach(async () => {
  await removeTree(dataRoot);
});

function git() {
  return createGitRunner({
    binary: GIT,
    homeDirectory: gitHome,
    allowFileRemotesForTests: true,
    allowUnpatchedGitForLocalFixtures: true,
  });
}

function dependencies(
  store: ImportJobDependencies["store"],
  overrides: Partial<ImportJobDependencies> = {},
): ImportJobDependencies {
  return {
    store,
    git: git(),
    storage,
    verifyStorage: async () => true,
    workerId: "worker-a",
    limits: {
      cloneTimeoutMs: 60_000,
      maxCloneBytes: 64 * 1024 * 1024,
      minFreeBytes: 0,
      maxTreeEntries: 1000,
      maxTreePathBytes: 1024 * 1024,
      maxFileBytes: 1024,
      maxSourceBytes: 1024 * 1024,
    },
    heartbeatIntervalMs: 20,
    ...overrides,
  };
}

const ARCHIVE_ENTRIES = [
  { name: "src/", mode: 0o040755 },
  { name: "src/index.ts", data: "export const answer = 42;\n" },
  { name: "src/util.ts", data: "export const util = true;\n" },
  { name: ".env", data: "SECRET=do-not-store\n" },
  { name: "node_modules/pkg/index.js", data: "module.exports = 1;\n" },
  { name: "data/blob.txt", data: Buffer.from([0x41, 0x00, 0x42]) },
  { name: "big.txt", data: "x".repeat(4096) },
  { name: "link", data: "/etc/passwd", mode: S_IFLNK | 0o777 },
  { name: ".git/config", data: "[core]\n\tfsmonitor = /bin/echo\n" },
  { name: "run.sh", data: "#!/bin/sh\n", mode: 0o100755 },
  { name: "docs/notes.md", data: "# notes\n" },
];

async function placeArchive(sourceId: string, entries = ARCHIVE_ENTRIES) {
  const path = await uploadPath(storage, sourceId);
  await writeFile(path, buildZip(entries), { mode: 0o600 });
  return { path, sha256: await sha256OfFile(path) };
}

function gitIn(gitDir: string, ...args: string[]) {
  return execFileSync(GIT, [`--git-dir=${gitDir}`, ...args], {
    env: {
      PATH: "/usr/bin:/bin",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  }).toString("utf8");
}

describe("ING-003 archive import", () => {
  it("publishes a source-only snapshot with no commit, storing only included content", async () => {
    const sourceId = crypto.randomUUID();
    const { sha256 } = await placeArchive(sourceId);
    const fake = createFakeImportStore({
      provider: "archive",
      owner: undefined,
      sourceId,
      exclusionPatterns: ["docs/"],
    });
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        uploadPathFor: (id) => uploadPath(storage, id),
        uploadSha256For: async () => sha256,
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "succeeded", unchanged: false });
    const [snapshotId, snapshot] = [...fake.state.snapshots.entries()][0]!;
    expect(snapshot.history).toBe("none");
    expect(snapshot.commitSha).toBeNull();
    expect(snapshot.refName).toBeNull();
    expect(snapshot.treeSha).toMatch(/^[0-9a-f]{40}$/);
    expect(
      snapshot.exclusionsDigest!.equals(exclusionPatternsDigest(["docs/"])),
    ).toBe(true);
    const byPath = new Map(
      snapshot.files.map((file) => [file.displayPath, file]),
    );
    expect(byPath.get("src/index.ts")).toMatchObject({ included: true });
    expect(byPath.get("run.sh")).toMatchObject({
      included: true,
      mode: "100755",
    });
    expect(byPath.get(".env")).toMatchObject({
      included: false,
      exclusionReason: "sensitive",
      objectSha: null,
    });
    expect(byPath.get("node_modules/pkg/index.js")).toMatchObject({
      exclusionReason: "vendored_or_generated",
    });
    expect(byPath.get("data/blob.txt")).toMatchObject({
      exclusionReason: "binary_content",
      objectSha: null,
    });
    expect(byPath.get("big.txt")).toMatchObject({
      exclusionReason: "too_large",
    });
    expect(byPath.get("link")).toMatchObject({
      exclusionReason: "symlink",
      mode: "120000",
    });
    expect(byPath.get(".git/config")).toMatchObject({
      exclusionReason: "vcs_metadata",
    });
    expect(byPath.get("docs/notes.md")).toMatchObject({
      exclusionReason: "user_excluded",
    });

    const store = await storage.resolveDirectory(
      snapshotDirectory(fake.storageId, snapshotId),
    );
    expect(gitIn(store, "rev-parse", "refs/revfolio/snapshot").trim()).toBe(
      snapshot.treeSha,
    );
    const objects = gitIn(
      store,
      "cat-file",
      "--batch-all-objects",
      "--batch-check",
    );
    expect(objects).not.toMatch(/ commit /);
    // Q5: excluded content (the secret, the binary) is nowhere in the object store.
    const all = gitIn(store, "cat-file", "--batch-all-objects", "--batch");
    expect(all).not.toContain("do-not-store");
    expect(all).not.toContain("fsmonitor");
    expect(all).toContain("answer = 42");
    expect(
      await readdir(await storage.resolveDirectory(TEMPORARY_DIRECTORY)),
    ).toEqual([]);
  });

  it("refuses an archive that is not the one received", async () => {
    const sourceId = crypto.randomUUID();
    await placeArchive(sourceId);
    const fake = createFakeImportStore({
      provider: "archive",
      sourceId,
      maxAttempts: 1,
    });
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        uploadPathFor: (id) => uploadPath(storage, id),
        uploadSha256For: async () => Buffer.alloc(32),
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "upload_missing" });
    expect(fake.state.snapshots.size).toBe(0);
  });

  it("fails hostile archives without publishing anything", async () => {
    const sourceId = crypto.randomUUID();
    const path = await uploadPath(storage, sourceId);
    await writeFile(path, buildZip([{ name: "../escape.txt", data: "x" }]));
    const sha256 = await sha256OfFile(path);
    const fake = createFakeImportStore({
      provider: "archive",
      sourceId,
      maxAttempts: 1,
    });
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        uploadPathFor: (id) => uploadPath(storage, id),
        uploadSha256For: async () => sha256,
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "archive_ambiguous" });
    expect(fake.state.snapshots.size).toBe(0);
  });

  it("reuses the current snapshot when nothing changed, and records preview drift", async () => {
    const sourceId = crypto.randomUUID();
    const { sha256, path } = await placeArchive(sourceId);
    const first = createFakeImportStore({ provider: "archive", sourceId });
    const deps = dependencies(first.store, {
      uploadPathFor: (id) => uploadPath(storage, id),
      uploadSha256For: async () => sha256,
    });
    await runRepositoryImport(deps, first.importId);
    const current = first.state.currentSnapshot!;

    // The preview was computed with other patterns: published content differs from it.
    const { entries, archive } = await listArchive(
      path,
      {
        maxEntries: 1000,
        maxPathBytes: 1 << 20,
        maxDepth: 64,
        maxFileBytes: 1024,
        maxSourceBytes: 1 << 20,
      },
      undefined,
    );
    archive.close();
    const staleDigest = previewDigestOf(
      entries,
      exclusionPatternsDigest(["src/"]),
    );
    const second = createFakeImportStore({
      provider: "archive",
      sourceId,
      currentSnapshot: current,
      previewDigest: staleDigest,
      exclusionPatterns: ["docs/"],
    });
    const changed = await runRepositoryImport(
      dependencies(second.store, {
        uploadPathFor: (id) => uploadPath(storage, id),
        uploadSha256For: async () => sha256,
      }),
      second.importId,
    );
    expect(changed).toEqual({ outcome: "succeeded", unchanged: false });
    expect([...second.state.snapshots.values()][0]!.previewChanged).toBe(true);

    const third = createFakeImportStore({
      provider: "archive",
      sourceId,
      currentSnapshot: current,
      previewDigest: previewDigestOf(entries, exclusionPatternsDigest([])),
    });
    await mkdir(
      await storage.resolveDirectory(`repositories/${third.storageId}`),
      { recursive: true },
    );
    // Same storage id as the first import, so the current snapshot's store is present.
    const unchanged = await runRepositoryImport(
      dependencies(
        {
          ...third.store,
          claimImport: async (id, worker) => {
            const claimed = await third.store.claimImport(id, worker);
            return (
              claimed && {
                ...claimed,
                repository: {
                  ...claimed.repository,
                  storageId: first.storageId,
                },
              }
            );
          },
        },
        {
          uploadPathFor: (id) => uploadPath(storage, id),
          uploadSha256For: async () => sha256,
        },
      ),
      third.importId,
    );
    expect(unchanged).toEqual({ outcome: "succeeded", unchanged: true });
    expect(
      await readdir(await storage.resolveDirectory(TEMPORARY_DIRECTORY)),
    ).toEqual([]);
  });

  it("inspects an archive from metadata and rejects hostile ones with a reason", async () => {
    const good = crypto.randomUUID();
    const { sha256 } = await placeArchive(good);
    const bad = crypto.randomUUID();
    const badPath = await uploadPath(storage, bad);
    await writeFile(
      badPath,
      buildZip([
        { name: "a", data: "1" },
        { name: "a/b", data: "2" },
      ]),
    );
    const badSha = await sha256OfFile(badPath);
    const completed: Record<string, unknown> = {};
    const store = {
      claimInspection: async (id: string) => ({
        id,
        kind: "archive" as const,
        attempt: 1,
        byteSize: 1,
        sha256: id === good ? sha256 : badSha,
        localPath: null,
        exclusionPatterns: [],
      }),
      heartbeatInspection: async () => true,
      completeInspection: async (
        id: string,
        _worker: string,
        result: unknown,
      ) => {
        completed[id] = result;
        return true;
      },
      requeueInspection: async () => true,
    };
    const deps = {
      store,
      storage,
      limits: {
        maxEntries: 1000,
        maxPathBytes: 1 << 20,
        maxDepth: 64,
        maxFileBytes: 1024,
        maxSourceBytes: 1 << 20,
      },
      maxAttempts: 3,
      timeoutMs: 30_000,
      workerId: "w",
    };
    expect(await runSourceInspection(deps, good)).toEqual({ outcome: "ready" });
    expect(completed[good]).toMatchObject({
      status: "ready",
      preview: {
        kind: "archive",
        entries: 10,
        warnings: ["git_metadata_not_imported"],
      },
    });
    expect(await runSourceInspection(deps, bad)).toEqual({
      outcome: "rejected",
      code: "archive_ambiguous",
    });
    expect(completed[bad]).toMatchObject({
      status: "rejected",
      errorCode: "archive_ambiguous",
    });

    // T3-13: an archive identical to another repository's current snapshot is flagged.
    const asked: Buffer[] = [];
    const again = crypto.randomUUID();
    await placeArchive(again);
    expect(
      await runSourceInspection(
        {
          ...deps,
          store: {
            ...store,
            claimInspection: async (id: string) => ({
              ...(await store.claimInspection(id)),
              sha256,
            }),
            duplicateRepositoryCount: async (digest: Buffer) => {
              asked.push(digest);
              return 2;
            },
          },
        },
        again,
      ),
    ).toEqual({ outcome: "ready" });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.equals(sha256)).toBe(true);
    expect(completed[again]).toMatchObject({
      preview: {
        warnings: ["git_metadata_not_imported", "duplicate_of_repositories:2"],
      },
    });
  });
});

describe("ING-003 folder import (files only)", () => {
  it("imports a folder under a configured root without following links", async () => {
    const root = join(dataRoot, "projects");
    const folder = join(root, "app");
    await mkdir(join(folder, "src"), { recursive: true });
    await mkdir(join(folder, "node_modules", "x"), { recursive: true });
    await writeFile(join(folder, "src", "main.ts"), "console.log('hi');\n");
    await writeFile(join(folder, "node_modules", "x", "i.js"), "x\n");
    await writeFile(join(dataRoot, "outside.txt"), "outside secret\n");
    execFileSync("/bin/ln", [
      "-s",
      join(dataRoot, "outside.txt"),
      join(folder, "leak.txt"),
    ]);
    const localSources = await createLocalSourceAccess({
      roots: [root],
      protectedPaths: [join(dataRoot, "data")],
    });
    const fake = createFakeImportStore({
      provider: "local",
      local: { path: folder, mode: "files", branch: null },
    });
    const result = await runRepositoryImport(
      dependencies(fake.store, { localSources }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "succeeded", unchanged: false });
    const [snapshotId, snapshot] = [...fake.state.snapshots.entries()][0]!;
    const byPath = new Map(
      snapshot.files.map((file) => [file.displayPath, file]),
    );
    expect(byPath.get("src/main.ts")).toMatchObject({ included: true });
    expect(byPath.get("node_modules")).toMatchObject({
      objectType: "tree",
      mode: "040000",
      exclusionReason: "vendored_or_generated",
      sizeBytes: null,
    });
    expect(byPath.get("leak.txt")).toMatchObject({
      exclusionReason: "symlink",
      objectSha: null,
    });
    const store = await storage.resolveDirectory(
      snapshotDirectory(fake.storageId, snapshotId),
    );
    expect(
      gitIn(store, "cat-file", "--batch-all-objects", "--batch"),
    ).not.toContain("outside secret");
  });

  it.each(["inspection", "listing", "clone"] as const)(
    "never publishes a repository swapped in after the %s (review LOC-2)",
    async (moment) => {
      const root = join(dataRoot, "projects");
      const folder = join(root, "app");
      const outside = join(dataRoot, "outside");
      const make = async (path: string, content: string) => {
        await mkdir(path, { recursive: true });
        const run = (...args: string[]) =>
          execFileSync(
            GIT,
            [
              "-C",
              path,
              "-c",
              "user.name=t",
              "-c",
              "user.email=t@example.invalid",
              ...args,
            ],
            {
              env: {
                PATH: "/usr/bin:/bin",
                GIT_CONFIG_NOSYSTEM: "1",
                GIT_CONFIG_GLOBAL: "/dev/null",
              },
            },
          );
        run("init", "-q", "-b", "main");
        await writeFile(join(path, "a.txt"), content);
        run("add", ".");
        run("commit", "-q", "-m", "x");
      };
      await make(folder, "inside\n");
      await make(outside, "outside secret\n");
      const localSources = await createLocalSourceAccess({
        roots: [root],
        protectedPaths: [],
      });
      const fake = createFakeImportStore({
        provider: "local",
        local: { path: folder, mode: "git", branch: "main" },
        maxAttempts: 1,
      });
      const runner = git();
      let swapped = false;
      const swap = async () => {
        if (swapped) return;
        swapped = true;
        await rename(folder, `${folder}-original`);
        await symlink(outside, folder);
      };
      const result = await runRepositoryImport(
        dependencies(fake.store, {
          localSources,
          localGitSafe: true,
          git: {
            ...runner,
            readConfigFile: async (...args) => {
              const config = await runner.readConfigFile(...args);
              if (moment === "inspection") await swap();
              return config;
            },
            listLocalBranches: async (...args) => {
              const listed = await runner.listLocalBranches(...args);
              if (moment === "listing") await swap();
              return listed;
            },
            cloneLocalBare: async (input) => {
              await runner.cloneLocalBare(input);
              if (moment === "clone") await swap();
            },
          },
        }),
        fake.importId,
      );
      expect(swapped).toBe(true);
      expect(result).toEqual({ outcome: "failed", code: "source_changed" });
      expect(fake.state.snapshots.size).toBe(0);
    },
  );

  it("never publishes a clone whose .git gained an alternate meanwhile (review LOC-2)", async () => {
    const root = join(dataRoot, "projects");
    const folder = join(root, "app");
    await mkdir(root, { recursive: true });
    const runner = git();
    await runner.buildProbeRepository(folder);
    const localSources = await createLocalSourceAccess({
      roots: [root],
      protectedPaths: [],
    });
    const fake = createFakeImportStore({
      provider: "local",
      local: { path: folder, mode: "git", branch: "main" },
      maxAttempts: 1,
    });
    const result = await runRepositoryImport(
      dependencies(fake.store, {
        localSources,
        localGitSafe: true,
        git: {
          ...runner,
          cloneLocalBare: async (input) => {
            await runner.cloneLocalBare(input);
            await mkdir(join(folder, ".git", "objects", "info"), {
              recursive: true,
            });
            await writeFile(
              join(folder, ".git", "objects", "info", "alternates"),
              "/elsewhere\n",
            );
          },
        },
      }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "local_git_unsafe" });
    expect(fake.state.snapshots.size).toBe(0);
  });

  it("refuses a folder outside the configured roots", async () => {
    const root = join(dataRoot, "projects");
    await mkdir(root, { recursive: true });
    const localSources = await createLocalSourceAccess({
      roots: [root],
      protectedPaths: [],
    });
    const fake = createFakeImportStore({
      provider: "local",
      local: { path: dataRoot, mode: "files", branch: null },
      maxAttempts: 1,
    });
    const result = await runRepositoryImport(
      dependencies(fake.store, { localSources }),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "source_missing" });
  });

  it("disables local imports when no roots are configured", async () => {
    const fake = createFakeImportStore({
      provider: "local",
      local: { path: dataRoot, mode: "files", branch: null },
      maxAttempts: 1,
    });
    const result = await runRepositoryImport(
      dependencies(fake.store),
      fake.importId,
    );
    expect(result).toEqual({ outcome: "failed", code: "source_unavailable" });
  });
});
