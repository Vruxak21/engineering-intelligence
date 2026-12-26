import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer as createNetServer, type Server } from "node:net";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants as zlibConstants, deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import {
  importEnv,
  indexEnv,
  securityEnv,
} from "../packages/config/src/index.ts";
import {
  createImportSourceStore,
  createRepositoryPool,
  createRepositoryStore,
  type ImportSourceStore,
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
  createLocalSourceAccess,
  DEFAULT_ARCHIVE_LIMITS,
  isPatchedGitVersion,
  openArchive,
  parseGitVersion,
  releaseSourceArchives,
  runSourceMaintenance,
  uploadPath,
} from "../packages/ingestion/src/index.ts";
import {
  startRepositoryWorker,
  type RepositoryWorker,
} from "../apps/worker/src/repository-worker.ts";
import { sessionHeaders, testAuth } from "./helpers/test-auth.ts";
import {
  buildZip,
  localRecord,
  S_IFIFO,
  S_IFLNK,
  type FixtureEntry,
} from "./helpers/zip-fixture.ts";

/**
 * ING-003 real-stack suite on the isolated integration harness: the production repository
 * worker (`startRepositoryWorker`) with local roots, the real Fastify API (in-process,
 * listening on loopback) with the real stores, PostgreSQL (as ei_app), pg-boss (as
 * ei_queue) and a patched Git. Acceptance criteria IDs (Z01…, L01…, C01…) refer to
 * docs/reports/ING-003-plan.md, section 8. Measurements go to ING_MEASUREMENTS_FILE.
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

const GIT = process.env.TEST_GIT_BINARY ?? "";
if (!GIT.startsWith("/"))
  throw new Error("TEST_GIT_BINARY must name a patched Git binary");
const gitVersion = parseGitVersion(execFileSync(GIT, ["--version"]).toString());
if (!gitVersion || !isPatchedGitVersion(gitVersion))
  throw new Error("TEST_GIT_BINARY is not a patched Git release");

/** Test-only marker that must never reach storage (Z06). */
const SENTINEL = `REVFOLIO-SENTINEL-${randomUUID()}`;
const MiB = 1024 * 1024;

/**
 * This suite's own temporary directory. Everything Revfolio or an archive entry that
 * escapes would create lands in it, and nothing of other programs: the test that watches it
 * for new entries can therefore be strict (IDX1-R-02).
 */
let privateTmp = "";
const systemTmp = process.env.TMPDIR;
let base = "";
let LOCAL_ROOT = "";
let OUTSIDE = "";
let DATA_ROOT = "";
let MARKERS = "";
let keysRoot = "";
let pool: ReturnType<typeof createRepositoryPool>;
let store: RepositoryStore;
let sources: ImportSourceStore;
let jobs: RepositoryJobQueue;
let worker: RepositoryWorker | undefined;
let storage: LocalStorage;
let app: ReturnType<typeof createApp>;
let apiOrigin = "";
let projectId = "";
const logs: string[] = [];
const restoreConsole: (() => void)[] = [];
const measurements: Record<string, unknown> = {};

// ------------------------------------------------------------------ helpers

async function waitFor<T>(
  probe: () => Promise<T | undefined | null | false>,
  timeoutMs: number,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((done) => setTimeout(done, intervalMs));
  }
}

type Reply = { status: number; body: Record<string, unknown> };

async function http(
  method: string,
  path: string,
  options: {
    json?: unknown;
    body?: Buffer;
    headers?: Record<string, string>;
    session?: boolean;
  } = {},
): Promise<Reply> {
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(options.session === false ? {} : sessionHeaders()),
    ...(options.json !== undefined
      ? { "content-type": "application/json" }
      : {}),
    ...options.headers,
  };
  const response = await fetch(`${apiOrigin}${path}`, {
    method,
    headers,
    body:
      options.json !== undefined
        ? JSON.stringify(options.json)
        : (options.body as BodyInit | undefined),
  });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    body = { raw: text };
  }
  return { status: response.status, body };
}

async function upload(zip: Buffer, name = "fixture.zip"): Promise<Reply> {
  return http("POST", `/projects/${projectId}/uploads`, {
    body: zip,
    headers: {
      "content-type": "application/zip",
      "x-revfolio-filename": encodeURIComponent(name),
    },
  });
}

type SourceView = {
  id: string;
  status: string;
  preview: Record<string, unknown> | null;
  error: { code: string } | null;
  exclusionPatterns: string[];
};

async function source(id: string): Promise<SourceView> {
  const reply = await http("GET", `/sources/${id}`);
  expect(reply.status).toBe(200);
  return reply.body.source as SourceView;
}

async function inspected(id: string, timeoutMs = 60_000) {
  return waitFor(async () => {
    const view = await source(id);
    return ["ready", "rejected"].includes(view.status) ? view : undefined;
  }, timeoutMs);
}

async function uploadReady(zip: Buffer, name?: string) {
  const reply = await upload(zip, name);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return inspected(reply.body.sourceId as string);
}

async function finished(importId: string, timeoutMs = 120_000) {
  return waitFor(
    async () => {
      const summary = await store.getImport(importId);
      return summary &&
        ["succeeded", "failed", "cancelled"].includes(summary.status)
        ? summary
        : undefined;
    },
    timeoutMs,
    200,
  );
}

async function importArchive(sourceId: string, name: string) {
  const reply = await http(
    "POST",
    `/projects/${projectId}/repositories/archive`,
    {
      json: { sourceId, name },
    },
  );
  expect(reply.status, JSON.stringify(reply.body)).toBe(202);
  return reply.body as { repositoryId: string; importId: string };
}

async function localSource(path: string, exclusionPatterns: string[] = []) {
  const reply = await http("POST", `/projects/${projectId}/local-sources`, {
    json: { path, exclusionPatterns },
  });
  return reply;
}

async function importLocal(
  sourceId: string,
  name: string,
  mode: "git" | "files",
  branch?: string,
) {
  return http("POST", `/projects/${projectId}/repositories/local`, {
    json: { sourceId, name, mode, ...(branch ? { branch } : {}) },
  });
}

async function reimport(repositoryId: string, sourceId?: string) {
  const reply = await http("POST", `/repositories/${repositoryId}/imports`, {
    json: sourceId ? { sourceId } : {},
  });
  expect(reply.status, JSON.stringify(reply.body)).toBe(202);
  return finished(reply.body.importId as string);
}

type FileRow = {
  path: string;
  included: boolean;
  reason: string | null;
  objectType: string;
  objectSha: string | null;
  mode: string;
  size: number | null;
  contentSha256: string | null;
};

async function currentSnapshot(repositoryId: string) {
  const result = await pool.query(
    `SELECT s.id, s.history, s.commit_sha, s.ref_name, s.tree_sha, s.state,
            encode(s.content_digest, 'hex') AS content_digest,
            encode(s.exclusions_digest, 'hex') AS exclusions_digest,
            encode(s.source_sha256, 'hex') AS source_sha256,
            s.stored_bytes, r.storage_id
       FROM app.repositories r JOIN app.repository_snapshots s ON s.id = r.current_snapshot_id
      WHERE r.id = $1`,
    [repositoryId],
  );
  return result.rows[0] as
    | {
        id: string;
        history: string;
        commit_sha: string | null;
        ref_name: string | null;
        tree_sha: string | null;
        state: string;
        content_digest: string | null;
        exclusions_digest: string | null;
        source_sha256: string | null;
        stored_bytes: string | null;
        storage_id: string;
      }
    | undefined;
}

async function snapshotFiles(snapshotId: string): Promise<FileRow[]> {
  const result = await pool.query(
    `SELECT display_path AS path, included, exclusion_reason,
            object_type, object_sha, mode, size_bytes, encode(content_sha256, 'hex') AS sha
       FROM app.snapshot_files WHERE snapshot_id = $1 ORDER BY ordinal`,
    [snapshotId],
  );
  return result.rows.map((row) => ({
    path: row.path as string,
    included: row.included as boolean,
    reason: row.exclusion_reason as string | null,
    objectType: row.object_type as string,
    objectSha: row.object_sha as string | null,
    mode: row.mode as string,
    size: row.size_bytes === null ? null : Number(row.size_bytes),
    contentSha256: row.sha as string | null,
  }));
}

function snapshotPath(storageId: string, snapshotId: string) {
  return join(DATA_ROOT, "repositories", storageId, `${snapshotId}.git`);
}

function sha256(data: Buffer | string) {
  return createHash("sha256").update(data).digest("hex");
}

async function filesUnder(root: string): Promise<string[]> {
  const out: string[] = [];
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else out.push(full);
  }
  return out;
}

/**
 * L03: a content hash of a folder that ignores access times: each entry's path, type,
 * permission bits, size, modification time, content SHA-256 (files) or target (links).
 */
async function treeHash(root: string): Promise<string> {
  const lines: string[] = [];
  async function visit(directory: string, prefix: string) {
    let names: string[];
    try {
      names = (await readdir(directory)).sort();
    } catch (error) {
      lines.push(
        `${prefix}<unlistable:${(error as NodeJS.ErrnoException).code}>`,
      );
      return;
    }
    for (const name of names) {
      const full = join(directory, name);
      const relative = prefix + name;
      const info = await lstat(full);
      const head = `${relative}|${info.mode.toString(8)}|${info.size}|${info.mtimeMs}|${info.nlink}`;
      if (info.isSymbolicLink())
        lines.push(`${head}|link:${await readlink(full)}`);
      else if (info.isDirectory()) {
        lines.push(`${head}|dir`);
        await visit(full, `${relative}/`);
      } else if (info.isFile()) {
        let digest: string;
        try {
          digest = sha256(await readFile(full));
        } catch (error) {
          digest = `<unreadable:${(error as NodeJS.ErrnoException).code}>`;
        }
        lines.push(`${head}|${digest}`);
      } else lines.push(`${head}|special`);
    }
  }
  await visit(root, "");
  return sha256(lines.join("\n"));
}

/** Z06: raw bytes of every stored file, plus every object of every object store. */
async function storageContains(needle: string) {
  const hits: string[] = [];
  const files = await filesUnder(DATA_ROOT);
  for (const file of files) {
    const info = await lstat(file);
    if (!info.isFile()) continue;
    if ((await readFile(file)).includes(Buffer.from(needle))) hits.push(file);
  }
  const stores = new Set(
    files
      .map((file) => /^(.*\/[0-9a-f-]{36}\.git)\//.exec(file)?.[1])
      .filter((value): value is string => Boolean(value)),
  );
  for (const gitDir of stores) {
    const result = spawnSync(
      GIT,
      [`--git-dir=${gitDir}`, "cat-file", "--batch-all-objects", "--batch"],
      { maxBuffer: 1024 * MiB },
    );
    if (result.stdout?.includes(Buffer.from(needle)))
      hits.push(`${gitDir} (objects)`);
  }
  return { hits, files: files.length, stores: stores.size };
}

function rssMiB() {
  return Math.round((process.memoryUsage().rss / MiB) * 10) / 10;
}

/** Samples this process's RSS (the worker runs in-process) every 25 ms. */
function sampleRss() {
  const start = process.memoryUsage().rss;
  let peak = start;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 25);
  return () => {
    clearInterval(timer);
    peak = Math.max(peak, process.memoryUsage().rss);
    return {
      startMiB: Math.round((start / MiB) * 10) / 10,
      peakMiB: Math.round((peak / MiB) * 10) / 10,
      growthMiB: Math.round(((peak - start) / MiB) * 10) / 10,
    };
  };
}

function git(cwd: string, ...args: string[]) {
  return execFileSync(GIT, args, {
    cwd,
    env: {
      PATH: "/usr/bin:/bin",
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    },
  })
    .toString()
    .trim();
}

/** A sentinel script that records its own execution. */
async function marker(name: string) {
  const script = join(MARKERS, `${name}.sh`);
  await writeFile(
    script,
    `#!/bin/sh\ntouch '${join(MARKERS, `${name}.ran`)}'\n`,
    {
      mode: 0o755,
    },
  );
  return script;
}

async function markersRan() {
  return (await readdir(MARKERS)).filter((name) => name.endsWith(".ran"));
}

const UPLOAD_IDLE_MS = 5_000;

async function startWorker(
  settings: Record<string, string> = {},
  workerStorage: LocalStorage = storage,
) {
  const started = await startRepositoryWorker({
    databaseUrl: databaseUrl!,
    queueDatabaseUrl: queueUrl!,
    storage: workerStorage,
    settings: importEnv({
      GIT_BINARY: GIT,
      IMPORT_CONCURRENCY: "1",
      IMPORT_MIN_FREE_BYTES: "0",
      IMPORT_MAINTENANCE_INTERVAL_MS: "600000",
      IMPORT_LOCAL_ROOTS: LOCAL_ROOT,
      IMPORT_STALE_MS: "10000",
      ...settings,
    }),
    indexSettings: indexEnv({}),
    security: securityEnv({
      EI_CREDENTIAL_KEY_FILE: join(keysRoot, "secrets", "credentials.key"),
      EI_ACCESS_KEY_FILE: join(keysRoot, "secrets", "access.key"),
    }),
    repositoryRoot: keysRoot,
    workerId: `ing003-pipeline-${randomUUID()}`,
    isStopped: () => false,
  });
  started.reportStartup();
  return started;
}

