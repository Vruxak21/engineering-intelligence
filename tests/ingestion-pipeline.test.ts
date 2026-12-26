import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync, fork, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRepositoryPool,
  createRepositoryStore,
  type RepositoryStore,
} from "../packages/database/src/index.ts";
import {
  createRepositoryJobQueue,
  type RepositoryJobQueue,
} from "../packages/queue/src/index.ts";
import {
  createLocalStorage,
  type LocalStorage,
} from "../packages/storage/src/index.ts";
import {
  createGitRunner,
  createProcessGuard,
  DeletionBlockedError,
  isPatchedGitVersion,
  parseGitVersion,
  runRepositoryDeletion,
  runRepositoryImport,
  runRepositoryMaintenance,
  snapshotDirectory,
  isOwnershipVerified,
  OWNERSHIP_MARKER_NAME,
  TEMPORARY_DIRECTORY,
  verifyStorageOwnership,
  type ImportJobDependencies,
  type StorageGuards,
} from "../packages/ingestion/src/index.ts";
import { createGitFixture, type GitFixture } from "./helpers/git-fixture.ts";
import { removeTree } from "./helpers/remove-tree.ts";

/**
 * Full ING-001 pipeline against the isolated integration harness: the real PostgreSQL
 * store (as the least-privilege ei_app role), real pg-boss queues (as ei_queue), a patched
 * Git binary, a temporary storage folder of its own and local fixture remotes. The production worker accepts only canonical GitHub remotes, so this suite wires
 * the same handlers the worker registers, with the test-only fixture remote mapping.
 */

const databaseUrl = process.env.DATABASE_URL;
const queueUrl = process.env.QUEUE_DATABASE_URL;
if (!databaseUrl || !queueUrl)
  throw new Error("Integration isolation credentials are missing");
const project = process.env.TEST_COMPOSE_PROJECT ?? "";
const runId = /^engineering-intelligence-test-([a-f0-9]{12})$/.exec(
  project,
)?.[1];
const expectedContainer = project + "-postgres-1";
const parsedUrl = new URL(databaseUrl);
if (
  !runId ||
  process.env.TEST_POSTGRES_CONTAINER !== expectedContainer ||
  parsedUrl.hostname !== "127.0.0.1" ||
  parsedUrl.port !== process.env.POSTGRES_PORT ||
  parsedUrl.pathname !== "/engineering_intelligence_test_" + runId ||
  process.env.EI_DATA_DIR !== `.local/test-data-${runId}`
)
  throw new Error("Refusing an unowned integration target");
const identity = spawnSync(
  "docker",
  [
    "inspect",
    "--format",
    '{{index .Config.Labels "com.docker.compose.project"}} {{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
    expectedContainer,
  ],
  { encoding: "utf8" },
);
if (
  identity.status !== 0 ||
  identity.stdout.trim() !== project + " " + process.env.POSTGRES_PORT
)
  throw new Error("Integration container identity does not match");

// The pipeline uses the production version gate: it must run with a patched Git.
const GIT = process.env.TEST_GIT_BINARY ?? "";
if (!GIT.startsWith("/"))
  throw new Error("TEST_GIT_BINARY must name a patched Git binary");
const gitVersion = parseGitVersion(execFileSync(GIT, ["--version"]).toString());
if (!gitVersion || !isPatchedGitVersion(gitVersion))
  throw new Error("TEST_GIT_BINARY is not a patched Git release");

// Its own folder: other suites start real workers on the harness's EI_DATA_DIR, and whichever
// came first would claim it (F-03; review finding R-01).
const DATA_ROOT = await mkdtemp(join(tmpdir(), "ei-ing001-data-"));
const STALE_MS = 3000;
const CLONE_BLOB_COUNT = 12;
const CLONE_BLOB_BYTES = 16 * 1024 * 1024;

let pool: ReturnType<typeof createRepositoryPool>;
let store: RepositoryStore;
let storage: LocalStorage;
let jobs: RepositoryJobQueue;
let deps: ImportJobDependencies;
let guards: StorageGuards;
const remotes = new Map<string, string>();
const outcomes = new Map<string, string[]>();
const measurements: Record<string, number | string | boolean> = {};
let projectId = "";
let small: GitFixture;
let large: GitFixture;

