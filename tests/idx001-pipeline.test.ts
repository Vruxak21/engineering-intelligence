import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import { createSourceReader } from "../apps/api/src/source-reader.ts";
import { startRepositoryWorker } from "../apps/worker/src/repository-worker.ts";
import {
  importEnv,
  indexEnv,
  securityEnv,
} from "../packages/config/src/index.ts";
import {
  GIT_MINIMUM_DESCRIPTION,
  isOwnershipVerified,
  snapshotDirectory,
  verifyStorageOwnership,
} from "../packages/ingestion/src/index.ts";
import { createRepositoryJobQueue } from "../packages/queue/src/index.ts";
import { createLocalStorage } from "../packages/storage/src/index.ts";
import { testAuth, withSession } from "./helpers/test-auth.ts";
import {
  createCodeIndexStore,
  createRepositoryPool,
} from "../packages/database/src/index.ts";
import {
  DEFAULT_PARSER_LIMITS,
  INDEXER_VERSION,
  runSnapshotIndex,
  type IndexJobDependencies,
} from "../packages/indexing/src/index.ts";
import {
  createIndexFixtures,
  sampleFiles,
  type FixtureFiles,
} from "./helpers/index-fixture.ts";
import { HOSTILE_SOURCES } from "./helpers/hostile-sources.ts";
import { requirePatchedGit } from "./helpers/patched-git.ts";
import { listProcesses } from "./helpers/processes.ts";
import { removeTree } from "./helpers/remove-tree.ts";

/**
 * IDX-001 against PostgreSQL, real Git object stores and the real parser process: plan I01 to
 * I03 and J01 to J03, refinements A3, A6 and A7. Runs only on the harness's own database.
 */

const databaseUrl = process.env.DATABASE_URL;
if (
  !databaseUrl ||
  !/^\/engineering_intelligence_test_/u.test(new URL(databaseUrl).pathname)
)
  throw new Error("These tests need the isolated integration database");
const GIT = requirePatchedGit();

const pool = createRepositoryPool(databaseUrl, {
  max: 12,
  statementTimeoutMs: 60_000,
});
let dataRoot: string;
let fixtures: ReturnType<typeof createIndexFixtures>;
beforeAll(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "idx001-"));
  fixtures = createIndexFixtures({ pool, dataRoot, gitBinary: GIT });
  // Claimed while it is empty, as a new installation does: the worker reads no other storage.
  const claimed = await verifyStorageOwnership(
    await createLocalStorage(dataRoot),
    await fixtures.repositories.getStorageIdentity(),
  );
  expect(isOwnershipVerified(claimed)).toBe(true);
});
afterAll(async () => {
  await pool.end();
  await removeTree(dataRoot);
});

const run = (indexId: string, overrides: Partial<IndexJobDependencies> = {}) =>
  runSnapshotIndex(fixtures.dependencies(overrides), indexId);

async function indexed(
  files: FixtureFiles,
  repository?: { id: string; storageId: string },
) {
  const target = repository ?? (await fixtures.createRepository());
  const snapshot = await fixtures.publish(target, files);
  expect(await run(snapshot.indexId)).toEqual({ outcome: "ready" });
  return { repository: target, ...snapshot };
}

const row = async (indexId: string) =>
  (
    await pool.query("SELECT * FROM app.snapshot_indexes WHERE id = $1", [
      indexId,
    ])
  ).rows[0];

async function until<T>(
  probe: () => Promise<T | undefined | false>,
  timeoutMs = 20_000,
) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > end) throw new Error("Timed out waiting");
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** The pool, with a hook before every statement of a transaction (counted from 1). */
function interceptQueries(
  before: (
    count: number,
    text: string,
    values: unknown[] | undefined,
    client: Pick<typeof pool, "query">,
  ) => Promise<void>,
) {
  const bound = (from: object, name: string | symbol) => {
    const value = Reflect.get(from, name) as unknown;
    return typeof value === "function" ? (value.bind(from) as unknown) : value;
  };
  return new Proxy(pool, {
    get(from, name) {
      if (name !== "connect") return bound(from, name);
      return async () => {
        const client = await from.connect();
        let count = 0;
        return new Proxy(client, {
          get(inner, member) {
            if (member !== "query") return bound(inner, member);
            return async (text: string, values?: unknown[]) => {
              count += 1;
              await before(count, text, values, inner);
              return inner.query(text, values);
            };
          },
        });
      };
    },
  });
}

/** Rows of a repository in every index table. */
async function rowCounts(repositoryId: string) {
  const result = await pool.query(
    `SELECT (SELECT count(*) FROM app.snapshot_indexes WHERE repository_id = $1)::int AS indexes,
       (SELECT count(*) FROM app.code_files WHERE repository_id = $1)::int AS files,
       (SELECT count(*) FROM app.code_symbols WHERE repository_id = $1)::int AS symbols,
       (SELECT count(*) FROM app.snapshot_index_files WHERE repository_id = $1)::int AS links`,
    [repositoryId],
  );
  return result.rows[0];
}
/** Results of this repository that no index uses. */
const unused = async (repositoryId: string) =>
  (
    await pool.query(
      `SELECT count(*)::int AS n FROM app.code_files f WHERE f.repository_id = $1
         AND NOT EXISTS (SELECT 1 FROM app.snapshot_index_files l WHERE l.file_id = f.id)`,
      [repositoryId],
    )
  ).rows[0].n as number;
async function cleanUp() {
  while ((await fixtures.store.cleanUpIndexes(100)) > 0);
}

describe("what a run stores", () => {
  it("fails on purpose for the CI-001 trial", async () => {
    expect((await pool.query("SELECT 1 AS one")).rows).toEqual([{ one: 2 }]);
  });

  it("indexes every included file and nothing else", async () => {
    const secret = "sentinel-value-that-must-not-be-stored";
    const { repository, snapshotId, indexId } = await (async () => {
      const target = await fixtures.createRepository();
      const snapshot = await fixtures.publish(
        target,
        {
          ...sampleFiles(12),
          "secret.ts": `export function hiddenInExcluded() {}\n`,
          "literal.ts": `export const TOKEN = "${secret}";\nfunction body() {\n  // ${secret}\n}\n`,
        },
        { excluded: ["secret.ts"] },
      );
      expect(await run(snapshot.indexId)).toEqual({ outcome: "ready" });
      return { repository: target, ...snapshot };
    })();
    const files = await fixtures.dump(indexId);
    expect(files.map((file) => file.path)).not.toContain("secret.ts");
    expect(files).toHaveLength(12 + 2 + 3 + 1);
    expect(files.find((file) => file.path === "README.md")).toMatchObject({
      grammar: "none",
      status: "fallback",
      reason: "unsupported_language",
      chunk_count: 1,
      symbols: [],
    });
    expect(files.find((file) => file.path === "bin/tool")).toMatchObject({
      grammar: "python",
      status: "parsed",
      symbol_count: 1,
    });
    expect(files.find((file) => file.path === "empty.py")).toMatchObject({
      byte_size: 0,
      line_count: 0,
      chunks: [],
    });
    // Names and signatures only: no body, comment or constant value reaches the database.
    expect(JSON.stringify(files)).not.toContain(secret);
    expect(JSON.stringify(files)).not.toContain("hiddenInExcluded");
    expect(await row(indexId)).toMatchObject({
      status: "ready",
      files_total: files.length,
      files_done: files.length,
      files_parsed: files.length - 1,
      files_fallback: 1,
      attempt: 1,
      error_code: null,
    });
    expect(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM app.snapshot_leases WHERE snapshot_id = $1",
          [snapshotId],
        )
      ).rows[0].n,
    ).toBe(0);
    expect(
      await fixtures.store.getRepositoryIndex(repository.id),
    ).toMatchObject({
      snapshotId,
      latest: { id: indexId, status: "ready" },
      ready: { id: indexId },
    });
  });

  it("gives large, damaged and hostile files bounded line chunks and a reason", async () => {
    const hostile = HOSTILE_SOURCES.find(
      (source) => source.name === "ts open generics",
    )!;
    const { indexId } = await indexed({
      "large.ts": "const a = 1;\n".repeat(200_000),
      "huge.bin.txt": "line\n".repeat(2_000_000),
      "latin1.py": Buffer.from([0x23, 0x20, 0xe9, 0x0a]),
      "hostile.ts": hostile.build(1024 * 1024),
      "fine.ts": "function fine() {}\n",
    });
    const files = Object.fromEntries(
      (await fixtures.dump(indexId)).map((file) => [file.path, file]),
    );
    expect(files["large.ts"]).toMatchObject({
      reason: "too_large",
      line_count: 200_000,
    });
    expect(files["huge.bin.txt"]).toMatchObject({
      reason: "unsupported_language",
      line_count: 2_000_000,
    });
    expect(files["latin1.py"]).toMatchObject({
      reason: "not_utf8",
      chunk_count: 1,
    });
    expect(files["hostile.ts"]).toMatchObject({ reason: "memory_limit" });
    expect(files["fine.ts"]).toMatchObject({
      status: "parsed",
      symbol_count: 1,
    });
    for (const file of Object.values(files) as Array<{
      byte_size: number;
      chunks: Array<{ start_byte: number; end_byte: number }>;
    }>) {
      const { chunks } = file;
      expect(chunks[0]!.start_byte).toBe(0);
      expect(chunks.at(-1)!.end_byte).toBe(file.byte_size);
      expect(chunks.length).toBeLessThanOrEqual(5_000);
      expect(
        chunks.every(
          (chunk, at) =>
            at === 0 || chunk.start_byte === chunks[at - 1]!.end_byte,
        ),
      ).toBe(true);
    }
  }, 60_000);
});