/**
 * Resolves once an import is copying file content: its temporary object store exists. The
 * recorded phase is written about once a second, so a fast import may never show "reading".
 */
async function copyStarted() {
  const temporary = join(DATA_ROOT, "repositories", "tmp");
  await waitFor(
    async () => {
      for (const name of await readdir(temporary).catch(() => []))
        if (existsSync(join(temporary, name, "repo.git", "objects")))
          return true;
      return undefined;
    },
    60_000,
    5,
  );
}

async function maintain() {
  return runSourceMaintenance(
    {
      store: sources,
      storage,
      sendInspect: (sourceId) => jobs.sendInspect(sourceId),
      storageVerified: async () => true,
    },
    {
      staleMs: 10_000,
      maxAttempts: 3,
      receivingStaleMs: 600_000,
      retainExpiredMs: 7 * 24 * 3_600_000,
    },
  );
}

// ------------------------------------------------------------------ set-up

beforeAll(async () => {
  for (const method of ["info", "log", "warn", "error"] as const) {
    const original = console[method];
    console[method] = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    restoreConsole.push(() => {
      console[method] = original;
    });
  }
  privateTmp = await realpath(await mkdtemp(join(tmpdir(), "ei-ing003-tmp-")));
  // Read by os.tmpdir() at every call. Git and the parser get an environment of their own
  // without it; neither is told of the system's folder.
  process.env.TMPDIR = privateTmp;
  base = await realpath(await mkdtemp(join(tmpdir(), "ei-ing003-")));
  LOCAL_ROOT = join(base, "root");
  OUTSIDE = join(base, "outside");
  MARKERS = join(base, "markers");
  keysRoot = join(base, "keys");
  // L01: Revfolio's own data directory lies inside the configured root.
  DATA_ROOT = join(LOCAL_ROOT, "revfolio-data");
  for (const dir of [LOCAL_ROOT, OUTSIDE, MARKERS, keysRoot, DATA_ROOT])
    await mkdir(dir, { recursive: true, mode: 0o700 });

  pool = createRepositoryPool(databaseUrl!, {
    max: 6,
    statementTimeoutMs: 60_000,
  });
  store = createRepositoryStore(pool);
  sources = createImportSourceStore(pool);
  storage = await createLocalStorage(DATA_ROOT);
  jobs = await createRepositoryJobQueue({
    connectionString: queueUrl!,
    importExpireSeconds: 900,
    maxPoolConnections: 2,
    role: "producer",
  });
  worker = await startWorker();

  const local = await createLocalSourceAccess({
    roots: [LOCAL_ROOT],
    protectedPaths: [DATA_ROOT, keysRoot],
  });
  app = createApp({
    auth: testAuth(),
    repositories: {
      store,
      jobs: {
        sendImport: (importId) => jobs.sendImport(importId),
        sendDelete: (repositoryId) => jobs.sendDelete(repositoryId),
      },
      maxAttempts: 3,
      // As apps/api/src/main.ts wires it (T3-02).
      quotaExhausted: async (sourceId?: string) => {
        let usage = await sources.storageUsage();
        if (sourceId) {
          const own = await sources.getSource(sourceId);
          if (own?.kind === "archive") usage -= own.byteSize ?? 0;
        }
        return usage >= 50 * 1024 * MiB;
      },
    },
    sources: {
      sources,
      repositories: store,
      jobs: {
        sendImport: (importId) => jobs.sendImport(importId),
        sendInspect: (sourceId) => jobs.sendInspect(sourceId),
      },
      storage,
      local,
      limits: {
        maxUploadBytes: 1024 * MiB,
        maxStorageBytes: 50 * 1024 * MiB,
        minFreeBytes: 0,
        uploadTtlMs: 24 * 3_600_000,
        // T3-03: short, so the stalled-upload test sees it.
        uploadIdleMs: UPLOAD_IDLE_MS,
        uploadTotalMs: 600_000,
        maxAttempts: 3,
      },
      freeBytes: async () => 100 * 1024 ** 3,
    },
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  apiOrigin = `http://127.0.0.1:${address.port}`;

  const created = await store.createProject(`ING-003 ${randomUUID()}`);
  if (!created.ok) throw new Error("project");
  projectId = created.project.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await worker?.close();
  await jobs?.close();
  await pool?.end();
  for (const restore of restoreConsole) restore();
  if (base) {
    // chmod 000 fixtures must be readable again before removal.
    spawnSync("/bin/chmod", ["-R", "u+rwx", base]);
    await rm(base, { recursive: true, force: true });
  }
  if (systemTmp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = systemTmp;
  if (privateTmp) await rm(privateTmp, { recursive: true, force: true });
  if (process.env.ING_MEASUREMENTS_FILE)
    await writeFile(
      process.env.ING_MEASUREMENTS_FILE,
      JSON.stringify({ ...measurements, logTail: logs.slice(-40) }, null, 2),
    );
}, 120_000);

// ------------------------------------------------------------------ migration

describe("ING-003 migration, constraints and privileges", () => {
  it("applies every migration and keeps ei_migrate as owner", async () => {
    const tables = await pool.query(
      `SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'app' ORDER BY 1`,
    );
    const owners = new Set(tables.rows.map((row) => row.tableowner));
    expect(owners).toEqual(new Set(["ei_migrate"]));
    expect(tables.rows.map((row) => row.tablename)).toContain("import_sources");
    const privileges = await pool.query(
      `SELECT
         has_table_privilege('ei_app', 'app.import_sources', 'SELECT,INSERT,UPDATE,DELETE') AS app_dml,
         has_table_privilege('ei_app', 'app.import_sources', 'TRUNCATE') AS app_truncate,
         has_table_privilege('ei_app', 'app.import_sources', 'TRIGGER') AS app_trigger,
         has_table_privilege('ei_app', 'app.import_sources', 'REFERENCES') AS app_references,
         has_table_privilege('ei_queue', 'app.import_sources', 'SELECT') AS queue_select,
         has_schema_privilege('ei_app', 'app', 'CREATE') AS app_create`,
    );
    measurements.privileges = privileges.rows[0];
    expect(privileges.rows[0]).toEqual({
      app_dml: true,
      app_truncate: false,
      app_trigger: false,
      app_references: false,
      queue_select: false,
      app_create: false,
    });
  });

  it("enforces the provider, snapshot and source shapes", async () => {
    const violation = async (sql: string, values: unknown[]) => {
      try {
        await pool.query("BEGIN");
        await pool.query(sql, values);
        return "accepted";
      } catch (error) {
        return (
          (error as { code?: string; constraint?: string }).constraint ??
          (error as { code?: string }).code
        );
      } finally {
        await pool.query("ROLLBACK");
      }
    };
    // Archive repositories have no owner or URLs.
    const archiveWithOwner = await violation(
      `INSERT INTO app.repositories (id, project_id, provider, owner, name, owner_key, name_key, storage_id)
       VALUES ($1, $2, 'archive', 'octo', 'x', 'octo', 'x', $3)`,
      [randomUUID(), projectId, randomUUID()],
    );
    expect(archiveWithOwner).not.toBe("accepted");
    expect(archiveWithOwner).not.toBe("42703");
    // Local repositories need a path.
    const localWithoutPath = await violation(
      `INSERT INTO app.repositories (id, project_id, provider, name, name_key, storage_id, local_mode)
       VALUES ($1, $2, 'local', 'x', 'x', $3, 'files')`,
      [randomUUID(), projectId, randomUUID()],
    );
    expect(localWithoutPath).not.toBe("accepted");
    expect(localWithoutPath).not.toBe("42703");
    // A source-only snapshot cannot carry a commit (L05), enforced by the database.
    const shape = await pool.query(
      `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conname = 'repository_snapshots_history_shape'`,
    );
    expect(shape.rows[0]?.definition).toMatch(
      /history = 'none'.*commit_sha IS NULL/s,
    );
    // A local source has no archive fields.
    const localWithSize = await violation(
      `INSERT INTO app.import_sources (id, project_id, kind, status, local_path, byte_size, expires_at)
       VALUES ($1, $2, 'local', 'received', '/x', 10, now() + interval '1 hour')`,
      [randomUUID(), projectId],
    );
    expect(localWithSize).toBe("import_sources_kind_shape");
    // Only one upload is received at a time.
    const first = await sources.beginUpload({
      projectId,
      originalName: "a.zip",
      exclusionPatterns: [],
      ttlMs: 60_000,
    });
    const second = await sources.beginUpload({
      projectId,
      originalName: "b.zip",
      exclusionPatterns: [],
      ttlMs: 60_000,
    });
    expect(first.ok).toBe(true);
    expect(second).toEqual({ ok: false, reason: "busy" });
    if (first.ok) await sources.abortUpload(first.id);
    measurements.constraints = {
      archiveWithOwner,
      localWithoutPath,
      localWithSize,
    };
  });
});

// ------------------------------------------------------------------ archives

/** Z01 generator: 1,000 entries with a manifest of the expected outcome. */
function thousandFileArchive() {
  const entries: FixtureEntry[] = [];
  const manifest = new Map<string, { sha: string; reason: string | null }>();
  const add = (name: string, data: Buffer | string, reason: string | null) => {
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
    entries.push({ name, data: buffer });
    manifest.set(name, { sha: sha256(buffer), reason });
  };
  for (let index = 0; index < 900; index += 1)
    add(
      `src/module-${String(Math.floor(index / 100))}/file-${index}.ts`,
      `export const value${index} = ${index};\n// ${"x".repeat(index % 200)}\n`,
      null,
    );
  for (let index = 0; index < 30; index += 1)
    add(`config/env-${index}/.env`, `TOKEN=${SENTINEL}\n`, "sensitive");
  for (let index = 0; index < 30; index += 1)
    add(
      `node_modules/pkg-${index}/index.js`,
      `module.exports = "${SENTINEL}";\n`,
      "vendored_or_generated",
    );
  for (let index = 0; index < 20; index += 1)
    add(
      `assets/image-${index}.png`,
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        Buffer.from(SENTINEL),
      ]),
      "binary_extension",
    );
  for (let index = 0; index < 15; index += 1)
    add(
      `data/blob-${index}.txt`,
      Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(SENTINEL)]),
      "binary_content",
    );
  for (let index = 0; index < 5; index += 1)
    add(
      `big/large-${index}.txt`,
      `${SENTINEL}\n${randomBytes(MiB / 2 + 10).toString("hex")}`,
      "too_large",
    );
  return { zip: buildZip(entries), manifest };
}