function record(importId: string, outcome: string) {
  outcomes.set(importId, [...(outcomes.get(importId) ?? []), outcome]);
}

async function waitFor<T>(
  probe: () => Promise<T | undefined | null | false>,
  timeoutMs: number,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error("Timed out waiting for condition");
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

function processesFor(importId: string): number[] {
  const result = spawnSync("pgrep", ["-f", importId], { encoding: "utf8" });
  return result.stdout
    .split("\n")
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

function killOwnedProcesses(importId: string) {
  for (const pid of processesFor(importId))
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
}

async function newRepository(remoteUrl: string, maxAttempts = 3) {
  const name = `repo-${randomUUID().slice(0, 8)}`;
  const canonicalUrl = `https://github.com/fixture/${name}.git`;
  remotes.set(canonicalUrl, remoteUrl);
  const created = await store.createRepositoryWithImport({
    projectId,
    owner: "fixture",
    name,
    ownerKey: "fixture",
    nameKey: name,
    canonicalUrl,
    maxAttempts,
  });
  if (!created.ok) throw new Error("repository");
  return { ...created, canonicalUrl };
}

async function enqueue(importId: string) {
  await jobs.sendImport(importId);
  await store.markEnqueued(importId);
}

async function finished(importId: string, timeoutMs: number) {
  return waitFor(async () => {
    const summary = await store.getImport(importId);
    return summary &&
      ["succeeded", "failed", "cancelled"].includes(summary.status)
      ? summary
      : undefined;
  }, timeoutMs);
}

type TreeRow = {
  path: string;
  mode: string;
  type: string;
  sha: string;
  size: number | null;
};

function expectedTree(fixture: GitFixture, commit: string): TreeRow[] {
  const output = fixture.git([
    "ls-tree",
    "-r",
    "-l",
    "-z",
    "--full-tree",
    commit,
  ]);
  const rows: TreeRow[] = [];
  let offset = 0;
  while (offset < output.length) {
    const end = output.indexOf(0, offset);
    const record = output.subarray(offset, end);
    offset = end + 1;
    const tab = record.indexOf(0x09);
    const [mode, type, sha, size] = record
      .subarray(0, tab)
      .toString("latin1")
      .split(/ +/);
    rows.push({
      path: record.subarray(tab + 1).toString("hex"),
      mode: mode!,
      type: type!,
      sha: sha!,
      size: size === "-" ? null : Number(size),
    });
  }
  return rows;
}

async function storedTree(snapshotId: string): Promise<TreeRow[]> {
  const result = await pool.query(
    `SELECT encode(path_bytes, 'hex') AS path, mode, object_type, object_sha, size_bytes
     FROM app.snapshot_files WHERE snapshot_id = $1 ORDER BY ordinal`,
    [snapshotId],
  );
  return result.rows.map((row) => ({
    path: row.path,
    mode: row.mode,
    type: row.object_type,
    sha: row.object_sha,
    size: row.size_bytes === null ? null : Number(row.size_bytes),
  }));
}

async function permissionViolations(root: string): Promise<string[]> {
  const violations: string[] = [];
  const walk = async (directory: string) => {
    const info = await stat(directory);
    if ((info.mode & 0o077) !== 0) violations.push(directory);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && ((await stat(path)).mode & 0o077) !== 0)
        violations.push(path);
    }
  };
  await walk(root);
  return violations;
}

const NON_UTF8 = Buffer.from([0x62, 0x61, 0x64, 0xff, 0xfe, 0x2e, 0x74, 0x73]);

function smallEntries(extra = 0) {
  return [
    {
      kind: "blob" as const,
      path: "src/index.ts",
      content: "export const a = 1;\n",
    },
    { kind: "blob" as const, path: "README.md", content: "# Fixture\n" },
    {
      kind: "blob" as const,
      path: ".env",
      content: "TOKEN=synthetic-not-a-secret\n",
    },
    {
      kind: "blob" as const,
      path: "bin/run.sh",
      content: "echo hi\n",
      mode: "100755" as const,
    },
    {
      kind: "blob" as const,
      path: "assets/logo.png",
      content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]),
    },
    {
      kind: "blob" as const,
      path: "data/blob.dat",
      content: Buffer.from([0, 1, 2, 3, 0, 0]),
    },
    { kind: "blob" as const, path: "node_modules/x/index.js", content: "1;\n" },
    { kind: "blob" as const, path: NON_UTF8, content: "x\n" },
    { kind: "blob" as const, path: "docs/café.md", content: "unicode\n" },
    { kind: "symlink" as const, path: "link", target: "README.md" },
    {
      kind: "gitlink" as const,
      path: "vendor/sub",
      commit: "1234567890abcdef1234567890abcdef12345678",
    },
    ...Array.from({ length: extra }, (_, index) => ({
      kind: "blob" as const,
      path: `gen/file-${String(index).padStart(5, "0")}.ts`,
      content: `export const v${index} = ${index};\n`,
    })),
  ];
}

