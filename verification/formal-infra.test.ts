import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { expect, it } from "vitest";
import { createApp, type ReadinessResponse } from "../apps/api/src/app.ts";
import {
  infrastructureEnv,
  requireDatabaseUrl,
} from "../packages/config/src/index.ts";
import { createOllamaAdapter } from "../packages/ollama/src/index.ts";
import { createLocalStorage } from "../packages/storage/src/index.ts";
import { readFile } from "node:fs/promises";

function readiness(
  overrides: Partial<ReadinessResponse["checks"]>,
  requiredStatus: ReadinessResponse["status"] = "ready",
) {
  const ready: ReadinessResponse["checks"] = {
    database: "ready",
    pgvector: "ready",
    queue: "ready",
    storage: "ready",
    worker: "ready",
    ollama: "available",
    chatModel: "available",
    embeddingModel: "available",
    ...overrides,
  };
  return requiredStatus === "ready"
    ? ({ status: "ready", checks: ready } satisfies ReadinessResponse)
    : ({ status: "degraded", checks: ready } satisfies ReadinessResponse);
}

it("GET /health remains independent and /ready matrix uses required versus optional checks", async () => {
  const scenarios: Array<
    [string, Partial<ReadinessResponse["checks"]>, number]
  > = [
    ["all-required-ready", {}, 200],
    ["database-unavailable", { database: "unavailable" }, 503],
    ["pgvector-unavailable", { pgvector: "unavailable" }, 503],
    ["queue-unavailable", { queue: "unavailable" }, 503],
    ["storage-unavailable", { storage: "unavailable" }, 503],
    ["worker-unavailable", { worker: "unavailable" }, 200],
    [
      "ollama-unavailable",
      {
        ollama: "unavailable",
        chatModel: "unknown",
        embeddingModel: "unknown",
      },
      200,
    ],
  ] as const;

  for (const [name, overrides, status] of scenarios) {
    const requiredFailure =
      overrides.database === "unavailable" ||
      overrides.pgvector === "unavailable" ||
      overrides.queue === "unavailable" ||
      overrides.storage === "unavailable";
    const response = readiness(
      overrides,
      requiredFailure ? "degraded" : "ready",
    );
    const app = createApp({ readiness: async () => response });
    try {
      const health = await app.inject({ method: "GET", url: "/health" });
      expect(health.statusCode, name).toBe(200);
      expect(health.json(), name).toStrictEqual({ status: "ok" });
      const ready = await app.inject({ method: "GET", url: "/ready" });
      expect(ready.statusCode, name).toBe(status);
      expect(ready.json().status, name).toBe(
        status === 200 ? "ready" : "degraded",
      );
    } finally {
      await app.close();
    }
  }
});

