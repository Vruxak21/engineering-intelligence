import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createApp } from "../../apps/api/src/app";
import type { RepositoryApiStore } from "../../apps/api/src/repository-routes";

/**
 * ING-001 end-to-end: browser -> Next.js route handlers (request guard) -> real Fastify app
 * (request guard + routes) -> in-memory store. Git and PostgreSQL are covered by the
 * ingestion and integration suites; this spec exercises the HTTP boundaries and the UI.
 */

type Json = Record<string, unknown>;

function createMemoryStore() {
  const projects: Json[] = [];
  const repositories = new Map<string, Json>();
  const files: Json[] = [
    {
      ordinal: 0,
      path: "src/index.ts",
      pathUtf8: true,
      objectType: "blob",
      objectSha: "a".repeat(40),
      mode: "100644",
      sizeBytes: 120,
      included: true,
      exclusionReason: null,
      language: "typescript",
    },
    {
      ordinal: 1,
      path: ".env",
      pathUtf8: true,
      objectType: "blob",
      objectSha: "b".repeat(40),
      mode: "100644",
      sizeBytes: 20,
      included: false,
      exclusionReason: "sensitive",
      language: null,
    },
    {
      ordinal: 2,
      path: "bad\\xff.ts",
      pathUtf8: false,
      objectType: "blob",
      objectSha: "c".repeat(40),
      mode: "100644",
      sizeBytes: 3,
      included: false,
      exclusionReason: "invalid_path",
      language: null,
    },
    {
      ordinal: 3,
      path: "vendor-sub",
      pathUtf8: true,
      objectType: "commit",
      objectSha: "d".repeat(40),
      mode: "160000",
      sizeBytes: null,
      included: false,
      exclusionReason: "submodule",
      language: null,
    },
  ];
  const now = () => new Date().toISOString();

  function importSummary(
    repositoryId: string,
    status: string,
    progress: number,
  ): Json {
    return {
      id: randomUUID(),
      repositoryId,
      status,
      phase: status === "succeeded" ? "done" : "cloning",
      progressPercent: progress,
      receivedBytes: 0,
      filesDiscovered: 0,
      attempt: 1,
      maxAttempts: 3,
      errorCode: null,
      errorMessage: null,
      commitSha: status === "succeeded" ? "e".repeat(40) : null,
      unchanged: false,
      requestedAt: now(),
      startedAt: now(),
      finishedAt: status === "succeeded" ? now() : null,
    };
  }

  const store = {
    listProjects: async () => projects,
    createProject: async (name: string) => {
      if (
        projects.some(
          (project) =>
            String(project.name).toLowerCase() === name.toLowerCase(),
        )
      )
        return { ok: false, reason: "duplicate" };
      const project = {
        id: randomUUID(),
        name,
        repositoryCount: 0,
        createdAt: now(),
      };
      projects.push(project);
      return { ok: true, project };
    },
    deleteProject: async () => "deleted",
    listRepositories: async (projectId: string) =>
      projects.some((project) => project.id === projectId)
        ? [...repositories.values()].filter(
            (repository) => repository.projectId === projectId,
          )
        : null,
    getRepository: async (id: string) => repositories.get(id) ?? null,
    createRepositoryWithImport: async (input: {
      projectId: string;
      owner: string;
      name: string;
      nameKey: string;
    }) => {
      const existing = [...repositories.values()].find(
        (repository) =>
          repository.projectId === input.projectId &&
          String(repository.name).toLowerCase() === input.nameKey,
      );
      if (existing)
        return {
          ok: false,
          reason: "duplicate",
          repositoryId: existing.id,
          deleting: false,
        };
      const id = randomUUID();
      const latestImport = importSummary(id, "running", 35);
      repositories.set(id, {
        id,
        projectId: input.projectId,
        provider: "github",
        owner: input.owner,
        name: input.name,
        webUrl: `https://github.com/${input.owner}/${input.name}`,
        defaultBranch: "main",
        description: "<script>window.__pwned = true</script>",
        archived: false,
        remoteSizeKb: 1,
        status: "importing",
        currentSnapshot: null,
        latestImport,
        createdAt: now(),
        updatedAt: now(),
      });
      return { ok: true, repositoryId: id, importId: latestImport.id };
    },
    requestImport: async () => ({
      ok: false,
      reason: "active_exists",
      importId: "",
    }),
    markEnqueued: async () => undefined,
    getImport: async () => null,
    listImports: async (id: string) =>
      [repositories.get(id)?.latestImport].filter(Boolean),
    requestCancel: async () => "cancel_requested",
    listFiles: async (id: string) => {
      const repository = repositories.get(id);
      if (!repository) return { ok: false, reason: "not_found" };
      if (!repository.currentSnapshot)
        return { ok: false, reason: "no_snapshot" };
      return {
        ok: true,
        snapshot: repository.currentSnapshot,
        files,
        nextCursor: null,
      };
    },
    requestDelete: async (id: string) => {
      if (!repositories.delete(id)) return "not_found";
      return "accepted";
    },
  };

  function completeImports() {
    for (const repository of repositories.values()) {
      repository.status = "ready";
      repository.latestImport = importSummary(
        String(repository.id),
        "succeeded",
        100,
      );
      repository.currentSnapshot = {
        id: randomUUID(),
        commitSha: "e".repeat(40),
        refName: "main",
        rulesVersion: 1,
        fileCount: files.length,
        includedCount: 1,
        excludedCount: 3,
        includedBytes: 120,
        publishedAt: now(),
      };
    }
  }

  return { store: store as unknown as RepositoryApiStore, completeImports };
}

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

    const projects = await request.get(`${baseUrl}/api/projects`);
    expect(
      (
        (await projects.json()) as { projects: { name: string }[] }
      ).projects.map((project) => project.name),
    ).not.toContain("Forged");
    expect(sentJobs.length).toBe(before);
  });
});