beforeAll(async () => {
  pool = createRepositoryPool(databaseUrl, {
    max: 10,
    statementTimeoutMs: 120_000,
  });
  store = createRepositoryStore(pool);
  storage = await createLocalStorage(DATA_ROOT);
  const gitHome = await storage.ensureDirectory("repositories/git-home");
  await storage.ensureDirectory(TEMPORARY_DIRECTORY);
  jobs = await createRepositoryJobQueue({
    connectionString: queueUrl,
    importExpireSeconds: 900,
    maxPoolConnections: 3,
    role: "worker",
  });
  // The same storage guards the production worker builds (F-02, F-03).
  const ownership = async () =>
    verifyStorageOwnership(
      storage,
      await store.getStorageIdentity().catch(() => null),
    );
  guards = { ownership, processes: createProcessGuard() };
  deps = {
    store,
    verifyStorage: async () => isOwnershipVerified(await ownership()),
    git: createGitRunner({
      binary: GIT,
      homeDirectory: gitHome,
      allowFileRemotesForTests: true,
      niceness: 10,
    }),
    storage,
    workerId: `pipeline-${randomUUID()}`,
    limits: {
      cloneTimeoutMs: 600_000,
      maxCloneBytes: 2 * 1024 ** 3,
      minFreeBytes: 0,
      maxTreeEntries: 200_000,
      maxTreePathBytes: 64 * 1024 * 1024,
      maxFileBytes: 1024 * 1024,
    },
    remoteUrlFor: (repository) => {
      const remote = remotes.get(repository.canonicalUrl ?? "");
      if (!remote) throw new Error("No fixture remote");
      return remote;
    },
  };
  // The same handlers the production worker registers (apps/worker/src/repository-worker.ts).
  await jobs.registerImportWorker(2, async (importId) => {
    const result = await runRepositoryImport(deps, importId);
    record(importId, result.outcome);
    if (result.outcome === "requeued" || result.outcome === "interrupted")
      throw new Error(`import ${result.outcome}`);
  });
  await jobs.registerDeleteWorker(async (repositoryId) => {
    try {
      await runRepositoryDeletion(
        { store, storage, staleMs: STALE_MS, ...guards },
        repositoryId,
      );
    } catch (error) {
      if (error instanceof DeletionBlockedError)
        throw new Error("deletion blocked");
      throw error;
    }
  });

  const created = await store.createProject(`Pipeline ${randomUUID()}`);
  if (!created.ok) throw new Error("project");
  projectId = created.project.id;
  small = await createGitFixture("ei-pipeline-small-");
  large = await createGitFixture("ei-pipeline-large-");
  const started = Date.now();
  large.commit(
    Array.from({ length: CLONE_BLOB_COUNT }, (_, index) => ({
      kind: "blob" as const,
      path: `blobs/${index}.bin`,
      content: randomBytes(CLONE_BLOB_BYTES),
    })),
  );
  measurements.largeFixtureBuildMs = Date.now() - started;
}, 180_000);

afterAll(async () => {
  await jobs?.close();
  await pool?.end();
  // Fixture roots live in the OS temp directory and were created by this suite.
  for (const fixture of [small, large])
    if (fixture) spawnSync("rm", ["-rf", fixture.root]);
  await removeTree(DATA_ROOT);
  const summary = JSON.stringify({ measurements, outcomes: [...outcomes] });
  console.info(`ING-001 pipeline ${summary}`);
  // Optional: the testing report records these measurements from a file outside the repo.
  if (process.env.ING_MEASUREMENTS_FILE?.startsWith("/"))
    writeFileSync(process.env.ING_MEASUREMENTS_FILE, `${summary}\n`, {
      mode: 0o600,
    });
});

