import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import { BINDING_HEADER, SESSION_HEADER } from "../apps/api/src/local-auth.ts";
import type { GitHubRouteOptions } from "../apps/api/src/github-routes.ts";
import { ImportError } from "../packages/ingestion/src/index.ts";
import {
  TEST_ACCESS_KEY,
  TEST_SESSION,
  TEST_SESSION_BINDING,
  TEST_SESSION_COOKIE,
  sessionHeaders,
  testAuth,
  withSession,
} from "./helpers/test-auth.ts";

// Test-only token-shaped strings; none of them is a real credential.
// Test-only token-shaped string; not a real credential. It does not repeat, so every
// 8-character window of it is distinctive (T2-04).
const TOKEN = `github_pat_11AT2x${createHash("sha256").update("ing002-api").digest("hex")}`;
const TOKEN_PREFIX = "github_pat_";
/** Every 8-character window of the token that is not wholly inside its public prefix. */
const TOKEN_WINDOWS = Array.from(
  { length: TOKEN.length - 7 - (TOKEN_PREFIX.length - 7) },
  (_, index) =>
    TOKEN.slice(
      index + TOKEN_PREFIX.length - 7,
      index + TOKEN_PREFIX.length + 1,
    ),
);
const CONNECTION = "22222222-2222-4222-8222-222222222222";
const PROJECT = "33333333-3333-4333-8333-333333333333";
const REPOSITORY = "44444444-4444-4444-8444-444444444444";
const HEADERS = { "content-type": "application/json", host: "127.0.0.1:3001" };

let app: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

function summary(overrides = {}) {
  return {
    id: CONNECTION,
    label: "Work",
    githubLogin: "octo",
    githubUserId: 7,
    status: "active" as const,
    expiresAt: null,
    expiresSource: "unknown" as const,
    lastValidatedAt: null,
    lastErrorCode: null,
    repositoryCount: 0,
    activeImportCount: 0,
    createdAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T00:00:00Z",
    ...overrides,
  };
}

const githubRepository = (owner: string, name: string) => ({
  owner,
  name,
  canonicalUrl: `https://github.com/${owner}/${name}`,
  ownerKey: owner.toLowerCase(),
  nameKey: name.toLowerCase(),
  private: true,
  archived: false,
  defaultBranch: "main",
  description: null,
  sizeKb: 1,
});

function githubOptions() {
  const logs: Record<string, unknown>[] = [];
  const enqueued: string[] = [];
  const connections = {
    listConnections: vi.fn(async () => [summary()]),
    getConnection: vi.fn(async () => summary()),
    newConnectionId: vi.fn(() => CONNECTION),
    createConnection: vi.fn(async () => ({ ok: true, connection: summary() })),
    getConnectionSecret: vi.fn(async () => ({
      id: CONNECTION,
      tokenVersion: 3,
      githubUserId: 7,
    })),
    replaceToken: vi.fn(async () => "replaced"),
    recordValidation: vi.fn(async () => true),
    updateConnection: vi.fn(async () => "updated"),
    deleteConnection: vi.fn(async () => "deleted"),
    listBoundRepositories: vi.fn(async () => []),
  };
  let created = 0;
  const repositories = {
    createRepositoryWithImport: vi.fn(async () => {
      created += 1;
      return {
        ok: true,
        repositoryId: `${"5".repeat(8)}-5555-4555-8555-${String(created).padStart(12, "5")}`,
        importId: `${"6".repeat(8)}-6666-4666-8666-${String(created).padStart(12, "6")}`,
      };
    }),
    listRepositories: vi.fn(async () => []),
    getRebindTarget: vi.fn(async () => ({
      owner: "octo",
      name: "secret",
      accessMode: "connection",
      connectionId: null,
    })),
    rebindRepository: vi.fn(async () => "rebound"),
    getRepository: vi.fn(async () => ({ id: REPOSITORY })),
  };
  const vault = {
    encrypt: vi.fn(async () => ({
      ciphertext: Buffer.alloc(40, 1),
      nonce: Buffer.alloc(12, 2),
      keyId: "f".repeat(32),
    })),
    decrypt: vi.fn(async () => ({
      token: TOKEN,
      tokenVersion: 3,
      githubUserId: 7,
    })),
  };
  const github = {
    getAuthenticatedUser: vi.fn(async () => ({
      ok: true,
      user: { id: 7, login: "octo" },
      expiresAt: "2027-01-31T12:00:00.000Z",
    })),
    listRepositories: vi.fn(async () => ({
      ok: true,
      repositories: [githubRepository("octo", "secret")],
      nextPage: null,
    })),
    getRepository: vi.fn(
      async (_token: string, owner: string, name: string) => ({
        ok: true,
        repository: githubRepository(owner, name),
      }),
    ),
  };
  const options = {
    connections,
    repositories,
    vault,
    github,
    enqueueImport: async (id: string) => {
      enqueued.push(id);
    },
    maxAttempts: 3,
    log: (event: Record<string, unknown>) => logs.push(event),
  } as unknown as GitHubRouteOptions;
  return { options, connections, repositories, vault, github, logs, enqueued };
}

