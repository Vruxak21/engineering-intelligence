import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createRepositoryPool,
  createRepositoryStore,
  type RepositoryStore,
} from "../packages/database/src/index.ts";
import { MAX_FILE_PAGE_BYTES } from "../packages/database/src/repositories.ts";
import {
  classifyByMetadata,
  finalizeFile,
  type TreeEntry,
} from "../packages/ingestion/src/discovery.ts";

/**
 * PostgreSQL integration coverage for ING-001's race-safety and data-integrity guarantees.
 * Runs only inside the isolated integration harness (scripts/infra-integration.mjs), which
 * creates a throwaway compose project and database; the same identity guard as
 * tests/infrastructure.test.ts refuses any other target.
 */

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl)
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
  parsedUrl.pathname !== "/engineering_intelligence_test_" + runId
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

let pool: ReturnType<typeof createRepositoryPool>;
let store: RepositoryStore;
const createdProjects: string[] = [];

beforeAll(() => {
  pool = createRepositoryPool(databaseUrl, {
    max: 12,
    statementTimeoutMs: 30_000,
  });
  store = createRepositoryStore(pool);
});
afterAll(async () => {
  // Nothing may stay queued: the workers of later suites would try to clone these addresses.
  await pool.query("DELETE FROM app.repositories WHERE project_id = ANY($1)", [
    createdProjects,
  ]);
  await pool.query("DELETE FROM app.projects WHERE id = ANY($1)", [
    createdProjects,
  ]);
  await pool.end();
});

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

async function newRepository() {
  const created = await store.createProject(`Project ${randomUUID()}`);
  if (!created.ok) throw new Error("project");
  createdProjects.push(created.project.id);
  const name = `repo-${randomUUID().slice(0, 8)}`;
  const repo = await store.createRepositoryWithImport({
    projectId: created.project.id,
    owner: "octo",
    name,
    ownerKey: "octo",
    nameKey: name,
    canonicalUrl: `https://github.com/octo/${name}.git`,
    maxAttempts: 3,
  });
  if (!repo.ok) throw new Error("repository");
  return { projectId: created.project.id, name, ...repo };
}

function file(
  ordinal: number,
  path: Buffer | string,
  entry: Partial<TreeEntry> = {},
) {
  const base: TreeEntry = {
    ordinal,
    mode: "100644",
    objectType: "blob",
    objectSha: ordinal.toString(16).padStart(40, "0"),
    sizeBytes: 10,
    pathBytes: Buffer.isBuffer(path) ? path : Buffer.from(path),
    ...entry,
  };
  const { decoded, reason } = classifyByMetadata(base, 1024 * 1024);
  return finalizeFile(base, decoded, reason);
}

async function stageAndPublish(
  repositoryId: string,
  importId: string,
  workerId: string,
  commitSha = COMMIT_A,
) {
  const snapshotId = await store.createStagingSnapshot({
    repositoryId,
    importId,
    commitSha,
    refName: "main",
    rulesVersion: 1,
    workerId,
  });
  // Review B-6: staging is refused unless this worker owns the running import.
  if (!snapshotId) return { snapshotId: null, outcome: "refused" as const };
  if (
    !(await store.insertSnapshotFiles(snapshotId, [file(0, "src/a.ts")], {
      workerId,
    }))
  )
    return { snapshotId, outcome: "refused" as const };
  const outcome = await store.publishSnapshot({
    importId,
    workerId,
    repositoryId,
    snapshotId,
    refName: "main",
    commitSha,
    counts: {
      fileCount: 1,
      includedCount: 1,
      excludedCount: 0,
      includedBytes: 10,
    },
  });
  return { snapshotId, outcome };
}

async function importStatus(importId: string) {
  const result = await pool.query(
    "SELECT status, attempt, worker_id FROM app.repository_imports WHERE id = $1",
    [importId],
  );
  return result.rows[0] as {
    status: string;
    attempt: number;
    worker_id: string | null;
  };
}

