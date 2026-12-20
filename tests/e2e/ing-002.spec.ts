import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import net from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createApp } from "../../apps/api/src/app";
import type { GitHubRouteOptions } from "../../apps/api/src/github-routes";
import { createCredentialVault } from "../../packages/ingestion/src/credential-vault";
import { createMemoryStore } from "./memory-store";
import { TEST_ACCESS_KEY, testAuth } from "../helpers/test-auth";

/**
 * ING-002 end-to-end: unlock, GitHub connection management, private discovery and batch
 * import, disconnect, and a browser-storage leak scan. The browser talks to Next.js, which
 * proxies to a real Fastify app with the real credential vault; GitHub itself is a stub,
 * and repositories live in memory. Git and PostgreSQL are covered by the integration suites.
 */

// Test-only token-shaped string; not a real credential.
const TOKEN = `github_pat_${"E2e9".repeat(20)}`;
/** A token-shaped value for a text field (T2-05); built at run time, not a credential. */
const LABEL_TOKEN = `ghs_${"L4b".repeat(12)}`;

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("no port"));
        return;
      }
      server.close(() => resolve(address.port));
    });
  });
}

function withoutApiOrigin(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.API_ORIGIN;
  return env;
}

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

type Row = {
  id: string;
  label: string;
  githubUserId: number;
  githubLogin: string;
  ciphertext: Buffer;
  nonce: Buffer;
  keyId: string;
  tokenVersion: number;
  status: "active" | "invalid";
  expiresAt: string | null;
  expiresSource: "github" | "owner" | "unknown";
  createdAt: string;
};

/** In-memory stand-in for the PostgreSQL connection store. */
function createConnectionMemory(memory: ReturnType<typeof createMemoryStore>) {
  const rows = new Map<string, Row>();
  const summary = (row: Row) => ({
    id: row.id,
    label: row.label,
    githubLogin: row.githubLogin,
    githubUserId: row.githubUserId,
    status: row.status,
    expiresAt: row.expiresAt,
    expiresSource: row.expiresSource,
    lastValidatedAt: row.createdAt,
    lastErrorCode: null,
    repositoryCount: 0,
    activeImportCount: 0,
    createdAt: row.createdAt,
    updatedAt: row.createdAt,
  });
  return {
    rows,
    listConnections: async () => [...rows.values()].map(summary),
    getConnection: async (id: string) => {
      const row = rows.get(id);
      return row ? summary(row) : null;
    },
    storedKeyIds: async () => [...rows.values()].map((row) => row.keyId),
    newConnectionId: () => randomUUID(),
    createConnection: async (
      input: Omit<Row, "tokenVersion" | "status" | "createdAt">,
    ) => {
      if (
        [...rows.values()].some(
          (row) => row.label.toLowerCase() === input.label.toLowerCase(),
        )
      )
        return { ok: false, reason: "label_exists" };
      const row: Row = {
        ...input,
        tokenVersion: 1,
        status: "active",
        createdAt: new Date().toISOString(),
      };
      rows.set(row.id, row);
      memory.connectionLabels.set(row.id, row.label);
      return { ok: true, connection: summary(row) };
    },
    getConnectionSecret: async (id: string) => {
      const row = rows.get(id);
      return row
        ? { ...row, expiresAt: row.expiresAt ? new Date(row.expiresAt) : null }
        : null;
    },
    replaceToken: async () => "replaced",
    recordValidation: async () => true,
    updateConnection: async () => "updated",
    deleteConnection: async (id: string) => {
      if (!rows.delete(id)) return "not_found";
      memory.disconnect(id);
      return "deleted";
    },
    listBoundRepositories: async () => [],
  };
}

const githubRepository = (name: string) => ({
  owner: "octo",
  name,
  canonicalUrl: `https://github.com/octo/${name}`,
  ownerKey: "octo",
  nameKey: name,
  private: true,
  archived: false,
  defaultBranch: "main",
  description: "Private fixture",
  sizeKb: 3,
});

