import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  importEnv,
  indexEnv,
  securityEnv,
} from "../packages/config/src/index.ts";
import {
  createGitHubConnectionStore,
  createRepositoryPool,
  createRepositoryStore,
  type GitHubConnectionStore,
  type RepositoryStore,
} from "../packages/database/src/index.ts";
import {
  createRepositoryJobQueue,
  type RepositoryJobQueue,
} from "../packages/queue/src/index.ts";
import {
  createLocalStorage,
  loadSecretFile,
} from "../packages/storage/src/index.ts";
import {
  createCredentialVault,
  createGitHubClient,
  isPatchedGitVersion,
  parseGitVersion,
} from "../packages/ingestion/src/index.ts";
import {
  startRepositoryWorker,
  type RepositoryWorker,
} from "../apps/worker/src/repository-worker.ts";
import { createGitFixture, type GitFixture } from "./helpers/git-fixture.ts";
import {
  startGitHttpFixture,
  type GitHttpFixture,
} from "./helpers/git-http-fixture.ts";
import {
  startFakeGitHubApi,
  type FakeGitHubApi,
} from "./helpers/fake-github-api.ts";
import { removeTree } from "./helpers/remove-tree.ts";

/**
 * ING-002 real-stack pipeline on the isolated integration harness: the production
 * repository worker (`startRepositoryWorker`, with the real credential vault and key file)
 * against real PostgreSQL (as ei_app), real pg-boss queues (as ei_queue), a patched Git,
 * an authenticating `git http-backend` and a fake GitHub REST API. The worker reaches the
 * fakes only through the isolated test origins (EI_TEST_MODE=1, loopback only).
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

// Own storage root: a real worker of another suite may have claimed the harness's EI_DATA_DIR,
// so sharing it would depend on file order.
let DATA_ROOT = "";
// Test-only token-shaped strings; none of them is a real credential.
const TOKEN_A = `github_pat_${"P1pe".repeat(20)}`;
const TOKEN_B = `github_pat_${"R0t8".repeat(20)}`;
const SECRETS = [TOKEN_A, TOKEN_B].flatMap((token) => [
  token,
  Buffer.from(`revfolio:${token}`).toString("base64"),
]);

let pool: ReturnType<typeof createRepositoryPool>;
let store: RepositoryStore;
let connections: GitHubConnectionStore;
let jobs: RepositoryJobQueue;
let worker: RepositoryWorker;
let api: FakeGitHubApi;
let gitServer: GitHttpFixture;
let keysRoot: string;
let gitRoot: string;
let keyPath: string;
let projectId = "";
const fixtures: GitFixture[] = [];
const logs: string[] = [];
const restoreConsole: (() => void)[] = [];
const measurements: Record<string, string | number | boolean> = {};

function vault() {
  return createCredentialVault({
    loadKey: (options) => loadSecretFile(keyPath, options),
    store: connections,
    installationId: () => store.getInstallationId(),
  });
}

async function waitFor<T>(
  probe: () => Promise<T | undefined | null | false>,
  timeoutMs: number,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("Timed out waiting");
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function finished(importId: string) {
  return waitFor(async () => {
    const summary = await store.getImport(importId);
    return summary &&
      ["succeeded", "failed", "cancelled"].includes(summary.status)
      ? summary
      : undefined;
  }, 120_000);
}

async function enqueue(importId: string) {
  await jobs.sendImport(importId);
  await store.markEnqueued(importId);
}

async function addConnection(token: string) {
  const id = connections.newConnectionId();
  const encrypted = await vault().encrypt(id, token);
  const created = await connections.createConnection({
    id,
    label: `Pipeline ${randomUUID().slice(0, 8)}`,
    githubUserId: 7,
    githubLogin: "octo",
    ciphertext: encrypted.ciphertext,
    nonce: encrypted.nonce,
    keyId: encrypted.keyId,
    expiresAt: null,
    expiresSource: "unknown",
  });
  if (!created.ok) throw new Error("connection");
  return created.connection.id;
}

async function addPrivateRepository(name: string, connectionId: string) {
  const created = await store.createRepositoryWithImport({
    projectId,
    owner: "octo",
    name,
    ownerKey: "octo",
    nameKey: name.toLowerCase(),
    canonicalUrl: `https://github.com/octo/${name}.git`,
    maxAttempts: 1,
    connectionId,
  });
  if (!created.ok) throw new Error(`repository ${JSON.stringify(created)}`);
  return created;
}

async function reimport(repositoryId: string) {
  const requested = await store.requestImport(repositoryId, 1);
  if (!requested.ok) return requested;
  await enqueue(requested.importId);
  return { ok: true as const, summary: await finished(requested.importId) };
}

async function filesUnder(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const full = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await filesUnder(full)));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function expectNoSecret(text: string | Buffer, where: string) {
  const buffer = Buffer.isBuffer(text) ? text : Buffer.from(text);
  for (const secret of SECRETS)
    expect(buffer.includes(Buffer.from(secret)), where).toBe(false);
}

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
  pool = createRepositoryPool(databaseUrl, {
    max: 6,
    statementTimeoutMs: 60_000,
  });
  store = createRepositoryStore(pool);
  connections = createGitHubConnectionStore(pool);
  // Each ING-002 suite uses its own credential key; start from no stored ciphertext.
  await pool.query("DELETE FROM app.github_connections");

  keysRoot = await mkdtemp(join(tmpdir(), "ei-ing002-keys-"));
  keyPath = join(keysRoot, "secrets", "credentials.key");
  await loadSecretFile(keyPath, { create: true });

  gitRoot = await mkdtemp(join(tmpdir(), "ei-ing002-remotes-"));
  DATA_ROOT = await mkdtemp(join(tmpdir(), "ei-ing002-data-"));
  await mkdir(join(gitRoot, "octo"));
  for (const name of ["secret", "second", "third"]) {
    const fixture = await createGitFixture(`ei-ing002-${name}-`);
    fixture.commit([
      { kind: "blob", path: "README.md", content: `# ${name}\n` },
      { kind: "blob", path: "src/index.ts", content: "export {};\n" },
    ]);
    fixtures.push(fixture);
    await symlink(fixture.bareDirectory, join(gitRoot, "octo", `${name}.git`));
  }
  gitServer = await startGitHttpFixture({
    git: GIT,
    projectRoot: gitRoot,
    token: TOKEN_A,
    githubNotFound: true,
  });
  api = await startFakeGitHubApi({
    tokens: [TOKEN_A],
    repositories: ["octo/secret", "octo/second", "octo/third"],
  });

  jobs = await createRepositoryJobQueue({
    connectionString: queueUrl,
    importExpireSeconds: 900,
    maxPoolConnections: 2,
    role: "producer",
  });
  const storage = await createLocalStorage(DATA_ROOT);
  worker = await startRepositoryWorker({
    databaseUrl,
    queueDatabaseUrl: queueUrl,
    storage,
    settings: importEnv({
      GIT_BINARY: GIT,
      IMPORT_CONCURRENCY: "2",
      IMPORT_MIN_FREE_BYTES: "0",
      IMPORT_MAINTENANCE_INTERVAL_MS: "600000",
    }),
    indexSettings: indexEnv({}),
    security: securityEnv({
      EI_TEST_MODE: "1",
      EI_TEST_GITHUB_API_ORIGIN: api.origin,
      EI_TEST_GIT_REMOTE_ORIGIN: gitServer.origin,
      EI_CREDENTIAL_KEY_FILE: keyPath,
      EI_ACCESS_KEY_FILE: join(keysRoot, "secrets", "access.key"),
    }),
    repositoryRoot: keysRoot,
    workerId: `ing002-pipeline-${randomUUID()}`,
    isStopped: () => false,
  });
  worker.reportStartup();

  const created = await store.createProject(`ING-002 ${randomUUID()}`);
  if (!created.ok) throw new Error("project");
  projectId = created.project.id;
}, 120_000);

afterAll(async () => {
  await worker?.close();
  await jobs?.close();
  // The ING-002 suites share one isolated database but each uses its own credential key;
  // ciphertext left under this key would make the next suite's vault refuse (by design).
  await pool?.query("DELETE FROM app.github_connections");
  await pool?.end();
  await gitServer?.close();
  await api?.close();
  for (const restore of restoreConsole) restore();
  for (const fixture of fixtures)
    await rm(fixture.root, { recursive: true, force: true });
  if (gitRoot) await rm(gitRoot, { recursive: true, force: true });
  if (keysRoot) await rm(keysRoot, { recursive: true, force: true });
  if (DATA_ROOT) await removeTree(DATA_ROOT);
  if (process.env.ING_MEASUREMENTS_FILE)
    await import("node:fs").then(({ writeFileSync }) =>
      writeFileSync(
        process.env.ING_MEASUREMENTS_FILE!,
        JSON.stringify(measurements, null, 2),
      ),
    );
}, 60_000);

describe("ING-002 private import on the real stack", () => {
  let connectionId = "";
  let repositoryId = "";

  it("imports a private repository with the stored credential", async () => {
    connectionId = await addConnection(TOKEN_A);
    const repo = await addPrivateRepository("secret", connectionId);
    repositoryId = repo.repositoryId;

    // Sample the process table while the import runs (arguments, and environments
    // separately, to measure the documented same-user residual risk).
    const argumentSamples: string[] = [];
    const environmentSamples: string[] = [];
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        argumentSamples.push(
          spawnSync("ps", ["-ax", "-ww", "-o", "command="], {
            encoding: "utf8",
          }).stdout,
        );
        environmentSamples.push(
          spawnSync("ps", ["-ax", "-wwE", "-o", "command="], {
            encoding: "utf8",
          }).stdout,
        );
        await new Promise((done) => setTimeout(done, 10));
      }
    })();
    const started = Date.now();
    await enqueue(repo.importId);
    const summary = await finished(repo.importId);
    sampling = false;
    await sampler;
    measurements.privateImportMs = Date.now() - started;
    measurements.processSamples = argumentSamples.length;

    expect(summary.status).toBe("succeeded");
    const repository = await store.getRepository(repositoryId);
    expect(repository?.visibility).toBe("private");
    expect(repository?.access.state).toBe("connected");
    expect(repository?.currentSnapshot?.fileCount).toBe(2);
    // Both GitHub surfaces received the credential, and only from the worker.
    expect(
      api.requests.some((r) => r.path === "/repos/octo/secret" && r.authorized),
    ).toBe(true);
    expect(gitServer.authorizations.length).toBeGreaterThan(0);
    for (const sample of argumentSamples)
      expectNoSecret(sample, "ps arguments");
    measurements.basicHeaderSeenInProcessEnvironment = environmentSamples.some(
      (sample) => SECRETS.some((secret) => sample.includes(secret)),
    );
  }, 180_000);

  it("re-imports unchanged, and imports concurrently through one connection", async () => {
    const again = await reimport(repositoryId);
    expect(again.ok && again.summary.status).toBe("succeeded");
    expect(again.ok && again.summary.unchanged).toBe(true);

    const [second, third] = await Promise.all([
      addPrivateRepository("second", connectionId),
      addPrivateRepository("third", connectionId),
    ]);
    await Promise.all([enqueue(second.importId), enqueue(third.importId)]);
    const results = await Promise.all([
      finished(second.importId),
      finished(third.importId),
    ]);
    expect(results.map((r) => r.status)).toEqual(["succeeded", "succeeded"]);
  }, 180_000);

  it("keeps importing when GitHub metadata is rate limited", async () => {
    api.setRateLimited(true);
    try {
      const again = await reimport(repositoryId);
      // Git succeeds; metadata is optional and skipped on a rate limit.
      expect(again.ok && again.summary.status).toBe("succeeded");
    } finally {
      api.setRateLimited(false);
    }
  }, 120_000);

  it("reports insufficient permission without invalidating the connection", async () => {
    const repo = await addPrivateRepository("forbidden", connectionId);
    await enqueue(repo.importId);
    const summary = await finished(repo.importId);
    expect(summary.status).toBe("failed");
    expect(summary.errorCode).toBe("access_denied");
    expect((await connections.getConnection(connectionId))?.status).toBe(
      "active",
    );
  }, 120_000);

  it("refuses an import when the credential key is missing or the ciphertext is tampered", async () => {
    const moved = `${keyPath}.moved`;
    await rename(keyPath, moved);
    try {
      const missing = await reimport(repositoryId);
      expect(missing.ok && missing.summary.errorCode).toBe(
        "credential_unavailable",
      );
      // A missing key is not a GitHub rejection: the connection stays active.
      expect((await connections.getConnection(connectionId))?.status).toBe(
        "active",
      );
    } finally {
      await rename(moved, keyPath);
    }
    const original = await pool.query(
      "SELECT ciphertext FROM app.github_connections WHERE id = $1",
      [connectionId],
    );
    const tampered = Buffer.from(original.rows[0].ciphertext);
    tampered[0] = tampered[0]! ^ 0xff;
    // Test-only direct write as the migration owner is not needed: ei_app may UPDATE.
    await pool.query(
      "UPDATE app.github_connections SET ciphertext = $2 WHERE id = $1",
      [connectionId, tampered],
    );
    try {
      const result = await reimport(repositoryId);
      expect(result.ok && result.summary.errorCode).toBe(
        "credential_unavailable",
      );
    } finally {
      await pool.query(
        "UPDATE app.github_connections SET ciphertext = $2 WHERE id = $1",
        [connectionId, original.rows[0].ciphertext],
      );
    }
    const recovered = await reimport(repositoryId);
    expect(recovered.ok && recovered.summary.status).toBe("succeeded");
  }, 180_000);

  it("marks a revoked token invalid, then recovers after rotation", async () => {
    // GitHub stops accepting token A (revoked or rotated on GitHub).
    gitServer.setToken(TOKEN_B);
    api.setTokens([TOKEN_B]);
    const revoked = await reimport(repositoryId);
    expect(revoked.ok && revoked.summary.errorCode).toBe("credential_invalid");
    expect((await connections.getConnection(connectionId))?.status).toBe(
      "invalid",
    );
    expect(await store.requestImport(repositoryId, 1)).toMatchObject({
      ok: false,
      reason: "credential_invalid",
    });

    const secret = await connections.getConnectionSecret(connectionId);
    const encrypted = await vault().encrypt(connectionId, TOKEN_B);
    expect(
      await connections.replaceToken({
        id: connectionId,
        expectedTokenVersion: secret!.tokenVersion,
        ciphertext: encrypted.ciphertext,
        nonce: encrypted.nonce,
        keyId: encrypted.keyId,
        expiresAt: null,
        expiresSource: "unknown",
      }),
    ).toBe("replaced");
    const rotated = await reimport(repositoryId);
    expect(rotated.ok && rotated.summary.status).toBe("succeeded");
  }, 180_000);

  it("refuses an import whose token expired after it was queued", async () => {
    const queued = await store.requestImport(repositoryId, 1);
    expect(queued.ok).toBe(true);
    if (!queued.ok) return;
    await pool.query(
      "UPDATE app.github_connections SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [connectionId],
    );
    try {
      await enqueue(queued.importId);
      const summary = await finished(queued.importId);
      expect(summary.errorCode).toBe("credential_expired");
    } finally {
      await pool.query(
        "UPDATE app.github_connections SET expires_at = NULL WHERE id = $1",
        [connectionId],
      );
    }
  }, 120_000);

  it("keeps snapshots on disconnect, never fetches anonymously, and rebinds", async () => {
    const before = gitServer.authorizations.length;
    expect(await connections.deleteConnection(connectionId)).toBe("deleted");
    const repository = await store.getRepository(repositoryId);
    expect(repository?.access.state).toBe("disconnected");
    expect(repository?.currentSnapshot).not.toBeNull();
    expect(await store.requestImport(repositoryId, 1)).toMatchObject({
      ok: false,
      reason: "connection_missing",
    });
    expect(gitServer.authorizations.length).toBe(before);

    const next = await addConnection(TOKEN_B);
    const client = createGitHubClient({ apiOrigin: api.origin });
    expect((await client.getRepository(TOKEN_B, "octo", "secret")).ok).toBe(
      true,
    );
    expect(
      await store.rebindRepository({
        repositoryId,
        connectionId: next,
        tokenVersion: 1,
      }),
    ).toBe("rebound");
    const rebound = await reimport(repositoryId);
    expect(rebound.ok && rebound.summary.status).toBe("succeeded");
    connectionId = next;
  }, 180_000);

  it("deletes private repositories, connected or disconnected, and keeps the connection (T2-04)", async () => {
    const project = await store.createProject(`ING-002 delete ${randomUUID()}`);
    if (!project.ok) throw new Error("project");
    const create = async (name: string, connection: string) => {
      const created = await store.createRepositoryWithImport({
        projectId: project.project.id,
        owner: "octo",
        name,
        ownerKey: "octo",
        nameKey: name,
        canonicalUrl: `https://github.com/octo/${name}.git`,
        maxAttempts: 1,
        connectionId: connection,
      });
      if (!created.ok) throw new Error("repository");
      await enqueue(created.importId);
      expect((await finished(created.importId)).status).toBe("succeeded");
      return created.repositoryId;
    };
    const storagePath = async (id: string) =>
      join(
        DATA_ROOT,
        "repositories",
        (
          await pool.query(
            "SELECT storage_id FROM app.repositories WHERE id = $1",
            [id],
          )
        ).rows[0].storage_id as string,
      );
    const deleteAndWait = async (id: string) => {
      const path = await storagePath(id);
      expect(existsSync(path)).toBe(true);
      expect(await store.requestDelete(id)).toBe("accepted");
      await jobs.sendDelete(id);
      await waitFor(
        async () => (await store.getDeletionTarget(id)) === null,
        120_000,
      );
      expect(existsSync(path)).toBe(false);
      const left = await pool.query(
        `SELECT (SELECT count(*) FROM app.repositories WHERE id = $1)::int AS repositories,
                (SELECT count(*) FROM app.repository_imports WHERE repository_id = $1)::int AS imports,
                (SELECT count(*) FROM app.repository_snapshots WHERE repository_id = $1)::int AS snapshots`,
        [id],
      );
      expect(left.rows[0]).toEqual({
        repositories: 0,
        imports: 0,
        snapshots: 0,
      });
    };

    // Connected: removing the repository leaves the connection and its token untouched.
    const connected = await create("second", connectionId);
    const authorizationsBefore = gitServer.authorizations.length;
    await deleteAndWait(connected);
    expect(gitServer.authorizations.length).toBe(authorizationsBefore);
    const kept = await connections.getConnection(connectionId);
    expect(kept?.status).toBe("active");
    expect(
      (await connections.listBoundRepositories(connectionId)).some(
        (bound) => bound.id === connected,
      ),
    ).toBe(false);
    await expect(vault().decrypt(connectionId)).resolves.toMatchObject({
      token: TOKEN_B,
    });

    // Disconnected: deletion needs no credential and never contacts GitHub.
    const temporary = await addConnection(TOKEN_B);
    const orphan = await create("third", temporary);
    expect(await connections.deleteConnection(temporary)).toBe("deleted");
    expect((await store.getRepository(orphan))?.access.state).toBe(
      "disconnected",
    );
    const requestsBefore = api.requests.length;
    const gitBefore = gitServer.authorizations.length;
    await deleteAndWait(orphan);
    expect(api.requests.length).toBe(requestsBefore);
    expect(gitServer.authorizations.length).toBe(gitBefore);
  }, 300_000);

  it("retries a private clone that GitHub rate-limits, without touching the connection (T2-04)", async () => {
    const project = await store.createProject(`ING-002 429 ${randomUUID()}`);
    if (!project.ok) throw new Error("project");
    const created = await store.createRepositoryWithImport({
      projectId: project.project.id,
      owner: "octo",
      name: "secret",
      ownerKey: "octo",
      nameKey: "secret",
      canonicalUrl: "https://github.com/octo/secret.git",
      maxAttempts: 3,
      connectionId,
    });
    if (!created.ok) throw new Error("repository");
    const logStart = logs.length;
    // The first Git request of the first attempt is answered 429 with retry-after.
    gitServer.failNext(1, 429, { "retry-after": "1" });
    await enqueue(created.importId);
    const firstFailure = await waitFor(async () => {
      const summary = await store.getImport(created.importId);
      return summary && summary.errorCode ? summary : undefined;
    }, 60_000);
    // T2-06: Git's HTTP 429 is a rate limit (not a network failure), and stays
    // transient, so the import is retried.
    measurements.gitRateLimitCode = String(firstFailure.errorCode);
    expect(firstFailure.errorCode).toBe("rate_limited");
    const done = await finished(created.importId);
    expect(done.status).toBe("succeeded");
    expect(done.attempt).toBeGreaterThanOrEqual(2);
    expect((await connections.getConnection(connectionId))?.status).toBe(
      "active",
    );
    // Only this test's log lines: an earlier test logs a revoked token on purpose.
    expect(
      logs
        .slice(logStart)
        .some((line) => line.includes('"code":"credential_invalid"')),
    ).toBe(false);
  }, 240_000);

  it("follows GitHub pagination across pages", async () => {
    const names = Array.from(
      { length: 250 },
      (_, i) => `octo/repo-${String(i).padStart(3, "0")}`,
    );
    api.setRepositories(names);
    try {
      const client = createGitHubClient({ apiOrigin: api.origin });
      const seen: string[] = [];
      let page: number | null = 1;
      let pages = 0;
      while (page !== null) {
        const result = await client.listRepositories(TOKEN_B, {
          page,
          visibility: "private",
        });
        if (!result.ok) throw new Error(result.code);
        seen.push(...result.repositories.map((r) => `${r.owner}/${r.name}`));
        page = result.nextPage;
        pages += 1;
      }
      expect(pages).toBe(3);
      expect(seen).toEqual(names);
    } finally {
      api.setRepositories(["octo/secret", "octo/second", "octo/third"]);
    }
  });

  it("leaves no credential in storage, the database, queue payloads or logs", async () => {
    for (const file of await filesUnder(join(DATA_ROOT, "repositories")))
      expectNoSecret(await readFile(file), file);
    // app as ei_app, pgboss (job payloads) as ei_queue: each role owns what it reads.
    const queuePool = createRepositoryPool(queueUrl, {
      max: 1,
      statementTimeoutMs: 60_000,
    });
    let scanned = 0;
    try {
      for (const [schema, reader] of [
        ["app", pool],
        ["pgboss", queuePool],
      ] as const) {
        const tables = await reader.query(
          `SELECT table_name FROM information_schema.tables
           WHERE table_schema = $1 AND table_type = 'BASE TABLE'`,
          [schema],
        );
        expect(tables.rowCount, schema).toBeGreaterThan(0);
        for (const { table_name: name } of tables.rows)
          for (const secret of SECRETS) {
            const hit = await reader.query(
              `SELECT 1 FROM "${schema}"."${name}" t WHERE t::text LIKE '%' || $1 || '%' LIMIT 1`,
              [secret],
            );
            scanned += 1;
            expect(hit.rowCount, `${schema}.${name}`).toBe(0);
          }
      }
      const queued = await queuePool.query(
        "SELECT count(*)::int AS n FROM pgboss.job WHERE name LIKE 'repository.%'",
      );
      measurements.queueJobsScanned = queued.rows[0].n;
      expect(queued.rows[0].n).toBeGreaterThan(0);
    } finally {
      await queuePool.end();
    }
    measurements.tableScans = scanned;
    expect(logs.length).toBeGreaterThan(0);
    expectNoSecret(logs.join("\n"), "worker logs");
    measurements.logLines = logs.length;
  });
});