describe("app schema privileges", () => {
  it("lets the application role use data but not change the schema", async () => {
    await expect(
      pool.query("SELECT count(*) FROM app.repositories"),
    ).resolves.toBeTruthy();
    await expect(
      pool.query("CREATE TABLE app.ing_probe (x int)"),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      pool.query("ALTER TABLE app.repositories ADD COLUMN probe int"),
    ).rejects.toMatchObject({
      code: "42501",
    });
  });

  it("exposes one read-only installation identity to the application role (F-03)", async () => {
    const rows = (await pool.query("SELECT id FROM app.installation")).rows;
    expect(rows).toHaveLength(1);
    expect(await store.getInstallationId()).toBe(rows[0].id);
    for (const statement of [
      "INSERT INTO app.installation (singleton) VALUES (true)",
      "UPDATE app.installation SET id = gen_random_uuid()",
      "DELETE FROM app.installation",
      "TRUNCATE app.installation",
    ])
      await expect(pool.query(statement)).rejects.toMatchObject({
        code: "42501",
      });
    expect((await pool.query("SELECT id FROM app.installation")).rows).toEqual(
      rows,
    );
  });
});

describe("race-safe job creation", () => {
  it("creates one repository per remote under concurrent requests", async () => {
    const created = await store.createProject(`Project ${randomUUID()}`);
    if (!created.ok) throw new Error("project");
    createdProjects.push(created.project.id);
    const attempts = await Promise.all(
      Array.from({ length: 8 }, () =>
        store.createRepositoryWithImport({
          projectId: created.project.id,
          owner: "Octo",
          name: "Same",
          ownerKey: "octo",
          nameKey: "same",
          canonicalUrl: "https://github.com/Octo/Same.git",
          maxAttempts: 3,
        }),
      ),
    );
    expect(attempts.filter((result) => result.ok)).toHaveLength(1);
    const repositoryId = attempts.find((result) => result.ok)!.repositoryId;
    for (const result of attempts.filter((item) => !item.ok))
      expect(result).toMatchObject({
        reason: "duplicate",
        repositoryId,
        deleting: false,
      });
  });

  it("allows exactly one active import per repository", async () => {
    const repo = await newRepository();
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        store.requestImport(repo.repositoryId, 3),
      ),
    );
    expect(
      results.every(
        (result) => !result.ok && result.reason === "active_exists",
      ),
    ).toBe(true);
    const claimed = await store.claimImport(repo.importId, "w1");
    await store.finishImport(repo.importId, "w1", {
      status: "failed",
      code: "network",
      message: "x",
    });
    expect(claimed).not.toBeNull();
    const again = await Promise.all(
      Array.from({ length: 8 }, () =>
        store.requestImport(repo.repositoryId, 3),
      ),
    );
    expect(again.filter((result) => result.ok)).toHaveLength(1);
  });

  it("lets exactly one worker claim an import", async () => {
    const repo = await newRepository();
    const claims = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        store.claimImport(repo.importId, `w${index}`),
      ),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect((await importStatus(repo.importId)).attempt).toBe(1);
  });
});