test.describe("ING-002 private repositories and local access", () => {
  let api: ReturnType<typeof createApp>;
  let baseUrl: string;
  let web: ReturnType<typeof spawn>;
  const githubCalls: string[] = [];

  test.beforeAll(async () => {
    const memory = createMemoryStore();
    const connections = createConnectionMemory(memory);
    const key = randomBytes(32);
    const installationId = randomUUID();
    const github: GitHubRouteOptions = {
      connections: connections as unknown as GitHubRouteOptions["connections"],
      repositories:
        memory.store as unknown as GitHubRouteOptions["repositories"],
      vault: createCredentialVault({
        loadKey: async () => key,
        store: connections,
        installationId: async () => installationId,
      }),
      github: {
        getAuthenticatedUser: async (token: string) => {
          githubCalls.push("user");
          return token === TOKEN
            ? { ok: true, user: { id: 7, login: "octo" }, expiresAt: null }
            : { ok: false, code: "credential_invalid" };
        },
        listRepositories: async () => {
          githubCalls.push("list");
          return {
            ok: true,
            repositories: [
              githubRepository("secret-api"),
              githubRepository("secret-web"),
            ],
            nextPage: null,
          };
        },
        getRepository: async (_token: string, _owner: string, name: string) => {
          githubCalls.push(`repo:${name}`);
          return { ok: true, repository: githubRepository(name) };
        },
      } as unknown as GitHubRouteOptions["github"],
      enqueueImport: async () => undefined,
      maxAttempts: 3,
    };
    api = createApp({
      auth: testAuth(),
      repositories: {
        store: memory.store,
        jobs: {
          sendImport: async () => undefined,
          sendDelete: async () => undefined,
        },
        maxAttempts: 3,
      },
      github,
    });
    const apiPort = new URL(await api.listen({ host: "127.0.0.1", port: 0 }))
      .port;
    const webPort = await freePort();
    baseUrl = `http://127.0.0.1:${webPort}`;
    web = spawn("node", ["scripts/web.mjs", "start"], {
      cwd: process.cwd(),
      env: {
        ...withoutApiOrigin(),
        WEB_PORT: String(webPort),
        API_PORT: apiPort,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (let attempt = 0; attempt < 60; attempt += 1) {
      try {
        if ((await fetch(`${baseUrl}/`)).ok) return;
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("Next server did not become ready");
  });

  test.afterAll(async () => {
    web?.kill("SIGTERM");
    await api?.close();
  });

  test("unlocks, connects GitHub, imports private repositories and disconnects", async ({
    page,
  }) => {
    const requestBodies: string[] = [];
    page.on("request", (request) => {
      const body = request.postData();
      if (body) requestBodies.push(body);
    });

    // 1. A locked instance sends the browser to /unlock and back.
    await page.goto(`${baseUrl}/repositories`);
    await expect(page).toHaveURL(/\/unlock\?next=%2Frepositories/);
    await expect(
      page.getByRole("heading", { name: "Unlock Revfolio" }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
    await page.getByLabel("Access key").fill("0".repeat(64));
    await page.getByRole("button", { name: "Unlock" }).click();
    // Scoped to the form: Next.js also renders an (empty) route-announcer alert.
    await expect(page.locator("#access-key-error")).toContainText(
      "not correct",
    );
    await expect(page.getByLabel("Access key")).toHaveValue("");
    await page.getByLabel("Access key").fill(TEST_ACCESS_KEY);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page).toHaveURL(`${baseUrl}/repositories`);

    const cookies = await page.context().cookies(baseUrl);
    const session = cookies.find(
      (cookie) => cookie.name === "revfolio_session",
    );
    expect(session?.httpOnly).toBe(true);
    expect(session?.sameSite).toBe("Strict");
    expect(await page.evaluate(() => document.cookie)).not.toContain(
      "revfolio_session",
    );
    // R-01: the binding half is in this origin's storage, never in the cookie.
    const binding = await page.evaluate(() =>
      window.localStorage.getItem("revfolio.sessionBinding"),
    );
    expect(binding).toMatch(/^[0-9a-f]{64}$/);
    expect(binding).not.toBe(session!.value);
    // R-01: the cookie alone (what another local port could obtain) is refused by
    // Next.js and therefore by Fastify; with the binding header it works.
    const cookieOnly = await page.request.get(`${baseUrl}/api/projects`, {
      headers: { cookie: `revfolio_session=${session!.value}` },
    });
    expect(cookieOnly.status()).toBe(401);
    const bound = await page.request.get(`${baseUrl}/api/projects`, {
      headers: {
        cookie: `revfolio_session=${session!.value}`,
        "x-revfolio-binding": binding!,
      },
    });
    expect(bound.status()).toBe(200);

    // 2. Add a connection in Settings; the token field is never re-displayed.
    await page.goto(`${baseUrl}/settings`);
    await page.getByRole("button", { name: "Add connection" }).click();
    // T2-05: a token pasted into the label is refused in the browser and cleared.
    const sentBefore = requestBodies.length;
    await page.getByLabel("Label").fill(LABEL_TOKEN);
    await page.getByRole("button", { name: "Add connection" }).last().click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "This looks like a GitHub token",
    );
    await expect(page.getByLabel("Label")).toHaveValue("");
    expect(requestBodies.slice(sentBefore)).toEqual([]);
    await page.getByLabel("Label").fill("Work");
    await page
      .getByLabel("Fine-grained personal access token")
      .fill(`ghp_${"a".repeat(36)}`);
    await page.getByRole("button", { name: "Add connection" }).last().click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "Classic personal access tokens",
    );
    await expect(
      page.getByLabel("Fine-grained personal access token"),
    ).toHaveValue("");
    await page.getByLabel("Fine-grained personal access token").fill(TOKEN);
    await page.getByRole("button", { name: "Add connection" }).last().click();
    await expect(page.getByText("@octo", { exact: false })).toBeVisible();
    await expect(page.getByText("Active", { exact: true })).toBeVisible();
    await expectNoAxeViolations(page);

    // 3. Discover and batch-import private repositories into a project.
    await page.goto(`${baseUrl}/repositories`);
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Private work");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("radio", { name: "Private" }).click();
    await expect(page.getByLabel("Connection", { exact: true })).toContainText(
      "Work (@octo)",
    );
    await page.getByRole("button", { name: "Browse repositories" }).click();
    await page.getByLabel("octo/secret-api").check();
    await page.getByLabel("octo/secret-web").check();
    await expect(page.getByText("2 of 20 selected")).toBeVisible();
    await page.getByRole("button", { name: "Import 2 selected" }).click();
    await expect(page.getByText("Import queued")).toHaveCount(2);
    expect(githubCalls).toEqual(
      expect.arrayContaining(["repo:secret-api", "repo:secret-web"]),
    );
    await page.getByRole("button", { name: "Close" }).first().click();
    const list = page.getByRole("region", { name: "Repositories in project" });
    await expect(list.getByText("Private", { exact: true })).toHaveCount(2);
    await expectNoAxeViolations(page);

    // 4. Disconnect with a typed confirmation; repositories stay, marked Disconnected.
    await page.goto(`${baseUrl}/settings`);
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await expect(
      page.getByText("Revoke the token on GitHub too"),
    ).toBeVisible();
    const confirm = page.getByRole("button", { name: "Disconnect" }).last();
    await expect(confirm).toBeDisabled();
    await page.getByLabel(/Type .* to confirm/).fill("Work");
    await confirm.click();
    await expect(page.getByText("No connections.")).toBeVisible();
    await page.goto(`${baseUrl}/repositories`);
    await expect(list.getByText("Disconnected", { exact: true })).toHaveCount(
      2,
    );

    // 5. Browser storage, page HTML and responses never hold the token or the session.
    const storage = await page.evaluate(async () => ({
      local: JSON.stringify({ ...localStorage }),
      session: JSON.stringify({ ...sessionStorage }),
      cookie: document.cookie,
      databases: (await indexedDB.databases?.())?.map((db) => db.name) ?? [],
      html: document.documentElement.outerHTML,
    }));
    const serialized = JSON.stringify(storage);
    expect(serialized).not.toContain(TOKEN);
    expect(serialized).not.toContain("github_pat_");
    expect(serialized).not.toContain(LABEL_TOKEN);
    expect(serialized).not.toContain(session!.value);
    expect(storage.databases).toEqual([]);
    // The token crossed the wire only in the add-connection request body.
    expect(requestBodies.filter((body) => body.includes(TOKEN))).toHaveLength(
      1,
    );
  });

  test("sign out ends the session", async ({ page }) => {
    await page.goto(`${baseUrl}/unlock`);
    await page.getByLabel("Access key").fill(TEST_ACCESS_KEY);
    await page.getByRole("button", { name: "Unlock" }).click();
    // Wait for the unlock to finish: the binding half is stored only then (R-01).
    await expect(page).toHaveURL(`${baseUrl}/`);
    await page.goto(`${baseUrl}/settings`);
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(`${baseUrl}/unlock`);
    const cookies = await page.context().cookies(baseUrl);
    expect(
      cookies.find((cookie) => cookie.name === "revfolio_session"),
    ).toBeUndefined();
    // R-01: the binding half is removed too.
    expect(
      await page.evaluate(() =>
        window.localStorage.getItem("revfolio.sessionBinding"),
      ),
    ).toBeNull();
    await page.goto(`${baseUrl}/repositories`);
    await expect(page).toHaveURL(/\/unlock/);
  });
});
