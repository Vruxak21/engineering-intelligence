import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import { testAuth, withSession } from "./helpers/test-auth.ts";
import type {
  RepositoryApiJobs,
  RepositoryApiStore,
} from "../apps/api/src/repository-routes.ts";

const PROJECT_ID = randomUUID();
const REPOSITORY_ID = randomUUID();
const IMPORT_ID = randomUUID();

function stubStore(overrides: Partial<RepositoryApiStore> = {}) {
  const calls: { method: string; args: unknown[] }[] = [];
  const record =
    <T>(method: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return value;
    };
  const store = {
    listProjects: record("listProjects", []),
    createProject: record("createProject", {
      ok: true,
      project: {
        id: PROJECT_ID,
        name: "Demo",
        repositoryCount: 0,
        createdAt: "2026-12-18T00:00:00Z",
      },
    }),
    deleteProject: record("deleteProject", "deleted"),
    listRepositories: record("listRepositories", []),
    getRepository: record("getRepository", null),
    createRepositoryWithImport: record("createRepositoryWithImport", {
      ok: true,
      repositoryId: REPOSITORY_ID,
      importId: IMPORT_ID,
    }),
    requestImport: record("requestImport", { ok: true, importId: IMPORT_ID }),
    markEnqueued: record("markEnqueued", undefined),
    getImport: record("getImport", null),
    listImports: record("listImports", []),
    requestCancel: record("requestCancel", "cancel_requested"),
    listFiles: record("listFiles", { ok: false, reason: "not_found" }),
    requestDelete: record("requestDelete", "accepted"),
    ...overrides,
  } as unknown as RepositoryApiStore;
  return { store, calls };
}

function stubJobs(fail = false) {
  const sent: string[] = [];
  const jobs: RepositoryApiJobs = {
    sendImport: async (id) => {
      if (fail) throw new Error("queue down");
      sent.push(`import:${id}`);
    },
    sendDelete: async (id) => {
      if (fail) throw new Error("queue down");
      sent.push(`delete:${id}`);
    },
  };
  return { jobs, sent };
}

let app: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function build(
  store = stubStore().store,
  jobs = stubJobs().jobs,
  quotaExhausted?: (sourceId?: string) => Promise<boolean>,
) {
  app = withSession(
    createApp({
      auth: testAuth(),
      repositories: { store, jobs, maxAttempts: 3, quotaExhausted },
    }),
  );
  return app;
}

const JSON_HEADERS = {
  "content-type": "application/json",
  host: "127.0.0.1:3001",
};