describe("cancellation and publication", () => {
  it("cancels a queued import before any worker claims it", async () => {
    const repo = await newRepository();
    expect(await store.requestCancel(repo.importId)).toBe("cancelled");
    expect(await store.claimImport(repo.importId, "w1")).toBeNull();
    expect(await store.requestCancel(repo.importId)).toBe("not_active");
  });

  it("accepts a repeated cancel while the worker is stopping and keeps the first request time", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    expect(await store.requestCancel(repo.importId)).toBe("cancel_requested");
    // A fixed past time makes "unchanged" observable without relying on clock resolution.
    const firstRequest = "2026-01-01T00:00:00.000Z";
    await pool.query(
      "UPDATE app.repository_imports SET cancel_requested_at = $2 WHERE id = $1",
      [repo.importId, firstRequest],
    );
    expect(await store.requestCancel(repo.importId)).toBe("cancel_requested");
    const after = await pool.query(
      "SELECT status, cancel_requested_at FROM app.repository_imports WHERE id = $1",
      [repo.importId],
    );
    expect(after.rows[0].status).toBe("cancel_requested");
    expect(new Date(after.rows[0].cancel_requested_at).toISOString()).toBe(
      firstRequest,
    );
    await store.finishImport(repo.importId, "w1", { status: "cancelled" });
    expect(await store.requestCancel(repo.importId)).toBe("not_active");
  });

  it("never both publishes and cancels when they race", async () => {
    for (let round = 0; round < 10; round += 1) {
      const repo = await newRepository();
      await store.claimImport(repo.importId, "w1");
      const [cancel, publish] = await Promise.all([
        store.requestCancel(repo.importId),
        stageAndPublish(repo.repositoryId, repo.importId, "w1"),
      ]);
      const status = (await importStatus(repo.importId)).status;
      const current = await store.getRepository(repo.repositoryId);
      if (publish.outcome === "published") {
        expect(status).toBe("succeeded");
        expect(cancel).toBe("not_active");
        expect(current?.currentSnapshot?.id).toBe(publish.snapshotId);
      } else {
        // Cancelled at publication, or refused earlier at staging (review B-6).
        expect(["cancelled", "refused"]).toContain(publish.outcome);
        expect(cancel).toBe("cancel_requested");
        expect(current?.currentSnapshot).toBeNull();
        await store.finishImport(repo.importId, "w1", { status: "cancelled" });
        expect((await importStatus(repo.importId)).status).toBe("cancelled");
      }
    }
  });

  it("keeps exactly one published snapshot and supersedes the previous one", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const first = await stageAndPublish(
      repo.repositoryId,
      repo.importId,
      "w1",
      COMMIT_A,
    );
    const second = await store.requestImport(repo.repositoryId, 3);
    if (!second.ok) throw new Error("second import");
    await store.claimImport(second.importId, "w2");
    const next = await stageAndPublish(
      repo.repositoryId,
      second.importId,
      "w2",
      COMMIT_B,
    );
    expect(next.outcome).toBe("published");
    const states = await pool.query(
      "SELECT id, state FROM app.repository_snapshots WHERE repository_id = $1",
      [repo.repositoryId],
    );
    const byId = Object.fromEntries(
      states.rows.map((row) => [row.id, row.state]),
    );
    expect(byId[first.snapshotId!]).toBe("superseded");
    expect(byId[next.snapshotId!]).toBe("published");
  });
});

describe("deletion races", () => {
  it("stops imports and refuses publication once deletion is requested", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const snapshotId = (await store.createStagingSnapshot({
      repositoryId: repo.repositoryId,
      importId: repo.importId,
      commitSha: COMMIT_A,
      refName: "main",
      rulesVersion: 1,
      workerId: "w1",
    }))!;
    expect(await store.requestDelete(repo.repositoryId)).toBe("accepted");
    expect(await store.requestDelete(repo.repositoryId)).toBe(
      "already_deleting",
    );
    expect((await importStatus(repo.importId)).status).toBe("cancel_requested");
    const outcome = await store.publishSnapshot({
      importId: repo.importId,
      workerId: "w1",
      repositoryId: repo.repositoryId,
      snapshotId,
      refName: "main",
      commitSha: COMMIT_A,
      counts: {
        fileCount: 0,
        includedCount: 0,
        excludedCount: 0,
        includedBytes: 0,
      },
    });
    expect(outcome).toBe("deleting");
    // A running import with a fresh heartbeat blocks row deletion.
    expect(await store.isDeletionBlocked(repo.repositoryId, 60_000)).toBe(true);
    expect(await store.deleteRepositoryRows(repo.repositoryId, 60_000)).toBe(
      "blocked",
    );
    await store.deleteSnapshotRow(snapshotId);
    await store.finishImport(repo.importId, "w1", { status: "cancelled" });
    expect(await store.isDeletionBlocked(repo.repositoryId, 60_000)).toBe(
      false,
    );
    expect(await store.deleteRepositoryRows(repo.repositoryId, 60_000)).toBe(
      "deleted",
    );
    expect(await store.getRepository(repo.repositoryId)).toBeNull();
    expect(await store.requestImport(repo.repositoryId, 3)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });

  it("refuses new imports and claims for a repository being deleted", async () => {
    const repo = await newRepository();
    await store.requestDelete(repo.repositoryId);
    expect(await store.claimImport(repo.importId, "w1")).toBeNull();
    expect(await store.requestImport(repo.repositoryId, 3)).toMatchObject({
      ok: false,
      reason: "deleting",
    });
    const duplicate = await store.createRepositoryWithImport({
      projectId: repo.projectId,
      owner: "octo",
      name: repo.name,
      ownerKey: "octo",
      nameKey: repo.name,
      canonicalUrl: `https://github.com/octo/${repo.name}.git`,
      maxAttempts: 3,
    });
    expect(duplicate).toMatchObject({
      ok: false,
      reason: "duplicate",
      deleting: true,
    });
  });

  it("blocks deletion while a reader holds a snapshot lease", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const { snapshotId } = await stageAndPublish(
      repo.repositoryId,
      repo.importId,
      "w1",
    );
    const lease = await store.acquireSnapshotLease(
      snapshotId!,
      "reader",
      60_000,
    );
    expect(lease).not.toBeNull();
    await store.requestDelete(repo.repositoryId);
    expect(await store.isDeletionBlocked(repo.repositoryId, 60_000)).toBe(true);
    expect(
      await store.acquireSnapshotLease(snapshotId!, "reader-2", 60_000),
    ).toBeNull();
    await store.releaseSnapshotLease(lease!);
    expect(await store.deleteRepositoryRows(repo.repositoryId, 60_000)).toBe(
      "deleted",
    );
  });
});