describe("incremental runs (plan I01, I02, refinement A3)", () => {
  it("parses only new contents, and equals a full rebuild", async () => {
    const first = sampleFiles(30);
    const base = await indexed(first);
    const second: FixtureFiles = { ...first };
    second["src/m3.ts"] = "export function changed() {}\n";
    second["src/added.py"] = "def added(): ...\n";
    second["moved/renamed.ts"] = first["src/m4.ts"]!;
    second["copy.ts"] = first["src/m5.ts"]!;
    delete second["src/m4.ts"];
    delete second["src/m6.ts"];
    const next = await fixtures.publish(base.repository, second);
    const parser = fixtures.countingParser();
    expect(await run(next.indexId, { createParser: parser.create })).toEqual({
      outcome: "ready",
    });
    expect(parser.parsed.sort()).toEqual([
      "def added(): ...\n",
      "export function changed() {}\n",
    ]);
    const total = Object.keys(second).length;
    expect(await row(next.indexId)).toMatchObject({
      files_total: total,
      files_reused: total - 2,
    });
    const rebuilt = await indexed(second);
    expect(await fixtures.dump(next.indexId)).toEqual(
      await fixtures.dump(rebuilt.indexId),
    );
    // Removed files are gone from what readers see.
    const search = await fixtures.store.searchSymbols(base.repository.id, {
      prefix: "f6",
      limit: 10,
    });
    expect(search).toMatchObject({ ok: true, symbols: [] });
  });

  it("parses nothing when the content has not changed", async () => {
    const files = sampleFiles(15);
    const { repository } = await indexed(files);
    const again = await fixtures.publish(repository, files);
    const parser = fixtures.countingParser();
    expect(await run(again.indexId, { createParser: parser.create })).toEqual({
      outcome: "ready",
    });
    expect(parser.parsed).toEqual([]);
    expect(await row(again.indexId)).toMatchObject({
      files_reused: Object.keys(files).length,
    });
  });

  it("never reuses a result of another grammar, version or repository", async () => {
    const code = "export function same() {}\n";
    const { repository } = await indexed({ "a.ts": code });
    const parser = fixtures.countingParser();
    // The same blob under another grammar.
    const other = await fixtures.publish(repository, {
      "a.ts": code,
      "a.js": code,
    });
    await run(other.indexId, { createParser: parser.create });
    expect(parser.parsed).toHaveLength(1);
    // The same blob and grammar for a newer indexer.
    const newer = await fixtures.publish(
      repository,
      { "a.ts": code },
      { index: INDEXER_VERSION + 1 },
    );
    await run(newer.indexId, {
      createParser: parser.create,
      indexerVersion: INDEXER_VERSION + 1,
    });
    expect(parser.parsed).toHaveLength(2);
    // Another repository in the same project.
    const project = (
      await pool.query(
        "SELECT project_id FROM app.repositories WHERE id = $1",
        [repository.id],
      )
    ).rows[0].project_id;
    const foreign = await fixtures.createRepository(project);
    const snapshot = await fixtures.publish(foreign, { "a.ts": code });
    await run(snapshot.indexId, { createParser: parser.create });
    expect(parser.parsed).toHaveLength(3);
  });

  it("reads a file again when the size limit is raised, or the owner asks for a retry", async () => {
    const text = `function big() {}\n${"// pad\n".repeat(1_000)}`;
    const target = await fixtures.createRepository();
    const small = { limits: { maxFileBytes: 2_000, maxSymbols: 1_000_000 } };
    const slow = fixtures.countingParser({
      ...DEFAULT_PARSER_LIMITS,
      parseTimeoutMs: 1,
    });
    const files = { "big.ts": text, "slow.js": "/[".repeat(100_000) };
    const first = await fixtures.publish(target, files);
    await run(first.indexId, { ...small, createParser: slow.create });
    expect(
      (await fixtures.dump(first.indexId)).map((file) => file.reason),
    ).toEqual(["too_large", "too_large"]);
    const second = await fixtures.publish(target, files);
    await run(second.indexId, { createParser: slow.create });
    expect((await fixtures.dump(second.indexId))[1]).toMatchObject({
      reason: "timeout",
    });
    // A new snapshot does not try the timed-out content again; a request does.
    const third = await fixtures.publish(target, files);
    const parser = fixtures.countingParser();
    await run(third.indexId, { createParser: parser.create });
    expect(parser.parsed).toEqual([]);
    const request = await fixtures.store.requestIndex({
      repositoryId: target.id,
      indexerVersion: INDEXER_VERSION,
      maxAttempts: 3,
    });
    if (!request.ok) throw new Error(request.reason);
    await run(request.indexId, { createParser: parser.create });
    expect(parser.parsed.some((start) => start.startsWith("/["))).toBe(true);
  }, 60_000);

  it("parses a file larger than a read batch when the owner allows its size", async () => {
    const maxFileBytes = 4 * 1024 * 1024;
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, {
      "a.ts": "function before() {}\n",
      "big.ts": `function big() {}\n${"// padding\n".repeat(300_000)}`,
      "z.ts": "function after() {}\n",
    });
    const parser = fixtures.countingParser({
      ...DEFAULT_PARSER_LIMITS,
      maxFileBytes,
    });
    await run(indexId, {
      createParser: parser.create,
      limits: { maxFileBytes, maxSymbols: 1_000_000 },
    });
    expect(
      (await fixtures.dump(indexId)).map((file) => [
        file.status,
        file.symbol_count,
      ]),
    ).toEqual([
      ["parsed", 1],
      ["parsed", 1],
      ["parsed", 1],
    ]);
  }, 30_000);

  it("stops storing symbols at the snapshot limit, and says for which files", async () => {
    const files = sampleFiles(20);
    const target = await fixtures.createRepository();
    const snapshot = await fixtures.publish(target, files);
    await run(snapshot.indexId, {
      limits: { maxFileBytes: 1024 * 1024, maxSymbols: 10 },
    });
    const limited = await fixtures.dump(snapshot.indexId);
    expect(limited.some((file) => file.reason === "symbol_quota")).toBe(true);
    expect(limited).toHaveLength(Object.keys(files).length);
    // With room again, the cut files are parsed.
    const again = await fixtures.publish(target, files);
    await run(again.indexId);
    const full = await indexed(files);
    expect(await fixtures.dump(again.indexId)).toEqual(
      await fixtures.dump(full.indexId),
    );
  });
});

describe("clean-up (plan I03)", () => {
  it("removes exactly what no index uses", async () => {
    const files = sampleFiles(20);
    const { repository, snapshotId } = await indexed(files);
    const kept = { ...files };
    for (let at = 0; at < 10; at += 1) delete kept[`src/m${at}.ts`];
    const next = await fixtures.publish(repository, kept);
    await run(next.indexId);
    await cleanUp();
    // The earlier snapshot still exists, so its results do too.
    expect(await rowCounts(repository.id)).toMatchObject({ indexes: 2 });
    expect(await unused(repository.id)).toBe(0);
    const before = await fixtures.dump(next.indexId);
    await pool.query(
      "UPDATE app.repository_snapshots SET state = 'pruning' WHERE id = $1",
      [snapshotId],
    );
    await fixtures.repositories.deleteSnapshotRow(snapshotId);
    expect(await unused(repository.id)).toBe(10);
    await cleanUp();
    expect(await unused(repository.id)).toBe(0);
    expect(await rowCounts(repository.id)).toMatchObject({
      indexes: 1,
      links: Object.keys(kept).length,
    });
    expect(await fixtures.dump(next.indexId)).toEqual(before);
  });

  it("never removes a result a running job is about to use", async () => {
    const files = sampleFiles(60);
    const { repository, snapshotId } = await indexed(files);
    for (let round = 0; round < 6; round += 1) {
      // Everything is unused at the start of each round: the worst case for the race.
      const next = await fixtures.publish(repository, files);
      await pool.query(
        "DELETE FROM app.snapshot_indexes WHERE repository_id = $1 AND id <> $2",
        [repository.id, next.indexId],
      );
      let running = true;
      const cleaning = Promise.all(
        [1, 2, 3].map(async () => {
          while (running) await fixtures.store.cleanUpIndexes(7);
        }),
      );
      const result = await run(next.indexId);
      running = false;
      await cleaning;
      expect(result).toEqual({ outcome: "ready" });
      expect(await fixtures.dump(next.indexId)).toHaveLength(
        Object.keys(files).length,
      );
    }
    expect(snapshotId).toBeTruthy();
  }, 60_000);
});