describe("Fastify request boundary", () => {
  it.each([
    ["evil.example", 421],
    ["127.0.0.1.nip.io", 421],
    ["localhost.evil.example:3001", 421],
    ["[::2]:3001", 421],
    ["127.0.0.1:99999", 421],
  ])("rejects Host %j", async (host, status) => {
    const response = await build().inject({
      method: "GET",
      url: "/projects",
      headers: { host },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual({
      error: { code: "invalid_host", message: expect.any(String) },
    });
  });

  it.each(["127.0.0.1:3001", "localhost", "LOCALHOST:80", "[::1]:3001"])(
    "accepts loopback Host %s",
    async (host) => {
      const response = await build().inject({
        method: "GET",
        url: "/projects",
        headers: { host },
      });
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
    },
  );

  it("also protects the existing health endpoint", async () => {
    const response = await build().inject({
      method: "GET",
      url: "/health",
      headers: { host: "attacker.example" },
    });
    expect(response.statusCode).toBe(421);
  });

  it("rejects any browser Origin and cross-site fetch metadata", async () => {
    const withOrigin = await build().inject({
      method: "POST",
      url: "/projects",
      headers: { ...JSON_HEADERS, origin: "http://127.0.0.1:3000" },
      payload: { name: "x" },
    });
    expect(withOrigin.statusCode).toBe(403);
    const crossSite = await app!.inject({
      method: "GET",
      url: "/projects",
      headers: { host: "127.0.0.1", "sec-fetch-site": "cross-site" },
    });
    expect(crossSite.statusCode).toBe(403);
  });

  it.each([
    undefined,
    "text/plain",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
  ])("rejects POST with content type %s", async (contentType) => {
    const { store, calls } = stubStore();
    const response = await build(store).inject({
      method: "POST",
      url: "/projects",
      headers: {
        host: "127.0.0.1",
        ...(contentType ? { "content-type": contentType } : {}),
      },
      payload: '{"name":"x"}',
    });
    expect(response.statusCode).toBe(415);
    expect(calls).toEqual([]);
  });

  it("rejects oversized bodies before reaching the store", async () => {
    const { store, calls } = stubStore();
    const response = await build(store).inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories`,
      headers: JSON_HEADERS,
      payload: JSON.stringify({ url: "x".repeat(20 * 1024) }),
    });
    expect(response.statusCode).toBe(413);
    expect(calls).toEqual([]);
  });

  it("rejects malformed identifiers and unknown fields (F-01)", async () => {
    const { store, calls } = stubStore();
    const api = build(store);
    expect(
      (
        await api.inject({
          method: "GET",
          url: "/repositories/not-a-uuid",
          headers: JSON_HEADERS,
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await api.inject({
          method: "GET",
          url: "/repositories/..%2F..%2Fetc",
          headers: JSON_HEADERS,
        })
      ).statusCode,
    ).toBe(400);
    const extra = await api.inject({
      method: "POST",
      url: "/projects",
      headers: JSON_HEADERS,
      payload: { name: "x", admin: true },
    });
    // F-01: undeclared properties are rejected, never silently stripped.
    expect(extra.statusCode).toBe(400);
    expect(extra.json()).toEqual({
      error: { code: "invalid_request", message: "The request is not valid." },
    });
    for (const [method, url, payload] of [
      [
        "POST",
        `/projects/${PROJECT_ID}/repositories`,
        { url: "https://github.com/o/r", branch: "x" },
      ],
      ["POST", `/repositories/${REPOSITORY_ID}/imports`, { force: true }],
      ["POST", `/imports/${IMPORT_ID}/cancel`, { reason: "x" }],
      ["POST", "/projects", { name: "x", id: PROJECT_ID }],
    ] as const) {
      const response = await api.inject({
        method,
        url,
        headers: JSON_HEADERS,
        payload,
      });
      expect(response.statusCode, url).toBe(400);
    }
    for (const url of [
      "/projects?debug=1",
      `/repositories/${REPOSITORY_ID}?expand=all`,
      `/repositories/${REPOSITORY_ID}/files?sort=path`,
      `/imports/${IMPORT_ID}?x=1`,
    ]) {
      const response = await api.inject({
        method: "GET",
        url,
        headers: JSON_HEADERS,
      });
      expect(response.statusCode, url).toBe(400);
    }
    const deleteWithBody = await api.inject({
      method: "DELETE",
      url: `/repositories/${REPOSITORY_ID}`,
      headers: JSON_HEADERS,
      payload: { force: true },
    });
    expect(deleteWithBody.statusCode).toBe(400);
    expect(calls).toEqual([]);
    // Declared shapes still work, including the empty bodies the web client sends.
    const valid = await api.inject({
      method: "POST",
      url: "/projects",
      headers: JSON_HEADERS,
      payload: { name: "x" },
    });
    expect(valid.statusCode).toBe(201);
    const reimport = await api.inject({
      method: "POST",
      url: `/repositories/${REPOSITORY_ID}/imports`,
      headers: JSON_HEADERS,
      payload: {},
    });
    expect(reimport.statusCode).toBe(202);
    expect(calls.map((call) => call.method)).toContain("createProject");
    const files = await api.inject({
      method: "GET",
      url: `/repositories/${REPOSITORY_ID}/files?limit=100000`,
      headers: JSON_HEADERS,
    });
    expect(files.statusCode).toBe(400);
  });

  it("returns a generic error without internal details on store failure", async () => {
    const { store } = stubStore({
      listProjects: async () => {
        throw new Error(
          "password authentication failed for user ei_app at 10.0.0.1",
        );
      },
    });
    const response = await build(store).inject({
      method: "GET",
      url: "/projects",
      headers: JSON_HEADERS,
    });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toMatch(/password|ei_app|10\.0\.0\.1/);
  });
});

describe("repository routes", () => {
  it("T3-02: refuses new imports and re-imports when the storage quota is used up", async () => {
    const { store, calls } = stubStore();
    const asked: Array<string | undefined> = [];
    const target = build(store, stubJobs().jobs, async (sourceId) => {
      asked.push(sourceId);
      return true;
    });
    const created = await target.inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories`,
      headers: JSON_HEADERS,
      payload: { url: "github.com/octo/repo" },
    });
    expect(created.statusCode).toBe(507);
    expect(created.json().error.code).toBe("storage_quota");
    const sourceId = randomUUID();
    const again = await target.inject({
      method: "POST",
      url: `/repositories/${REPOSITORY_ID}/imports`,
      headers: JSON_HEADERS,
      payload: { sourceId },
    });
    expect(again.statusCode).toBe(507);
    expect(asked).toEqual([undefined, sourceId]);
    expect(calls).toEqual([]);
  });

  it("validates repository URLs server-side and never stores invalid input", async () => {
    const { store, calls } = stubStore();
    const response = await build(store).inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories`,
      headers: JSON_HEADERS,
      payload: { url: "https://user:ghp_token@github.com/octo/repo" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe(
      "invalid_url.credentials_not_allowed",
    );
    expect(response.body).not.toContain("ghp_token");
    expect(calls).toEqual([]);
  });

  it("creates the repository and import, then enqueues the job", async () => {
    const { store, calls } = stubStore();
    const { jobs, sent } = stubJobs();
    const response = await build(store, jobs).inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories`,
      headers: JSON_HEADERS,
      payload: { url: "github.com/Octo/Repo.git" },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({
      repositoryId: REPOSITORY_ID,
      importId: IMPORT_ID,
    });
    expect(calls[0]).toMatchObject({
      method: "createRepositoryWithImport",
      args: [
        {
          projectId: PROJECT_ID,
          owner: "Octo",
          name: "Repo",
          ownerKey: "octo",
          nameKey: "repo",
          canonicalUrl: "https://github.com/Octo/Repo.git",
          maxAttempts: 3,
        },
      ],
    });
    expect(sent).toEqual([`import:${IMPORT_ID}`]);
    expect(calls.map((call) => call.method)).toContain("markEnqueued");
  });

  it("still accepts the import when the queue is down (maintenance re-sends it)", async () => {
    const { store, calls } = stubStore();
    const response = await build(store, stubJobs(true).jobs).inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories`,
      headers: JSON_HEADERS,
      payload: { url: "https://github.com/octo/repo" },
    });
    expect(response.statusCode).toBe(201);
    expect(calls.map((call) => call.method)).not.toContain("markEnqueued");
  });

  it.each([
    [
      {
        ok: false,
        reason: "duplicate",
        repositoryId: REPOSITORY_ID,
        deleting: false,
      },
      409,
      "repository_exists",
    ],
    [
      {
        ok: false,
        reason: "duplicate",
        repositoryId: REPOSITORY_ID,
        deleting: true,
      },
      409,
      "repository_deleting",
    ],
    [{ ok: false, reason: "project_not_found" }, 404, "not_found"],
  ])("maps create result %j", async (result, status, code) => {
    const { store } = stubStore({
      createRepositoryWithImport: async () => result as never,
    });
    const response = await build(store).inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories`,
      headers: JSON_HEADERS,
      payload: { url: "https://github.com/octo/repo" },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
  });

  it("refuses a second concurrent import and reports the active one", async () => {
    const { store } = stubStore({
      requestImport: async () => ({
        ok: false,
        reason: "active_exists",
        importId: IMPORT_ID,
      }),
    });
    const response = await build(store).inject({
      method: "POST",
      url: `/repositories/${REPOSITORY_ID}/imports`,
      headers: JSON_HEADERS,
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "import_active" },
      importId: IMPORT_ID,
    });
  });

  it.each([
    ["cancelled", 202],
    ["cancel_requested", 202],
    ["not_active", 409],
    ["not_found", 404],
  ] as const)("maps cancellation result %s", async (result, status) => {
    const { store } = stubStore({ requestCancel: async () => result });
    const response = await build(store).inject({
      method: "POST",
      url: `/imports/${IMPORT_ID}/cancel`,
      headers: JSON_HEADERS,
      payload: {},
    });
    expect(response.statusCode).toBe(status);
  });

  it("marks deletion first, then enqueues the deletion job", async () => {
    const { store, calls } = stubStore();
    const { jobs, sent } = stubJobs();
    const response = await build(store, jobs).inject({
      method: "DELETE",
      url: `/repositories/${REPOSITORY_ID}`,
      headers: { host: "127.0.0.1" },
    });
    expect(response.statusCode).toBe(202);
    expect(calls[0]?.method).toBe("requestDelete");
    expect(sent).toEqual([`delete:${REPOSITORY_ID}`]);
  });

  it.each([
    ["not_empty", "project_not_empty"],
    ["repositories_deleting", "project_repositories_deleting"],
  ] as const)(
    "maps a project deletion refusal of %s to 409 %s (review B-5)",
    async (result, code) => {
      const { store } = stubStore({
        deleteProject: async () => result,
      } as Partial<RepositoryApiStore>);
      const response = await build(store).inject({
        method: "DELETE",
        url: `/projects/${PROJECT_ID}`,
        headers: { host: "127.0.0.1" },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe(code);
    },
  );

  it("normalizes project names and rejects control characters", async () => {
    const { store, calls } = stubStore();
    const api = build(store);
    const ok = await api.inject({
      method: "POST",
      url: "/projects",
      headers: JSON_HEADERS,
      payload: { name: "  My   Project " },
    });
    expect(ok.statusCode).toBe(201);
    expect(calls[0]?.args[0]).toBe("My Project");
    const bad = await api.inject({
      method: "POST",
      url: "/projects",
      headers: JSON_HEADERS,
      payload: { name: "bad\u0007name" },
    });
    expect(bad.statusCode).toBe(400);
  });

  it("maps file listing results", async () => {
    for (const [reason, status] of [
      ["no_snapshot", 409],
      ["snapshot_changed", 409],
      ["invalid_cursor", 400],
      ["not_found", 404],
    ] as const) {
      const { store } = stubStore({
        listFiles: async () => ({ ok: false, reason }),
      });
      const response = await build(store).inject({
        method: "GET",
        url: `/repositories/${REPOSITORY_ID}/files?filter=excluded&cursor=abc_-1`,
        headers: JSON_HEADERS,
      });
      expect(response.statusCode, reason).toBe(status);
      await app?.close();
      app = undefined;
    }
  });
});