describe("ING-003 archive import on the real stack", () => {
  let repositoryId = "";
  let firstSnapshot = "";
  let fixture: ReturnType<typeof thousandFileArchive>;

  it("Z01, Z06: imports 1,000 files exactly as the manifest says and stores no excluded byte", async () => {
    fixture = thousandFileArchive();
    measurements.z01ArchiveBytes = fixture.zip.length;
    const t0 = Date.now();
    const ready = await uploadReady(fixture.zip, "thousand.zip");
    measurements.z01UploadAndInspectMs = Date.now() - t0;
    expect(ready.status).toBe("ready");
    expect(ready.preview?.entries).toBe(1000);

    const rss = sampleRss();
    const t1 = Date.now();
    const created = await importArchive(ready.id, "thousand");
    repositoryId = created.repositoryId;
    const summary = await finished(created.importId);
    measurements.z01ImportMs = Date.now() - t1;
    measurements.z01Rss = rss();
    expect(summary).toMatchObject({ status: "succeeded", commitSha: null });

    const snapshot = (await currentSnapshot(repositoryId))!;
    firstSnapshot = snapshot.id;
    expect(snapshot).toMatchObject({
      history: "none",
      commit_sha: null,
      ref_name: null,
    });
    expect(snapshot.tree_sha).toMatch(/^[0-9a-f]{40}$/);
    expect(snapshot.source_sha256).toBe(sha256(fixture.zip));
    const rows = await snapshotFiles(snapshot.id);
    const fileRows = rows.filter((row) => row.objectType === "blob");
    expect(fileRows).toHaveLength(1000);
    let included = 0;
    for (const row of fileRows) {
      const expected = fixture.manifest.get(row.path);
      expect(expected, row.path).toBeDefined();
      expect(row.reason, row.path).toBe(expected!.reason);
      if (row.included) {
        included += 1;
        expect(row.contentSha256, row.path).toBe(expected!.sha);
      }
    }
    expect(included).toBe(900);

    // Every included blob in the object store hashes to the recorded content SHA-256.
    const gitDir = snapshotPath(snapshot.storage_id, snapshot.id);
    const sample = fileRows.filter((row) => row.included).slice(0, 50);
    for (const row of sample) {
      const blob = execFileSync(GIT, [
        `--git-dir=${gitDir}`,
        "cat-file",
        "blob",
        row.objectSha!,
      ]);
      expect(sha256(blob)).toBe(row.contentSha256);
    }
    expect(git(gitDir, "rev-parse", "refs/revfolio/snapshot")).toBe(
      snapshot.tree_sha,
    );
    // No commit object exists in a source-only store.
    const types = execFileSync(GIT, [
      `--git-dir=${gitDir}`,
      "cat-file",
      "--batch-all-objects",
      "--batch-check=%(objecttype)",
    ])
      .toString()
      .split("\n")
      .filter(Boolean);
    expect(types).not.toContain("commit");
    measurements.z01ObjectTypes = Object.fromEntries(
      [...new Set(types)].map((type) => [
        type,
        types.filter((t) => t === type).length,
      ]),
    );

    const scan = await storageContains(SENTINEL);
    measurements.z06Scan = scan;
    expect(scan.hits).toEqual([]);
  }, 240_000);

  it("C01: an identical archive (even renamed) is unchanged; changed patterns create a new snapshot", async () => {
    const again = await uploadReady(fixture.zip, "renamed-copy.zip");
    const unchanged = await reimport(repositoryId, again.id);
    expect(unchanged).toMatchObject({ status: "succeeded", unchanged: true });
    expect((await currentSnapshot(repositoryId))!.id).toBe(firstSnapshot);

    // T3-07: repository-level patterns apply to the next import, a plain re-upload too.
    const patterns = await http(
      "PUT",
      `/repositories/${repositoryId}/exclusions`,
      {
        json: { patterns: ["src/module-0/"] },
      },
    );
    expect(patterns.status).toBe(200);
    const plainUpload = await uploadReady(fixture.zip, "thousand.zip");
    const afterRepositoryPatterns = await reimport(
      repositoryId,
      plainUpload.id,
    );
    const secondSnapshot = (await currentSnapshot(repositoryId))!.id;
    measurements.c01RepositoryPatternsThenPlainUpload = {
      unchanged: afterRepositoryPatterns.unchanged,
      repositoryPatterns: (await store.getRepository(repositoryId))
        ?.exclusionPatterns,
    };
    expect(afterRepositoryPatterns).toMatchObject({
      status: "succeeded",
      unchanged: false,
    });
    expect(secondSnapshot).not.toBe(firstSnapshot);
    // Patterns set on the upload itself (as the UI does) add to the repository's.
    const third = await upload(fixture.zip, "thousand.zip");
    const thirdId = third.body.sourceId as string;
    await inspected(thirdId);
    const edited = await http("PUT", `/sources/${thirdId}/exclusions`, {
      json: { patterns: ["src/module-1/"] },
    });
    expect(edited.status).toBe(202);
    const reinspected = await inspected(thirdId);
    expect(reinspected.exclusionPatterns).toEqual(["src/module-1/"]);
    const changed = await reimport(repositoryId, thirdId);
    expect(changed).toMatchObject({ status: "succeeded", unchanged: false });
    expect(
      (await store.getRepository(repositoryId))?.exclusionPatterns,
    ).toEqual(["src/module-0/", "src/module-1/"]);
    const snapshot = (await currentSnapshot(repositoryId))!;
    expect(snapshot.id).not.toBe(firstSnapshot);
    expect(snapshot.id).not.toBe(secondSnapshot);
    const rows = await snapshotFiles(snapshot.id);
    const userExcluded = rows.filter((row) => row.reason === "user_excluded");
    expect(new Set(userExcluded.map((row) => row.path.split("/")[1]))).toEqual(
      new Set(["module-0", "module-1"]),
    );
    const states = await pool.query(
      "SELECT state FROM app.repository_snapshots WHERE id = $1",
      [firstSnapshot],
    );
    expect(states.rows[0].state).toBe("superseded");
    // Published rows of the first snapshot are unchanged.
    expect(
      (await snapshotFiles(firstSnapshot)).filter((row) => row.included),
    ).toHaveLength(900);
    // Q8: once their imports have finished, maintenance deletes the consumed archives.
    await maintain();
    const kept = await filesUnder(join(DATA_ROOT, "repositories", "uploads"));
    for (const id of [again.id, plainUpload.id, thirdId])
      expect(
        kept.some((file) => file.includes(id)),
        id,
      ).toBe(false);
  }, 240_000);

  // T3-07: PUT /repositories/:id/exclusions answers appliesFrom "next_import"; the next
  // archive re-import uses those patterns together with the upload's own.
  it("C01 (contract): repository patterns apply to the next archive re-import", () => {
    const recorded = measurements.c01RepositoryPatternsThenPlainUpload as {
      unchanged: boolean;
    };
    expect(recorded.unchanged).toBe(false);
  });

  it("C01: a re-import without a new upload is refused for archive repositories", async () => {
    const reply = await http("POST", `/repositories/${repositoryId}/imports`, {
      json: {},
    });
    expect(reply.status).toBe(409);
    expect((reply.body.error as { code: string }).code).toBe("source_required");
  });

  it("Q9: a second archive repository with the same name (any case) is a duplicate", async () => {
    const ready = await uploadReady(buildZip([{ name: "a.txt", data: "a\n" }]));
    const reply = await http(
      "POST",
      `/projects/${projectId}/repositories/archive`,
      {
        json: { sourceId: ready.id, name: "THOUSAND" },
      },
    );
    expect(reply.status).toBe(409);
    expect(reply.body.repositoryId).toBe(repositoryId);
  });

  it("snapshot object directories are read-only after publication (plan 5.7)", async () => {
    const snapshot = (await currentSnapshot(repositoryId))!;
    const directory = snapshotPath(snapshot.storage_id, snapshot.id);
    const modes: Record<string, string> = {};
    for (const file of (await filesUnder(directory)).slice(0, 20))
      modes[file.slice(directory.length + 1)] = (
        (await stat(file)).mode & 0o777
      ).toString(8);
    const directoryMode = ((await stat(directory)).mode & 0o777).toString(8);
    measurements.snapshotModes = { directory: directoryMode, files: modes };
    expect(Object.keys(modes).length).toBeGreaterThan(0);
  });

  // Plan 5.7: object directories 0500, files 0400 after publication.
  it("plan 5.7 (requirement): published object directories and files are read-only", () => {
    const recorded = measurements.snapshotModes as {
      directory: string;
      files: Record<string, string>;
    };
    expect(recorded.directory).toBe("500");
    for (const mode of Object.values(recorded.files)) expect(mode).toBe("400");
  });

  it("C03: deleting an archive repository removes rows and object stores", async () => {
    // Deletion while a re-import still needs its archive (T3-01: a finished import's
    // archive is already deleted by the worker, so this is the remaining window).
    const fresh = await upload(fixture.zip, "before-delete.zip");
    const freshId = fresh.body.sourceId as string;
    await inspected(freshId);
    const snapshot = (await currentSnapshot(repositoryId))!;
    const pending = await http(
      "POST",
      `/repositories/${repositoryId}/imports`,
      {
        json: { sourceId: freshId },
      },
    );
    expect(pending.status).toBe(202);
    const repositoryDirectory = join(
      DATA_ROOT,
      "repositories",
      snapshot.storage_id,
    );
    const freshFile = await uploadPath(storage, freshId);
    measurements.c03UploadPresentBeforeDelete = await stat(freshFile).then(
      () => true,
      () => false,
    );
    expect(measurements.c03UploadPresentBeforeDelete).toBe(true);
    const reply = await http("DELETE", `/repositories/${repositoryId}`);
    expect(reply.status).toBe(202);
    await waitFor(
      async () => {
        const rows = await pool.query(
          "SELECT count(*) FROM app.repositories WHERE id = $1",
          [repositoryId],
        );
        return rows.rows[0].count === "0";
      },
      60_000,
      250,
    );
    const counts = await pool.query(
      `SELECT
         (SELECT count(*) FROM app.repository_snapshots WHERE repository_id = $1) AS snapshots,
         (SELECT count(*) FROM app.repository_imports WHERE repository_id = $1) AS imports,
         (SELECT count(*) FROM app.import_sources WHERE repository_id = $1) AS sources`,
      [repositoryId],
    );
    expect(counts.rows[0]).toEqual({
      snapshots: "0",
      imports: "0",
      sources: "0",
    });
    expect(await filesUnder(repositoryDirectory)).toEqual([]);
    // T3-01: the deletion itself removes the repository's archives (no maintenance pass).
    measurements.c03FreshUploadLeftBeforeMaintenance = !(await waitFor(
      async () =>
        !(await stat(freshFile).then(
          () => true,
          () => false,
        )),
      10_000,
      100,
    ).then(
      () => true,
      () => false,
    ));
    await maintain();
    await maintain();
    const left = await filesUnder(join(DATA_ROOT, "repositories", "uploads"));
    measurements.c03UploadsLeftAfterDelete = left.map((file) =>
      file.slice(DATA_ROOT.length + 1),
    );
    measurements.c03FreshUploadLeft = left.some((file) =>
      file.includes(freshId),
    );
  }, 180_000);

  // C03, Q8 (T3-01): the archives are removed by the deletion, not left to maintenance.
  it("C03 (requirement): deleting an archive repository removes its uploaded archives", () => {
    expect(measurements.c03FreshUploadLeftBeforeMaintenance).toBe(false);
    expect(measurements.c03FreshUploadLeft).toBe(false);
  });
});

// ------------------------------------------------------------------ hostile corpus

type CorpusCase = {
  name: string;
  build: () => Buffer;
  /** Inspection rejects with this code, or (`exclude`) imports with these row reasons. */
  reject?: string;
  exclude?: Record<string, string>;
  /** The import itself fails with this code (content checks while reading). */
  importFails?: string;
  /** Extra check on the imported rows (path → reason). */
  check?: (reasons: Record<string, string | null>) => boolean;
};

const text = (value: string) => Buffer.from(value);
const ok = { name: "ok.txt", data: "ok\n" };

