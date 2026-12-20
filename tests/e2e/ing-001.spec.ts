import { spawn } from "node:child_process";
import net from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createApp } from "../../apps/api/src/app";
import { createMemoryStore } from "./memory-store";
import {
  TEST_SESSION_BINDING,
  TEST_SESSION_COOKIE,
  testAuth,
} from "../helpers/test-auth";

/**
 * ING-001 end-to-end: browser -> Next.js route handlers (request guard) -> real Fastify app
 * (request guard + routes) -> in-memory store. Git and PostgreSQL are covered by the
 * ingestion and integration suites; this spec exercises the HTTP boundaries and the UI.
 */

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

test.describe("ING-001 repository import UI and request boundaries", () => {
  let memory: ReturnType<typeof createMemoryStore>;
  let api: ReturnType<typeof createApp>;
  let apiPort: string;
  let baseUrl: string;
  let web: ReturnType<typeof spawn>;
  const sentJobs: string[] = [];

  test.beforeAll(async () => {
    memory = createMemoryStore();
    api = createApp({
      // ING-002: the whole API requires a session; the browser gets a test session cookie.
      auth: testAuth(),
      repositories: {
        store: memory.store,
        jobs: {
          sendImport: async (id) => sentJobs.push(`import:${id}`),
          sendDelete: async (id) => sentJobs.push(`delete:${id}`),
        },
        maxAttempts: 3,
      },
    });
    apiPort = new URL(await api.listen({ host: "127.0.0.1", port: 0 })).port;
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

  test("creates a project, imports a repository, browses files and deletes it", async ({
    page,
  }) => {
    // ING-002 R-01: a session is the HttpOnly cookie half plus the binding half that
    // Revfolio's own page keeps in origin-scoped storage.
    await page
      .context()
      .addCookies([
        { name: "revfolio_session", value: TEST_SESSION_COOKIE, url: baseUrl },
      ]);
    await page.addInitScript((binding) => {
      window.localStorage.setItem("revfolio.sessionBinding", binding);
    }, TEST_SESSION_BINDING);
    const foreignRequests: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (
        !url.startsWith(baseUrl) &&
        !url.startsWith("data:") &&
        !url.startsWith("blob:")
      )
        foreignRequests.push(url);
    });
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });

    await page.goto(`${baseUrl}/repositories`);
    await expect(
      page.getByRole("heading", { name: "Repositories", level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Repositories" }).first(),
    ).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Demo");
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByLabel("Project", { exact: true })).toHaveValue(
      /[0-9a-f-]{36}/,
    );
    await expectNoAxeViolations(page);

    await page
      .getByLabel("GitHub repository URL")
      .fill("https://github.com/octo/fixture");
    await page.getByRole("button", { name: "Import" }).click();
    await expect(
      page.getByRole("link", { name: "octo/fixture" }),
    ).toBeVisible();
    await expect(page.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "35",
    );
    expect(sentJobs.some((job) => job.startsWith("import:"))).toBe(true);
    await expectNoAxeViolations(page);

    // Duplicate import is refused with a link to the existing repository.
    await page
      .getByLabel("GitHub repository URL")
      .fill("github.com/octo/fixture.git");
    await page.getByRole("button", { name: "Import" }).click();
    await expect(
      page.getByRole("link", { name: "Open repository" }),
    ).toBeVisible();

    memory.completeImports();
    await page.getByRole("link", { name: "octo/fixture" }).click();
    await expect(
      page.getByRole("heading", { name: "octo/fixture" }),
    ).toBeVisible();
    await expect(
      page.getByRole("cell", { name: "src/index.ts" }),
    ).toBeVisible();
    await expect(page.getByText("Possibly sensitive")).toBeVisible();
    await expect(page.getByText("Submodule")).toBeVisible();
    await expect(
      page.getByText("<script>window.__pwned = true</script>"),
    ).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as unknown as { __pwned?: boolean }).__pwned,
      ),
    ).toBeUndefined();
    await expectNoAxeViolations(page);

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    const confirm = page.getByRole("button", { name: "Delete repository" });
    await expect(confirm).toBeDisabled();
    await page.getByLabel(/to confirm/).fill("octo/fixture");
    await confirm.click();
    await expect(page).toHaveURL(`${baseUrl}/repositories`);
    await expect(
      page.getByText("No repositories in this project"),
    ).toBeVisible();
    expect(sentJobs.some((job) => job.startsWith("delete:"))).toBe(true);

    expect(foreignRequests).toEqual([]);
    expect(dialogs).toEqual([]);
  });

  test("refuses forged cross-site and DNS-rebinding requests at both boundaries", async ({
    request,
  }) => {
    const before = sentJobs.length;
    const crossSite = await request.post(`${baseUrl}/api/projects`, {
      headers: {
        origin: "http://evil.example",
        "content-type": "application/json",
      },
      data: { name: "Forged" },
    });
    expect(crossSite.status()).toBe(403);
    const formPost = await request.post(`${baseUrl}/api/projects`, {
      headers: {
        origin: baseUrl,
        "content-type": "application/x-www-form-urlencoded",
      },
      data: "name=Forged",
    });
    expect(formPost.status()).toBe(415);
    const rebinding = await request.get(`${baseUrl}/api/projects`, {
      headers: { host: "attacker.example" },
    });
    expect(rebinding.status()).toBe(421);

    // The API itself refuses browser-originated and rebinding requests too.
    const direct = await request.post(`http://127.0.0.1:${apiPort}/projects`, {
      headers: {
        origin: "http://evil.example",
        "content-type": "application/json",
      },
      data: { name: "Forged" },
    });
    expect(direct.status()).toBe(403);
    const directHost = await request.get(
      `http://127.0.0.1:${apiPort}/projects`,
      {
        headers: { host: "attacker.example" },
      },
    );
    expect(directHost.status()).toBe(421);

    const projects = await request.get(`${baseUrl}/api/projects`, {
      headers: {
        cookie: `revfolio_session=${TEST_SESSION_COOKIE}`,
        "x-revfolio-binding": TEST_SESSION_BINDING,
      },
    });
    expect(
      (
        (await projects.json()) as { projects: { name: string }[] }
      ).projects.map((project) => project.name),
    ).not.toContain("Forged");
    expect(sentJobs.length).toBe(before);
  });
});