describe("ING-001 pipeline (PostgreSQL, pg-boss, patched Git)", () => {
  let repositoryId = "";
  let firstSnapshotId = "";
  let firstCommit = "";

  it("binds fresh repository storage to this database (F-03)", async () => {
    const identity = await store.getStorageIdentity();
    const installationId = identity!.installationId;
    expect(installationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(identity!.databaseOid).toMatch(/^[0-9]+$/);
    expect(identity!.clusterId).toMatch(/^[0-9]+$/);
    // A new storage folder starts with only git-home and tmp, so it is claimed once.
    expect(await guards.ownership()).toEqual({
      state: "claimed",
      installationId,
    });
    expect(
      JSON.parse(
        await readFile(
          join(DATA_ROOT, "repositories", OWNERSHIP_MARKER_NAME),
          "utf8",
        ),
      ),
    ).toEqual({ version: 2, ...identity });
    expect(await guards.ownership()).toEqual({
      state: "verified",
      installationId,
    });
  });

  it("imports through pg-boss and stores exact Git tree metadata", async () => {
    firstCommit = small.commit(smallEntries());
    const repository = await newRepository(small.remoteUrl);
    repositoryId = repository.repositoryId;
    const started = Date.now();
    await enqueue(repository.importId);
    const summary = await finished(repository.importId, 60_000);
    measurements.smallImportMs = Date.now() - started;
    expect(summary).toMatchObject({
      status: "succeeded",
      attempt: 1,
      commitSha: firstCommit,
    });

    const detail = await store.getRepository(repositoryId);
    const snapshot = detail?.currentSnapshot;
    expect(snapshot).toBeTruthy();
    firstSnapshotId = snapshot!.id;
    expect(snapshot!.commitSha).toBe(firstCommit);
    expect(detail?.defaultBranch).toBe("main");

    // I03: byte-exact path, mode, object type, object id and size for every tree entry.
    const expected = expectedTree(small, firstCommit);
    const stored = await storedTree(firstSnapshotId);
    expect(stored).toEqual(expected);
    expect(snapshot!.fileCount).toBe(expected.length);
    // F-04: the final import counters match what was actually discovered and received.
    const counters = (
      await pool.query(
        `SELECT files_discovered, received_bytes::bigint AS received_bytes
         FROM app.repository_imports WHERE id = $1`,
        [repository.importId],
      )
    ).rows[0];
    expect(counters.files_discovered).toBe(expected.length);
    expect(Number(counters.received_bytes)).toBeGreaterThan(0);

    const reasons = await pool.query(
      `SELECT encode(path_bytes, 'escape') AS path, path_utf8, included, exclusion_reason
       FROM app.snapshot_files WHERE snapshot_id = $1 ORDER BY ordinal`,
      [firstSnapshotId],
    );
    const byPath = new Map(reasons.rows.map((row) => [row.path, row]));
    expect(byPath.get(".env")).toMatchObject({
      included: false,
      exclusion_reason: "sensitive",
    });
    expect(byPath.get("vendor/sub")).toMatchObject({
      included: false,
      exclusion_reason: "submodule",
    });
    expect(byPath.get("link")).toMatchObject({
      included: false,
      exclusion_reason: "symlink",
    });
    expect(byPath.get("src/index.ts")).toMatchObject({ included: true });
    expect(reasons.rows.filter((row) => !row.path_utf8)).toHaveLength(1);

    // The published snapshot is a private bare repository with no working tree.
    const storageId = (
      await pool.query(
        "SELECT storage_id FROM app.repositories WHERE id = $1",
        [repositoryId],
      )
    ).rows[0].storage_id as string;
    const snapshotPath = join(
      DATA_ROOT,
      snapshotDirectory(storageId, firstSnapshotId),
    );
    expect(existsSync(join(snapshotPath, "HEAD"))).toBe(true);
    expect(existsSync(join(snapshotPath, "src"))).toBe(false);
    expect(
      await permissionViolations(join(DATA_ROOT, "repositories", storageId)),
    ).toEqual([]);
    const isBare = execFileSync(
      GIT,
      [`--git-dir=${snapshotPath}`, "rev-parse", "--is-bare-repository"],
      {
        env: {
          PATH: "/usr/bin:/bin",
          HOME: DATA_ROOT,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      },
    );
    expect(isBare.toString().trim()).toBe("true");
    // Correction 1: the excluded .env blob is still present in the bare clone's objects.
    const envSha = expected.find(
      (row) => Buffer.from(row.path, "hex").toString() === ".env",
    )!.sha;
    const envType = execFileSync(
      GIT,
      [`--git-dir=${snapshotPath}`, "cat-file", "-t", envSha],
      {
        env: {
          PATH: "/usr/bin:/bin",
          HOME: DATA_ROOT,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
        },
      },
    );
    expect(envType.toString().trim()).toBe("blob");
    expect(await storage.listSubdirectories(TEMPORARY_DIRECTORY)).toEqual([]);
  }, 90_000);

  it("re-imports an unchanged commit without creating a snapshot", async () => {
    const requested = await store.requestImport(repositoryId, 3);
    if (!requested.ok) throw new Error("request");
    await enqueue(requested.importId);
    const summary = await finished(requested.importId, 60_000);
    expect(summary).toMatchObject({
      status: "succeeded",
      unchanged: true,
      commitSha: firstCommit,
    });
    expect((await store.getRepository(repositoryId))?.currentSnapshot?.id).toBe(
      firstSnapshotId,
    );
    const count = await pool.query(
      "SELECT count(*)::int AS n FROM app.repository_snapshots WHERE repository_id = $1",
      [repositoryId],
    );
    expect(count.rows[0].n).toBe(1);
  }, 90_000);

  it("publishes a new snapshot atomically for concurrent readers and honours leases", async () => {
    const oldFiles = (await storedTree(firstSnapshotId)).length;
    const secondCommit = small.commit(smallEntries(4000));
    const newFiles = expectedTree(small, secondCommit).length;
    const firstPage = await store.listFiles(repositoryId, {
      limit: 1,
      filter: "all",
    });
    if (!firstPage.ok || !firstPage.nextCursor) throw new Error("page");
    const lease = await store.acquireSnapshotLease(
      firstSnapshotId,
      "pipeline-reader",
      600_000,
    );
    expect(lease).toBeTruthy();

    const observations: {
      snapshotId: string;
      count: number;
      declared: number;
    }[] = [];
    let reading = true;
    let restartedReads = 0;
    let maxPagesPerRead = 0;
    const readers = Array.from({ length: 4 }, async () => {
      // Each read follows nextCursor across byte-bounded pages (review B-4). A cursor is
      // bound to its snapshot, so a publish mid-read restarts the read (snapshot_changed)
      // instead of mixing two snapshots.
      read: while (reading) {
        let cursor: string | undefined;
        let snapshotId = "";
        let declared = 0;
        let count = 0;
        let pages = 0;
        do {
          const page = await store.listFiles(repositoryId, {
            limit: 5000,
            filter: "all",
            cursor,
          });
          if (!page.ok) {
            if (page.reason === "snapshot_changed" && cursor) {
              restartedReads += 1;
              continue read;
            }
            throw new Error(`reader saw ${page.reason}`);
          }
          if (pages > 0) expect(page.snapshot.id).toBe(snapshotId);
          snapshotId = page.snapshot.id;
          declared = page.snapshot.fileCount;
          count += page.files.length;
          pages += 1;
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
        maxPagesPerRead = Math.max(maxPagesPerRead, pages);
        observations.push({ snapshotId, count, declared });
      }
    });
    const requested = await store.requestImport(repositoryId, 3);
    if (!requested.ok) throw new Error("request");
    const started = Date.now();
    await enqueue(requested.importId);
    const summary = await finished(requested.importId, 90_000);
    measurements.publish4kFilesMs = Date.now() - started;
    await new Promise((done) => setTimeout(done, 300));
    reading = false;
    await Promise.all(readers);

    expect(summary).toMatchObject({ status: "succeeded", errorCode: null });
    const current = (await store.getRepository(repositoryId))!.currentSnapshot!;
    expect(current.id).not.toBe(firstSnapshotId);
    expect(await storedTree(current.id)).toEqual(
      expectedTree(small, secondCommit),
    );
    // Every read saw one complete snapshot: never a mix, never a partial insert.
    measurements.atomicReads = observations.length;
    measurements.restartedReads = restartedReads;
    measurements.maxPagesPerRead = maxPagesPerRead;
    for (const observation of observations) {
      expect([firstSnapshotId, current.id]).toContain(observation.snapshotId);
      expect(observation.count).toBe(observation.declared);
      expect(observation.count).toBe(
        observation.snapshotId === firstSnapshotId ? oldFiles : newFiles,
      );
    }
    expect(
      observations.some((item) => item.snapshotId === firstSnapshotId),
    ).toBe(true);
    expect(observations.some((item) => item.snapshotId === current.id)).toBe(
      true,
    );
    // A cursor from the superseded snapshot is rejected rather than mixing snapshots.
    const stale = await store.listFiles(repositoryId, {
      limit: 10,
      filter: "all",
      cursor: firstPage.nextCursor,
    });
    expect(stale).toEqual({ ok: false, reason: "snapshot_changed" });

    // Q8: a leased superseded snapshot is kept; once released it is pruned.
    const storageId = (
      await pool.query(
        "SELECT storage_id FROM app.repositories WHERE id = $1",
        [repositoryId],
      )
    ).rows[0].storage_id as string;
    const oldPath = join(
      DATA_ROOT,
      snapshotDirectory(storageId, firstSnapshotId),
    );
    const maintenanceJobs = {
      sendImport: enqueue,
      sendDelete: jobs.sendDelete,
    };
    const options = {
      staleMs: 60_000,
      resendAfterMs: 300_000,
      pruneGraceMs: 0,
    };
    const snapshotState = async () =>
      (
        await pool.query(
          "SELECT state FROM app.repository_snapshots WHERE id = $1",
          [firstSnapshotId],
        )
      ).rows[0]?.state as string | undefined;
    await runRepositoryMaintenance(
      { store, storage, jobs: maintenanceJobs, ...guards },
      options,
    );
    expect(await snapshotState()).toBe("superseded");
    expect(existsSync(oldPath)).toBe(true);
    await store.releaseSnapshotLease(lease!);
    const report = await runRepositoryMaintenance(
      { store, storage, jobs: maintenanceJobs, ...guards },
      options,
    );
    expect(report.snapshotsPruned).toBeGreaterThanOrEqual(1);
    expect(await snapshotState()).toBeUndefined();
    expect(existsSync(oldPath)).toBe(false);
    expect(
      existsSync(join(DATA_ROOT, snapshotDirectory(storageId, current.id))),
    ).toBe(true);
    firstSnapshotId = current.id;
  }, 120_000);

  it("retries a transient failure through pg-boss with backoff", async () => {
    const missing = join(small.root, `missing-${randomUUID()}.git`);
    const repository = await newRepository(`file://${missing}`);
    const started = Date.now();
    await enqueue(repository.importId);
    const requeued = await waitFor(async () => {
      const summary = await store.getImport(repository.importId);
      return summary?.status === "queued" && summary.attempt === 1
        ? summary
        : undefined;
    }, 30_000);
    expect(requeued.errorCode).toBe("internal");
    // Make the remote available; pg-boss redelivers after its retry delay.
    remotes.set(repository.canonicalUrl, small.remoteUrl);
    const requeuedAt = Date.now();
    const summary = await finished(repository.importId, 120_000);
    measurements.retryRedeliveryMs = Date.now() - requeuedAt;
    measurements.retryTotalMs = Date.now() - started;
    expect(summary).toMatchObject({ status: "succeeded", attempt: 2 });
    expect(outcomes.get(repository.importId)).toEqual([
      "requeued",
      "succeeded",
    ]);
  }, 180_000);

  it("cancels a running clone and stops Git within five seconds", async () => {
    const repository = await newRepository(large.remoteUrl);
    await enqueue(repository.importId);
    await waitFor(async () => {
      const summary = await store.getImport(repository.importId);
      return summary?.phase === "cloning" ? summary : undefined;
    }, 60_000);
    await waitFor(
      async () => processesFor(repository.importId).length > 0,
      10_000,
    );
    await new Promise((done) => setTimeout(done, 1000));
    const gitBefore = processesFor(repository.importId);
    expect(gitBefore.length).toBeGreaterThan(0);

    const requestedAt = Date.now();
    expect(await store.requestCancel(repository.importId)).toBe(
      "cancel_requested",
    );
    let gitExitedMs = -1;
    const summary = await waitFor(async () => {
      if (gitExitedMs < 0 && processesFor(repository.importId).length === 0)
        gitExitedMs = Date.now() - requestedAt;
      const current = await store.getImport(repository.importId);
      return current?.status === "cancelled" && gitExitedMs >= 0
        ? current
        : undefined;
    }, 15_000);
    measurements.cancelGitExitMs = gitExitedMs;
    measurements.cancelStatusMs = Date.now() - requestedAt;
    expect(summary.status).toBe("cancelled");
    expect(gitExitedMs).toBeLessThanOrEqual(5000);
    expect(measurements.cancelStatusMs as number).toBeLessThanOrEqual(5000);
    expect(await storage.listSubdirectories(TEMPORARY_DIRECTORY)).toEqual([]);
    const snapshots = await pool.query(
      "SELECT count(*)::int AS n FROM app.repository_snapshots WHERE repository_id = $1",
      [repository.repositoryId],
    );
    expect(snapshots.rows[0].n).toBe(0);
  }, 120_000);

  it("recovers from a worker killed mid-clone", async () => {
    const repository = await newRepository(large.remoteUrl);
    const child = fork(
      fileURLToPath(new URL("./helpers/import-child.ts", import.meta.url)),
      [
        repository.importId,
        large.remoteUrl,
        DATA_ROOT,
        `crash-${randomUUID()}`,
      ],
      {
        env: {
          PATH: process.env.PATH,
          DATABASE_URL: databaseUrl,
          GIT_BINARY: GIT,
        },
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      },
    );
    const exited = new Promise<NodeJS.Signals | null>((done) =>
      child.once("exit", (_code, signal) => done(signal)),
    );
    try {
      await waitFor(async () => {
        const summary = await store.getImport(repository.importId);
        return summary?.phase === "cloning" ? summary : undefined;
      }, 60_000);
      await waitFor(
        async () => processesFor(repository.importId).length > 0,
        10_000,
      );
      await new Promise((done) => setTimeout(done, 1000));
      child.kill("SIGKILL");
      expect(await exited).toBe("SIGKILL");
      // F-02: the Git process group is detached and is deliberately left running here,
      // so maintenance has to find and stop it before removing the temporary clone.
      await new Promise((done) => setTimeout(done, 500));
      measurements.orphanGitAliveAfterWorkerKill =
        processesFor(repository.importId).length > 0;

      const crashed = await store.getImport(repository.importId);
      expect(crashed).toMatchObject({ status: "running", attempt: 1 });
      expect(await storage.listSubdirectories(TEMPORARY_DIRECTORY)).toEqual([
        expect.stringMatching(
          new RegExp(`^${repository.importId}\\.[0-9a-f]{12}$`),
        ),
      ]);
      await new Promise((done) => setTimeout(done, STALE_MS + 500));
      const orphanAtMaintenance = processesFor(repository.importId).length > 0;
      measurements.orphanGitAliveAtMaintenance = orphanAtMaintenance;
      // The suites share one database, so maintenance may also requeue imports that other
      // files left running. Only this import's own row is asserted below; the others are
      // printed if that fails.
      const running = await pool.query(
        `SELECT i.id, i.attempt, i.error_code, i.worker_id,
           round(extract(epoch FROM now() - COALESCE(i.heartbeat_at, i.started_at, i.requested_at))) AS idle_s,
           r.canonical_url, r.provider
         FROM app.repository_imports i JOIN app.repositories r ON r.id = i.repository_id
         WHERE i.status = 'running'`,
      );

      const report = await runRepositoryMaintenance(
        {
          store,
          storage,
          jobs: { sendImport: enqueue, sendDelete: jobs.sendDelete },
          ...guards,
        },
        {
          staleMs: STALE_MS,
          resendAfterMs: 300_000,
          pruneGraceMs: 600_000,
          quietMs: 0,
        },
      );
      const recovered = await pool.query(
        `SELECT status, attempt, worker_id FROM app.repository_imports WHERE id = $1`,
        [repository.importId],
      );
      expect(
        recovered.rows[0],
        JSON.stringify({
          crashed: repository.importId,
          reconciled: report.reconciled,
          running: running.rows,
          outcomes: [...outcomes],
        }),
      ).toEqual({
        status: "queued",
        attempt: 1,
        worker_id: null,
      });
      expect(report.reconciled.requeued).toBeGreaterThanOrEqual(1);
      expect(report.storage).toBe("verified");
      // The guard stopped the orphaned Git before the directory was removed.
      expect(processesFor(repository.importId)).toEqual([]);
      expect(report.temporaryRemoved).toBe(1);
      expect(await storage.listSubdirectories(TEMPORARY_DIRECTORY)).toEqual([]);
      // Requeued imports are re-sent by maintenance; here the suite sends it directly.
      expect(await store.getImport(repository.importId)).toMatchObject({
        status: "queued",
        attempt: 1,
      });
      const resumedAt = Date.now();
      await enqueue(repository.importId);
      const summary = await finished(repository.importId, 180_000);
      measurements.largeImportAfterCrashMs = Date.now() - resumedAt;
      expect(summary).toMatchObject({ status: "succeeded", attempt: 2 });
      expect(await storage.listSubdirectories(TEMPORARY_DIRECTORY)).toEqual([]);
    } finally {
      if (child.exitCode === null && child.signalCode === null)
        child.kill("SIGKILL");
      killOwnedProcesses(repository.importId);
    }
  }, 300_000);

  it("deletes a repository through pg-boss only after readers release it", async () => {
    const storageId = (
      await pool.query(
        "SELECT storage_id FROM app.repositories WHERE id = $1",
        [repositoryId],
      )
    ).rows[0].storage_id as string;
    const storagePath = join(DATA_ROOT, "repositories", storageId);
    const lease = await store.acquireSnapshotLease(
      firstSnapshotId,
      "pipeline-delete",
      600_000,
    );
    expect(lease).toBeTruthy();
    expect(await store.requestDelete(repositoryId)).toBe("accepted");
    expect(await store.getRepository(repositoryId)).toBeNull();
    const requestedAt = Date.now();
    await jobs.sendDelete(repositoryId);
    await new Promise((done) => setTimeout(done, 4000));
    expect(await store.getDeletionTarget(repositoryId)).toMatchObject({
      deleting: true,
    });
    expect(existsSync(storagePath)).toBe(true);
    await store.releaseSnapshotLease(lease!);
    await waitFor(
      async () => (await store.getDeletionTarget(repositoryId)) === null,
      120_000,
      250,
    );
    measurements.deleteAfterLeaseReleaseMs = Date.now() - requestedAt;
    expect(existsSync(storagePath)).toBe(false);
    const leftovers = await pool.query(
      `SELECT (SELECT count(*) FROM app.repository_imports WHERE repository_id = $1)::int AS imports,
              (SELECT count(*) FROM app.repository_snapshots WHERE repository_id = $1)::int AS snapshots`,
      [repositoryId],
    );
    expect(leftovers.rows[0]).toEqual({ imports: 0, snapshots: 0 });
  }, 180_000);

  it("reports, and never deletes, storage that no row references (review A-1)", async () => {
    const orphan = randomUUID();
    await storage.ensureDirectory(`repositories/${orphan}/${randomUUID()}.git`);
    await storage.ensureDirectory("repositories/not-a-uuid");
    const known = (
      await pool.query(
        "SELECT storage_id FROM app.repositories WHERE lifecycle = 'active'",
      )
    ).rows
      .map((row) => join(DATA_ROOT, "repositories", row.storage_id as string))
      .filter((path) => existsSync(path));
    expect(known.length).toBeGreaterThan(0);
    const options = {
      staleMs: 60_000,
      resendAfterMs: 300_000,
      pruneGraceMs: 600_000,
    };
    const maintenance = {
      store,
      storage,
      jobs: { sendImport: enqueue, sendDelete: jobs.sendDelete },
      ...guards,
    };
    // A restored or copied database may not know storage that is still valid elsewhere.
    const report = await runRepositoryMaintenance(maintenance, {
      ...options,
      quietMs: 0,
    });
    expect(report.unreferenced).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(DATA_ROOT, "repositories", orphan))).toBe(true);
    for (const path of known) expect(existsSync(path)).toBe(true);
    expect(existsSync(join(DATA_ROOT, "repositories", "not-a-uuid"))).toBe(
      true,
    );
    expect(existsSync(join(DATA_ROOT, "repositories", "git-home"))).toBe(true);
    for (const path of known) expect(existsSync(path)).toBe(true);
  }, 60_000);
});