function corpus(): CorpusCase[] {
  const bad = (
    name: string | Buffer,
    reject = "archive_ambiguous",
  ): CorpusCase => ({
    name: `name ${JSON.stringify(Buffer.isBuffer(name) ? name.toString("hex") : name)}`,
    build: () => buildZip([ok, { name, data: "x" }]),
    reject,
  });
  const deep =
    Array.from({ length: 66 }, (_, index) => `d${index}`).join("/") + "/f.txt";
  return [
    bad("../x.txt"),
    bad("/abs.txt"),
    bad("C:\\x.txt"),
    bad("C:x.txt"),
    bad("a\\..\\b.txt"),
    bad("a/./b.txt"),
    bad("a//b.txt"),
    bad("a/../../b.txt"),
    bad("./a.txt"),
    bad(Buffer.from("a\u0000b.txt", "latin1")),
    {
      name: "exact duplicate",
      build: () =>
        buildZip([
          ok,
          { name: "dup.txt", data: "1" },
          { name: "dup.txt", data: "2" },
        ]),
      reject: "archive_ambiguous",
    },
    {
      name: "NFC/NFD duplicate",
      build: () =>
        buildZip([
          ok,
          { name: "caf\u00e9.txt", data: "1" },
          { name: "cafe\u0301.txt", data: "2" },
        ]),
      reject: "archive_ambiguous",
    },
    {
      name: "file/directory conflict",
      build: () =>
        buildZip([
          ok,
          { name: "a", data: "1" },
          { name: "a/b.txt", data: "2" },
        ]),
      reject: "archive_ambiguous",
    },
    {
      name: "explicit directory and file of one name",
      build: () =>
        buildZip([ok, { name: "a/", data: "" }, { name: "a", data: "2" }]),
      reject: "archive_ambiguous",
    },
    {
      name: "case duplicates (refused as ambiguous)",
      build: () =>
        buildZip([
          ok,
          { name: "Read.md", data: "1" },
          { name: "read.md", data: "2" },
        ]),
      reject: "archive_ambiguous",
    },
    {
      name: "overlong UTF-8 flagged as UTF-8",
      build: () =>
        buildZip([
          ok,
          {
            name: Buffer.from([0x61, 0xc0, 0xaf, 0x62]),
            data: "x",
            utf8: true,
          },
        ]),
      reject: "archive_invalid",
    },
    {
      name: "non-UTF-8 name without the flag",
      build: () =>
        buildZip([
          ok,
          {
            name: Buffer.from([0x62, 0x61, 0x64, 0xff, 0x2e, 0x74]),
            data: "x",
            utf8: false,
          },
        ]),
      exclude: { "bad\\xff.t": "invalid_path" },
    },
    {
      name: "U+202E and control characters",
      build: () =>
        buildZip([
          ok,
          { name: "evil\u202etxt.exe", data: "x" },
          { name: "tab\u0009name.txt", data: "y" },
        ]),
      exclude: {},
    },
    {
      name: "4,097-byte name (plan 5.5: invalid_path)",
      build: () => buildZip([ok, { name: "n".repeat(4097), data: "x" }]),
      check: (reasons) =>
        Object.entries(reasons).some(
          ([path, reason]) =>
            path.startsWith("nnnn") && reason === "invalid_path",
        ),
    },
    {
      name: "65-level depth (plan 5.5: invalid_path)",
      build: () => buildZip([ok, { name: deep, data: "x" }]),
      check: (reasons) =>
        Object.entries(reasons).some(
          ([path, reason]) =>
            path.startsWith("d0/") && reason === "invalid_path",
        ),
    },
    {
      name: "symlink entry",
      build: () =>
        buildZip([
          ok,
          { name: "link", data: "/etc/passwd", mode: S_IFLNK | 0o777 },
        ]),
      exclude: { link: "symlink" },
    },
    {
      name: "FIFO entry",
      build: () =>
        buildZip([ok, { name: "pipe", data: "", mode: S_IFIFO | 0o644 }]),
      exclude: { pipe: "special_file" },
    },
    {
      name: "device entry",
      build: () =>
        buildZip([ok, { name: "dev", data: "", mode: 0o020000 | 0o644 }]),
      exclude: { dev: "special_file" },
    },
    {
      name: "socket entry",
      build: () =>
        buildZip([ok, { name: "sock", data: "", mode: 0o140000 | 0o644 }]),
      exclude: { sock: "special_file" },
    },
    {
      name: "encrypted entry (traditional)",
      build: () =>
        buildZip([
          ok,
          {
            name: "secret.txt",
            data: "x",
            method: 0,
            flags: 1,
            rawData: Buffer.alloc(13, 7),
          },
        ]),
      exclude: { "secret.txt": "encrypted" },
    },
    ...[9, 12, 14, 93, 95, 99].map<CorpusCase>((method) => ({
      name: `compression method ${method}`,
      build: () =>
        buildZip([
          ok,
          {
            name: `m${method}.txt`,
            data: "xyz",
            method,
            rawData: Buffer.from("xyz"),
          },
        ]),
      exclude: { [`m${method}.txt`]: "unsupported_compression" },
    })),
    {
      name: "local/central name mismatch",
      build: () =>
        buildZip([
          ok,
          { name: "good.txt", data: "x", localName: text("evil.txt") },
        ]),
      reject: "archive_invalid",
    },
    {
      name: "local/central method mismatch",
      build: () => buildZip([ok, { name: "m.txt", data: "x", localMethod: 0 }]),
      reject: "archive_invalid",
    },
    {
      name: "prepended stub (self-extractor)",
      build: () => buildZip([ok], { prefix: Buffer.alloc(512, 0x4d) }),
      reject: "archive_invalid",
    },
    {
      name: "gap between entries",
      build: () => buildZip([ok, { name: "b.txt", data: "b" }], { gap: 64 }),
      reject: "archive_invalid",
    },
    {
      name: "overlapping entries (non-recursive bomb)",
      build: () =>
        buildZip([
          {
            name: "a.bin",
            data: localRecord({ name: "b.txt", data: "inner", method: 0 }),
            method: 0,
          },
          {
            name: "b.txt",
            data: "inner",
            method: 0,
            omitLocal: true,
            offsetOverride: 30 + 5,
          },
        ]),
      reject: "archive_bomb",
    },
    {
      // Plain ZIP (no ZIP64) caps declared sizes below 4 GiB.
      name: "honest 3.5 GiB ratio bomb",
      build: () => ratioBomb(3.5 * 1024 * MiB, false),
      reject: "archive_bomb",
    },
    {
      name: "truncated archive",
      build: () =>
        buildZip([ok, { name: "b.txt", data: "b".repeat(1000) }]).subarray(
          0,
          200,
        ),
      reject: "archive_invalid",
    },
    {
      name: "non-ZIP renamed .zip",
      build: () => Buffer.from("PK\u0003\u0004 this is not really a zip"),
      reject: "archive_invalid",
    },
    { name: "empty archive", build: () => buildZip([]), exclude: {} },
    {
      name: "comment containing a fake end record",
      build: () =>
        buildZip([ok], {
          comment: Buffer.from("PK\u0005\u0006fake end record"),
        }),
      // A valid archive: the real end record is found and only ok.txt is listed.
      exclude: { "ok.txt": null as unknown as string },
    },
    {
      name: "appended junk",
      build: () => buildZip([ok], { trailer: Buffer.alloc(100, 1) }),
      reject: "archive_invalid",
    },
    {
      name: "ZIP inside a ZIP (never expanded)",
      build: () =>
        buildZip([
          ok,
          { name: "inner.zip", data: buildZip([{ name: "x.txt", data: "x" }]) },
        ]),
      exclude: { "inner.zip": "binary_extension" },
    },
    {
      name: ".git with hooks and a hostile config (Z07)",
      build: () =>
        buildZip([
          ok,
          {
            name: ".git/config",
            data: `[core]\n\tfsmonitor = ${join(MARKERS, "zip-fsmonitor.sh")}\n\thooksPath = .git/hooks\n`,
          },
          {
            name: ".git/hooks/post-checkout",
            data: `#!/bin/sh\ntouch ${join(MARKERS, "zip-hook.ran")}\n`,
            mode: 0o100755,
          },
          { name: "sub/.GIT/config", data: "[core]\n" },
          { name: "sub/.git\u200c/config", data: "[core]\n" },
          { name: "sub/git~1/config", data: "[core]\n" },
        ]),
      exclude: {
        ".git/config": "vcs_metadata",
        ".git/hooks/post-checkout": "vcs_metadata",
        "sub/.GIT/config": "vcs_metadata",
        // Review ZIP-2: shown escaped, classified by its real name.
        "sub/.git\\u{200c}/config": "vcs_metadata",
        "sub/git~1/config": "vcs_metadata",
      },
    },
    {
      name: "secrets",
      build: () =>
        buildZip([
          ok,
          { name: ".env", data: SENTINEL },
          { name: "keys/id_rsa", data: SENTINEL },
        ]),
      exclude: { ".env": "sensitive", "keys/id_rsa": "sensitive" },
    },
    {
      name: "HTML, SVG and JS payloads (stored as text, never rendered)",
      build: () =>
        buildZip([
          ok,
          { name: "x.html", data: "<script>alert(1)</script>" },
          { name: "x.svg", data: "<svg onload=alert(1)>" },
        ]),
      exclude: {},
    },
    {
      name: "Git LFS pointer",
      build: () =>
        buildZip([
          ok,
          {
            name: "model.bin.txt",
            data:
              "version https://git-lfs.github.com/spec/v1\noid sha256:" +
              "a".repeat(64) +
              "\nsize 12345\n",
          },
        ]),
      exclude: { "model.bin.txt": "lfs_pointer" },
    },
    {
      name: "CRC mismatch (detected while reading)",
      build: () =>
        buildZip([
          ok,
          { name: "crc.txt", data: "hello world", crcOverride: 1 },
        ]),
      importFails: "archive_invalid",
    },
  ];
}

/**
 * A ZIP whose single entry inflates to `bytes` zeros. With `lie`, the central directory
 * declares only 512 KiB, so metadata checks pass and only the streaming cap can stop it.
 * Built from independent full-flush deflate segments, so 10 GiB costs ~10 MB.
 */
function ratioBomb(bytes: number, lie: boolean) {
  const chunk = 16 * MiB;
  const segment = deflateRawSync(Buffer.alloc(chunk), {
    level: 9,
    finishFlush: zlibConstants.Z_FULL_FLUSH,
  });
  const count = Math.ceil(bytes / chunk);
  const final = deflateRawSync(Buffer.alloc(0));
  const raw = Buffer.concat([
    ...Array.from({ length: count }, () => segment),
    final,
  ]);
  const declared = lie ? 512 * 1024 : count * chunk;
  return buildZip([
    {
      name: "zeros.txt",
      method: 8,
      rawData: raw,
      data: Buffer.alloc(0),
      crcOverride: 0,
      centralUncompressedSize: declared,
      localUncompressedSize: declared,
    },
  ]);
}

describe("ING-003 hostile archive corpus (Z02, Z07)", () => {
  it("rejects or excludes every construction, creates nothing outside storage and runs nothing", async () => {
    const cases = corpus();
    expect(cases.length).toBeGreaterThanOrEqual(40);
    expect(tmpdir()).toBe(privateTmp);
    const tmpBefore = new Set(await readdir(privateTmp));
    // Earlier tests may have left archives (see the C03 orphan finding); judge only new ones.
    const uploadsBefore = new Set(
      await filesUnder(join(DATA_ROOT, "repositories", "uploads")),
    );
    const outcomes: Record<string, string> = {};
    const failures: string[] = [];
    const deviations: string[] = [];
    for (const [index, item] of cases.entries()) {
      let reply: Reply;
      try {
        reply = await upload(item.build(), `corpus-${index}.zip`);
      } catch (error) {
        // T3-06: every refusal is answered, so a missing response is a failure.
        outcomes[item.name] =
          `upload refused without a response (${String((error as { cause?: unknown }).cause)})`;
        deviations.push(item.name);
        failures.push(`${item.name}: ${outcomes[item.name]}`);
        await waitFor(async () => {
          const busy = await pool.query(
            "SELECT count(*) FROM app.import_sources WHERE status = 'receiving'",
          );
          return busy.rows[0].count === "0";
        }, 10_000);
        continue;
      }
      if (reply.status !== 201) {
        const code = (reply.body.error as { code?: string })?.code;
        outcomes[item.name] = `upload ${reply.status} ${code}`;
        if (item.reject !== code)
          failures.push(`${item.name}: ${outcomes[item.name]}`);
        continue;
      }
      const view = await inspected(reply.body.sourceId as string);
      if (view.status === "rejected") {
        outcomes[item.name] = `rejected ${view.error?.code}`;
        if (item.reject !== view.error?.code)
          failures.push(
            `${item.name}: expected ${item.reject ?? "import"}, got rejected ${view.error?.code}`,
          );
        continue;
      }
      if (item.reject) {
        outcomes[item.name] = "ready";
        failures.push(`${item.name}: expected ${item.reject}, got ready`);
        await http("DELETE", `/sources/${view.id}`);
        continue;
      }
      const created = await importArchive(view.id, `corpus ${index}`);
      const summary = await finished(created.importId);
      const snapshot = await currentSnapshot(created.repositoryId);
      const rows = snapshot ? await snapshotFiles(snapshot.id) : [];
      const reasons = Object.fromEntries(
        rows.map((row) => [row.path, row.reason]),
      );
      outcomes[item.name] =
        `${summary.status}${summary.errorCode ? ` ${summary.errorCode}` : ""} ${JSON.stringify(reasons)}`;
      if (item.importFails) {
        if (
          summary.status !== "failed" ||
          summary.errorCode !== item.importFails
        )
          failures.push(
            `${item.name}: expected import failure ${item.importFails}`,
          );
        continue;
      }
      if (summary.status !== "succeeded")
        failures.push(
          `${item.name}: import ${summary.status} ${summary.errorCode}`,
        );
      if (item.check && !item.check(reasons))
        failures.push(`${item.name}: check failed ${JSON.stringify(reasons)}`);
      for (const [path, reason] of Object.entries(item.exclude ?? {}))
        if (reasons[path] !== reason)
          failures.push(
            `${item.name}: ${path} expected ${reason}, got ${reasons[path]}`,
          );
    }
    measurements.z02Corpus = { count: cases.length, outcomes, deviations };
    expect(failures).toEqual([]);

    // Rejected archives are released; nothing appears outside the snapshot stores.
    await maintain();
    const uploads = (
      await filesUnder(join(DATA_ROOT, "repositories", "uploads"))
    ).filter((file) => !uploadsBefore.has(file));
    // Q8: only archives of live sources (inspected but not yet imported, unexpired) stay.
    const ids = uploads.map(
      (file) => /([0-9a-f-]{36})\.zip$/.exec(file)?.[1] ?? file,
    );
    const live = await pool.query(
      `SELECT id, status FROM app.import_sources WHERE id = ANY($1::uuid[])`,
      [ids.filter((id) => /^[0-9a-f-]{36}$/.test(id))],
    );
    measurements.z02UploadsLeft = live.rows;
    expect(live.rows).toHaveLength(uploads.length);
    for (const row of live.rows)
      expect(["received", "inspecting", "ready"]).toContain(row.status);
    const tmpAfter = (await readdir(privateTmp)).filter(
      (name) => !tmpBefore.has(name),
    );
    measurements.z02NewTmpEntries = tmpAfter;
    expect(tmpAfter).toEqual([]);
    expect(await markersRan()).toEqual([]);
    expect((await storageContains(SENTINEL)).hits).toEqual([]);
  }, 600_000);

  // T3-06: an upload refused part-way is answered before its connection closes.
  it("S9 (requirement): a refused upload receives its error response", async () => {
    const reply = await upload(
      Buffer.concat([Buffer.alloc(512, 0x4d), buildZip([ok])]),
      "stub.zip",
    );
    expect(reply.status).toBe(415);
  });

  // Plan 5.5, owner decision at remediation: case-fold collisions are refused as ambiguous.
  it("plan 5.5 (requirement): an archive with case-fold duplicate names is refused", () => {
    const outcomes = (
      measurements.z02Corpus as { outcomes: Record<string, string> }
    ).outcomes;
    expect(outcomes["case duplicates (refused as ambiguous)"]).toBe(
      "rejected archive_ambiguous",
    );
  });

  it("Z03: a lying-size 10 GiB bomb stops at its declared size with bounded memory", async () => {
    const zip = ratioBomb(10 * 1024 * MiB, true);
    measurements.z03ArchiveBytes = zip.length;
    // Reader level: bytes yielded before the stop.
    const file = join(base, "bomb.zip");
    await writeFile(file, zip);
    const index = await openArchive(file, {
      ...DEFAULT_ARCHIVE_LIMITS,
      maxEntries: 200_000,
      maxPathBytes: 64 * MiB,
      maxExpandedBytes: 4 * 1024 * MiB,
    });
    let yielded = 0;
    let code: string | undefined;
    try {
      for await (const chunk of index.read(index.entries[0]!, {
        maxBytes: 64 * MiB,
      }))
        yielded += chunk.length;
    } catch (error) {
      code = (error as { code?: string }).code;
    } finally {
      await index.close();
    }
    measurements.z03ReaderYieldedBytes = yielded;
    measurements.z03ReaderCode = code;
    expect(["archive_bomb", "archive_invalid"]).toContain(code);
    expect(yielded).toBeLessThanOrEqual(2 * 512 * 1024);

    // Pipeline level: inspection passes (metadata only); the import stops it.
    const ready = await uploadReady(zip, "bomb.zip");
    expect(ready.status).toBe("ready");
    const rss = sampleRss();
    const t0 = Date.now();
    const created = await importArchive(ready.id, "bomb");
    const summary = await finished(created.importId);
    measurements.z03ImportMs = Date.now() - t0;
    measurements.z03Rss = rss();
    measurements.z03ImportCode = summary.errorCode;
    expect(summary.status).toBe("failed");
    expect(["archive_bomb", "archive_invalid"]).toContain(summary.errorCode);
    expect(
      (measurements.z03Rss as { growthMiB: number }).growthMiB,
    ).toBeLessThanOrEqual(128);
  }, 300_000);

  // T3-10: yauzl's own size check is reported as archive_bomb.
  it("Z03 (requirement): the lying-size bomb is reported as archive_bomb", () => {
    expect(measurements.z03ReaderCode).toBe("archive_bomb");
    expect(measurements.z03ImportCode).toBe("archive_bomb");
  });
});