describe("crash recovery", () => {
  it("requeues an abandoned import and fences the stale worker out", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "crashed");
    await pool.query(
      "UPDATE app.repository_imports SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1",
      [repo.importId],
    );
    const reconciled = await store.reconcileStaleImports(60_000);
    expect(reconciled.requeued).toContain(repo.importId);
    expect(await importStatus(repo.importId)).toMatchObject({
      status: "queued",
      worker_id: null,
    });
    // The crashed worker, if it comes back, can no longer report or publish.
    expect(
      await store.reportProgress(repo.importId, "crashed", {
        phase: "cloning",
        percent: 50,
        receivedBytes: 0,
        filesDiscovered: 0,
      }),
    ).toBeNull();
    expect(
      await store.finishImport(repo.importId, "crashed", {
        status: "failed",
        code: "x",
        message: "x",
      }),
    ).toBe(false);
    const claimed = await store.claimImport(repo.importId, "fresh");
    expect(claimed?.attempt).toBe(2);
    // Review B-6: the stale worker can neither stage a snapshot nor write metadata.
    const { outcome } = await stageAndPublish(
      repo.repositoryId,
      repo.importId,
      "crashed",
    );
    expect(outcome).toBe("refused");
    expect(
      await store.updateRepositoryMetadata(
        repo.repositoryId,
        { description: "stale" },
        { importId: repo.importId, workerId: "crashed" },
      ),
    ).toBe(false);
    // Nor publish a snapshot the current owner staged.
    const staged = await store.createStagingSnapshot({
      repositoryId: repo.repositoryId,
      importId: repo.importId,
      commitSha: COMMIT_A,
      refName: "main",
      rulesVersion: 1,
      workerId: "fresh",
    });
    expect(staged).not.toBeNull();
    expect(
      await store.insertSnapshotFiles(staged!, [file(0, "src/a.ts")], {
        workerId: "crashed",
      }),
    ).toBe(false);
    expect(
      await store.publishSnapshot({
        importId: repo.importId,
        workerId: "crashed",
        repositoryId: repo.repositoryId,
        snapshotId: staged!,
        refName: "main",
        commitSha: COMMIT_A,
        counts: {
          fileCount: 0,
          includedCount: 0,
          excludedCount: 0,
          includedBytes: 0,
        },
      }),
    ).toBe("lost");
  });

  it("fails an abandoned import that has used all attempts", async () => {
    const repo = await newRepository();
    await pool.query(
      "UPDATE app.repository_imports SET attempt = max_attempts - 1 WHERE id = $1",
      [repo.importId],
    );
    await store.claimImport(repo.importId, "crashed");
    await pool.query(
      "UPDATE app.repository_imports SET heartbeat_at = now() - interval '10 minutes' WHERE id = $1",
      [repo.importId],
    );
    const reconciled = await store.reconcileStaleImports(60_000);
    expect(reconciled.failed).toBeGreaterThanOrEqual(1);
    expect((await importStatus(repo.importId)).status).toBe("failed");
  });

  it("finds staging snapshots orphaned by a crash", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "crashed");
    const snapshotId = (await store.createStagingSnapshot({
      repositoryId: repo.repositoryId,
      importId: repo.importId,
      commitSha: COMMIT_A,
      refName: "main",
      rulesVersion: 1,
      workerId: "crashed",
    }))!;
    await store.finishImport(repo.importId, "crashed", {
      status: "failed",
      code: "internal",
      message: "x",
    });
    const orphans = await store.listOrphanStagingSnapshots(0);
    expect(orphans.map((orphan) => orphan.snapshotId)).toContain(snapshotId);
  });
});