function build(github = githubOptions()) {
  app = withSession(createApp({ auth: testAuth(), github: github.options }));
  return { api: app, ...github };
}

/** Everything a response or log could leak a credential through. */
function expectNoSecret(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(TOKEN);
  // The fixed guidance "It should start with github_pat_." names only the public prefix.
  expect(text).not.toMatch(/github_pat_[A-Za-z0-9_]/);
  expect(text).not.toMatch(/ciphertext|nonce|keyId/i);
  expect(TOKEN_WINDOWS.filter((window) => text.includes(window))).toEqual([]);
}

describe("ING-002 local authentication", () => {
  it("refuses every non-public route without a session (fail-closed)", async () => {
    app = createApp({ auth: testAuth() });
    for (const url of ["/projects", "/github/connections", "/no-such-route"]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: HEADERS,
      });
      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe("authentication_required");
    }
    const wrong = await app.inject({
      method: "GET",
      url: "/projects",
      headers: { ...HEADERS, ...sessionHeaders("d".repeat(128)) },
    });
    expect(wrong.statusCode).toBe(401);
  });

  it("requires both halves of the session (R-01)", async () => {
    app = createApp({ auth: testAuth() });
    const get = (headers: Record<string, string>) =>
      app!.inject({
        method: "GET",
        url: "/projects",
        headers: { ...HEADERS, ...headers },
      });
    // The cookie half alone: what another local port could obtain from the browser.
    expect(
      (await get({ [SESSION_HEADER]: TEST_SESSION_COOKIE })).statusCode,
    ).toBe(401);
    // The binding half alone.
    expect(
      (await get({ [BINDING_HEADER]: TEST_SESSION_BINDING })).statusCode,
    ).toBe(401);
    // The whole secret in the cookie header (the earlier single-half format).
    expect((await get({ [SESSION_HEADER]: TEST_SESSION })).statusCode).toBe(
      401,
    );
    // A wrong binding with the right cookie half.
    expect(
      (
        await get({
          [SESSION_HEADER]: TEST_SESSION_COOKIE,
          [BINDING_HEADER]: "f".repeat(64),
        })
      ).statusCode,
    ).toBe(401);
    // Both halves: accepted.
    expect((await get(sessionHeaders())).statusCode).not.toBe(401);
  });

  it("finds the real cookie half among cookies planted by another port (R-01)", async () => {
    app = createApp({ auth: testAuth() });
    const planted = "9".repeat(64);
    const get = (session: string) =>
      app!.inject({
        method: "GET",
        url: "/session",
        headers: {
          ...HEADERS,
          [SESSION_HEADER]: session,
          [BINDING_HEADER]: TEST_SESSION_BINDING,
        },
      });
    expect((await get(`${planted},${TEST_SESSION_COOKIE}`)).json()).toEqual({
      authenticated: true,
    });
    // More candidates than allowed are refused outright.
    expect(
      (
        await get(
          [planted, planted, planted, planted, TEST_SESSION_COOKIE].join(","),
        )
      ).json(),
    ).toEqual({ authenticated: false });
  });

  it("keeps liveness and readiness public", async () => {
    app = createApp({ auth: testAuth() });
    const health = await app.inject({
      method: "GET",
      url: "/health",
      headers: HEADERS,
    });
    expect(health.statusCode).toBe(200);
  });

  it("refuses everything when no authenticator is configured", async () => {
    app = createApp();
    const response = await app.inject({
      method: "GET",
      url: "/projects",
      headers: { ...HEADERS, ...sessionHeaders() },
    });
    expect(response.statusCode).toBe(401);
    const unlock = await app.inject({
      method: "POST",
      url: "/session",
      headers: HEADERS,
      payload: { accessKey: TEST_ACCESS_KEY },
    });
    expect(unlock.statusCode).toBe(503);
  });

  it("unlocks with the access key, then signs out", async () => {
    const auth = testAuth();
    app = createApp({ auth });
    expect(
      (
        await app.inject({ method: "GET", url: "/session", headers: HEADERS })
      ).json(),
    ).toEqual({ authenticated: false });
    const unlocked = await app.inject({
      method: "POST",
      url: "/session",
      headers: HEADERS,
      payload: { accessKey: TEST_ACCESS_KEY },
    });
    expect(unlocked.statusCode).toBe(201);
    const { session, binding } = unlocked.json();
    expect(session).toMatch(/^[0-9a-f]{64}$/);
    expect(binding).toMatch(/^[0-9a-f]{64}$/);
    const withHeader = {
      ...HEADERS,
      [SESSION_HEADER]: session,
      [BINDING_HEADER]: binding,
    };
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/session",
          headers: withHeader,
        })
      ).json(),
    ).toEqual({ authenticated: true });
    const signOut = await app.inject({
      method: "DELETE",
      url: "/session",
      headers: {
        host: HEADERS.host,
        [SESSION_HEADER]: session,
        [BINDING_HEADER]: binding,
      },
    });
    expect(signOut.statusCode).toBe(204);
    expect(auth.sessions.has(`${session}${binding}`)).toBe(false);
  });

  it("signs out everywhere", async () => {
    const auth = testAuth();
    app = createApp({ auth });
    const response = await app.inject({
      method: "DELETE",
      url: "/sessions",
      headers: { host: HEADERS.host, ...sessionHeaders() },
    });
    expect(response.json()).toEqual({ ended: 1 });
    expect(auth.sessions.size).toBe(0);
  });

  it("rate-limits wrong access keys", async () => {
    app = createApp({ auth: testAuth() });
    const attempt = () =>
      app!.inject({
        method: "POST",
        url: "/session",
        headers: HEADERS,
        payload: { accessKey: "0".repeat(64) },
      });
    for (let i = 0; i < 10; i += 1)
      expect((await attempt()).statusCode).toBe(401);
    expect((await attempt()).statusCode).toBe(429);
    // R-07: failures by another local process never lock the owner out.
    const right = await app.inject({
      method: "POST",
      url: "/session",
      headers: HEADERS,
      payload: { accessKey: TEST_ACCESS_KEY },
    });
    expect(right.statusCode).toBe(201);
  });

  it("counts concurrent failures without a check-then-act gap (R-08)", async () => {
    app = createApp({ auth: testAuth() });
    const burst = await Promise.all(
      Array.from({ length: 15 }, () =>
        app!.inject({
          method: "POST",
          url: "/session",
          headers: HEADERS,
          payload: { accessKey: "0".repeat(64) },
        }),
      ),
    );
    const codes = burst.map((response) => response.statusCode);
    // Exactly the first 10 failures are plain 401s; the rest of the burst is slowed.
    expect(codes.filter((code) => code === 401)).toHaveLength(10);
    expect(codes.filter((code) => code === 429)).toHaveLength(5);
  }, 20_000);
});