describe("progress, cancellation and publication (plan J01, J03)", () => {
  it("shows progress that never goes back, and no symbol before the end", async () => {
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, sampleFiles(1_500));
    const parser = fixtures.heldParser(1_100);
    const job = run(indexId, {
      heartbeatIntervalMs: 20,
      createParser: parser.create,
    });
    const seen: Array<{ done: number; total: number; found: number }> = [];
    let finished = false;
    void job.finally(() => (finished = true));
    while (!finished) {
      const search = await fixtures.store.searchSymbols(target.id, {
        prefix: "",
        limit: 500,
      });
      const state = await row(indexId);
      if (state.status === "running")
        seen.push({
          done: state.files_done,
          total: state.files_total,
          found: search.ok ? search.symbols.length : -1,
        });
      // Goes on once a part of the progress, and several states, were seen.
      if (seen.length > 5 && seen.at(-1)!.done > 0) parser.release();
    }
    expect(await job).toEqual({ outcome: "ready" });
    expect(seen.length).toBeGreaterThan(5);
    expect(seen.every((item) => item.found === -1)).toBe(true);
    expect(seen.map((item) => item.done)).toEqual(
      seen.map((item) => item.done).sort((a, b) => a - b),
    );
    expect(seen.some((item) => item.done > 0 && item.done < item.total)).toBe(
      true,
    );
  }, 60_000);

  it("keeps the old index for readers while it is rebuilt, and swaps them at once", async () => {
    const files = sampleFiles(200);
    const { repository, indexId } = await indexed(files);
    const request = await fixtures.store.requestIndex({
      repositoryId: repository.id,
      indexerVersion: INDEXER_VERSION + 1,
      maxAttempts: 3,
    });
    if (!request.ok) throw new Error(request.reason);
    expect(
      await fixtures.store.requestIndex({
        repositoryId: repository.id,
        indexerVersion: INDEXER_VERSION + 1,
        maxAttempts: 3,
      }),
    ).toEqual({ ok: false, reason: "already_active" });
    const job = run(request.indexId, { indexerVersion: INDEXER_VERSION + 1 });
    let finished = false;
    void job.finally(() => (finished = true));
    const sources = new Set<string>();
    while (!finished) {
      const search = await fixtures.store.searchSymbols(repository.id, {
        prefix: "c1",
        limit: 500,
      });
      if (!search.ok) throw new Error(search.reason);
      sources.add(search.indexId);
      expect(search.symbols).toHaveLength(111);
    }
    expect(await job).toEqual({ outcome: "ready" });
    expect(sources.has(indexId)).toBe(true);
    expect(await row(indexId)).toMatchObject({ status: "superseded" });
    await cleanUp();
    expect(await row(indexId)).toBeUndefined();
    expect(await unused(repository.id)).toBe(0);
  }, 60_000);

  it("cancels within 5 s, also while a hostile file is being parsed", async () => {
    const target = await fixtures.createRepository();
    const { indexId, snapshotId } = await fixtures.publish(target, {
      "a.ts": "function kept() {}\n",
      "b.js": "/[".repeat(512 * 1024),
    });
    const parser = fixtures.countingParser({
      ...DEFAULT_PARSER_LIMITS,
      parseTimeoutMs: 60_000,
    });
    const job = run(indexId, {
      createParser: parser.create,
      heartbeatIntervalMs: 1_000,
    });
    await until(async () => parser.parsed.length === 2);
    await new Promise((done) => setTimeout(done, 300));
    const started = Date.now();
    expect(await fixtures.store.requestIndexCancel(indexId)).toBe(
      "cancel_requested",
    );
    expect(await job).toEqual({ outcome: "cancelled" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await row(indexId)).toMatchObject({ status: "cancelled" });
    expect(await fixtures.store.requestIndexCancel(indexId)).toBe("not_active");
    expect(await fixtures.store.requestIndexCancel(randomUUID())).toBe(
      "not_found",
    );
    // The lease is given back, and the repository can be indexed again.
    expect(
      (
        await pool.query(
          "SELECT 1 FROM app.snapshot_leases WHERE snapshot_id = $1",
          [snapshotId],
        )
      ).rowCount,
    ).toBe(0);
  }, 60_000);

  it("cancels a queued run at once, and runs a job delivered twice only once", async () => {
    const target = await fixtures.createRepository();
    const first = await fixtures.publish(target, {
      "a.ts": "function a() {}\n",
    });
    expect(await fixtures.store.requestIndexCancel(first.indexId)).toBe(
      "cancelled",
    );
    expect(await run(first.indexId)).toEqual({ outcome: "skipped" });
    const second = await fixtures.publish(target, sampleFiles(20));
    const outcomes = await Promise.all(
      [1, 2, 3].map(() => run(second.indexId)),
    );
    expect(outcomes.map((item) => item.outcome).sort()).toEqual([
      "ready",
      "skipped",
      "skipped",
    ]);
  });

  it("refuses to publish an index with a file missing", async () => {
    const target = await fixtures.createRepository();
    const { indexId, snapshotId } = await fixtures.publish(
      target,
      sampleFiles(3),
    );
    const claimed = (await fixtures.store.claimIndex(
      indexId,
      "w",
      INDEXER_VERSION,
    ))!;
    expect(
      await fixtures.store.publishIndex({ ...claimed, workerId: "w" }),
    ).toBe("incomplete");
    expect(
      await fixtures.store.publishIndex({ ...claimed, workerId: "other" }),
    ).toBe("lost");
    expect(
      await fixtures.store.finishIndex(indexId, "other", {
        status: "cancelled",
      }),
    ).toBe(false);
    expect(snapshotId).toBe(claimed.snapshotId);
  });
});

describe("interruptions (plan J02, refinement A7)", () => {
  it("survives being killed at any moment", async () => {
    const files = sampleFiles(250);
    const expected = await fixtures.dump((await indexed(files)).indexId);
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, files);
    await pool.query(
      "UPDATE app.snapshot_indexes SET max_attempts = 10 WHERE id = $1",
      [indexId],
    );
    const states = new Set<string>();
    for (const delay of [30, 80, 130, 180, 240, 320]) {
      const child = fork(
        fileURLToPath(new URL("./helpers/index-child.ts", import.meta.url)),
        [indexId, dataRoot],
        {
          env: {
            PATH: process.env.PATH,
            DATABASE_URL: databaseUrl,
            GIT_BINARY: GIT,
          },
          stdio: ["ignore", "ignore", "inherit", "ipc"],
        },
      );
      const exited = new Promise((done) => child.once("exit", done));
      await new Promise((done) => child.once("message", done));
      await new Promise((done) => setTimeout(done, delay));
      const state = await row(indexId);
      child.kill("SIGKILL");
      await exited;
      states.add(`${state.phase}`);
      if (state.status === "ready") break;
      // The parser process ends by itself once its input closes.
      await until(async () => parserProcesses(child.pid!) === 0, 10_000);
      await fixtures.store.reconcileStaleIndexes(0);
      expect((await row(indexId)).status).toMatch(/^(queued|ready)$/u);
    }
    if ((await row(indexId)).status === "queued")
      expect(await run(indexId)).toEqual({ outcome: "ready" });
    expect(states.size).toBeGreaterThan(1);
    expect(await fixtures.dump(indexId)).toEqual(expected);
    await cleanUp();
    expect(await unused(target.id)).toBe(0);
  }, 120_000);

  /** Parser processes left by a worker that is gone have no parent of their own any more. */
  function parserProcesses(worker: number) {
    return listProcesses().filter(
      (item) =>
        item.command.includes("parser-process.ts") &&
        (item.parent === worker || item.parent === 1),
    ).length;
  }

  it("hands a run on at shutdown without using an attempt", async () => {
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, sampleFiles(800));
    const shutdown = new AbortController();
    const handed: string[] = [];
    // More files than are stored at once, held after some of them were stored.
    const held = fixtures.heldParser(700);
    const job = run(indexId, {
      createParser: held.create,
      shutdownSignal: shutdown.signal,
      onInterrupted: async (id) => void handed.push(id),
    });
    await held.reached;
    const started = Date.now();
    shutdown.abort();
    await until(async () => (await row(indexId)).status === "queued", 2_000);
    expect(await row(indexId)).toMatchObject({
      attempt: 0,
      enqueued_at: null,
      error_code: "worker_lost",
    });
    expect(await job).toEqual({ outcome: "interrupted" });
    expect(Date.now() - started).toBeLessThan(2_500);
    expect(handed).toEqual([indexId]);
    // The next worker continues with what was stored.
    const parser = fixtures.countingParser();
    expect(await run(indexId, { createParser: parser.create })).toEqual({
      outcome: "ready",
    });
    expect(parser.parsed.length).toBeLessThan(882);
    expect(await row(indexId)).toMatchObject({ attempt: 1 });
  }, 60_000);

  it("retries infrastructure errors up to the limit, then fails and keeps the files usable", async () => {
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, sampleFiles(3));
    const broken: Partial<IndexJobDependencies> = {
      openSnapshot: async () => {
        throw new Error("disk trouble");
      },
    };
    expect(await run(indexId, broken)).toEqual({
      outcome: "requeued",
      code: "internal",
    });
    expect(await run(indexId, broken)).toEqual({
      outcome: "requeued",
      code: "internal",
    });
    expect(await run(indexId, broken)).toEqual({
      outcome: "failed",
      code: "internal",
    });
    expect(await row(indexId)).toMatchObject({
      status: "failed",
      error_code: "internal",
    });
    const files = await fixtures.repositories.listFiles(target.id, {
      limit: 10,
      filter: "all",
    });
    expect(files).toMatchObject({ ok: true });
    // Not repeated by itself; the owner can ask.
    await fixtures.store.queueMissingIndexes({
      indexerVersion: INDEXER_VERSION,
      maxAttempts: 3,
      limit: 1_000,
    });
    expect(
      (await fixtures.store.getRepositoryIndex(target.id))!.latest!.status,
    ).toBe("failed");
  });

  it("does not repeat a run whose stored snapshot is damaged", async () => {
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, sampleFiles(3));
    await pool.query(
      `UPDATE app.snapshot_files SET object_sha = repeat('a', 40)
       WHERE ordinal = 1 AND snapshot_id = (SELECT snapshot_id FROM app.snapshot_indexes WHERE id = $1)`,
      [indexId],
    );
    expect(await run(indexId)).toEqual({
      outcome: "failed",
      code: "integrity_failed",
    });
  });
});