describe("snapshot pruning", () => {
  it("prunes superseded snapshots only after the grace period and with no active readers", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const first = await stageAndPublish(
      repo.repositoryId,
      repo.importId,
      "w1",
      COMMIT_A,
    );
    const lease = await store.acquireSnapshotLease(
      first.snapshotId!,
      "reader",
      60_000,
    );
    const second = await store.requestImport(repo.repositoryId, 3);
    if (!second.ok) throw new Error("second import");
    await store.claimImport(second.importId, "w2");
    await stageAndPublish(repo.repositoryId, second.importId, "w2", COMMIT_B);

    const withLease = await store.claimPrunableSnapshots(0);
    expect(withLease.map((item) => item.snapshotId)).not.toContain(
      first.snapshotId,
    );
    const inGrace = await store.claimPrunableSnapshots(60 * 60_000);
    expect(inGrace.map((item) => item.snapshotId)).not.toContain(
      first.snapshotId,
    );
    await store.releaseSnapshotLease(lease!);
    const claimed = await store.claimPrunableSnapshots(0);
    expect(claimed.map((item) => item.snapshotId)).toContain(first.snapshotId);
    await store.deleteSnapshotRow(first.snapshotId!);
    const rows = await pool.query(
      "SELECT count(*)::int AS n FROM app.snapshot_files WHERE snapshot_id = $1",
      [first.snapshotId],
    );
    expect(rows.rows[0].n).toBe(0);
  });
});