describe("ING-002 GitHub connection routes", () => {
  it("renames and sets the expiry in one store call, validating both first (R-16)", async () => {
    const { api, connections } = build();
    const invalid = await api.inject({
      method: "PUT",
      url: `/github/connections/${CONNECTION}`,
      headers: HEADERS,
      payload: { label: "Renamed", expiresOn: "2027-02-30" },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json().error.code).toBe("invalid_expiry");
    // Nothing was applied: the label was not renamed on its own.
    expect(connections.updateConnection).not.toHaveBeenCalled();

    connections.updateConnection.mockResolvedValueOnce("expiry_from_github");
    const refused = await api.inject({
      method: "PUT",
      url: `/github/connections/${CONNECTION}`,
      headers: HEADERS,
      payload: { label: "Renamed", expiresOn: "2027-02-01" },
    });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toBe("expiry_from_github");
    expect(connections.updateConnection).toHaveBeenCalledTimes(1);
    expect(connections.updateConnection).toHaveBeenCalledWith(CONNECTION, {
      label: "Renamed",
      expiresAt: "2027-02-01T00:00:00.000Z",
    });
  });

  it("validates against the state read before asking GitHub (R-21)", async () => {
    const { api, connections } = build();
    connections.getConnection.mockResolvedValueOnce(
      summary({ updatedAt: "2026-12-20T10:00:00.000Z" }),
    );
    const response = await api.inject({
      method: "POST",
      url: `/github/connections/${CONNECTION}/validate`,
      headers: HEADERS,
      payload: {},
    });
    expect(response.statusCode).toBe(200);
    expect(connections.recordValidation).toHaveBeenCalledWith(
      CONNECTION,
      3,
      expect.objectContaining({
        ok: true,
        observedUpdatedAt: "2026-12-20T10:00:00.000Z",
      }),
    );
  });

  it("does not report success when the database refused the revival (R-21)", async () => {
    const { api, connections, logs } = build();
    connections.recordValidation.mockResolvedValueOnce(false);
    const response = await api.inject({
      method: "POST",
      url: `/github/connections/${CONNECTION}/validate`,
      headers: HEADERS,
      payload: {},
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("connection_changed");
    expect(logs.join("\n")).not.toContain("github_connection_validated");
  });

  it("adds a connection after GitHub accepts the token and never returns it", async () => {
    const { api, connections, logs } = build();
    const response = await api.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: "  Work   account ", token: `  ${TOKEN} ` },
    });
    expect(response.statusCode).toBe(201);
    expectNoSecret(response.json());
    expect(response.json().connection).not.toHaveProperty("githubUserId");
    expect(connections.createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        label: "Work account",
        expiresAt: "2027-01-31T12:00:00.000Z",
        expiresSource: "github",
      }),
    );
    expectNoSecret(logs);
  });

  it("refuses classic tokens before contacting GitHub", async () => {
    const { api, github } = build();
    const response = await api.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: "Old", token: `ghp_${"a".repeat(36)}` },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("token_classic_not_allowed");
    expect(github.getAuthenticatedUser).not.toHaveBeenCalled();
    expect(response.body).not.toContain("ghp_");
  });

  it("reports a rejected token without saving it", async () => {
    const context = githubOptions();
    context.github.getAuthenticatedUser.mockResolvedValueOnce({
      ok: false,
      code: "credential_invalid",
    } as never);
    const { api, connections } = build(context);
    const response = await api.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: "Work", token: TOKEN },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("credential_invalid");
    expect(connections.createConnection).not.toHaveBeenCalled();
    expectNoSecret(response.json());
  });

  it("uses an owner-entered expiry only when GitHub reports none", async () => {
    const context = githubOptions();
    context.github.getAuthenticatedUser.mockResolvedValueOnce({
      ok: true,
      user: { id: 7, login: "octo" },
      expiresAt: null,
    } as never);
    const { api, connections } = build(context);
    await api.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: "Work", token: TOKEN, expiresOn: "2027-03-01" },
    });
    expect(connections.createConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        expiresAt: "2027-03-01T00:00:00.000Z",
        expiresSource: "owner",
      }),
    );
    const invalid = await api.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: "Work", token: TOKEN, expiresOn: "2027-02-30" },
    });
    expect(invalid.json().error.code).toBe("invalid_expiry");
  });

  it("lists connections through an allowlist", async () => {
    const { api } = build();
    const response = await api.inject({
      method: "GET",
      url: "/github/connections",
      headers: HEADERS,
    });
    expectNoSecret(response.json());
    expect(Object.keys(response.json().connections[0]).sort()).toEqual(
      [
        "activeImportCount",
        "createdAt",
        "expiresAt",
        "expiresSource",
        "githubLogin",
        "id",
        "label",
        "lastErrorCode",
        "lastValidatedAt",
        "repositoryCount",
        "status",
        "updatedAt",
      ].sort(),
    );
  });

  it("refuses a replacement token for a different GitHub account", async () => {
    const context = githubOptions();
    context.github.getAuthenticatedUser.mockResolvedValueOnce({
      ok: true,
      user: { id: 99, login: "someone" },
      expiresAt: null,
    } as never);
    const { api, connections } = build(context);
    const response = await api.inject({
      method: "PUT",
      url: `/github/connections/${CONNECTION}/token`,
      headers: HEADERS,
      payload: { token: TOKEN },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("credential_user_mismatch");
    expect(connections.replaceToken).not.toHaveBeenCalled();
  });

  it.each([
    ["in_use", 409, "connection_in_use"],
    ["changed", 409, "connection_changed"],
    ["not_found", 404, "not_found"],
  ])("maps a %s replacement to %i", async (result, status, code) => {
    const context = githubOptions();
    context.connections.replaceToken.mockResolvedValueOnce(result);
    const { api } = build(context);
    const response = await api.inject({
      method: "PUT",
      url: `/github/connections/${CONNECTION}/token`,
      headers: HEADERS,
      payload: { token: TOKEN },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
  });

  it("passes the expected token version to replacement", async () => {
    const { api, connections } = build();
    await api.inject({
      method: "PUT",
      url: `/github/connections/${CONNECTION}/token`,
      headers: HEADERS,
      payload: { token: TOKEN },
    });
    expect(connections.replaceToken).toHaveBeenCalledWith(
      expect.objectContaining({ id: CONNECTION, expectedTokenVersion: 3 }),
    );
  });

  it("refuses to disconnect while imports are active", async () => {
    const context = githubOptions();
    context.connections.deleteConnection.mockResolvedValueOnce("in_use");
    const { api } = build(context);
    const response = await api.inject({
      method: "DELETE",
      url: `/github/connections/${CONNECTION}`,
      headers: { host: HEADERS.host },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("connection_in_use");
  });

  it("marks a connection invalid when GitHub rejects it during discovery", async () => {
    const context = githubOptions();
    context.github.listRepositories.mockResolvedValueOnce({
      ok: false,
      code: "credential_invalid",
    } as never);
    const { api, connections } = build(context);
    const response = await api.inject({
      method: "GET",
      url: `/github/connections/${CONNECTION}/repositories?page=1&visibility=private`,
      headers: HEADERS,
    });
    expect(response.statusCode).toBe(409);
    expect(connections.recordValidation).toHaveBeenCalledWith(
      CONNECTION,
      3,
      expect.objectContaining({ ok: false, invalid: true }),
    );
  });

  it("reports rate limits with a retry time", async () => {
    const context = githubOptions();
    context.github.listRepositories.mockResolvedValueOnce({
      ok: false,
      code: "github_rate_limited",
      retryAt: "2026-12-19T01:00:00.000Z",
    } as never);
    const { api } = build(context);
    const response = await api.inject({
      method: "GET",
      url: `/github/connections/${CONNECTION}/repositories`,
      headers: HEADERS,
    });
    expect(response.statusCode).toBe(429);
    expect(response.json().retryAt).toBe("2026-12-19T01:00:00.000Z");
  });

  it.each([
    ["connection_missing", 404],
    ["credential_expired", 409],
    ["credential_unavailable", 503],
  ] as const)("maps a vault %s to %i", async (code, status) => {
    const context = githubOptions();
    context.vault.decrypt.mockRejectedValueOnce(new ImportError(code));
    const { api } = build(context);
    const response = await api.inject({
      method: "GET",
      url: `/github/connections/${CONNECTION}/repositories`,
      headers: HEADERS,
    });
    expect(response.statusCode).toBe(status);
  });
});

describe("ING-002 private import, batch and rebinding", () => {
  it("binds a new repository only to the token version GitHub just verified (R-05)", async () => {
    const context = githubOptions();
    context.repositories.createRepositoryWithImport.mockResolvedValueOnce({
      ok: false,
      reason: "connection_changed",
    } as never);
    const { api, repositories, enqueued } = build(context);
    const response = await api.inject({
      method: "POST",
      url: `/projects/${PROJECT}/repositories/batch`,
      headers: HEADERS,
      payload: {
        connectionId: CONNECTION,
        repositories: [
          { owner: "octo", name: "secret" },
          { owner: "octo", name: "second" },
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    expect(
      response.json().results.map((r: { status: string }) => r.status),
    ).toEqual(["connection_changed", "connection_changed"]);
    // The version decrypted for the GitHub check is the one the store must still hold.
    expect(repositories.createRepositoryWithImport).toHaveBeenCalledTimes(1);
    expect(repositories.createRepositoryWithImport).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: CONNECTION,
        expectedTokenVersion: 3,
      }),
    );
    expect(enqueued).toEqual([]);

    context.repositories.createRepositoryWithImport.mockResolvedValueOnce({
      ok: false,
      reason: "connection_changed",
    } as never);
    const single = await api.inject({
      method: "POST",
      url: `/projects/${PROJECT}/repositories/private`,
      headers: HEADERS,
      payload: {
        url: "https://github.com/octo/secret",
        connectionId: CONNECTION,
      },
    });
    expect(single.statusCode).toBe(409);
    expect(single.json().error.code).toBe("connection_changed");
  });

  it("re-checks every batch selection and stops after a rejected token", async () => {
    const context = githubOptions();
    context.github.getRepository
      .mockResolvedValueOnce({
        ok: false,
        code: "not_found_or_no_access",
      } as never)
      .mockResolvedValueOnce({
        ok: true,
        repository: githubRepository("octo", "b"),
      } as never)
      .mockResolvedValueOnce({
        ok: false,
        code: "credential_invalid",
      } as never);
    const { api, repositories, enqueued } = build(context);
    const response = await api.inject({
      method: "POST",
      url: `/projects/${PROJECT}/repositories/batch`,
      headers: HEADERS,
      payload: {
        connectionId: CONNECTION,
        repositories: ["a", "b", "c", "d"].map((name) => ({
          owner: "octo",
          name,
        })),
      },
    });
    expect(response.statusCode).toBe(200);
    expect(
      response.json().results.map((r: { status: string }) => r.status),
    ).toEqual([
      "access_denied",
      "created",
      "credential_invalid",
      "credential_invalid",
    ]);
    expect(context.github.getRepository).toHaveBeenCalledTimes(3);
    expect(repositories.createRepositoryWithImport).toHaveBeenCalledTimes(1);
    expect(repositories.createRepositoryWithImport).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: CONNECTION, name: "b" }),
    );
    expect(enqueued).toHaveLength(1);
  });

  it("limits a batch to 20 repositories", async () => {
    const { api } = build();
    const response = await api.inject({
      method: "POST",
      url: `/projects/${PROJECT}/repositories/batch`,
      headers: HEADERS,
      payload: {
        connectionId: CONNECTION,
        repositories: Array.from({ length: 21 }, (_, i) => ({
          owner: "octo",
          name: `r${i}`,
        })),
      },
    });
    expect(response.statusCode).toBe(400);
  });

  it("imports one private repository by URL after checking access", async () => {
    const { api, repositories } = build();
    const response = await api.inject({
      method: "POST",
      url: `/projects/${PROJECT}/repositories/private`,
      headers: HEADERS,
      payload: {
        url: "https://github.com/octo/secret",
        connectionId: CONNECTION,
      },
    });
    expect(response.statusCode).toBe(201);
    expect(repositories.createRepositoryWithImport).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionId: CONNECTION,
        ownerKey: "octo",
        nameKey: "secret",
      }),
    );
  });

  it("does not create a repository the connection cannot read", async () => {
    const context = githubOptions();
    context.github.getRepository.mockResolvedValueOnce({
      ok: false,
      code: "not_found_or_no_access",
    } as never);
    const { api, repositories } = build(context);
    const response = await api.inject({
      method: "POST",
      url: `/projects/${PROJECT}/repositories/private`,
      headers: HEADERS,
      payload: {
        url: "https://github.com/octo/secret",
        connectionId: CONNECTION,
      },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error.code).toBe("access_denied");
    expect(repositories.createRepositoryWithImport).not.toHaveBeenCalled();
  });

  it("rebinds only after verified access, with the checked token version", async () => {
    const { api, repositories, github } = build();
    const response = await api.inject({
      method: "POST",
      url: `/repositories/${REPOSITORY}/connection`,
      headers: HEADERS,
      payload: { connectionId: CONNECTION },
    });
    expect(response.statusCode).toBe(200);
    expect(github.getRepository).toHaveBeenCalledWith(TOKEN, "octo", "secret");
    expect(repositories.rebindRepository).toHaveBeenCalledWith({
      repositoryId: REPOSITORY,
      connectionId: CONNECTION,
      tokenVersion: 3,
    });
  });

  it("refuses to rebind when the connection cannot read the repository", async () => {
    const context = githubOptions();
    context.github.getRepository.mockResolvedValueOnce({
      ok: false,
      code: "not_found_or_no_access",
    } as never);
    const { api, repositories } = build(context);
    const response = await api.inject({
      method: "POST",
      url: `/repositories/${REPOSITORY}/connection`,
      headers: HEADERS,
      payload: { connectionId: CONNECTION },
    });
    expect(response.statusCode).toBe(403);
    expect(repositories.rebindRepository).not.toHaveBeenCalled();
  });

  it("refuses to bind a public repository to a connection", async () => {
    const context = githubOptions();
    context.repositories.getRebindTarget.mockResolvedValueOnce({
      owner: "octo",
      name: "public",
      accessMode: "anonymous",
      connectionId: null,
    } as never);
    const { api } = build(context);
    const response = await api.inject({
      method: "POST",
      url: `/repositories/${REPOSITORY}/connection`,
      headers: HEADERS,
      payload: { connectionId: CONNECTION },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("repository_not_private");
  });

  it.each([
    ["import_active", 409],
    ["connection_changed", 409],
  ])("maps a %s rebind to %i", async (result, status) => {
    const context = githubOptions();
    context.repositories.rebindRepository.mockResolvedValueOnce(
      result as never,
    );
    const { api } = build(context);
    const response = await api.inject({
      method: "POST",
      url: `/repositories/${REPOSITORY}/connection`,
      headers: HEADERS,
      payload: { connectionId: CONNECTION },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(result);
  });
});

/**
 * T2-04 (P12): every route the API registers, found from Fastify's own route table, gets
 * requests that carry the token where it belongs (create, replace) and where it does not
 * (path, query, labels, URLs, headers), on success and error paths. No response body or
 * header, and no log event, holds the token or any 8-character window of it.
 */
describe("ING-002 credential leakage across every route", () => {
  type Case = {
    method: string;
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
  };

  function registeredRoutes(tree: string): string[] {
    const stack: string[] = [];
    const routes: string[] = [];
    for (const line of tree.split("\n")) {
      const match = /^(.*?)[├└]── (\S+) \(([^)]+)\)$/.exec(line);
      if (!match) continue;
      const depth = match[1]!.length / 4;
      stack.length = depth;
      stack.push(match[2]!);
      const path = stack.join("");
      for (const method of match[3]!.split(", "))
        if (method !== "HEAD") routes.push(`${method} ${path}`);
    }
    return routes.sort();
  }

  const id = (path: string, value: string) => path.replace(":id", value);
  const hostile = encodeURIComponent(TOKEN);
  // Free-text fields (labels, project names, repository names) carry a different
  // token-shaped value. Since T2-05 the API refuses it before any handler runs.
  const ECHO = `github_pat_11ECHO${"e".repeat(40)}`;
  const refused = new Set<string>();

  /** Requests for each route; a route missing here fails the test. */
  function casesFor(route: string): Case[] {
    const [method, path] = route.split(" ") as [string, string];
    const owner = path.startsWith("/github")
      ? CONNECTION
      : path.startsWith("/projects")
        ? PROJECT
        : REPOSITORY;
    const base = { method, url: id(path, owner) };
    const withToken = { method, url: id(path, hostile) };
    const bodies: Record<string, unknown[]> = {
      "POST /session": [{ accessKey: TEST_ACCESS_KEY }, { accessKey: TOKEN }],
      "POST /projects": [{ name: "Leak check" }, { name: ECHO }],
      "POST /projects/:id/repositories": [
        { url: "https://github.com/octo/public" },
        { url: `https://${TOKEN}@github.com/octo/public` },
      ],
      "POST /projects/:id/repositories/batch": [
        {
          connectionId: CONNECTION,
          repositories: [{ owner: "octo", name: "secret" }],
        },
        {
          connectionId: CONNECTION,
          repositories: [{ owner: ECHO.slice(0, 39), name: ECHO }],
        },
      ],
      "POST /projects/:id/repositories/private": [
        { url: "https://github.com/octo/secret", connectionId: CONNECTION },
        {
          url: `https://x:${TOKEN}@github.com/octo/secret`,
          connectionId: CONNECTION,
        },
      ],
      "POST /repositories/:id/connection": [
        { connectionId: CONNECTION },
        { connectionId: TOKEN },
      ],
      "POST /github/connections": [
        { label: "Work", token: TOKEN },
        { label: ECHO, token: TOKEN },
        { label: "Work", token: `${TOKEN}!` },
        { label: "Work", token: TOKEN, extra: TOKEN },
      ],
      "PUT /github/connections/:id/token": [
        { token: TOKEN },
        { token: `${TOKEN}!` },
        { token: TOKEN, expiresOn: TOKEN },
      ],
      "PUT /github/connections/:id": [{ label: "Renamed" }, { label: ECHO }],
    };
    const queries: Record<string, string[]> = {
      "GET /github/connections/:id/repositories": [
        `?page=1&visibility=private&projectId=${PROJECT}`,
        `?projectId=${hostile}`,
      ],
      "GET /repositories/:id/files": ["?limit=10", `?path=${hostile}`],
    };
    const cases: Case[] = [base, withToken];
    for (const payload of bodies[route] ?? [{}])
      cases.push({ ...base, payload });
    for (const query of queries[route] ?? [])
      cases.push({ ...base, url: `${base.url}${query}` });
    // The token where clients must never put it: an Authorization header.
    cases.push({ ...base, headers: { authorization: `Bearer ${TOKEN}` } });
    return cases;
  }

  it("never returns or logs the token on any registered route", async () => {
    const github = githubOptions();
    // ING-001 routes never handle a token; a store whose every method resolves to null
    // is enough to drive their success and error paths through the scan.
    const nullStore = new Proxy({}, { get: () => async () => null });
    const auth = testAuth();
    const api = createApp({
      auth,
      repositories: {
        store: nullStore,
        jobs: {
          sendImport: async () => undefined,
          sendDelete: async () => undefined,
        },
        maxAttempts: 3,
      } as never,
      github: github.options,
    });
    app = api;
    await api.ready();
    const routes = registeredRoutes(api.printRoutes({ commonPrefix: false }));
    // The route table really was read: ING-001, session and GitHub routes are all there.
    expect(routes).toEqual(
      expect.arrayContaining([
        "GET /health",
        "POST /session",
        "POST /github/connections",
        "PUT /github/connections/:id/token",
        "POST /projects/:id/repositories/batch",
        "GET /repositories/:id/files",
      ]),
    );
    let requests = 0;
    const statuses = new Set<number>();
    for (const route of routes)
      for (const request of casesFor(route)) {
        // Sign-out routes end the session; restore it so every request is authenticated.
        auth.sessions.add(TEST_SESSION);
        const response = await api.inject({
          method: request.method as "GET",
          url: request.url,
          headers: {
            ...HEADERS,
            ...sessionHeaders(),
            ...request.headers,
          },
          ...(request.payload === undefined
            ? {}
            : { payload: request.payload as object }),
        });
        requests += 1;
        statuses.add(response.statusCode);
        const seen = JSON.stringify({
          body: response.body,
          headers: response.headers,
        });
        // T2-05: a token-shaped value in a text field is refused, never echoed.
        expect(seen).not.toContain(ECHO.slice(0, 20));
        if (JSON.stringify(request.payload ?? null).includes(ECHO)) {
          expect(response.statusCode).toBe(400);
          expect(response.json().error.code).toBe("credential_in_text_field");
          refused.add(route);
        }
        expectNoSecret(seen);
      }
    expectNoSecret(github.logs);
    expect(JSON.stringify(github.logs)).not.toContain(ECHO.slice(0, 20));
    // Every free-text field that carried the value was refused.
    expect([...refused].sort()).toEqual([
      "POST /github/connections",
      "POST /projects",
      "POST /projects/:id/repositories/batch",
      "PUT /github/connections/:id",
    ]);
    // 29 method/route pairs (HEAD excluded). A new route changes this count, which is
    // the prompt to give it hostile cases above.
    expect(routes).toHaveLength(29);
    expect(requests).toBeGreaterThan(routes.length * 3);
    // Both success and error paths were exercised.
    expect([...statuses].some((status) => status < 300)).toBe(true);
    expect([...statuses].some((status) => status >= 400)).toBe(true);
    // The token reached GitHub-facing code (create and replace), so the paths were real.
    expect(github.github.getAuthenticatedUser).toHaveBeenCalledWith(TOKEN);
  });
});

describe("ING-002 credentials in non-credential text fields (T2-05)", () => {
  // Built at run time so no token-shaped literal sits in the source. None is real.
  const KINDS = {
    fineGrained: `github_pat_11${"Ab9_".repeat(15)}`,
    classic: `ghp_${"Ab9".repeat(12)}`,
    oauth: `gho_${"Ab9".repeat(12)}`,
    userToServer: `ghu_${"Ab9".repeat(12)}`,
    serverToServer: `ghs_${"Ab9".repeat(12)}`,
    refresh: `ghr_${"Ab9".repeat(12)}`,
  };

  /** A store that records every call; T2-05 refusals must reach none of them. */
  function recordingStore() {
    const calls: string[] = [];
    const store = new Proxy(
      {},
      {
        get: (_target, name) => async () => {
          calls.push(String(name));
          return null;
        },
      },
    );
    return { store, calls };
  }

  function fullApp() {
    const github = githubOptions();
    const ing001 = recordingStore();
    const sent: string[] = [];
    app = withSession(
      createApp({
        auth: testAuth(),
        repositories: {
          store: ing001.store,
          jobs: {
            sendImport: async (id: string) => void sent.push(id),
            sendDelete: async (id: string) => void sent.push(id),
          },
          maxAttempts: 3,
        } as never,
        github: github.options,
      }),
    );
    return { api: app, github, ing001, sent };
  }

  const requests = (value: string) => [
    { method: "POST", url: "/projects", payload: { name: `Team ${value}` } },
    {
      method: "POST",
      url: `/projects/${PROJECT}/repositories`,
      payload: { url: `https://github.com/octo/${value}` },
    },
    {
      method: "POST",
      url: "/github/connections",
      payload: { label: value, token: TOKEN },
    },
    {
      method: "PUT",
      url: `/github/connections/${CONNECTION}`,
      payload: { label: `x${value}` },
    },
    {
      method: "POST",
      url: `/projects/${PROJECT}/repositories/batch`,
      payload: {
        connectionId: CONNECTION,
        repositories: [{ owner: "octo", name: value.slice(0, 100) }],
      },
    },
    {
      method: "POST",
      url: `/projects/${PROJECT}/repositories/batch`,
      payload: {
        connectionId: CONNECTION,
        repositories: [{ owner: value.slice(0, 39), name: "secret" }],
      },
    },
    {
      method: "POST",
      url: `/projects/${PROJECT}/repositories/private`,
      payload: {
        url: `https://github.com/${value}/secret`,
        connectionId: CONNECTION,
      },
    },
  ];

  it.each(Object.entries(KINDS))(
    "refuses a %s token in every text field without storing, echoing or logging it",
    async (_kind, value) => {
      const { api, github, ing001, sent } = fullApp();
      for (const request of requests(value)) {
        const response = await api.inject({
          ...request,
          method: request.method as "POST",
          headers: HEADERS,
        });
        expect(response.statusCode, request.url).toBe(400);
        expect(response.json()).toEqual({
          error: {
            code: "credential_in_text_field",
            message: expect.stringContaining("This looks like a GitHub token"),
          },
        });
        expect(response.headers["cache-control"]).toBe("no-store");
        // Not echoed: neither the value nor any 12-character piece of its secret part.
        const seen = JSON.stringify({
          body: response.body,
          headers: response.headers,
        });
        const secret = value.slice(4);
        for (let index = 0; index + 12 <= secret.length; index += 6)
          expect(seen).not.toContain(secret.slice(index, index + 12));
      }
      // Not processed, stored or logged anywhere.
      expect(ing001.calls).toEqual([]);
      expect(sent).toEqual([]);
      expect(github.enqueued).toEqual([]);
      expect(github.logs).toEqual([]);
      for (const group of [
        github.connections,
        github.repositories,
        github.vault,
        github.github,
      ])
        for (const method of Object.values(group))
          expect(method).not.toHaveBeenCalled();
    },
  );

  it("refuses a token in a query parameter of a read route", async () => {
    const { api, github } = fullApp();
    const response = await api.inject({
      method: "GET",
      url: `/github/connections/${CONNECTION}/repositories?projectId=${KINDS.classic}`,
      headers: HEADERS,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("credential_in_text_field");
    expect(response.body).not.toContain(KINDS.classic.slice(4, 16));
    expect(github.vault.decrypt).not.toHaveBeenCalled();
  });

  it("still accepts the token in the token field and ordinary text elsewhere", async () => {
    const { api, github, ing001 } = fullApp();
    const added = await api.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: "ghp_ notes github_pat_ for", token: TOKEN },
    });
    expect(added.statusCode).toBe(201);
    expect(github.vault.encrypt).toHaveBeenCalled();
    // Short or partial prefixes are ordinary text.
    for (const name of ["ghp_test", "github_pat_short", "My ghs_ project"]) {
      const response = await api.inject({
        method: "POST",
        url: "/projects",
        headers: HEADERS,
        payload: { name },
      });
      expect(response.json().error?.code).not.toBe("credential_in_text_field");
    }
    expect(ing001.calls).toContain("createProject");
  });

  it("checks the session before it inspects the body", async () => {
    app = createApp({ auth: testAuth(), github: githubOptions().options });
    const response = await app.inject({
      method: "POST",
      url: "/github/connections",
      headers: HEADERS,
      payload: { label: KINDS.classic, token: TOKEN },
    });
    expect(response.statusCode).toBe(401);
  });
});