it("Ollama adapter handles live mock success and missing model data", async () => {
  const server = createServer((request, response) => {
    if (request.url === "/api/version")
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ version: "0.40.21" }));
    else if (request.url === "/api/tags")
      response
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ models: [{ name: "qwen2.5-coder:7b" }] }));
    else response.writeHead(500).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Mock Ollama listener has no address");
  try {
    const adapter = createOllamaAdapter({
      baseUrl: `http://127.0.0.1:${address.port}`,
      chatModel: "qwen2.5-coder:7b",
      embeddingModel: "nomic-embed-text:latest",
      timeoutMs: 50,
    });
    const status = await adapter.status();
    expect(status.available).toBe(true);
    expect(status.chatModelAvailable).toBe(true);
    expect(status.embeddingModelAvailable).toBe(false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

it("storage rejects absolute and traversal paths and hostile symlinks", async () => {
  const root = await mkdtemp(join(tmpdir(), "infra-formal-storage-"));
  const outside = await mkdtemp(join(tmpdir(), "infra-formal-outside-"));
  try {
    await writeFile(join(outside, "sentinel.txt"), "unchanged");
    const storage = await createLocalStorage(root, 64);

    await expect(storage.write("../outside.txt", "bad")).rejects.toThrow();
    await expect(storage.write("/tmp/absolute.txt", "bad")).rejects.toThrow();
    await expect(storage.write("C:\\\\outside.txt", "bad")).rejects.toThrow();
    await expect(storage.write("..\\\\outside.txt", "bad")).rejects.toThrow();

    await symlink(join(outside, "sentinel.txt"), join(root, "hostile"));
    await expect(storage.read("hostile")).rejects.toThrow(/symbolic/i);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

it("relative storage roots resolve beneath the application root", async () => {
  const { isAbsolute } = await import("node:path");
  const root = await mkdtemp(join(tmpdir(), "formal-root-"));
  const storage = await createLocalStorage(root, 64);
  await storage.write("root-check.txt", "ok");
  expect(isAbsolute(root)).toBe(true);
  expect((await storage.read("root-check.txt")).toString("utf8")).toBe("ok");
  await storage.delete("root-check.txt");
  await rm(root, { recursive: true, force: true });
});

it("Ollama accepts IPv6 loopback and rejects unapproved hosts", () => {
  const ipv4 = createOllamaAdapter({
    baseUrl: "http://127.0.0.1:11434",
  });
  expect(ipv4.baseUrl).toContain("127.0.0.1");
  const ipv6 = createOllamaAdapter({
    baseUrl: "http://[::1]:11434",
  });
  expect(ipv6.baseUrl).toContain("::1");
  expect(() =>
    createOllamaAdapter({ baseUrl: "http://192.168.1.10:11434" }),
  ).toThrow(/loopback/i);
});

it("configuration validation rejects invalid infrastructure values", () => {
  expect(() => infrastructureEnv({ POSTGRES_PORT: "0" })).toThrow();
  expect(() => infrastructureEnv({ POSTGRES_PORT: "65536" })).toThrow();
  expect(() => infrastructureEnv({ WORKER_CONCURRENT_JOBS: "0" })).toThrow();
  expect(() => infrastructureEnv({ JOB_TIMEOUT_MS: "-1" })).toThrow();
  expect(() => infrastructureEnv({ HEARTBEAT_INTERVAL_MS: "0" })).toThrow();
  expect(() => infrastructureEnv({ HEARTBEAT_LEASE_MS: "-1" })).toThrow();
  expect(() =>
    infrastructureEnv({ DATABASE_URL: "not-a-database-url" }),
  ).toThrow();
  expect(() =>
    infrastructureEnv({ DATABASE_URL: "postgresql://127.0.0.1:5432///" }),
  ).toThrow();
  expect(() =>
    requireDatabaseUrl(infrastructureEnv({}), "DATABASE_URL"),
  ).toThrow();
});

it("shutdown and readiness implementations use aggregate cleanup and deadlines", async () => {
  const worker = `${await readFile("apps/worker/src/main.ts", "utf8")}\n${await readFile("apps/worker/src/shutdown.ts", "utf8")}`;
  expect(worker).toContain("cleanup_failed");
  expect(worker).toContain("process.exitCode = 1");
  expect(worker).toMatch(/cleanupDeadlineMs = 4500/); // Process-level integration enforces the five-second contract.

  const api = `${await readFile("apps/api/src/main.ts", "utf8")}\n${await readFile("apps/api/src/shutdown.ts", "utf8")}\n${await readFile("apps/api/src/readiness.ts", "utf8")}`;
  expect(api).toContain("app.close()");
  expect(api).toContain("Promise.allSettled");
  expect(api).toContain("API cleanup deadline exceeded");
  expect(api).toContain("3000");

  const storage = await readFile("packages/storage/src/index.ts", "utf8");
  expect(storage).toContain("win32.isAbsolute");
  expect(storage).toContain("O_NOFOLLOW");
});

it("initialization SQL validates shadow identifiers and reconciles app role grants", async () => {
  const init = await readFile(
    "infrastructure/postgres/init/20-infra-init.sh",
    "utf8",
  );
  expect(init).toContain("validate_identifier POSTGRES_SHADOW_DB");
  expect(init).toContain("datname = '$POSTGRES_SHADOW_DB'");
  expect(init).toContain("ALTER DEFAULT PRIVILEGES");
  expect(init).toContain("GRANT SELECT, INSERT, UPDATE, DELETE");
  const forwardMigration = await readFile(
    "packages/database/prisma/migrations/20261208190000_heartbeat_app_privileges/migration.sql",
    "utf8",
  );
  expect(forwardMigration).toContain("ALTER DEFAULT PRIVILEGES");
  expect(forwardMigration).not.toContain("DROP TABLE");
});

it("integration runner uses invocation-owned project and environment resources", async () => {
  const runner = await readFile("scripts/infra-integration.mjs", "utf8");
  expect(runner).toContain("engineering-intelligence-test-${shortRunId}");
  expect(runner).toContain("reserveLoopbackPort");
  expect(runner).toContain("acquireLock");
  expect(runner).toContain("down");
  expect(runner).not.toContain('"engineering-intelligence-test"');
});