describe("snapshot file storage", () => {
  it("stores non-UTF-8 paths losslessly and keeps gitlinks well-formed", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const snapshotId = (await store.createStagingSnapshot({
      repositoryId: repo.repositoryId,
      importId: repo.importId,
      commitSha: COMMIT_A,
      refName: "main",
      rulesVersion: 1,
      workerId: "w1",
    }))!;
    const raw = Buffer.from([0x62, 0xff, 0x2e, 0x74, 0x73]);
    const lookalike = Buffer.from("b\\xff.ts");
    const files = [
      file(0, "src/a.ts"),
      file(1, raw),
      file(2, lookalike),
      file(3, "sub", { mode: "160000", objectType: "commit", sizeBytes: null }),
      file(4, "ünïcode/ファイル.ts"),
    ];
    await store.insertSnapshotFiles(snapshotId, files, { workerId: "w1" });
    const stored = await pool.query(
      "SELECT ordinal, path_bytes, path_utf8, display_path, object_type, size_bytes, included, exclusion_reason FROM app.snapshot_files WHERE snapshot_id = $1 ORDER BY ordinal",
      [snapshotId],
    );
    expect(Buffer.compare(stored.rows[1].path_bytes, raw)).toBe(0);
    expect(stored.rows[1]).toMatchObject({
      path_utf8: false,
      display_path: "b\\xff.ts",
      included: false,
    });
    expect(stored.rows[2].display_path).toBe("b\\\\xff.ts");
    expect(stored.rows[3]).toMatchObject({
      object_type: "commit",
      size_bytes: null,
      included: false,
      exclusion_reason: "submodule",
    });
    expect(stored.rows[4]).toMatchObject({
      path_utf8: true,
      display_path: "ünïcode/ファイル.ts",
      included: true,
    });

    // The database itself rejects malformed rows, so a bug elsewhere cannot corrupt them.
    const insert = (overrides: Record<string, unknown>) =>
      pool.query(
        `INSERT INTO app.snapshot_files (snapshot_id, ordinal, path_bytes, path_sha256, display_path, path_utf8,
           object_type, object_sha, mode, size_bytes, included, exclusion_reason, language)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NULL)`,
        [
          snapshotId,
          overrides.ordinal ?? 100,
          Buffer.from("x"),
          overrides.sha ?? Buffer.alloc(32, Number(overrides.ordinal ?? 100)),
          "x",
          overrides.utf8 ?? true,
          overrides.type ?? "blob",
          "f".repeat(40),
          overrides.mode ?? "100644",
          overrides.size === undefined ? 1 : overrides.size,
          overrides.included ?? true,
          overrides.reason ?? null,
        ],
      );
    await expect(
      insert({
        ordinal: 101,
        type: "commit",
        mode: "160000",
        size: 5,
        included: false,
        reason: "submodule",
      }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insert({
        ordinal: 102,
        type: "commit",
        mode: "160000",
        size: null,
        included: true,
      }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insert({ ordinal: 103, utf8: false, included: true }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insert({ ordinal: 104, included: false, reason: null }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insert({ ordinal: 105, sha: files[0]!.pathSha256 }),
    ).rejects.toMatchObject({ code: "23505" });
  });

  it("pages files by ordinal and invalidates cursors after a re-import", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const snapshotId = (await store.createStagingSnapshot({
      repositoryId: repo.repositoryId,
      importId: repo.importId,
      commitSha: COMMIT_A,
      refName: "main",
      rulesVersion: 1,
      workerId: "w1",
    }))!;
    await store.insertSnapshotFiles(
      snapshotId,
      Array.from({ length: 1205 }, (_, index) => file(index, `f/${index}.ts`)),
      { workerId: "w1" },
    );
    await store.publishSnapshot({
      importId: repo.importId,
      workerId: "w1",
      repositoryId: repo.repositoryId,
      snapshotId,
      refName: "main",
      commitSha: COMMIT_A,
      counts: {
        fileCount: 1205,
        includedCount: 1205,
        excludedCount: 0,
        includedBytes: 12050,
      },
    });
    const seen: number[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page = await store.listFiles(repo.repositoryId, {
        cursor,
        limit: 500,
        filter: "all",
      });
      if (!page.ok) throw new Error(page.reason);
      seen.push(...page.files.map((item) => item.ordinal));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen).toEqual(Array.from({ length: 1205 }, (_, index) => index));

    const first = await store.listFiles(repo.repositoryId, {
      limit: 10,
      filter: "all",
    });
    if (!first.ok) throw new Error(first.reason);
    const second = await store.requestImport(repo.repositoryId, 3);
    if (!second.ok) throw new Error("second import");
    await store.claimImport(second.importId, "w2");
    await stageAndPublish(repo.repositoryId, second.importId, "w2", COMMIT_B);
    const stale = await store.listFiles(repo.repositoryId, {
      cursor: first.nextCursor!,
      limit: 10,
      filter: "all",
    });
    expect(stale).toEqual({ ok: false, reason: "snapshot_changed" });
    expect(
      await store.listFiles(repo.repositoryId, {
        cursor: "garbage!",
        limit: 10,
        filter: "all",
      }),
    ).toEqual({
      ok: false,
      reason: "invalid_cursor",
    });
    // Review B-3: an ordinal beyond INTEGER is rejected as a bad cursor, not a 500.
    const current = (await store.getRepository(repo.repositoryId))!
      .currentSnapshot!.id;
    const huge = Buffer.from(
      JSON.stringify({ s: current, o: 3_000_000_000 }),
    ).toString("base64url");
    expect(
      await store.listFiles(repo.repositoryId, {
        cursor: huge,
        limit: 10,
        filter: "all",
      }),
    ).toEqual({ ok: false, reason: "invalid_cursor" });
  });

  it("bounds a file page by bytes, whatever the path lengths (review B-4)", async () => {
    const COUNT = 1000;
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    // Paths of 1,000 control characters. Since ING-003 (S10) each is displayed as the
    // visible escape "\u{0001}" (9 bytes in JSON) and the display path is capped at
    // 1,024 characters, so about 1.2 KB a row: 1,000 rows need several 512 KiB pages.
    const files = Array.from({ length: COUNT }, (_, index) =>
      file(index, `${String(index).padStart(4, "0")}${"\u0001".repeat(1000)}`),
    );
    const snapshotId = (await store.createStagingSnapshot({
      repositoryId: repo.repositoryId,
      importId: repo.importId,
      commitSha: COMMIT_A,
      refName: "main",
      rulesVersion: 1,
      workerId: "w1",
    }))!;
    expect(
      await store.insertSnapshotFiles(snapshotId, files, { workerId: "w1" }),
    ).toBe(true);
    expect(
      await store.publishSnapshot({
        importId: repo.importId,
        workerId: "w1",
        repositoryId: repo.repositoryId,
        snapshotId,
        refName: "main",
        commitSha: COMMIT_A,
        counts: {
          fileCount: COUNT,
          includedCount: 0,
          excludedCount: COUNT,
          includedBytes: 0,
        },
      }),
    ).toBe("published");
    const seen: number[] = [];
    let cursor: string | undefined;
    let pages = 0;
    for (;;) {
      const page = await store.listFiles(repo.repositoryId, {
        cursor,
        limit: 500,
        filter: "all",
      });
      if (!page.ok) throw new Error(page.reason);
      pages += 1;
      expect(Buffer.byteLength(JSON.stringify(page.files))).toBeLessThanOrEqual(
        MAX_FILE_PAGE_BYTES,
      );
      seen.push(...page.files.map((item) => item.ordinal));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(Array.from({ length: COUNT }, (_, index) => index));
  });
});

describe("review remediation: projects, leases and storage identity", () => {
  it("reports a project whose only repositories are being deleted (review B-5)", async () => {
    const repo = await newRepository();
    await store.requestCancel(repo.importId);
    expect(await store.requestDelete(repo.repositoryId)).toBe("accepted");
    expect(await store.deleteProject(repo.projectId)).toBe(
      "repositories_deleting",
    );
    const active = await newRepository();
    expect(await store.deleteProject(active.projectId)).toBe("not_empty");
  });

  it("does not grant a lease that races a deletion (review B-7)", async () => {
    const repo = await newRepository();
    await store.claimImport(repo.importId, "w1");
    const { snapshotId } = await stageAndPublish(
      repo.repositoryId,
      repo.importId,
      "w1",
    );
    // A deletion holds the repository row while it commits.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT 1 FROM app.repositories WHERE id = $1 FOR UPDATE",
        [repo.repositoryId],
      );
      const lease = store.acquireSnapshotLease(snapshotId!, "reader", 60_000);
      const settled = await Promise.race([
        lease.then(() => "settled"),
        new Promise((done) => setTimeout(() => done("waiting"), 500)),
      ]);
      // The lease waits for the repository row instead of reading it unlocked.
      expect(settled).toBe("waiting");
      await client.query(
        "UPDATE app.repositories SET lifecycle = 'deleting' WHERE id = $1",
        [repo.repositoryId],
      );
      await client.query("COMMIT");
      expect(await lease).toBeNull();
    } finally {
      client.release();
    }
  });

  it("reads the storage identity bound to this database instance (review A-1)", async () => {
    const identity = await store.getStorageIdentity();
    expect(identity).not.toBeNull();
    expect(identity!.installationId).toBe(await store.getInstallationId());
    expect(identity!.databaseOid).toMatch(/^[0-9]+$/);
    expect(identity!.clusterId).toMatch(/^[0-9]+$/);
    const oid = await pool.query(
      "SELECT oid::text AS oid FROM pg_database WHERE datname = current_database()",
    );
    expect(identity!.databaseOid).toBe(oid.rows[0].oid);
  });

  it("knows which import ids exist", async () => {
    const repo = await newRepository();
    const unknown = randomUUID();
    expect(
      await store.existingImportIds([repo.importId, unknown, "not-a-uuid"]),
    ).toEqual(new Set([repo.importId]));
  });
});