describe("re-import, deletion and leases during a run (refinements A6, A7)", () => {
  it("stops when a new snapshot is published, and only the new one is readable", async () => {
    const target = await fixtures.createRepository();
    const first = await fixtures.publish(target, sampleFiles(30));
    const parser = fixtures.heldParser(10);
    const job = run(first.indexId, { createParser: parser.create });
    await parser.reached;
    const second = await fixtures.publish(target, sampleFiles(5, "v2"));
    parser.release();
    expect(await job).toEqual({ outcome: "lost" });
    expect(await row(first.indexId)).toMatchObject({ status: "superseded" });
    expect(await run(second.indexId)).toEqual({ outcome: "ready" });
    expect(
      await fixtures.store.searchSymbols(target.id, { prefix: "", limit: 1 }),
    ).toMatchObject({
      ok: true,
      snapshotId: second.snapshotId,
    });
  }, 60_000);

  it("never deadlocks with deletion or publication, whenever they come", async () => {
    for (let round = 0; round < 12; round += 1) {
      const target = await fixtures.createRepository();
      const { indexId } = await fixtures.publish(target, sampleFiles(150));
      const job = run(indexId);
      await new Promise((done) => setTimeout(done, 20 + round * 15));
      if (round % 2)
        await fixtures.publish(target, { "a.ts": "" }, { index: null });
      expect(await fixtures.repositories.requestDelete(target.id)).toBe(
        "accepted",
      );
      expect((await job).outcome).toMatch(/^(lost|ready|skipped)$/u);
      expect(
        await fixtures.repositories.deleteRepositoryRows(target.id, 60_000),
      ).toBe("deleted");
    }
  }, 60_000);

  it("does not keep a deletion waiting, and leaves nothing behind", async () => {
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, sampleFiles(30));
    // Never released: the deletion itself has to end the run.
    const parser = fixtures.heldParser(10);
    const job = run(indexId, { createParser: parser.create });
    await parser.reached;
    const started = Date.now();
    expect(await fixtures.repositories.requestDelete(target.id)).toBe(
      "accepted",
    );
    expect(await job).toEqual({ outcome: "lost" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(
      await fixtures.repositories.deleteRepositoryRows(target.id, 60_000),
    ).toBe("deleted");
    expect(await rowCounts(target.id)).toEqual({
      indexes: 0,
      files: 0,
      symbols: 0,
      links: 0,
    });
    const orphans = await pool.query(
      `SELECT (SELECT count(*) FROM app.code_chunks c LEFT JOIN app.code_files f ON f.id = c.file_id WHERE f.id IS NULL)::int
         + (SELECT count(*) FROM app.code_module_refs c LEFT JOIN app.code_files f ON f.id = c.file_id WHERE f.id IS NULL)::int AS n`,
    );
    expect(orphans.rows[0].n).toBe(0);
  }, 60_000);

  it("keeps a leased snapshot from being pruned, and refuses a lease once pruning began", async () => {
    const { repository, snapshotId } = await indexed({
      "a.ts": "function a() {}\n",
    });
    const {
      acquireSnapshotLease,
      claimPrunableSnapshots,
      renewSnapshotLease,
      releaseSnapshotLease,
    } = fixtures.repositories;
    await fixtures.publish(
      repository,
      { "a.ts": "function b() {}\n" },
      { index: null },
    );
    // Without being asked for, a lease is still only given on the published snapshot.
    expect(await acquireSnapshotLease(snapshotId, "test", 60_000)).toBeNull();
    const lease = (await acquireSnapshotLease(snapshotId, "test", 60_000, {
      superseded: true,
    }))!;
    const pruned = async () =>
      (await claimPrunableSnapshots(0)).some(
        (item) => item.snapshotId === snapshotId,
      );
    expect(await pruned()).toBe(false);
    expect(await renewSnapshotLease(lease, 60_000)).toBe(true);
    await releaseSnapshotLease(lease);
    expect(await renewSnapshotLease(lease, 60_000)).toBe(false);
    expect(await pruned()).toBe(true);
    expect(
      await acquireSnapshotLease(snapshotId, "test", 60_000, {
        superseded: true,
      }),
    ).toBeNull();
    // A link to it now says that the revision is gone. It never shows the current one.
    expect(
      await fixtures.store.getSnapshotFile(repository.id, snapshotId, 0),
    ).toEqual({
      ok: false,
      reason: "gone",
    });
  });

  it("never prunes a snapshot whose lease was granted at the same time", async () => {
    const { acquireSnapshotLease, claimPrunableSnapshots } =
      fixtures.repositories;
    for (let round = 0; round < 25; round += 1) {
      const target = await fixtures.createRepository();
      const { snapshotId } = await fixtures.publish(
        target,
        { "a.ts": "" },
        { index: null },
      );
      await fixtures.publish(target, { "a.ts": "1" }, { index: null });
      const [lease] = await Promise.all([
        acquireSnapshotLease(snapshotId, "race", 60_000, { superseded: true }),
        claimPrunableSnapshots(0),
        claimPrunableSnapshots(0),
      ]);
      expect(lease !== null).toBe(
        (await fixtures.repositories.getSnapshotState(snapshotId)) ===
          "superseded",
      );
    }
  }, 60_000);

  it("ends a run whose lease ran out", async () => {
    const target = await fixtures.createRepository();
    const { indexId, snapshotId } = await fixtures.publish(
      target,
      sampleFiles(30),
    );
    const parser = fixtures.heldParser(10);
    const job = run(indexId, { createParser: parser.create });
    await parser.reached;
    const removed = await pool.query(
      "DELETE FROM app.snapshot_leases WHERE snapshot_id = $1",
      [snapshotId],
    );
    expect(removed.rowCount).toBe(1);
    parser.release();
    expect(await job).toEqual({ outcome: "lost" });
    await fixtures.store.reconcileStaleIndexes(0);
    expect(await run(indexId)).toEqual({ outcome: "ready" });
  }, 60_000);
});

describe("snapshots without an index (plan R02)", () => {
  it("queues them once, oldest first, and again for a newer indexer version", async () => {
    const target = await fixtures.createRepository();
    const { snapshotId } = await fixtures.publish(target, sampleFiles(2), {
      index: null,
    });
    const queue = (indexerVersion: number) =>
      fixtures.store.queueMissingIndexes({
        indexerVersion,
        maxAttempts: 3,
        limit: 10_000,
      });
    const [a, b] = await Promise.all([
      queue(INDEXER_VERSION),
      queue(INDEXER_VERSION),
    ]);
    expect(a + b).toBeGreaterThan(0);
    const latest = async () =>
      (await fixtures.store.getRepositoryIndex(target.id))!.latest!;
    const first = await latest();
    expect(first).toMatchObject({ snapshotId, status: "queued" });
    expect(await fixtures.store.listIndexesToEnqueue(60_000, 10_000)).toContain(
      first.id,
    );
    await fixtures.store.markIndexEnqueued(first.id);
    expect(
      await fixtures.store.listIndexesToEnqueue(60_000, 10_000),
    ).not.toContain(first.id);
    await run(first.id);
    await queue(INDEXER_VERSION);
    expect((await latest()).id).toBe(first.id);
    await queue(INDEXER_VERSION + 1);
    expect(await latest()).toMatchObject({
      status: "queued",
      indexerVersion: INDEXER_VERSION + 1,
    });
    // Leave no queued run of this version for the suites that follow.
    await pool.query(
      "DELETE FROM app.snapshot_indexes WHERE status = 'queued'",
    );
  });
});

describe("workers and versions (review findings B-02 to B-04)", () => {
  it("cannot be emptied by a worker that comes back after it lost the run", async () => {
    const target = await fixtures.createRepository();
    const { indexId, snapshotId } = await fixtures.publish(
      target,
      sampleFiles(5),
    );
    // Worker A stalls while claiming: its transaction holds the row, so nobody can take the
    // run over in between, and what it does belongs to its own claim.
    let reached = () => {};
    let release = () => {};
    const stalled = new Promise<void>((done) => (reached = done));
    const released = new Promise<void>((done) => (release = done));
    let held = false;
    const slowPool = interceptQueries(async (_count, text) => {
      if (held || !text.startsWith("DELETE FROM app.snapshot_index_files"))
        return;
      held = true;
      reached();
      await released;
    });
    const claiming = createCodeIndexStore(slowPool).claimIndex(
      indexId,
      "worker-a",
      INDEXER_VERSION,
    );
    await stalled;
    // Not visible as running yet, so there is nothing to take over.
    await fixtures.store.reconcileStaleIndexes(0);
    const other = run(indexId);
    release();
    expect(await claiming).toMatchObject({ attempt: 1 });
    expect(await other).toEqual({ outcome: "skipped" });
    // Now A is lost, and another worker finishes. A's late writes are refused.
    await fixtures.store.reconcileStaleIndexes(0);
    expect(await run(indexId)).toEqual({ outcome: "ready" });
    const links = async () =>
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM app.snapshot_index_files WHERE index_id = $1",
          [indexId],
        )
      ).rows[0].n;
    const before = await links();
    expect(before).toBeGreaterThan(5);
    const late = {
      indexId,
      workerId: "worker-a",
      repositoryId: target.id,
      snapshotId,
      indexerVersion: INDEXER_VERSION,
      retryFallbacks: false,
    };
    expect(
      await fixtures.store.claimIndex(indexId, "worker-a", INDEXER_VERSION),
    ).toBeNull();
    expect(
      await fixtures.store.linkExistingFiles(
        late,
        [{ ordinal: 0, objectSha: "a".repeat(40), grammar: "none" }],
        1,
      ),
    ).toBeNull();
    expect(await fixtures.store.publishIndex(late)).toBe("lost");
    expect(await links()).toBe(before);
  }, 30_000);

  it("leaves a run of a newer indexer alone, and brings an older one up to date", async () => {
    const target = await fixtures.createRepository();
    const newer = await fixtures.publish(target, sampleFiles(3), {
      index: INDEXER_VERSION + 1,
    });
    expect(await run(newer.indexId)).toEqual({ outcome: "skipped" });
    expect(await row(newer.indexId)).toMatchObject({
      status: "queued",
      attempt: 0,
      indexer_version: INDEXER_VERSION + 1,
    });
    expect(await rowCounts(target.id)).toMatchObject({ files: 0 });
    const older = await fixtures.publish(target, sampleFiles(3), {
      index: INDEXER_VERSION - 1,
    });
    expect(await run(older.indexId)).toEqual({ outcome: "ready" });
    expect(await row(older.indexId)).toMatchObject({
      indexer_version: INDEXER_VERSION,
    });
    // Nor can an older Revfolio replace the index of a newer one.
    expect(
      await fixtures.store.requestIndex({
        repositoryId: target.id,
        indexerVersion: INDEXER_VERSION - 1,
        maxAttempts: 3,
      }),
    ).toEqual({ ok: false, reason: "newer_index" });
    const versions = await pool.query(
      "SELECT DISTINCT indexer_version FROM app.code_files WHERE repository_id = $1",
      [target.id],
    );
    expect(versions.rows).toEqual([{ indexer_version: INDEXER_VERSION }]);
  });

  it("tries a rebuild again that failed for a passing reason, but not at once", async () => {
    const target = await fixtures.createRepository();
    const { indexId } = await fixtures.publish(target, sampleFiles(3), {
      index: INDEXER_VERSION - 1,
    });
    await run(indexId, { indexerVersion: INDEXER_VERSION - 1 });
    const queue = () =>
      fixtures.store.queueMissingIndexes({
        indexerVersion: INDEXER_VERSION,
        maxAttempts: 3,
        limit: 1_000,
      });
    const retry = (afterMs: number) =>
      fixtures.store.retryFailedIndexes({
        indexerVersion: INDEXER_VERSION,
        afterMs,
        limit: 1_000,
      });
    const state = async () =>
      (await fixtures.store.getRepositoryIndex(target.id))!;
    const fail = async (code: string) => {
      const id = (await state()).latest!.id;
      for (let attempt = 0; attempt < 3; attempt += 1)
        await run(id, {
          openSnapshot: async () => {
            throw Object.assign(new Error("trouble"), { code });
          },
        });
      expect((await state()).latest).toMatchObject({
        id,
        status: "failed",
        errorCode: code,
      });
    };
    await queue();
    await fail("git_unsupported");
    expect(await queue()).toBe(0);
    expect(await retry(60_000)).toBe(0);
    expect((await state()).ready!.indexerVersion).toBe(INDEXER_VERSION - 1);
    // The same run again, so failures do not pile up.
    // Other suites' failed runs may be queued too, so the counts say nothing here.
    await Promise.all([retry(0), retry(0)]);
    expect((await rowCounts(target.id)).indexes).toBe(2);
    expect((await state()).latest).toMatchObject({
      status: "queued",
      attempt: 0,
      finishedAt: null,
    });
    await fail("storage_unverified");
    // The delay has doubled: counted from the failure, 0 stays 0, a minute would be two.
    expect(
      (
        await pool.query(
          "SELECT retries FROM app.snapshot_indexes WHERE id = $1",
          [(await state()).latest!.id],
        )
      ).rows[0].retries,
    ).toBe(1);
    await pool.query(
      "UPDATE app.snapshot_indexes SET finished_at = now() - interval '90 seconds' WHERE id = $1",
      [(await state()).latest!.id],
    );
    await retry(60_000);
    expect((await state()).latest!.status).toBe("failed");
    await retry(40_000);
    expect(await run((await state()).latest!.id)).toEqual({ outcome: "ready" });
    expect((await state()).ready!.indexerVersion).toBe(INDEXER_VERSION);
    expect(await retry(0)).toBe(0);
    // Not for good: a run that ends its worker gets one more chance, others a few.
    const limited = await fixtures.createRepository();
    const { indexId: hopeless } = await fixtures.publish(
      limited,
      sampleFiles(1),
    );
    for (const [code, retries, again] of [
      ["worker_lost", 0, "queued"],
      ["worker_lost", 1, "failed"],
      ["internal", 7, "queued"],
      ["internal", 8, "failed"],
    ] as const) {
      await pool.query(
        `UPDATE app.snapshot_indexes SET status = 'failed', phase = 'done', error_code = $2,
           retries = $3, finished_at = now() - interval '1 day' WHERE id = $1`,
        [hopeless, code, retries],
      );
      await retry(0);
      expect(await row(hopeless), `${code} ${retries}`).toMatchObject({
        status: again,
      });
    }
    // A damaged snapshot and an owner's cancellation stay as they are.
    const damaged = await fixtures.createRepository();
    const broken = await fixtures.publish(damaged, sampleFiles(1));
    await run(broken.indexId, {
      openSnapshot: async () => {
        throw Object.assign(new Error("gone"), { code: "integrity_failed" });
      },
    });
    const cancelled = await fixtures.createRepository();
    const stopped = await fixtures.publish(cancelled, sampleFiles(1));
    await fixtures.store.requestIndexCancel(stopped.indexId);
    expect(await retry(0)).toBe(0);
  }, 30_000);
});

