import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createGitHubConnectionStore,
  createLocalSessionStore,
  createRepositoryPool,
  createRepositoryStore,
  type GitHubConnectionStore,
  type LocalSessionStore,
  type RepositoryStore,
} from "../packages/database/src/index.ts";
import { createCredentialVault } from "../packages/ingestion/src/index.ts";
import { createRepositoryJobQueue } from "../packages/queue/src/index.ts";

/**
 * ING-002 PostgreSQL integration coverage: connection storage, the lock order between
 * imports and token rotation or disconnect, rebinding, disconnected private repositories,
 * local sessions, and credential leakage into database dumps and queue payloads.
 * Runs only inside the isolated integration harness; the identity guard below (same as
 * tests/ingestion-integration.test.ts) refuses any other target.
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
const databaseName = "engineering_intelligence_test_" + runId;
if (
  !runId ||
  process.env.TEST_POSTGRES_CONTAINER !== expectedContainer ||
  parsedUrl.hostname !== "127.0.0.1" ||
  parsedUrl.port !== process.env.POSTGRES_PORT ||
  parsedUrl.pathname !== "/" + databaseName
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

// Test-only token-shaped string; not a real credential.
const TOKEN = `github_pat_${"L3ak".repeat(20)}`;

let pool: ReturnType<typeof createRepositoryPool>;
let store: RepositoryStore;
let connections: GitHubConnectionStore;
let sessions: LocalSessionStore;
const credentialKey = randomBytes(32);
// Projects this suite created. Its claimed imports stay "running"; they are removed in
// afterAll so the ING-001 pipeline suite's stale-import reconciliation counts only its own.
const createdProjects: string[] = [];

beforeAll(async () => {
  pool = createRepositoryPool(databaseUrl, {
    max: 12,
    statementTimeoutMs: 30_000,
  });
  store = createRepositoryStore(pool);
  connections = createGitHubConnectionStore(pool);
  sessions = createLocalSessionStore(pool);
  // The ING-002 suites share one isolated database but each uses its own credential key;
  // the vault refuses to mix keys (by design), so start from no stored ciphertext.
  await pool.query("DELETE FROM app.github_connections");
});
afterAll(async () => {
  await pool.query("DELETE FROM app.repositories WHERE project_id = ANY($1)", [
    createdProjects,
  ]);
  await pool.query("DELETE FROM app.projects WHERE id = ANY($1)", [
    createdProjects,
  ]);
  await pool.query("DELETE FROM app.github_connections");
  await pool.end();
});

function vault() {
  return createCredentialVault({
    loadKey: async () => credentialKey,
    store: connections,
    installationId: () => store.getInstallationId(),
  });
}

async function newConnection(label = `Conn ${randomUUID().slice(0, 8)}`) {
  const id = connections.newConnectionId();
  const encrypted = await vault().encrypt(id, TOKEN);
  const created = await connections.createConnection({
    id,
    label,
    githubUserId: 7,
    githubLogin: "octo",
    ciphertext: encrypted.ciphertext,
    nonce: encrypted.nonce,
    keyId: encrypted.keyId,
    expiresAt: null,
    expiresSource: "unknown",
  });
  if (!created.ok) throw new Error("connection");
  return created.connection;
}

async function privateRepository(connectionId: string) {
  const created = await store.createProject(`Project ${randomUUID()}`);
  if (!created.ok) throw new Error("project");
  createdProjects.push(created.project.id);
  const name = `secret-${randomUUID().slice(0, 8)}`;
  const repo = await store.createRepositoryWithImport({
    projectId: created.project.id,
    owner: "octo",
    name,
    ownerKey: "octo",
    nameKey: name,
    canonicalUrl: `https://github.com/octo/${name}.git`,
    maxAttempts: 3,
    connectionId,
  });
  if (!repo.ok) throw new Error(`repository: ${JSON.stringify(repo)}`);
  return { projectId: created.project.id, name, ...repo };
}

async function finish(importId: string) {
  const claimed = await store.claimImport(importId, "w-ing002");
  if (!claimed) throw new Error("claim");
  await store.finishImport(importId, "w-ing002", {
    status: "failed",
    code: "network",
    message: "test",
  });
  return claimed;
}

async function replacement(connectionId: string, expectedTokenVersion: number) {
  const encrypted = await vault().encrypt(connectionId, TOKEN);
  return connections.replaceToken({
    id: connectionId,
    expectedTokenVersion,
    ciphertext: encrypted.ciphertext,
    nonce: encrypted.nonce,
    keyId: encrypted.keyId,
    expiresAt: null,
    expiresSource: "unknown",
  });
}

describe("ING-002 connection storage", () => {
  it("stores only ciphertext and decrypts with the bound key", async () => {
    const connection = await newConnection();
    const raw = await pool.query(
      "SELECT ciphertext, nonce, key_id FROM app.github_connections WHERE id = $1",
      [connection.id],
    );
    expect(raw.rows[0].ciphertext.includes(Buffer.from(TOKEN))).toBe(false);
    expect(raw.rows[0].nonce).toHaveLength(12);
    await expect(vault().decrypt(connection.id)).resolves.toMatchObject({
      token: TOKEN,
      tokenVersion: 1,
    });
  });

  it("refuses duplicate labels case-insensitively", async () => {
    const label = `Dup ${randomUUID().slice(0, 8)}`;
    await newConnection(label);
    const id = connections.newConnectionId();
    const encrypted = await vault().encrypt(id, TOKEN);
    const second = await connections.createConnection({
      id,
      label: label.toUpperCase(),
      githubUserId: 7,
      githubLogin: "octo",
      ciphertext: encrypted.ciphertext,
      nonce: encrypted.nonce,
      keyId: encrypted.keyId,
      expiresAt: null,
      expiresSource: "unknown",
    });
    expect(second).toMatchObject({ ok: false, reason: "label_exists" });
  });

  it("refuses an anonymous repository with a connection (CHECK constraint)", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    await expect(
      pool.query(
        "UPDATE app.repositories SET access_mode = 'anonymous' WHERE id = $1",
        [repo.repositoryId],
      ),
    ).rejects.toThrow(/repositories_anonymous_has_no_connection/);
  });

  it("reports the computed expired status", async () => {
    const connection = await newConnection();
    await pool.query(
      "UPDATE app.github_connections SET expires_at = now() - interval '1 minute' WHERE id = $1",
      [connection.id],
    );
    expect((await connections.getConnection(connection.id))?.status).toBe(
      "expired",
    );
  });
});

describe("ING-002 imports, rotation and disconnect", () => {
  it("claims a private import with its connection", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    const claimed = await store.claimImport(repo.importId, "w-claim");
    expect(claimed?.repository.access).toEqual({
      mode: "connection",
      connectionId: connection.id,
    });
    const summary = await store.getRepository(repo.repositoryId);
    expect(summary?.access).toMatchObject({
      state: "connected",
      connectionId: connection.id,
      connectionLabel: connection.label,
    });
  });

  it("refuses rotation and disconnect while an import is active", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    expect(await replacement(connection.id, 1)).toBe("in_use");
    expect(await connections.deleteConnection(connection.id)).toBe("in_use");
    await finish(repo.importId);
    expect(await replacement(connection.id, 1)).toBe("replaced");
    expect(await replacement(connection.id, 1)).toBe("changed");
  });

  it("keeps a disconnected private repository and never imports it anonymously", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    await finish(repo.importId);
    expect(await connections.deleteConnection(connection.id)).toBe("deleted");
    const summary = await store.getRepository(repo.repositoryId);
    expect(summary?.access).toEqual({
      state: "disconnected",
      connectionId: null,
      connectionLabel: null,
    });
    expect(await store.requestImport(repo.repositoryId, 3)).toMatchObject({
      ok: false,
      reason: "connection_missing",
    });
  });

  it("refuses imports through an invalid or expired connection", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    await finish(repo.importId);
    const version = (await connections.getConnectionSecret(connection.id))!
      .tokenVersion;
    await connections.markInvalid(connection.id, version);
    expect(await store.requestImport(repo.repositoryId, 3)).toMatchObject({
      ok: false,
      reason: "credential_invalid",
    });
    await pool.query(
      `UPDATE app.github_connections SET status = 'active',
         expires_at = now() - interval '1 minute' WHERE id = $1`,
      [connection.id],
    );
    expect(await store.requestImport(repo.repositoryId, 3)).toMatchObject({
      ok: false,
      reason: "credential_expired",
    });
  });

  it("serializes concurrent re-import and disconnect into one consistent outcome", async () => {
    for (let round = 0; round < 10; round += 1) {
      const connection = await newConnection();
      const repo = await privateRepository(connection.id);
      await finish(repo.importId);
      const [requested, deleted] = await Promise.all([
        store.requestImport(repo.repositoryId, 3),
        connections.deleteConnection(connection.id),
      ]);
      if (deleted === "deleted") {
        // The import either lost the race or ran first and was then finished; never both.
        expect(requested.ok).toBe(false);
        const active = await pool.query(
          `SELECT 1 FROM app.repository_imports WHERE repository_id = $1
             AND status IN ('queued', 'running', 'cancel_requested')`,
          [repo.repositoryId],
        );
        expect(active.rowCount).toBe(0);
      } else {
        expect(deleted).toBe("in_use");
        expect(requested.ok).toBe(true);
      }
    }
  });

  it("serializes concurrent re-import and token rotation", async () => {
    for (let round = 0; round < 10; round += 1) {
      const connection = await newConnection();
      const repo = await privateRepository(connection.id);
      await finish(repo.importId);
      const [requested, replaced] = await Promise.all([
        store.requestImport(repo.repositoryId, 3),
        replacement(connection.id, 1),
      ]);
      expect(
        (requested.ok && replaced === "in_use") ||
          (replaced === "replaced" && requested.ok),
      ).toBe(true);
      if (replaced === "replaced") {
        // Rotation committed first; the import that followed uses the new version.
        expect(
          (await connections.getConnectionSecret(connection.id))?.tokenVersion,
        ).toBe(2);
      }
    }
  });
});

describe("ING-002 token-version fencing and consistency (review R-04, R-05, R-16, R-21)", () => {
  it("marks a connection invalid only for the token version the import used (R-04)", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    await finish(repo.importId);
    expect(await replacement(connection.id, 1)).toBe("replaced");
    // A stalled attempt that used version 1 reports its 401 after the replacement.
    expect(await connections.markInvalid(connection.id, 1)).toBe(false);
    expect((await connections.getConnection(connection.id))!.status).toBe(
      "active",
    );
    expect(await connections.markInvalid(connection.id, undefined)).toBe(false);
    expect(await connections.markInvalid(connection.id, 2)).toBe(true);
    expect((await connections.getConnection(connection.id))!.status).toBe(
      "invalid",
    );
  });

  it("creates a bound repository only while the verified token version is current (R-05)", async () => {
    const connection = await newConnection();
    const created = await store.createProject(`Project ${randomUUID()}`);
    if (!created.ok) throw new Error("project");
    createdProjects.push(created.project.id);
    const input = (name: string, expectedTokenVersion: number) => ({
      projectId: created.project.id,
      owner: "octo",
      name,
      ownerKey: "octo",
      nameKey: name,
      canonicalUrl: `https://github.com/octo/${name}.git`,
      maxAttempts: 3,
      connectionId: connection.id,
      expectedTokenVersion,
    });
    expect(await replacement(connection.id, 1)).toBe("replaced");
    expect(
      await store.createRepositoryWithImport(input("stale-check", 1)),
    ).toEqual({ ok: false, reason: "connection_changed" });
    const rows = await pool.query(
      "SELECT 1 FROM app.repositories WHERE project_id = $1",
      [created.project.id],
    );
    expect(rows.rowCount).toBe(0);
    expect(
      await store.createRepositoryWithImport(input("fresh-check", 2)),
    ).toMatchObject({ ok: true });
  });

  it("applies a rename and an expiry together or not at all (R-16)", async () => {
    const first = await newConnection();
    const second = await newConnection();
    await pool.query(
      `UPDATE app.github_connections SET expires_source = 'github',
         expires_at = now() + interval '30 days' WHERE id = $1`,
      [first.id],
    );
    expect(
      await connections.updateConnection(first.id, {
        label: "Renamed together",
        expiresAt: "2027-02-01T00:00:00.000Z",
      }),
    ).toBe("expiry_from_github");
    expect((await connections.getConnection(first.id))!.label).toBe(
      first.label,
    );
    expect(
      await connections.updateConnection(second.id, { label: first.label }),
    ).toBe("label_exists");
    expect(
      await connections.updateConnection(second.id, {
        label: "Second renamed",
        expiresAt: "2027-02-01T00:00:00.000Z",
      }),
    ).toBe("updated");
    const updated = (await connections.getConnection(second.id))!;
    expect(updated.label).toBe("Second renamed");
    expect(updated.expiresSource).toBe("owner");
    expect(
      await connections.updateConnection(randomUUID(), { label: "None" }),
    ).toBe("not_found");
  });

  it("does not revive a connection invalidated while its validation was in flight (R-21)", async () => {
    const connection = await newConnection();
    const observed = (await connections.getConnection(connection.id))!;
    // Let the clock move past the observation, then a worker marks the token invalid.
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await connections.markInvalid(connection.id, 1)).toBe(true);
    // The validation that started before the invalidation succeeds late.
    expect(
      await connections.recordValidation(connection.id, 1, {
        ok: true,
        observedUpdatedAt: observed.updatedAt,
      }),
    ).toBe(false);
    const afterLate = (await connections.getConnection(connection.id))!;
    expect(afterLate.status).toBe("invalid");
    // A validation that observed the invalid state may revive it (owner re-check).
    expect(
      await connections.recordValidation(connection.id, 1, {
        ok: true,
        observedUpdatedAt: afterLate.updatedAt,
      }),
    ).toBe(true);
    expect((await connections.getConnection(connection.id))!.status).toBe(
      "active",
    );
  });
});

describe("ING-002 rebinding", () => {
  it("rebinds a disconnected repository only with an unchanged token version", async () => {
    const original = await newConnection();
    const repo = await privateRepository(original.id);
    await finish(repo.importId);
    await connections.deleteConnection(original.id);
    const next = await newConnection();
    expect(
      await store.rebindRepository({
        repositoryId: repo.repositoryId,
        connectionId: next.id,
        tokenVersion: 99,
      }),
    ).toBe("connection_changed");
    expect(
      await store.rebindRepository({
        repositoryId: repo.repositoryId,
        connectionId: next.id,
        tokenVersion: 1,
      }),
    ).toBe("rebound");
    expect(
      (await store.getRepository(repo.repositoryId))?.access,
    ).toMatchObject({
      state: "connected",
      connectionId: next.id,
    });
    expect((await store.requestImport(repo.repositoryId, 3)).ok).toBe(true);
  });

  it("refuses to rebind during an import or for a public repository", async () => {
    const connection = await newConnection();
    const repo = await privateRepository(connection.id);
    expect(
      await store.rebindRepository({
        repositoryId: repo.repositoryId,
        connectionId: connection.id,
        tokenVersion: 1,
      }),
    ).toBe("import_active");
    const created = await store.createProject(`Project ${randomUUID()}`);
    if (!created.ok) throw new Error("project");
    createdProjects.push(created.project.id);
    const name = `public-${randomUUID().slice(0, 8)}`;
    const publicRepo = await store.createRepositoryWithImport({
      projectId: created.project.id,
      owner: "octo",
      name,
      ownerKey: "octo",
      nameKey: name,
      canonicalUrl: `https://github.com/octo/${name}.git`,
      maxAttempts: 3,
    });
    if (!publicRepo.ok) throw new Error("repository");
    expect(
      await store.rebindRepository({
        repositoryId: publicRepo.repositoryId,
        connectionId: connection.id,
        tokenVersion: 1,
      }),
    ).toBe("not_private");
  });
});

describe("ING-002 local sessions", () => {
  const keyId = "a".repeat(32);

  it("stores only a hash and binds sessions to the access key", async () => {
    const { secret } = await sessions.createSession(keyId);
    const stored = await pool.query(
      "SELECT token_hash FROM app.local_sessions WHERE access_key_id = $1",
      [keyId],
    );
    for (const row of stored.rows)
      expect(Buffer.from(row.token_hash).toString("hex")).not.toBe(secret);
    expect(await sessions.verifySession(secret, keyId)).toBe(true);
    expect(await sessions.verifySession(secret, "b".repeat(32))).toBe(false);
    // R-01: two 64-hex halves; either half alone is not a session.
    expect(secret).toMatch(/^[0-9a-f]{128}$/);
    expect(await sessions.verifySession(secret.slice(0, 64), keyId)).toBe(
      false,
    );
    expect(await sessions.verifySession(secret.slice(64), keyId)).toBe(false);
    await sessions.deleteSession(secret);
    expect(await sessions.verifySession(secret, keyId)).toBe(false);
  });

  it("expires idle and absolute sessions", async () => {
    const idle = await sessions.createSession(keyId);
    const old = await sessions.createSession(keyId);
    // Match rows by token hash: expires_at has microsecond precision in PostgreSQL,
    // while the returned ISO string is truncated to milliseconds.
    const hash = (secret: string) =>
      createHash("sha256").update(secret, "utf8").digest();
    await pool.query(
      `UPDATE app.local_sessions SET last_seen_at = now() - interval '13 hours'
       WHERE token_hash = $1`,
      [hash(idle.secret)],
    );
    await pool.query(
      `UPDATE app.local_sessions
       SET created_at = now() - interval '8 days', expires_at = now() - interval '1 second'
       WHERE token_hash = $1`,
      [hash(old.secret)],
    );
    expect(await sessions.verifySession(idle.secret, keyId)).toBe(false);
    expect(await sessions.verifySession(old.secret, keyId)).toBe(false);
  });

  it("signs out everywhere", async () => {
    const first = await sessions.createSession(keyId);
    await sessions.createSession(keyId);
    expect(await sessions.deleteAllSessions()).toBeGreaterThanOrEqual(2);
    expect(await sessions.verifySession(first.secret, keyId)).toBe(false);
  });
});

describe("ING-002 credential leakage", () => {
  it("keeps the token out of a full database dump", async () => {
    await newConnection();
    const dump = spawnSync(
      "docker",
      [
        "exec",
        expectedContainer,
        "sh",
        "-c",
        'pg_dump -U "$POSTGRES_USER" -d "$1"',
        "pg_dump",
        databaseName,
      ],
      { maxBuffer: 512 * 1024 * 1024 },
    );
    expect(dump.status).toBe(0);
    const output = dump.stdout as Buffer;
    expect(output.length).toBeGreaterThan(0);
    expect(output.includes(Buffer.from(TOKEN))).toBe(false);
    expect(output.includes(Buffer.from("github_pat_"))).toBe(false);
    expect(
      output.includes(
        Buffer.from(Buffer.from(`revfolio:${TOKEN}`).toString("base64")),
      ),
    ).toBe(false);
  });

  it("keeps the token out of queue payloads and repository rows", async () => {
    await newConnection();
    const queueUrl = process.env.QUEUE_DATABASE_URL;
    if (!queueUrl) throw new Error("QUEUE_DATABASE_URL is missing");
    // pg-boss creates its schema on first start; when this suite runs before any queue
    // user, start a producer once so the pgboss tables exist to be scanned.
    const queue = await createRepositoryJobQueue({
      connectionString: queueUrl,
      importExpireSeconds: 900,
      maxPoolConnections: 1,
      role: "producer",
    });
    await queue.close();
    // app as ei_app, pgboss as ei_queue: each role reads only what it owns.
    const queuePool = createRepositoryPool(queueUrl, {
      max: 1,
      statementTimeoutMs: 30_000,
    });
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
        for (const { table_name: name } of tables.rows) {
          const hit = await reader.query(
            `SELECT 1 FROM "${schema}"."${name}" t
             WHERE t::text LIKE '%' || $1 || '%' LIMIT 1`,
            ["github_pat_"],
          );
          expect(hit.rowCount, `${schema}.${name}`).toBe(0);
        }
      }
    } finally {
      await queuePool.end();
    }
  });
});