// ------------------------------------------------------------------ local folders

describe("ING-003 local folders on the real stack", () => {
  let plain = "";
  let gitRepo = "";
  let hostile = "";
  let plainHash = "";
  let gitHash = "";
  let filesRepositoryId = "";

  beforeAll(async () => {
    plain = join(LOCAL_ROOT, "plain");
    await mkdir(join(plain, "src"), { recursive: true });
    await writeFile(join(plain, "src", "a.ts"), "export const a = 1;\n");
    await writeFile(join(plain, "README.md"), "# plain\n");
    await writeFile(join(plain, ".env"), `SECRET=${SENTINEL}\n`);
    await writeFile(join(OUTSIDE, "outside.txt"), `${SENTINEL}\n`);
    await symlink(join(OUTSIDE, "outside.txt"), join(plain, "escape.txt"));
    await symlink(OUTSIDE, join(plain, "escape-dir"));
    await symlink("loop-b", join(plain, "loop-a"));
    await symlink("loop-a", join(plain, "loop-b"));
    await writeFile(join(OUTSIDE, "hard.txt"), `${SENTINEL}\n`);
    await link(join(OUTSIDE, "hard.txt"), join(plain, "hard.txt"));
    execFileSync("/usr/bin/mkfifo", [join(plain, "pipe")]);
    await writeFile(join(plain, "locked.txt"), `${SENTINEL}\n`);
    await chmod(join(plain, "locked.txt"), 0o000);
    await mkdir(join(plain, "locked-dir"));
    await writeFile(join(plain, "locked-dir", "inside.txt"), `${SENTINEL}\n`);
    await chmod(join(plain, "locked-dir"), 0o000);

    gitRepo = join(LOCAL_ROOT, "gitrepo");
    await mkdir(gitRepo);
    git(gitRepo, "init", "-q", "-b", "main");
    await writeFile(join(gitRepo, "main.ts"), "export const main = 1;\n");
    git(gitRepo, "add", ".");
    git(gitRepo, "commit", "-q", "-m", "first");
    git(gitRepo, "checkout", "-q", "-b", "feature");
    await writeFile(join(gitRepo, "feature.ts"), "export const feature = 1;\n");
    git(gitRepo, "add", ".");
    git(gitRepo, "commit", "-q", "-m", "feature");
    git(gitRepo, "checkout", "-q", "main");
    await writeFile(
      join(gitRepo, "uncommitted.ts"),
      "export const dirty = 1;\n",
    );

    hostile = join(LOCAL_ROOT, "hostile");
    await mkdir(hostile);
    git(hostile, "init", "-q", "-b", "main");
    await writeFile(join(hostile, "x.ts"), "x\n");
    git(hostile, "add", ".");
    git(hostile, "commit", "-q", "-m", "x");
    await writeFile(
      join(hostile, ".git", "config"),
      `${await readFile(join(hostile, ".git", "config"), "utf8")}[core]\n\tfsmonitor = ${await marker("fsmonitor")}\n\thooksPath = ${MARKERS}\n\tsshCommand = ${await marker("ssh")}\n[uploadpack]\n\tpackObjectsHook = ${await marker("packobjects")}\n`,
    );
    await mkdir(join(hostile, ".git", "objects", "info"), { recursive: true });
    await writeFile(
      join(hostile, ".git", "objects", "info", "alternates"),
      `${OUTSIDE}\n`,
    );

    plainHash = await treeHash(plain);
    gitHash = await treeHash(gitRepo);
  });

  it("L01: refuses paths outside the roots, through links and into Revfolio's data", async () => {
    const attempts = {
      outside: (await localSource(OUTSIDE)).status,
      dotdot: (await localSource(join(LOCAL_ROOT, "..", "outside"))).status,
      linkOut: (await localSource(join(plain, "escape-dir"))).status,
      dataDir: (await localSource(DATA_ROOT)).status,
      // Review LOC-1: nor anything inside it.
      dataUploads: (
        await localSource(join(DATA_ROOT, "repositories", "uploads"))
      ).status,
      browseData: (
        await http(
          "GET",
          `/local/browse?path=${encodeURIComponent(join(DATA_ROOT, "repositories"))}`,
        )
      ).status,
      relative: (await localSource("plain")).status,
      browseOutside: (
        await http("GET", `/local/browse?path=${encodeURIComponent(OUTSIDE)}`)
      ).status,
    };
    measurements.l01 = attempts;
    expect(attempts).toEqual({
      outside: 404,
      dotdot: 404,
      linkOut: 404,
      dataDir: 404,
      dataUploads: 404,
      browseData: 404,
      relative: 404,
      browseOutside: 404,
    });
    // The root itself is accepted, but Revfolio's data inside it is pruned, never read.
    const created = await localSource(LOCAL_ROOT);
    expect(created.status).toBe(201);
    const view = await inspected(created.body.sourceId as string);
    expect(view.status).toBe("ready");
    const examples = (view.preview?.examples ?? []) as Array<{
      path: string;
      reason: string;
    }>;
    const data = examples.find((example) => example.path === "revfolio-data");
    measurements.l01RootPreviewReasons = view.preview?.reasons;
    expect(data?.reason).toBe("outside_root");
    await http("DELETE", `/sources/${view.id}`);
  });

  it("L02, L05, Z06: files-only import records special entries, never follows links and stores no secret", async () => {
    const created = await localSource(plain);
    expect(created.status).toBe(201);
    const view = await inspected(created.body.sourceId as string);
    expect(view.status).toBe("ready");
    const t0 = Date.now();
    const reply = await importLocal(view.id, "plain", "files");
    expect(reply.status, JSON.stringify(reply.body)).toBe(202);
    filesRepositoryId = reply.body.repositoryId as string;
    const summary = await finished(reply.body.importId as string, 60_000);
    measurements.l02ImportMs = Date.now() - t0;
    expect(summary.status).toBe("succeeded");
    expect(Date.now() - t0).toBeLessThan(30_000);
    const snapshot = (await currentSnapshot(filesRepositoryId))!;
    expect(snapshot).toMatchObject({ history: "none", commit_sha: null });
    const reasons = Object.fromEntries(
      (await snapshotFiles(snapshot.id)).map((row) => [row.path, row.reason]),
    );
    measurements.l02Reasons = reasons;
    expect(reasons).toMatchObject({
      "src/a.ts": null,
      "README.md": null,
      ".env": "sensitive",
      "escape.txt": "symlink",
      "escape-dir": "symlink",
      "loop-a": "symlink",
      "loop-b": "symlink",
      "hard.txt": "special_file",
      pipe: "special_file",
      "locked.txt": "unreadable",
      "locked-dir": "unreadable",
    });
    expect((await storageContains(SENTINEL)).hits).toEqual([]);
    expect(await treeHash(plain)).toBe(plainHash);
  }, 120_000);

  it("L02: a socket is recorded without being opened", async () => {
    const folder = join(LOCAL_ROOT, "s");
    await mkdir(folder);
    await writeFile(join(folder, "a.txt"), "a\n");
    const server: Server = createNetServer();
    const socketPath = join(folder, "sock");
    const listened = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(socketPath, () => resolve(true));
    });
    measurements.l02SocketCreated = listened;
    if (!listened) return; // Path too long for a UNIX socket on this platform: recorded.
    try {
      const created = await localSource(folder);
      const view = await inspected(created.body.sourceId as string);
      const reply = await importLocal(view.id, "socket", "files");
      const summary = await finished(reply.body.importId as string, 60_000);
      expect(summary.status).toBe("succeeded");
      const rows = await snapshotFiles(
        (await currentSnapshot(reply.body.repositoryId as string))!.id,
      );
      expect(rows.find((row) => row.path === "sock")?.reason).toBe(
        "special_file",
      );
    } finally {
      await new Promise((done) => server.close(done));
    }
  }, 120_000);

  it("L04, L03: Git-backed import records the real commit of the chosen branch and changes nothing", async () => {
    const created = await localSource(gitRepo);
    const view = await inspected(created.body.sourceId as string);
    const gitInfo = view.preview?.git as {
      present: boolean;
      usable: boolean;
      head: string;
      branches: string[];
    };
    expect(gitInfo).toMatchObject({
      present: true,
      usable: true,
      head: "main",
    });
    expect(gitInfo.branches).toEqual(
      expect.arrayContaining(["main", "feature"]),
    );
    const reply = await importLocal(view.id, "gitrepo", "git", "feature");
    expect(reply.status, JSON.stringify(reply.body)).toBe(202);
    const summary = await finished(reply.body.importId as string);
    const featureSha = git(gitRepo, "rev-parse", "feature");
    expect(summary).toMatchObject({
      status: "succeeded",
      commitSha: featureSha,
    });
    const snapshot = (await currentSnapshot(
      reply.body.repositoryId as string,
    ))!;
    expect(snapshot).toMatchObject({ history: "git", commit_sha: featureSha });
    const paths = (await snapshotFiles(snapshot.id)).map((row) => row.path);
    expect(paths).toContain("feature.ts");
    expect(paths).not.toContain("uncommitted.ts");
    expect(await treeHash(gitRepo)).toBe(gitHash);

    // An unchanged branch is unchanged; a new commit is a new snapshot.
    const again = await reimport(reply.body.repositoryId as string);
    expect(again).toMatchObject({ status: "succeeded", unchanged: true });
    expect(await treeHash(gitRepo)).toBe(gitHash);
    await rm(join(gitRepo, "uncommitted.ts"));
    git(gitRepo, "checkout", "-q", "feature");
    await writeFile(join(gitRepo, "more.ts"), "export const more = 1;\n");
    git(gitRepo, "add", ".");
    git(gitRepo, "commit", "-q", "-m", "more");
    git(gitRepo, "checkout", "-q", "main");
    const changedHash = await treeHash(gitRepo);
    const next = await reimport(reply.body.repositoryId as string);
    expect(next).toMatchObject({
      status: "succeeded",
      unchanged: false,
      commitSha: git(gitRepo, "rev-parse", "feature"),
    });
    expect(await treeHash(gitRepo)).toBe(changedHash);

    // C03: deletion leaves the folder untouched.
    const deleted = await http(
      "DELETE",
      `/repositories/${reply.body.repositoryId as string}`,
    );
    expect(deleted.status).toBe(202);
    await waitFor(
      async () => {
        const rows = await pool.query(
          "SELECT count(*) FROM app.repositories WHERE id = $1",
          [reply.body.repositoryId],
        );
        return rows.rows[0].count === "0";
      },
      60_000,
      250,
    );
    expect(await treeHash(gitRepo)).toBe(changedHash);
  }, 240_000);

  it("L04: a hostile .git is refused for Git-backed import and runs nothing", async () => {
    const before = await treeHash(hostile);
    const created = await localSource(hostile);
    const view = await inspected(created.body.sourceId as string);
    const gitInfo = view.preview?.git as { present: boolean; usable: boolean };
    expect(gitInfo).toMatchObject({ present: true, usable: false });
    const refused = await importLocal(view.id, "hostile", "git", "main");
    expect(refused.status).toBe(409);
    expect((refused.body.error as { code: string }).code).toBe(
      "local_git_unsafe",
    );
    // Files-only import still works, and records .git as metadata only.
    const files = await importLocal(view.id, "hostile files", "files");
    expect(files.status, JSON.stringify(files.body)).toBe(202);
    const summary = await finished(files.body.importId as string);
    expect(summary.status).toBe("succeeded");
    const rows = await snapshotFiles(
      (await currentSnapshot(files.body.repositoryId as string))!.id,
    );
    expect(rows.find((row) => row.path === ".git")).toMatchObject({
      reason: "vcs_metadata",
      objectType: "tree",
    });
    expect(await markersRan()).toEqual([]);
    expect(await treeHash(hostile)).toBe(before);
  }, 120_000);

  it("C01: an unchanged folder is unchanged; a content change creates a new snapshot", async () => {
    const first = (await currentSnapshot(filesRepositoryId))!;
    const same = await reimport(filesRepositoryId);
    expect(same).toMatchObject({ status: "succeeded", unchanged: true });
    await writeFile(join(plain, "src", "b.ts"), "export const b = 2;\n");
    const changed = await reimport(filesRepositoryId);
    expect(changed).toMatchObject({ status: "succeeded", unchanged: false });
    const second = (await currentSnapshot(filesRepositoryId))!;
    expect(second.id).not.toBe(first.id);
    await rm(join(plain, "src", "b.ts"));
    // A pattern change on a local repository applies to its next import.
    const patterns = await http(
      "PUT",
      `/repositories/${filesRepositoryId}/exclusions`,
      {
        json: { patterns: ["README.md"] },
      },
    );
    expect(patterns.status).toBe(200);
    const patterned = await reimport(filesRepositoryId);
    expect(patterned).toMatchObject({ status: "succeeded", unchanged: false });
    const rows = await snapshotFiles(
      (await currentSnapshot(filesRepositoryId))!.id,
    );
    expect(rows.find((row) => row.path === "README.md")?.reason).toBe(
      "user_excluded",
    );
  }, 120_000);

  it("L06: a file changed while it is read fails the attempt (source_changed) and the retry succeeds", async () => {
    const folder = join(LOCAL_ROOT, "changing");
    await mkdir(folder);
    const block = Buffer.alloc(512 * 1024, 0x61);
    for (let index = 0; index < 1500; index += 1)
      await writeFile(
        join(folder, `f${String(index).padStart(5, "0")}.txt`),
        block,
      );
    const created = await localSource(folder);
    const view = await inspected(created.body.sourceId as string, 120_000);
    const reply = await importLocal(view.id, "changing", "files");
    const importId = reply.body.importId as string;
    await waitFor(
      async () => {
        const summary = await store.getImport(importId);
        return summary?.phase === "reading" ||
          (summary?.status !== "queued" && summary?.status !== "running")
          ? summary
          : undefined;
      },
      60_000,
      20,
    );
    await writeFile(join(folder, "f01499.txt"), Buffer.alloc(512 * 1024, 0x62));
    const summary = await finished(importId, 240_000);
    measurements.l06 = {
      status: summary.status,
      attempt: summary.attempt,
      errorCode: summary.errorCode,
    };
    expect(summary.status).toBe("succeeded");
    expect(summary.attempt).toBe(2);
    expect(logs.some((line) => line.includes('"outcome":"requeued"'))).toBe(
      true,
    );
  }, 360_000);

  async function bigFolder(name: string, count = 1200) {
    const folder = join(LOCAL_ROOT, name);
    await mkdir(folder);
    const block = Buffer.alloc(512 * 1024, 0x63);
    for (let index = 0; index < count; index += 1)
      await writeFile(
        join(folder, `f${String(index).padStart(5, "0")}.txt`),
        block,
      );
    return folder;
  }

  it("C02: cancelling while reading stops within 5 s", async () => {
    const folder = await bigFolder("cancel");
    const created = await localSource(folder);
    const view = await inspected(created.body.sourceId as string, 120_000);
    const reply = await importLocal(view.id, "cancel me", "files");
    const importId = reply.body.importId as string;
    await copyStarted();
    const t0 = Date.now();
    const cancel = await http("POST", `/imports/${importId}/cancel`, {
      json: {},
    });
    expect([200, 202]).toContain(cancel.status);
    const summary = await finished(importId, 30_000);
    measurements.c02CancelReadingMs = Date.now() - t0;
    expect(summary.status).toBe("cancelled");
    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 240_000);

  it("C02: a worker restart mid-import requeues without using an attempt", async () => {
    const folder = await bigFolder("restart");
    const created = await localSource(folder);
    const view = await inspected(created.body.sourceId as string, 120_000);
    const reply = await importLocal(view.id, "restart me", "files");
    const importId = reply.body.importId as string;
    await copyStarted();
    const logsBefore = logs.length;
    const closeStart = Date.now();
    await worker!.close();
    const closeMs = Date.now() - closeStart;
    // T3-05: the interrupted import is queued with a fresh job before close() returns.
    const afterClose = await pool.query(
      "SELECT status, error_code, enqueued_at IS NOT NULL AS enqueued FROM app.repository_imports WHERE id = $1",
      [importId],
    );
    const restartedAt = Date.now();
    worker = await startWorker();
    measurements.c02RestartCloseMs = closeMs;
    // Claimed by the new worker at its next poll, not after a pg-boss retry delay.
    await waitFor(
      async () => {
        const row = await store.getImport(importId);
        return row && row.status !== "queued" ? row : undefined;
      },
      30_000,
      50,
    );
    const claimedAfterMs = Date.now() - restartedAt;
    const clock = await pool.query(
      "SELECT extract(epoch FROM now()) * 1000 AS db_ms",
    );
    const summary = await finished(importId, 240_000);
    measurements.c02Restart = {
      status: summary.status,
      attempt: summary.attempt,
      closeMs,
      afterClose: afterClose.rows[0],
      claimedAfterMs,
      dbClockSkewMs: Math.round(Number(clock.rows[0].db_ms) - Date.now()),
      handover: logs
        .slice(logsBefore)
        .filter((line) => line.includes("import_hand"))
        .map((line) => {
          try {
            return (JSON.parse(line) as { event?: string }).event;
          } catch {
            return line.slice(0, 120);
          }
        }),
    };
    expect(afterClose.rows[0]).toMatchObject({
      status: "queued",
      error_code: "worker_lost",
      enqueued: true,
    });
    expect(claimedAfterMs).toBeLessThan(15_000);
    expect(summary.status).toBe("succeeded");
    expect(summary.attempt).toBe(1);
  }, 360_000);
});