describe("published indexes do not change (review findings B-01, B-05, B-06)", () => {
  it("publishes a second run over many unchanged files quickly", async () => {
    const files: FixtureFiles = {};
    for (let at = 0; at < 20_000; at += 1)
      files[`d${at % 200}/f${at}.txt`] = `${at % 50}\n`;
    const { repository } = await indexed(files);
    // Statistics that know the first index and nothing of the next one: the planner then
    // expects no links for it, whatever plan that suggests.
    // Only the tables' owner may do this; for others it is skipped with a notice.
    const owner = createRepositoryPool(process.env.MIGRATION_DATABASE_URL!, {
      max: 1,
      statementTimeoutMs: 60_000,
    });
    await owner.query("ANALYZE app.snapshot_index_files");
    await owner.query("ANALYZE app.snapshot_files");
    await owner.end();
    const known = await pool.query(
      "SELECT reltuples FROM pg_class WHERE oid = 'app.snapshot_index_files'::regclass",
    );
    expect(known.rows[0].reltuples).toBeGreaterThan(19_000);
    const request = await fixtures.store.requestIndex({
      repositoryId: repository.id,
      indexerVersion: INDEXER_VERSION,
      maxAttempts: 3,
    });
    if (!request.ok) throw new Error(request.reason);
    let publishing = Infinity;
    const { store } = fixtures.dependencies();
    expect(
      await run(request.indexId, {
        store: {
          ...store,
          publishIndex: async (claimed) => {
            const started = performance.now();
            const result = await store.publishIndex(claimed);
            publishing = performance.now() - started;
            return result;
          },
        },
      }),
    ).toEqual({ outcome: "ready" });
    expect(publishing).toBeLessThan(1_000);
  }, 120_000);

  it("searches a new index by name before the database knows its size", async () => {
    const files: FixtureFiles = {};
    for (let at = 0; at < 2_000; at += 1)
      files[`d${at % 50}/f${at}.ts`] = Array.from(
        { length: 20 },
        (_, item) => `export function n${(at * 7 + item) % 9_973}() {}\n`,
      ).join("");
    // One rare language and kind among 40,000 functions.
    files["rare.go"] = "package a\n\ntype Rare struct{}\n";
    const { repository } = await indexed(files);
    const owner = createRepositoryPool(process.env.MIGRATION_DATABASE_URL!, {
      max: 1,
      statementTimeoutMs: 60_000,
    });
    for (const table of [
      "snapshot_index_files",
      "snapshot_files",
      "code_files",
      "code_symbols",
    ])
      await owner.query(`ANALYZE app.${table}`);
    await owner.end();
    const request = await fixtures.store.requestIndex({
      repositoryId: repository.id,
      indexerVersion: INDEXER_VERSION,
      maxAttempts: 3,
    });
    if (!request.ok) throw new Error(request.reason);
    expect(await run(request.indexId)).toEqual({ outcome: "ready" });
    // The plan of the very query a search sends, by the rows it had to read.
    const plans: string[] = [];
    const explaining = interceptQueries(
      async (_count, text, values, client) => {
        if (!text.includes("name_key")) return;
        const plan = await client.query(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`,
          values,
        );
        plans.push(JSON.stringify(plan.rows[0]["QUERY PLAN"]));
      },
    );
    const store = createCodeIndexStore(explaining);
    for (const [options, found] of [
      [{ prefix: "n1" }, 20],
      [{ prefix: "" }, 20],
      [{ prefix: "", kind: "struct" }, 1],
      [{ prefix: "", kind: "enum" }, 0],
      [{ prefix: "", grammar: "go" }, 1],
      [{ prefix: "", grammar: "java" }, 0],
      // Nearly all of the index: by name, not by reading every file of it.
      [{ prefix: "", grammar: "typescript" }, 20],
      [{ prefix: "n1", grammar: "typescript" }, 20],
    ] as const) {
      const page = await store.searchSymbols(repository.id, {
        ...options,
        limit: 20,
      });
      const name = JSON.stringify(options);
      expect(page.ok && page.symbols.length, name).toBe(found);
      const rows = [
        ...plans
          .pop()!
          .matchAll(/"(?:Actual Rows|Rows Removed by Filter)":\s*([\d.]+)/gu),
      ].map((match) => Number(match[1]));
      // For a language, the list of the 2,001 files is read too; never the 40,001 symbols.
      expect(Math.max(...rows), name).toBeLessThan(
        "grammar" in options ? 2_500 : 500,
      );
    }
  }, 60_000);

  it("searches a small language of a snapshot the database has no statistics for", async () => {
    // Statistics of other snapshots only; then a new one with 60 Go files among 3,000.
    await indexed(sampleFiles(200));
    const owner = createRepositoryPool(process.env.MIGRATION_DATABASE_URL!, {
      max: 1,
      statementTimeoutMs: 60_000,
    });
    for (const table of [
      "snapshot_index_files",
      "snapshot_files",
      "code_files",
      "code_symbols",
    ])
      await owner.query(`ANALYZE app.${table}`);
    await owner.end();
    const files: FixtureFiles = {};
    for (let at = 0; at < 2_940; at += 1)
      files[`d${at % 50}/f${at}.ts`] = `export function t${at % 700}() {}\n`;
    for (let at = 0; at < 60; at += 1)
      files[`g/${at}.go`] = `package g\n${Array.from(
        { length: 20 },
        (_, item) => `func G${at}x${item}() {}\n`,
      ).join("")}`;
    const { repository } = await indexed(files);
    // Every row that any step of any statement of the search had to look at.
    let read = 0;
    type Plan = Record<string, unknown> & { Plans?: Plan[] };
    const count = (plan: Plan) => {
      for (const field of [
        "Actual Rows",
        "Rows Removed by Filter",
        "Rows Removed by Join Filter",
      ])
        read += Number(plan[field] ?? 0) * Number(plan["Actual Loops"] ?? 1);
      plan.Plans?.forEach(count);
    };
    const explaining = interceptQueries(
      async (_count, text, values, client) => {
        if (!text.trimStart().startsWith("SELECT")) return;
        const plan = await client.query(
          `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`,
          values,
        );
        count(plan.rows[0]["QUERY PLAN"][0].Plan as Plan);
      },
    );
    const page = await createCodeIndexStore(explaining).searchSymbols(
      repository.id,
      { prefix: "", grammar: "go", limit: 50 },
    );
    if (!page.ok) throw new Error(page.reason);
    expect(page.symbols).toHaveLength(50);
    expect(page.symbols.every((item) => item.file.path.startsWith("g/"))).toBe(
      true,
    );
    // 1,200 symbols and 3,000 files, each a few times; not one times the other.
    expect(read).toBeLessThan(60_000);
    // The same for finding what is already stored, when the snapshot is indexed again.
    read = 0;
    let looked = 0;
    const linking = interceptQueries(async (_count, text, values, client) => {
      if (!text.includes("INSERT INTO app.snapshot_index_files")) return;
      looked += 1;
      await client.query("SAVEPOINT before_plan");
      const plan = await client.query(
        `EXPLAIN (ANALYZE, FORMAT JSON) ${text}`,
        values,
      );
      await client.query("ROLLBACK TO SAVEPOINT before_plan");
      count(plan.rows[0]["QUERY PLAN"][0].Plan as Plan);
    });
    const request = await fixtures.store.requestIndex({
      repositoryId: repository.id,
      indexerVersion: INDEXER_VERSION,
      maxAttempts: 3,
    });
    if (!request.ok) throw new Error(request.reason);
    const { store } = fixtures.dependencies();
    const parser = fixtures.countingParser();
    expect(
      await run(request.indexId, {
        createParser: parser.create,
        store: {
          ...store,
          linkExistingFiles: createCodeIndexStore(linking).linkExistingFiles,
        },
      }),
    ).toEqual({ outcome: "ready" });
    expect(parser.parsed).toEqual([]);
    expect(looked).toBe(2);
    expect(read).toBeLessThan(100_000);
  }, 60_000);

  it("deletes a repository the database has no statistics for in time that fits its size", async () => {
    const owner = createRepositoryPool(process.env.MIGRATION_DATABASE_URL!, {
      max: 1,
      statementTimeoutMs: 60_000,
    });
    for (const table of ["code_files", "code_symbols", "snapshot_index_files"])
      await owner.query(`ANALYZE app.${table}`);
    await owner.end();
    const files: FixtureFiles = {};
    for (let at = 0; at < 2_000; at += 1)
      files[`d${at % 50}/f${at}.ts`] = Array.from(
        { length: 20 },
        (_, item) => `export function r${at}x${item}() {}\n`,
      ).join("");
    const { repository } = await indexed(files);
    expect(await rowCounts(repository.id)).toMatchObject({ symbols: 40_000 });
    expect(await fixtures.repositories.requestDelete(repository.id)).toBe(
      "accepted",
    );
    const started = performance.now();
    expect(
      await fixtures.repositories.deleteRepositoryRows(repository.id, 60_000),
    ).toBe("deleted");
    // The time alone proves little, because the planner sometimes chooses well by luck. What
    // makes sure of it: rows go with their file by its id only, so there is no choice.
    const keys = await pool.query(
      `SELECT c.conrelid::regclass::text AS name, array_agg(a.attname::text) AS columns
       FROM pg_constraint c JOIN pg_attribute a
         ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.contype = 'f' AND c.confdeltype = 'c'
         AND c.confrelid = 'app.code_files'::regclass
       GROUP BY c.oid, c.conrelid ORDER BY 1`,
    );
    expect(keys.rows).toEqual([
      { name: "app.code_chunks", columns: ["file_id"] },
      { name: "app.code_module_refs", columns: ["file_id"] },
      { name: "app.code_symbols", columns: ["file_id"] },
    ]);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(await rowCounts(repository.id)).toEqual({
      indexes: 0,
      files: 0,
      symbols: 0,
      links: 0,
    });
  }, 120_000);

  it("shows the old results until a rebuild is published, also after it was cancelled", async () => {
    const files: FixtureFiles = {
      "a.ts": "function a() {}\n",
      "b.ts": "function b() {}\n",
      "c.ts": "function c() {}\n",
    };
    const target = await fixtures.createRepository();
    const first = await fixtures.publish(target, files);
    await run(first.indexId, {
      limits: { maxFileBytes: 1024 * 1024, maxSymbols: 1 },
    });
    const names = async () => {
      const page = await fixtures.store.searchSymbols(target.id, {
        prefix: "",
        limit: 10,
      });
      return page.ok ? page.symbols.map((item) => item.name) : page.reason;
    };
    expect(await names()).toEqual(["a"]);
    const before = await fixtures.dump(first.indexId);
    const again = async () => {
      const request = await fixtures.store.requestIndex({
        repositoryId: target.id,
        indexerVersion: INDEXER_VERSION,
        maxAttempts: 3,
      });
      if (!request.ok) throw new Error(request.reason);
      return request.indexId;
    };
    const { store } = fixtures.dependencies();
    const cancelled = await again();
    expect(
      await run(cancelled, {
        store: {
          ...store,
          publishIndex: async (claimed) => {
            // Everything is stored; the owner cancels at the last moment.
            await fixtures.store.requestIndexCancel(cancelled);
            return store.publishIndex(claimed);
          },
        },
      }),
    ).toEqual({ outcome: "cancelled" });
    expect(await names()).toEqual(["a"]);
    expect(await fixtures.dump(first.indexId)).toEqual(before);
    await cleanUp();
    // The next run uses what the cancelled one stored.
    const parser = fixtures.countingParser();
    expect(await run(await again(), { createParser: parser.create })).toEqual({
      outcome: "ready",
    });
    expect(parser.parsed).toEqual([]);
    expect(await names()).toEqual(["a", "b", "c"]);
    await cleanUp();
    expect(await unused(target.id)).toBe(0);
    const generations = await pool.query(
      "SELECT count(*)::int AS n FROM app.code_files WHERE repository_id = $1",
      [target.id],
    );
    expect(generations.rows[0].n).toBe(3);
  });

  it("does not mix two indexes in one answer", async () => {
    const { repository, snapshotId } = await indexed(sampleFiles(4));
    /** The store with every reading client stopped before its nth statement. */
    const paused = (nth: number) => {
      let reached = () => {};
      let release = () => {};
      const stopped = new Promise<void>((done) => (reached = done));
      const released = new Promise<void>((done) => (release = done));
      const slow = interceptQueries(async (count) => {
        if (count !== nth) return;
        reached();
        await released;
      });
      return { store: createCodeIndexStore(slow), stopped, release };
    };
    let version = INDEXER_VERSION;
    const replace = async () => {
      version += 1;
      const request = await fixtures.store.requestIndex({
        repositoryId: repository.id,
        indexerVersion: version,
        maxAttempts: 3,
      });
      if (!request.ok) throw new Error(request.reason);
      await run(request.indexId, { indexerVersion: version });
      await cleanUp();
    };
    // BEGIN is the first statement, and the one that finds the index the second.
    const search = paused(3);
    const page = search.store.searchSymbols(repository.id, {
      prefix: "f",
      limit: 50,
    });
    await search.stopped;
    await replace();
    search.release();
    expect(await page).toMatchObject({ ok: true, indexerVersion: version - 1 });
    expect(((await page) as { symbols: unknown[] }).symbols).toHaveLength(4);
    const outline = paused(3);
    const file = outline.store.getFileAnalysis(snapshotId, 3);
    await outline.stopped;
    await replace();
    outline.release();
    expect((await file)!.symbols).toHaveLength((await file)!.symbolTotal);
    expect((await file)!.symbolTotal).toBeGreaterThan(0);
  });

  it("answers from one state while indexes are published and cleaned up", async () => {
    const { repository, snapshotId } = await indexed(sampleFiles(20));
    let running = true;
    const wrong: string[] = [];
    let reads = 0;
    const readers = [1, 2, 3].map(async () => {
      while (running) {
        reads += 1;
        const page = await fixtures.store.searchSymbols(repository.id, {
          prefix: "f1",
          limit: 50,
        });
        if (!page.ok || page.symbols.length !== 11)
          wrong.push(JSON.stringify(page).slice(0, 80));
        const file = await fixtures.store.getFileAnalysis(snapshotId, 6);
        if (!file || file.symbols.length !== file.symbolTotal)
          wrong.push("outline");
      }
    });
    for (let round = 0; round < 12; round += 1) {
      const version = INDEXER_VERSION + 1 + round;
      const request = await fixtures.store.requestIndex({
        repositoryId: repository.id,
        indexerVersion: version,
        maxAttempts: 3,
      });
      if (!request.ok) throw new Error(request.reason);
      await run(request.indexId, { indexerVersion: version });
      await cleanUp();
    }
    running = false;
    await Promise.all(readers);
    expect(wrong).toEqual([]);
    expect(reads).toBeGreaterThan(20);
  }, 60_000);
});

describe("approximate symbols and citations", () => {
  it("marks symbols of damaged code in search and outline", async () => {
    const { repository, snapshotId } = await indexed({
      "bad.ts":
        "export class Outer {\n  first() { return 1; }\n  second() { return <out T>(x) => { ; }\n}\n",
      "good.ts": "function fine() {}\n",
    });
    const page = await fixtures.store.searchSymbols(repository.id, {
      prefix: "",
      limit: 10,
    });
    if (!page.ok) throw new Error(page.reason);
    expect(
      page.symbols.map((item) => [item.name, item.uncertain, item.file.status]),
    ).toEqual([
      ["fine", false, "parsed"],
      ["first", false, "partial"],
      ["Outer", true, "partial"],
      ["second", true, "partial"],
    ]);
    expect(page.indexerVersion).toBe(INDEXER_VERSION);
    const outline = await fixtures.store.getFileAnalysis(snapshotId, 0);
    expect(outline!.symbols.map((item) => item.uncertain)).toEqual([
      true,
      false,
      true,
    ]);
    // Results stored before this was recorded: the whole file counts.
    await pool.query(
      "UPDATE app.code_symbols SET uncertain = NULL WHERE repository_id = $1",
      [repository.id],
    );
    const old = await fixtures.store.searchSymbols(repository.id, {
      prefix: "fi",
      limit: 10,
    });
    expect(old.ok && old.symbols.map((item) => item.uncertain)).toEqual([
      false,
      true,
    ]);
    for (const [ordinal, uncertain] of [
      [0, true],
      [1, false],
    ] as const)
      expect(
        (await fixtures.store.getFileAnalysis(
          snapshotId,
          ordinal,
        ))!.symbols.every((item) => item.uncertain === uncertain),
      ).toBe(true);
  });

  it("cites exact chunks of the current snapshot and indexer only", async () => {
    const text = `// é 🎉\n${"function f() { return <out T>(x) => { ; }\n".repeat(300)}`;
    const files = { "bad.ts": text, "key.pem": "secret" };
    const target = await fixtures.createRepository();
    const { indexId, snapshotId, entries } = await fixtures.publish(
      target,
      files,
      { excluded: ["key.pem"] },
    );
    const cite = (ordinal: number, indexerVersion = INDEXER_VERSION) =>
      fixtures.store.listCitableChunks({
        repositoryId: target.id,
        ordinal,
        indexerVersion,
      });
    expect(await cite(0)).toEqual({ ok: false, reason: "not_indexed" });
    await run(indexId);
    const cited = await cite(0);
    if (!cited.ok) throw new Error(cited.reason);
    expect(cited).toMatchObject({
      snapshotId,
      path: "bad.ts",
      objectSha: entries[0]!.sha,
    });
    const bytes = Buffer.from(text);
    let end = 0;
    for (const chunk of cited.chunks) {
      expect(chunk.startByte).toBe(end);
      end = chunk.endByte;
      const part = bytes.subarray(chunk.startByte, chunk.endByte);
      expect(createHash("sha256").update(part).digest("hex")).toBe(
        chunk.sha256,
      );
      expect(
        bytes.subarray(0, chunk.startByte).toString().split("\n"),
      ).toHaveLength(chunk.startLine);
    }
    expect(end).toBe(bytes.length);
    expect(cited.chunks.length).toBeGreaterThan(2);
    expect(await cite(1)).toEqual({ ok: false, reason: "not_found" });
    expect(await cite(9)).toEqual({ ok: false, reason: "not_found" });
    // An index of an older indexer is shown to people, and never cited.
    expect(await cite(0, INDEXER_VERSION + 1)).toEqual({
      ok: false,
      reason: "outdated",
    });
    // After a re-import, until the new snapshot is indexed, there is nothing to cite.
    const next = await fixtures.publish(target, { "bad.ts": "let a;\n" });
    expect(await cite(0)).toEqual({ ok: false, reason: "not_indexed" });
    await run(next.indexId);
    expect(await cite(0)).toMatchObject({ snapshotId: next.snapshotId });
  });
});

describe("symbol search and access boundaries (refinement A8)", () => {
  it("finds exact names and prefixes in any case, page by page", async () => {
    const names = [
      "Alpha",
      "alphabet",
      "ALPHA2",
      "al_pha",
      "al%pha",
      "beta",
      "Émile",
      "emile",
      "日本",
      "ΟΔΟΣ",
      "İstanbul",
      "Straße",
    ];
    const files: FixtureFiles = Object.fromEntries(
      names.map((name, at) => [
        `f${at}.ts`,
        `class A${at} { "${name}"() {} }\n`,
      ]),
    );
    const { repository, indexId } = await indexed(files);
    const search = async (prefix: string, limit = 50) => {
      const found: string[] = [];
      let cursor:
        | { indexId: string; name: string; ordinal: number; symbol: number }
        | undefined;
      for (;;) {
        const page = await fixtures.store.searchSymbols(repository.id, {
          prefix,
          limit,
          cursor,
          kind: "method",
        });
        if (!page.ok) throw new Error(page.reason);
        found.push(...page.symbols.map((item) => item.name));
        if (!page.next) return found;
        cursor = { indexId, ...page.next };
      }
    };
    expect(await search("ALPHA")).toEqual(["Alpha", "ALPHA2", "alphabet"]);
    expect(await search("al%")).toEqual(["al%pha"]);
    expect(await search("al_")).toEqual(["al_pha"]);
    expect(await search("é")).toEqual(["Émile"]);
    expect(await search("日")).toEqual(["日本"]);
    // PostgreSQL's and JavaScript's lower case differ for these (review finding B-09).
    for (const name of ["ΟΔΟΣ", "İstanbul", "Straße"])
      expect(await search(name)).toEqual([name]);
    expect(await search("\u{10ffff}")).toEqual([]);
    for (const limit of [1, 2, 3])
      expect(await search("", limit)).toEqual(await search(""));
    expect((await search("")).sort()).toEqual([...names].sort());
  });

  it("filters by kind and language, and refuses a cursor of another index", async () => {
    const { repository, indexId } = await indexed(sampleFiles(30));
    const search = (options: object) =>
      fixtures.store.searchSymbols(repository.id, {
        prefix: "",
        limit: 500,
        ...options,
      });
    const count = async (options: object) => {
      const page = await search(options);
      return page.ok ? page.symbols.length : page.reason;
    };
    expect(await count({ kind: "class" })).toBe(30);
    expect(await count({ grammar: "go" })).toBe(3);
    expect(await count({ grammar: "go", kind: "class" })).toBe(0);
    const cursor = { name: "", ordinal: 0, symbol: 0 };
    expect(await count({ cursor: { indexId, ...cursor } })).toBeGreaterThan(0);
    expect(await count({ cursor: { indexId: randomUUID(), ...cursor } })).toBe(
      "index_changed",
    );
  });

  it("answers only for the repository and snapshot that were asked for", async () => {
    const a = await indexed({ "a.ts": "function onlyInA() {}\n", "x.ts": "" });
    const target = await fixtures.createRepository(
      a.repository.id ? undefined : undefined,
    );
    const b = await fixtures.publish(
      target,
      { "b.ts": "function onlyInB() {}\n", "key.ts": "" },
      { excluded: ["key.ts"] },
    );
    await run(b.indexId);
    const names = async (id: string) => {
      const page = await fixtures.store.searchSymbols(id, {
        prefix: "only",
        limit: 10,
      });
      return page.ok ? page.symbols.map((item) => item.name) : page.reason;
    };
    expect(await names(a.repository.id)).toEqual(["onlyInA"]);
    expect(await names(target.id)).toEqual(["onlyInB"]);
    const file = fixtures.store.getSnapshotFile;
    expect(await file(a.repository.id, a.snapshotId, 0)).toMatchObject({
      ok: true,
      current: true,
    });
    // Another repository's snapshot, an excluded file, a missing one, an unknown repository.
    expect(await file(a.repository.id, b.snapshotId, 0)).toEqual({
      ok: false,
      reason: "gone",
    });
    expect(await file(target.id, b.snapshotId, 1)).toEqual({
      ok: false,
      reason: "excluded",
    });
    expect(await file(target.id, b.snapshotId, 99)).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await file(randomUUID(), b.snapshotId, 0)).toEqual({
      ok: false,
      reason: "not_found",
    });
    // An earlier revision stays readable as itself after a re-import.
    await fixtures.publish(
      target,
      { "b.ts": "function newer() {}\n" },
      { index: null },
    );
    expect(await file(target.id, b.snapshotId, 0)).toMatchObject({
      ok: true,
      current: false,
    });
    expect(await fixtures.store.getFileAnalysis(b.snapshotId, 0)).toMatchObject(
      {
        symbols: [{ name: "onlyInB", startLine: 1 }],
      },
    );
  });
});

describe("the real worker and API together (plan R02, refinements A6, A8)", () => {
  it("says at the start which Git was found and which one is needed", async () => {
    const folder = await mkdtemp(join(tmpdir(), "idx001-git-"));
    const old = join(folder, "git");
    await writeFile(old, '#!/bin/sh\necho "git version 2.47.3"\n', {
      mode: 0o755,
    });
    const logs: string[] = [];
    const info = vi
      .spyOn(console, "info")
      .mockImplementation((line: string) => void logs.push(line));
    try {
      const worker = await startRepositoryWorker({
        databaseUrl: databaseUrl!,
        queueDatabaseUrl: process.env.QUEUE_DATABASE_URL!,
        // Not this database's storage, so the worker takes on no work.
        storage: await createLocalStorage(join(folder, "data")),
        settings: importEnv({ GIT_BINARY: old, IMPORT_MIN_FREE_BYTES: "0" }),
        indexSettings: indexEnv({}),
        security: securityEnv({
          EI_CREDENTIAL_KEY_FILE: join(folder, "credentials.key"),
          EI_ACCESS_KEY_FILE: join(folder, "access.key"),
        }),
        repositoryRoot: folder,
        workerId: `idx-worker-${randomUUID()}`,
        isStopped: () => false,
      });
      // The process says "ready" first, then this.
      expect(logs.join()).not.toContain("git_");
      worker.reportStartup();
      await worker.close();
    } finally {
      info.mockRestore();
      await removeTree(folder);
    }
    const events = logs.map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "git_unsupported",
        found: "2.47.3",
        required: GIT_MINIMUM_DESCRIPTION,
      }),
    );
    expect(() => requirePatchedGit(GIT)).not.toThrow();
    expect(() => requirePatchedGit("")).toThrow(/It is not set/u);
    expect(() => requirePatchedGit("/nonexistent/git")).toThrow(
      /could not be run/u,
    );
  }, 60_000);

  it("indexes imports and older snapshots by itself, and serves source by revision", async () => {
    const older = await fixtures.createRepository();
    const legacy = await fixtures.publish(older, sampleFiles(3), {
      index: null,
    });
    const target = await fixtures.createRepository();
    const hostile = 'const x = "\u202e<script>alert(1)</script>";\n';
    const text = `${hostile}export function first() {}\n`;
    const v1 = await fixtures.publish(
      target,
      { "src/a.ts": text, "key.pem": "secret-key" },
      { excluded: ["key.pem"] },
    );
    const logs: string[] = [];
    const info = vi
      .spyOn(console, "info")
      .mockImplementation((line: string) => void logs.push(line));
    // The harness database has repositories of other suites, whose storage is not here: they
    // count as indexed, so that this worker does not spend its time on them.
    await pool.query(
      `INSERT INTO app.snapshot_indexes (id, snapshot_id, repository_id, indexer_version,
         status, phase, finished_at)
       SELECT gen_random_uuid(), r.current_snapshot_id, r.id, ${INDEXER_VERSION}, 'cancelled', 'done', now()
       FROM app.repositories r
       WHERE r.current_snapshot_id IS NOT NULL AND NOT (r.id = ANY($1::uuid[]))`,
      [[older.id, target.id]],
    );
    await pool.query(
      `DELETE FROM app.snapshot_indexes WHERE status = 'queued'
         AND NOT (repository_id = ANY($1::uuid[]))`,
      [[older.id, target.id]],
    );
    const storage = await createLocalStorage(dataRoot);
    const keys = await mkdtemp(join(tmpdir(), "idx001-keys-"));
    const worker = await startRepositoryWorker({
      databaseUrl: databaseUrl!,
      queueDatabaseUrl: process.env.QUEUE_DATABASE_URL!,
      storage,
      settings: importEnv({ GIT_BINARY: GIT, IMPORT_MIN_FREE_BYTES: "0" }),
      indexSettings: indexEnv({}),
      security: securityEnv({
        EI_CREDENTIAL_KEY_FILE: join(keys, "credentials.key"),
        EI_ACCESS_KEY_FILE: join(keys, "access.key"),
      }),
      repositoryRoot: keys,
      workerId: `idx-worker-${randomUUID()}`,
      isStopped: () => false,
    });
    const jobs = await createRepositoryJobQueue({
      connectionString: process.env.QUEUE_DATABASE_URL!,
      importExpireSeconds: 900,
      role: "producer",
    });
    const app = withSession(
      createApp({
        auth: testAuth(),
        index: {
          store: fixtures.store,
          jobs,
          source: createSourceReader({
            git: async () => fixtures.git,
            openSnapshot: (storageId, snapshotId) =>
              storage
                .resolveDirectory(snapshotDirectory(storageId, snapshotId))
                .catch(() => null),
            leases: fixtures.repositories,
          }),
          indexerVersion: INDEXER_VERSION,
          maxAttempts: 3,
          log: (event) => logs.push(JSON.stringify(event)),
        },
      }),
    );
    const get = async (url: string) => {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { host: "127.0.0.1:3001" },
      });
      return { status: response.statusCode, body: response.json() };
    };
    try {
      for (const id of [target.id, older.id])
        await until(
          async () => (await get(`/repositories/${id}/index`)).body.ready,
          60_000,
        );
      const found = await get(`/repositories/${target.id}/symbols?q=FIR`);
      expect(found.body).toMatchObject({
        snapshotId: v1.snapshotId,
        symbols: [{ name: "first", startLine: 2, file: { path: "src/a.ts" } }],
      });
      const ordinal = found.body.symbols[0].file.ordinal;
      const link = `/repositories/${target.id}/snapshots/${v1.snapshotId}/files/${ordinal}`;
      const lines = text.split("\n").slice(0, 2);
      expect((await get(`${link}/content`)).body).toMatchObject({
        current: true,
        content: { from: 1, lines, lineCount: 2 },
      });
      expect((await get(link)).body.analysis.symbols[1]).toMatchObject({
        name: "first",
      });
      // The excluded file, and this file under another repository or the older snapshot.
      const excluded = v1.entries.find(
        (entry) => entry.path === "key.pem",
      )!.ordinal;
      const refusals = [
        `/repositories/${target.id}/snapshots/${v1.snapshotId}/files/${excluded}/content`,
        `/repositories/${older.id}/snapshots/${v1.snapshotId}/files/${ordinal}/content`,
        `/repositories/${target.id}/snapshots/${legacy.snapshotId}/files/${ordinal}/content`,
      ];
      const codes = [];
      for (const url of refusals) codes.push((await get(url)).body.error.code);
      expect(codes).toEqual([
        "file_excluded",
        "snapshot_gone",
        "snapshot_gone",
      ]);

      // A re-import: the old link still shows the old revision, until it is pruned.
      const v2 = await fixtures.publish(target, {
        "src/a.ts": "export function second() {}\n",
      });
      await jobs.sendIndex(v2.indexId);
      expect((await get(`${link}/content`)).body).toMatchObject({
        current: false,
        content: { lines },
      });
      await until(async () => {
        const index = (await get(`/repositories/${target.id}/index`)).body;
        return index.ready?.snapshotId === v2.snapshotId;
      });
      expect(
        (await get(`/repositories/${target.id}/symbols?q=first`)).body.symbols,
      ).toEqual([]);
      await fixtures.repositories.claimPrunableSnapshots(0);
      expect(await get(`${link}/content`)).toMatchObject({
        status: 410,
        body: { error: { code: "snapshot_gone" } },
      });
      expect(await get(link)).toMatchObject({ status: 410 });

      // Shutdown during a run: handed over without an attempt. Each of these files takes the
      // whole parse time on any machine, so the run cannot end first.
      const slow = HOSTILE_SOURCES.find(
        (item) => item.name === "js open regexes",
      )!.build(1_000_000);
      const big = await fixtures.publish(
        target,
        Object.fromEntries(
          [0, 1, 2, 3].map((at) => [
            `slow${at}.js`,
            Buffer.concat([Buffer.from(`// ${at}\n`), slow]),
          ]),
        ),
      );
      await jobs.sendIndex(big.indexId);
      await until(async () => (await row(big.indexId)).status === "running");
      const started = Date.now();
      await worker.close();
      expect(Date.now() - started).toBeLessThan(4_500);
      expect(await row(big.indexId)).toMatchObject({
        status: "queued",
        attempt: 0,
      });
      expect((await row(big.indexId)).enqueued_at).not.toBeNull();
      // Names, paths and text of the imported code are in no log line.
      expect(logs.join("\n")).toContain("index_published");
      expect(logs.join("\n")).not.toMatch(
        /first|second|src\/|alert|\.ts|secret/u,
      );
    } finally {
      await worker.close();
      await jobs.close();
      await app.close();
      info.mockRestore();
      await removeTree(keys);
    }
  }, 120_000);
});