// ------------------------------------------------------------------ temporary archives

describe("ING-003 review: slow shutdown and released archives", () => {
  it("DB-3: a shutdown whose clean-up outlasts it still costs no attempt", async () => {
    await worker!.close();
    let holding = true;
    const slow = new Proxy(storage, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (typeof value !== "function") return value;
        if (key !== "removeDirectoryTree") return value.bind(target);
        // Longer than the worker's whole 4.5 s exit deadline.
        return async (relative: string) => {
          if (holding) await new Promise((done) => setTimeout(done, 8_000));
          return target.removeDirectoryTree(relative);
        };
      },
    });
    worker = await startWorker({}, slow);
    const folder = join(LOCAL_ROOT, "slow-restart");
    await mkdir(folder);
    for (let index = 0; index < 800; index += 1)
      await writeFile(
        join(folder, `f${index}.txt`),
        Buffer.alloc(512 * 1024, 0x64),
      );
    const created = await localSource(folder);
    const view = await inspected(created.body.sourceId as string, 120_000);
    const reply = await importLocal(view.id, "slow restart", "files");
    const importId = reply.body.importId as string;
    await copyStarted();
    const startedAt = Date.now();
    await worker.close();
    const closeMs = Date.now() - startedAt;
    const row = await pool.query(
      `SELECT status, attempt, error_code, enqueued_at IS NOT NULL AS enqueued
       FROM app.repository_imports WHERE id = $1`,
      [importId],
    );
    measurements.db3SlowShutdown = { closeMs, row: row.rows[0] };
    expect(row.rows[0]).toEqual({
      status: "queued",
      attempt: 0,
      error_code: "worker_lost",
      enqueued: true,
    });
    // Within the process's 4.5 s clean-up deadline, although the clean-up is still running.
    expect(closeMs).toBeLessThan(4_500);
    // The clean-up was really still running: the shutdown used its whole handler budget.
    expect(closeMs).toBeGreaterThanOrEqual(2_400);
    holding = false;
    worker = await startWorker();
    const summary = await finished(importId, 240_000);
    expect(summary).toMatchObject({ status: "succeeded", attempt: 1 });
    // The old handler's clean-up ends before later tests look at temporary directories.
    await new Promise((done) =>
      setTimeout(done, Math.max(0, startedAt + 9_000 - Date.now())),
    );
  }, 360_000);

  it("DB-1: a rejected archive cannot be edited or inspected again, whatever the reason", async () => {
    for (const code of [
      "archive_ambiguous",
      "too_many_files",
      "too_large",
      "timeout",
    ]) {
      const id = (await uploadReady(buildZip([{ name: "a.txt", data: "a\n" }])))
        .id;
      await pool.query(
        "UPDATE app.import_sources SET status = 'rejected', error_code = $2 WHERE id = $1",
        [id, code],
      );
      const edit = () =>
        http("PUT", `/sources/${id}/exclusions`, {
          json: { patterns: ["x/"] },
        });
      expect((await edit()).status, code).toBe(409);
      expect((await maintain()).released).toBeGreaterThanOrEqual(1);
      const reply = await edit();
      expect([
        reply.status,
        (reply.body.error as { code: string }).code,
      ]).toEqual([409, "source_not_editable"]);
      const row = await pool.query(
        "SELECT status, error_code, byte_size, exclusion_patterns FROM app.import_sources WHERE id = $1",
        [id],
      );
      expect(row.rows[0]).toEqual({
        status: "rejected",
        error_code: code,
        byte_size: null,
        exclusion_patterns: [],
      });
      await http("DELETE", `/sources/${id}`);
    }
  }, 120_000);

  it("DB-2: a file is deleted only after its release is claimed, so no edit or late upload can lose it", async () => {
    const stale = 600_000;
    const exists = async (id: string) =>
      stat(await uploadPath(storage, id)).then(
        () => true,
        () => false,
      );
    const state = async (id: string) =>
      (
        await pool.query(
          "SELECT status, byte_size FROM app.import_sources WHERE id = $1",
          [id],
        )
      ).rows[0] as { status: string; byte_size: string | null } | undefined;

    // An upload listed as abandoned that finishes before the release reaches it.
    const begun = await sources.beginUpload({
      projectId,
      originalName: "late.zip",
      exclusionPatterns: [],
      ttlMs: 3_600_000,
    });
    if (!begun.ok) throw new Error("no upload slot");
    await writeFile(await uploadPath(storage, begun.id), "zip bytes", {
      mode: 0o600,
    });
    await pool.query(
      "UPDATE app.import_sources SET updated_at = now() - interval '1 hour' WHERE id = $1",
      [begun.id],
    );
    // The lost race, step by step: the row is listed, then the upload finishes.
    const interleaved = {
      ...sources,
      listReleasableSources: async (ms: number) => {
        const listed = await sources.listReleasableSources(ms);
        expect(listed.map((item) => item.id)).toContain(begun.id);
        // Expires soon enough that the worker's inspection does not matter here.
        expect(
          await sources.finishUpload(begun.id, {
            byteSize: 9,
            sha256: Buffer.alloc(32, 1),
          }),
        ).toBe("received");
        return listed;
      },
    };
    await releaseSourceArchives(
      { store: interleaved, storage },
      { receivingStaleMs: stale, graceMs: 0 },
    );
    expect(await exists(begun.id)).toBe(true);
    expect((await state(begun.id))!.byte_size).toBe("9");
    await http("DELETE", `/sources/${begun.id}`);

    // An edit racing the release of an expired source: one of them wins, never both.
    for (let round = 0; round < 20; round += 1) {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO app.import_sources
           (id, project_id, kind, status, original_name, byte_size, sha256, error_code, expires_at)
         VALUES ($1, $2, 'archive', 'rejected', 'r.zip', 9, $3, 'too_large', now() + interval '1 hour')`,
        [id, projectId, Buffer.alloc(32, 2)],
      );
      await writeFile(await uploadPath(storage, id), "zip bytes", {
        mode: 0o600,
      });
      const [edit] = await Promise.all([
        sources.setSourcePatterns(id, ["x/"]),
        releaseSourceArchives(
          { store: sources, storage },
          { receivingStaleMs: stale, graceMs: 0 },
        ),
      ]);
      expect(edit).toBe("not_editable");
      expect(await exists(id)).toBe(false);
      expect(await state(id)).toEqual({ status: "rejected", byte_size: null });
      await pool.query("DELETE FROM app.import_sources WHERE id = $1", [id]);
    }

    // A consumed source whose import is still active is never claimed.
    expect(await sources.claimRelease(randomUUID(), "consumed", stale)).toBe(
      false,
    );
  }, 120_000);

  it("ZIP-1: a deep-path archive is previewed quickly, with its paths excluded", async () => {
    const zip = buildZip([
      { name: "ok.txt", data: "ok\n" },
      ...Array.from({ length: 60 }, (_, index) => ({
        name: `${"a/".repeat(15_000)}${index}`,
        method: 0,
      })),
    ]);
    const startedAt = Date.now();
    const view = await uploadReady(zip, "deep.zip");
    measurements.zip1DeepPreviewMs = Date.now() - startedAt;
    expect(view.status).toBe("ready");
    expect(view.preview).toMatchObject({
      candidates: 1,
      reasons: { invalid_path: 60 },
    });
    const { importId } = await importArchive(view.id, "deep paths");
    expect((await finished(importId)).status).toBe("succeeded");
    // An unstorable name is refused while indexing instead of failing in the database.
    const long = await uploadReady(
      buildZip([{ name: "n".repeat(40_000), data: "x" }]),
    );
    expect([long.status, long.error?.code]).toEqual([
      "rejected",
      "archive_invalid",
    ]);
  }, 120_000);

  it("ZIP-3: names of emoji at every cut length are previewed and imported", async () => {
    const zip = buildZip(
      [0, 1, 2, 3].flatMap((lead) => [
        {
          name: `${"x".repeat(lead)}${"\u{1f600}".repeat(200)}.md`,
          data: "a\n",
        },
        {
          name: `${"y".repeat(lead)}${"\u{1f600}".repeat(1000)}.md`,
          data: "b\n",
        },
      ]),
    );
    const view = await uploadReady(zip, "emoji.zip");
    expect(view.status).toBe("ready");
    const { importId, repositoryId } = await importArchive(
      view.id,
      "emoji names",
    );
    expect((await finished(importId)).status).toBe("succeeded");
    const files = await snapshotFiles(
      (await currentSnapshot(repositoryId))!.id,
    );
    expect(files).toHaveLength(8);
    for (const file of files) {
      expect(file.included).toBe(true);
      expect(file.path).not.toContain("\ufffd");
    }
  }, 120_000);
});

describe("ING-003 temporary archives: expiry, cleanup and crash recovery", () => {
  it("expires unused uploads and deletes their files; leaves unknown files alone", async () => {
    const ready = await uploadReady(buildZip([{ name: "a.txt", data: "a\n" }]));
    const file = await uploadPath(storage, ready.id);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await pool.query(
      "UPDATE app.import_sources SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [ready.id],
    );
    const unknown = join(DATA_ROOT, "repositories", "uploads", "notes.txt");
    await writeFile(unknown, "owner file\n");
    const report = await maintain();
    measurements.expiryReport = report;
    expect((await source(ready.id)).status).toBe("expired");
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(unknown, "utf8")).toBe("owner file\n");
    await rm(unknown);
  });

  it("removes the partial file of an upload whose API stopped mid-transfer", async () => {
    const begun = await sources.beginUpload({
      projectId,
      originalName: "crash.zip",
      exclusionPatterns: [],
      ttlMs: 60_000,
    });
    if (!begun.ok) throw new Error("begin");
    const part = `${await uploadPath(storage, begun.id)}.part`;
    await writeFile(part, "PK\u0003\u0004partial", { mode: 0o600 });
    await pool.query(
      "UPDATE app.import_sources SET updated_at = now() - interval '1 hour', heartbeat_at = now() - interval '1 hour' WHERE id = $1",
      [begun.id],
    );
    await maintain();
    await expect(stat(part)).rejects.toMatchObject({ code: "ENOENT" });
    const after = await http("GET", `/sources/${begun.id}`);
    const status =
      after.status === 404
        ? "removed"
        : (after.body.source as SourceView).status;
    measurements.receivingRecovery = status;
    expect(["removed", "expired", "rejected"]).toContain(status);
    // A new upload is possible again.
    const next = await upload(buildZip([{ name: "a.txt", data: "a" }]));
    expect(next.status).toBe(201);
    await inspected(next.body.sourceId as string);
  });

  it("requeues an inspection whose worker stopped, and finishes it", async () => {
    const reply = await upload(buildZip([{ name: "a.txt", data: "a" }]));
    const id = reply.body.sourceId as string;
    await inspected(id);
    // Simulate a worker that claimed the inspection and died.
    await pool.query(
      "UPDATE app.import_sources SET status = 'inspecting', worker_id = 'dead', heartbeat_at = now() - interval '1 hour', preview = NULL, preview_digest = NULL WHERE id = $1",
      [id],
    );
    // First pass returns the stale inspection to "received"; a later pass re-sends it
    // once it has been quiet for 15 s.
    const first = await maintain();
    await new Promise((done) => setTimeout(done, 16_000));
    const second = await maintain();
    measurements.inspectionRecovery = { first, second };
    const view = await inspected(id);
    expect(view.status).toBe("ready");
  }, 120_000);

  it("aborted and lying uploads leave no file and free the upload slot", async () => {
    const lying = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${apiOrigin}/projects/${projectId}/uploads`,
        {
          method: "POST",
          headers: {
            ...sessionHeaders(),
            "content-type": "application/zip",
            "content-length": "100000",
            "x-revfolio-filename": "lying.zip",
          },
        },
        (response) => resolve(response.statusCode ?? 0),
      );
      request.on("error", () => resolve(-1));
      request.write(Buffer.from("PK\u0003\u0004short"));
      setTimeout(() => request.destroy(), 300);
      setTimeout(() => reject(new Error("no outcome")), 10_000);
    });
    measurements.lyingUploadStatus = lying;
    await waitFor(async () => {
      const busy = await pool.query(
        "SELECT count(*) FROM app.import_sources WHERE status = 'receiving'",
      );
      return busy.rows[0].count === "0";
    }, 10_000);
    const leftovers = (
      await filesUnder(join(DATA_ROOT, "repositories", "uploads"))
    ).filter((file) => file.endsWith(".part"));
    expect(leftovers).toEqual([]);
  });

  it("T3-03: a stalled upload is stopped at the idle timeout, cleaned up and frees the slot", async () => {
    const before = new Set(
      await readdir(join(DATA_ROOT, "repositories", "uploads")),
    );
    const started = Date.now();
    const response = new Promise<{ status?: number; error?: string }>(
      (resolve) => {
        const request = httpRequest(
          `${apiOrigin}/projects/${projectId}/uploads`,
          {
            method: "POST",
            headers: {
              ...sessionHeaders(),
              "content-type": "application/zip",
              "content-length": "100000",
              "x-revfolio-filename": "stalled.zip",
            },
          },
          (res) => {
            res.resume();
            res.on("end", () => resolve({ status: res.statusCode }));
          },
        );
        request.on("error", (error) =>
          resolve({ error: (error as NodeJS.ErrnoException).code }),
        );
        request.write(Buffer.from("PK\u0003\u0004"));
      },
    );
    await waitFor(async () => {
      const busy = await pool.query(
        "SELECT count(*) FROM app.import_sources WHERE status = 'receiving'",
      );
      return busy.rows[0].count === "1";
    }, 10_000);
    const outcome = await response;
    const stoppedAfterMs = Date.now() - started;
    await waitFor(async () => {
      const busy = await pool.query(
        "SELECT count(*) FROM app.import_sources WHERE status = 'receiving'",
      );
      return busy.rows[0].count === "0";
    }, 10_000);
    const leftovers = (
      await readdir(join(DATA_ROOT, "repositories", "uploads"))
    ).filter((name) => !before.has(name));
    const next = await upload(buildZip([{ name: "a.txt", data: "a" }]));
    measurements.stalledUpload = {
      idleTimeoutMs: UPLOAD_IDLE_MS,
      stoppedAfterMs,
      response: outcome,
      leftovers,
      nextUploadStatus: next.status,
    };
    expect(stoppedAfterMs).toBeGreaterThanOrEqual(UPLOAD_IDLE_MS - 500);
    expect(stoppedAfterMs).toBeLessThan(UPLOAD_IDLE_MS + 5_000);
    if (outcome.status !== undefined) expect(outcome.status).toBe(408);
    expect(leftovers).toEqual([]);
    expect(next.status).toBe(201);
  }, 60_000);

  it("inspection cancellation: abandoning a source mid-inspection stops it and deletes its archive", async () => {
    // Many entries (the fixture writer's ZIP limit is 65,535), so the inspection is likely
    // still running; if it has already finished, its result must still be refused.
    const zip = buildZip(
      Array.from({ length: 65_000 }, (_, index) => ({
        name: `d${index % 100}/f${index}.txt`,
        data: "",
      })),
    );
    const reply = await upload(zip, "many-entries.zip");
    expect(reply.status).toBe(201);
    const id = reply.body.sourceId as string;
    await waitFor(
      async () => {
        const view = await source(id);
        return view.status === "inspecting" || view.status === "ready"
          ? view
          : undefined;
      },
      30_000,
      20,
    );
    const statusWhenAbandoned = (await source(id)).status;
    const abandonedAt = Date.now();
    const logsBefore = logs.length;
    expect((await http("DELETE", `/sources/${id}`)).status).toBe(204);
    const file = await uploadPath(storage, id);
    await waitFor(
      async () =>
        !(await stat(file).then(
          () => true,
          () => false,
        )),
      20_000,
      100,
    );
    const goneAfterMs = Date.now() - abandonedAt;
    // The release pass records the deletion (the file is already gone).
    await maintain();
    const row = await pool.query(
      "SELECT status, preview IS NOT NULL AS has_preview FROM app.import_sources WHERE id = $1",
      [id],
    );
    const inspectionLogs = logs
      .slice(logsBefore)
      .filter((line) => line.includes('"event":"source_inspection"'));
    measurements.inspectionCancellation = {
      entries: 65_000,
      archiveBytes: zip.length,
      statusWhenAbandoned,
      goneAfterMs,
      finalStatus: row.rows[0]?.status ?? "deleted",
      hasPreview: row.rows[0]?.has_preview ?? false,
      inspectionLogs,
    };
    expect(goneAfterMs).toBeLessThan(15_000);
    expect(row.rows[0]?.status ?? "expired").toBe("expired");
    if (statusWhenAbandoned === "inspecting")
      expect(row.rows[0]?.has_preview ?? false).toBe(false);
  }, 120_000);

  it("inspection cancellation: changing patterns mid-inspection restarts it with the new patterns", async () => {
    const zip = buildZip([
      ...Array.from({ length: 65_000 }, (_, index) => ({
        name: `d${index % 100}/f${index}.txt`,
        data: "",
      })),
      { name: "drop/notes.txt", data: "x" },
    ]);
    const reply = await upload(zip, "patterns-mid-inspection.zip");
    const id = reply.body.sourceId as string;
    const statusWhenEdited = (
      await waitFor(
        async () => {
          const view = await source(id);
          return view.status === "inspecting" || view.status === "ready"
            ? view
            : undefined;
        },
        30_000,
        20,
      )
    ).status;
    const edited = await http("PUT", `/sources/${id}/exclusions`, {
      json: { patterns: ["drop/"] },
    });
    expect(edited.status).toBe(202);
    const view = await inspected(id, 120_000);
    const reasons = (view.preview as { reasons?: Record<string, number> })
      .reasons;
    measurements.inspectionPatternsRestart = {
      statusWhenEdited,
      status: view.status,
      patterns: view.exclusionPatterns,
      reasons,
    };
    expect(view.status).toBe("ready");
    expect(view.exclusionPatterns).toEqual(["drop/"]);
    expect(reasons?.user_excluded).toBe(1);
    await http("DELETE", `/sources/${id}`);
  }, 180_000);
});

// ------------------------------------------------------------------ limits and quota

describe("ING-003 aggregate limits (C05) and the API boundary", () => {
  it("refuses an upload over the size limit, the storage quota and the free-disk floor", async () => {
    const usage = await sources.storageUsage();
    measurements.storageUsageBytes = usage;
    const limited = createApp({
      auth: testAuth(),
      sources: {
        sources,
        repositories: store,
        jobs: {
          sendImport: async () => undefined,
          sendInspect: async () => undefined,
        },
        storage,
        limits: {
          maxUploadBytes: 1024,
          maxStorageBytes: usage + 2048,
          minFreeBytes: 10 * MiB,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
        freeBytes: async () => 10 * MiB + 4096,
      },
    });
    const zip = (size: number) =>
      Buffer.concat([
        buildZip([{ name: "a.txt", data: "a" }]),
        Buffer.alloc(size),
      ]);
    const send = (body: Buffer, headers: Record<string, string> = {}) =>
      limited.inject({
        method: "POST",
        url: `/projects/${projectId}/uploads`,
        headers: {
          host: "127.0.0.1:3001",
          ...sessionHeaders(),
          "content-type": "application/zip",
          "x-revfolio-filename": "x.zip",
          ...headers,
        },
        payload: body,
      });
    const results = {
      overSize: (await send(zip(2000))).statusCode,
      wrongType: (
        await send(zip(10), { "content-type": "application/octet-stream" })
      ).statusCode,
      noSession: (
        await limited.inject({
          method: "POST",
          url: `/projects/${projectId}/uploads`,
          headers: {
            host: "127.0.0.1:3001",
            "content-type": "application/zip",
            "x-revfolio-filename": "x.zip",
          },
          payload: zip(10),
        })
      ).statusCode,
      crossOrigin: (await send(zip(10), { origin: "http://evil.example" }))
        .statusCode,
      crossSite: (await send(zip(10), { "sec-fetch-site": "cross-site" }))
        .statusCode,
      foreignHost: (await send(zip(10), { host: "evil.example" })).statusCode,
    };
    await limited.close();
    const quota = createApp({
      auth: testAuth(),
      sources: {
        sources,
        repositories: store,
        jobs: {
          sendImport: async () => undefined,
          sendInspect: async () => undefined,
        },
        storage,
        limits: {
          maxUploadBytes: MiB,
          maxStorageBytes: usage + 100,
          minFreeBytes: 0,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
        freeBytes: async () => 100 * 1024 ** 3,
      },
    });
    const overQuota = await quota.inject({
      method: "POST",
      url: `/projects/${projectId}/uploads`,
      headers: {
        host: "127.0.0.1:3001",
        ...sessionHeaders(),
        "content-type": "application/zip",
        "x-revfolio-filename": "x.zip",
      },
      payload: zip(200),
    });
    await quota.close();
    const disk = createApp({
      auth: testAuth(),
      sources: {
        sources,
        repositories: store,
        jobs: {
          sendImport: async () => undefined,
          sendInspect: async () => undefined,
        },
        storage,
        limits: {
          maxUploadBytes: MiB,
          maxStorageBytes: 1024 ** 4,
          minFreeBytes: MiB,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
        freeBytes: async () => MiB + 100,
      },
    });
    const overDisk = await disk.inject({
      method: "POST",
      url: `/projects/${projectId}/uploads`,
      headers: {
        host: "127.0.0.1:3001",
        ...sessionHeaders(),
        "content-type": "application/zip",
        "x-revfolio-filename": "x.zip",
      },
      payload: zip(200),
    });
    await disk.close();
    const all = {
      ...results,
      overQuota: `${overQuota.statusCode} ${overQuota.json().error?.code}`,
      overDisk: `${overDisk.statusCode} ${overDisk.json().error?.code}`,
    };
    measurements.c05Upload = all;
    expect(all).toEqual({
      overSize: 413,
      wrongType: 415,
      noSession: 401,
      crossOrigin: 403,
      crossSite: 403,
      foreignHost: 421,
      overQuota: "507 storage_quota",
      overDisk: "507 disk_space",
    });
    expect(
      (
        await pool.query(
          "SELECT count(*) FROM app.import_sources WHERE status = 'receiving'",
        )
      ).rows[0].count,
    ).toBe("0");
  });

  it("records whether a local import checks the storage quota (plan C05)", async () => {
    // A worker whose only limit is a tiny expanded-size cap cannot express the quota; the
    // quota is an API-side check (IMPORT_MAX_STORAGE_BYTES). This records what happens when
    // the instance is already over its quota and a local folder is imported.
    const usage = await sources.storageUsage();
    const overQuotaApp = createApp({
      auth: testAuth(),
      sources: {
        sources,
        repositories: store,
        jobs: {
          sendImport: (importId) => jobs.sendImport(importId),
          sendInspect: (sourceId) => jobs.sendInspect(sourceId),
        },
        storage,
        local: await createLocalSourceAccess({
          roots: [LOCAL_ROOT],
          protectedPaths: [DATA_ROOT, keysRoot],
        }),
        limits: {
          maxUploadBytes: MiB,
          maxStorageBytes: Math.max(1, usage - 1),
          minFreeBytes: 0,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
        freeBytes: async () => 100 * 1024 ** 3,
      },
    });
    const folder = join(LOCAL_ROOT, "quota");
    await mkdir(folder);
    await writeFile(join(folder, "a.txt"), "a\n");
    const inject = async (method: "POST", url: string, payload: unknown) => {
      const response = await overQuotaApp.inject({
        method,
        url,
        headers: {
          host: "127.0.0.1:3001",
          ...sessionHeaders(),
          "content-type": "application/json",
        },
        payload: JSON.stringify(payload),
      });
      return {
        status: response.statusCode,
        body: response.json() as Record<string, unknown>,
      };
    };
    const created = await inject(
      "POST",
      `/projects/${projectId}/local-sources`,
      { path: folder },
    );
    const sourceId = created.body.sourceId as string;
    const view = sourceId ? await inspected(sourceId) : undefined;
    const imported = view
      ? await inject("POST", `/projects/${projectId}/repositories/local`, {
          sourceId,
          name: "quota",
          mode: "files",
        })
      : undefined;
    const summary =
      imported?.status === 202
        ? await finished(imported.body.importId as string)
        : undefined;
    await overQuotaApp.close();
    measurements.c05LocalQuota = {
      usage,
      quota: Math.max(1, usage - 1),
      createSource: created.status,
      importRequest: imported?.status,
      importStatus: summary?.status,
      importError: summary?.errorCode ?? null,
    };
    expect(created.status).toBeGreaterThan(0);
  }, 120_000);

  // C05 (T3-02): a local import while over IMPORT_MAX_STORAGE_BYTES is refused.
  it("C05 (requirement): a local import over the storage quota fails with storage_quota", () => {
    const recorded = measurements.c05LocalQuota as {
      importStatus?: string;
      importError?: string | null;
      importRequest?: number;
    };
    expect(
      recorded.importRequest === 507 ||
        recorded.importError === "storage_quota",
    ).toBe(true);
  });

  it("a worker below its free-disk floor fails imports with disk_space", async () => {
    await worker!.close();
    worker = await startWorker({ IMPORT_MIN_FREE_BYTES: String(1024 ** 5) });
    try {
      const ready = await uploadReady(
        buildZip([{ name: "a.txt", data: "a\n" }]),
      );
      const created = await importArchive(ready.id, "disk floor");
      const summary = await finished(created.importId);
      measurements.c05DiskFloor = {
        status: summary.status,
        errorCode: summary.errorCode,
      };
      expect(summary).toMatchObject({
        status: "failed",
        errorCode: "disk_space",
      });
    } finally {
      await worker!.close();
      worker = await startWorker();
    }
  }, 180_000);

  it("a worker with tight limits fails at limit + 1 with each limit's code", async () => {
    await worker!.close();
    worker = await startWorker({
      IMPORT_MAX_TREE_ENTRIES: "10",
      IMPORT_MAX_EXPANDED_BYTES: String(64 * 1024),
    });
    try {
      const entries = await uploadReady(
        buildZip(
          Array.from({ length: 11 }, (_, index) => ({
            name: `f${index}.txt`,
            data: "x",
          })),
        ),
      );
      const expanded = await uploadReady(
        buildZip([
          {
            name: "big.txt",
            data: randomBytes(32 * 1024 + 1)
              .toString("hex")
              .slice(0, 64 * 1024 + 1),
          },
        ]),
      );
      const atLimit = await uploadReady(
        buildZip([
          {
            name: "fit.txt",
            data: randomBytes(32 * 1024)
              .toString("hex")
              .slice(0, 64 * 1024 - 200),
          },
        ]),
      );
      const outcome = {
        entries: `${entries.status} ${entries.error?.code ?? ""}`.trim(),
        expanded: `${expanded.status} ${expanded.error?.code ?? ""}`.trim(),
        atLimit: atLimit.status,
      };
      measurements.c05WorkerLimits = outcome;
      expect(outcome).toEqual({
        entries: "rejected too_many_files",
        expanded: "rejected too_large",
        atLimit: "ready",
      });
    } finally {
      await worker!.close();
      worker = await startWorker();
    }
  }, 180_000);

  it("C05 (T3-02): the worker enforces the quota on an archive import the API accepted", async () => {
    const ready = await uploadReady(
      buildZip([{ name: "random.bin", data: randomBytes(256 * 1024) }]),
      "quota-archive.zip",
    );
    await worker!.close();
    // Releases what earlier tests left, so the next worker's start-up pass cannot add room.
    await maintain();
    // Room for less than the archive's content: the API (50 GiB) accepts the import.
    const usage = await sources.storageUsage();
    const archiveBytes = (await sources.getSource(ready.id))?.byteSize ?? 0;
    worker = await startWorker({
      IMPORT_MAX_STORAGE_BYTES: String(usage - archiveBytes + 64 * 1024),
    });
    try {
      const created = await importArchive(ready.id, "worker quota");
      const summary = await finished(created.importId);
      measurements.c05WorkerQuotaArchive = {
        usage,
        archiveBytes,
        status: summary.status,
        errorCode: summary.errorCode,
        currentSnapshot:
          (await currentSnapshot(created.repositoryId))?.id ?? null,
      };
      expect(summary).toMatchObject({
        status: "failed",
        errorCode: "storage_quota",
      });
      expect(await currentSnapshot(created.repositoryId)).toBeFalsy();
      expect(await sources.storageUsage()).toBeLessThanOrEqual(
        usage - archiveBytes + 64 * 1024,
      );
    } finally {
      await worker!.close();
      worker = await startWorker();
    }
  }, 180_000);

  it("C05 (T3-02): concurrent imports cannot together exceed the quota", async () => {
    const folders = ["quota-a", "quota-b"].map((name) =>
      join(LOCAL_ROOT, name),
    );
    for (const folder of folders) {
      await mkdir(folder, { recursive: true });
      // Text (binary files are excluded), random so it compresses little: each snapshot
      // stores roughly 600 KiB.
      const text = (
        randomBytes(600 * 1024)
          .toString("base64")
          .match(/.{1,76}/gu) ?? []
      ).join("\n");
      await writeFile(join(folder, "data.txt"), `${text}\n`);
    }
    const sourceIds: string[] = [];
    for (const folder of folders) {
      const created = await localSource(folder);
      expect(created.status).toBe(201);
      const view = await inspected(created.body.sourceId as string);
      expect(view.status).toBe("ready");
      sourceIds.push(view.id);
    }
    await worker!.close();
    await maintain();
    const usage = await sources.storageUsage();
    // Room for one snapshot, not two; both run at once.
    const quota = usage + 900 * 1024;
    worker = await startWorker({
      IMPORT_CONCURRENCY: "2",
      IMPORT_MAX_STORAGE_BYTES: String(quota),
    });
    try {
      const requests = await Promise.all(
        sourceIds.map((sourceId, index) =>
          importLocal(sourceId, `quota ${index}`, "files"),
        ),
      );
      for (const reply of requests) expect(reply.status).toBe(202);
      const summaries = await Promise.all(
        requests.map((reply) => finished(reply.body.importId as string)),
      );
      const outcomes = summaries
        .map((summary) => `${summary.status} ${summary.errorCode ?? ""}`.trim())
        .sort();
      const after = await sources.storageUsage();
      measurements.c05ConcurrentQuota = { usage, quota, after, outcomes };
      expect(outcomes).toEqual(["failed storage_quota", "succeeded"]);
      expect(after).toBeLessThanOrEqual(quota);
    } finally {
      await worker!.close();
      worker = await startWorker();
    }
  }, 240_000);

  it("total path bytes and depth: accepted at the limit, refused or excluded at limit + 1", async () => {
    await worker!.close();
    worker = await startWorker({ IMPORT_MAX_TREE_PATH_BYTES: "200" });
    try {
      const name = (bytes: number, prefix: string) =>
        `${prefix}${"x".repeat(bytes - prefix.length - 4)}.txt`;
      const atLimit = await uploadReady(
        buildZip([
          { name: name(100, "a"), data: "1" },
          { name: name(100, "b"), data: "2" },
        ]),
      );
      const overLimit = await uploadReady(
        buildZip([
          { name: name(100, "a"), data: "1" },
          { name: name(101, "b"), data: "2" },
        ]),
      );
      measurements.pathBytesLimit = {
        atLimit: atLimit.status,
        overLimit: `${overLimit.status} ${overLimit.error?.code ?? ""}`.trim(),
      };
      expect(atLimit.status).toBe("ready");
      expect(overLimit.status).toBe("rejected");
      expect(overLimit.error?.code).toBe("too_many_files");
    } finally {
      await worker!.close();
      worker = await startWorker();
    }
    // Depth: 64 path components are imported; 65 are excluded as invalid_path.
    const deep = (components: number) =>
      `${Array.from({ length: components - 1 }, (_, i) => `d${i}`).join("/")}/f.txt`;
    const ready = await uploadReady(
      buildZip([
        { name: deep(64), data: "at limit\n" },
        { name: deep(65).replace("/f.txt", "/g.txt"), data: "over\n" },
      ]),
      "depth.zip",
    );
    expect(ready.status).toBe("ready");
    const created = await importArchive(ready.id, "depth limit");
    expect((await finished(created.importId)).status).toBe("succeeded");
    const snapshot = (await currentSnapshot(created.repositoryId))!;
    const rows = await snapshotFiles(snapshot.id);
    const byDepth = Object.fromEntries(
      rows
        .filter((row) => row.objectType !== "tree")
        .map((row) => [
          String(row.path.split("/").length),
          row.included ? "included" : row.reason,
        ]),
    );
    measurements.depthLimit = byDepth;
    expect(byDepth["64"]).toBe("included");
    expect(byDepth["65"]).toBe("invalid_path");
  }, 240_000);

  it("measures the RSS of streaming a 256 MiB upload through the API (Z05, scaled)", async () => {
    const before = rssMiB();
    const stop = sampleRss();
    const size = 256 * MiB;
    const head = buildZip([{ name: "a.txt", data: "a" }]);
    const status = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(
        `${apiOrigin}/projects/${projectId}/uploads`,
        {
          method: "POST",
          headers: {
            ...sessionHeaders(),
            "content-type": "application/zip",
            "content-length": String(size),
            "x-revfolio-filename": "big.zip",
          },
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode ?? 0));
        },
      );
      request.on("error", reject);
      const chunk = Buffer.alloc(MiB);
      let sent = 0;
      const pump = () => {
        while (sent < size) {
          const piece =
            sent === 0
              ? Buffer.concat([head, chunk.subarray(head.length)])
              : chunk;
          sent += piece.length;
          if (!request.write(piece)) {
            request.once("drain", pump);
            return;
          }
        }
        request.end();
      };
      pump();
    });
    measurements.z05Scaled = { status, rssBeforeMiB: before, ...stop() };
    expect(status).toBe(201);
    // Not ready: the trailing bytes after the end record make it an invalid archive.
  }, 180_000);
});
