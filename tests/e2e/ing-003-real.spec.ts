import { spawn } from "node:child_process";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

/**
 * Opt-in real end-to-end check for ING-003: browser -> Next.js (streaming upload proxy) ->
 * the built Fastify API -> PostgreSQL -> pg-boss -> the built worker, with an archive and a
 * local folder instead of GitHub. An operator-run driver starts an isolated database, the
 * API and the worker with IMPORT_LOCAL_ROOTS set to a scratch root, and passes:
 * - ING003_E2E_API_PORT: the API's loopback port;
 * - ING003_E2E_SECRETS_FILE: an owner-only JSON file with the scratch access key;
 * - ING003_E2E_FIXTURES: a directory with v1.zip, v2.zip and (optionally) large.zip;
 * - ING003_E2E_LOCAL_FOLDER: a folder under the configured root to import as files only.
 * Skipped unless ING003_E2E_REAL=1.
 */

const enabled =
  process.env.ING003_E2E_REAL === "1" &&
  /^\d+$/.test(process.env.ING003_E2E_API_PORT ?? "") &&
  Boolean(process.env.ING003_E2E_SECRETS_FILE) &&
  Boolean(process.env.ING003_E2E_FIXTURES) &&
  Boolean(process.env.ING003_E2E_LOCAL_FOLDER);

function accessKey(): string {
  const path = process.env.ING003_E2E_SECRETS_FILE!;
  if ((statSync(path).mode & 0o077) !== 0)
    throw new Error("secrets file must have mode 0600");
  return (JSON.parse(readFileSync(path, "utf8")) as { accessKey: string })
    .accessKey;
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

type Latest = {
  id: string;
  status: string;
  errorCode: string | null;
  unchanged?: boolean;
} | null;
type RepositoryBody = {
  repository: {
    provider: string;
    latestImport: Latest;
    currentSnapshot: {
      id: string;
      history?: string;
      includedCount: number;
    } | null;
  };
};

async function api<T>(
  page: Page,
  path: string,
): Promise<{ status: number; body: T }> {
  const binding = await page.evaluate(() =>
    window.localStorage.getItem("revfolio.sessionBinding"),
  );
  const response = await page.request.get(
    `${new URL(page.url()).origin}/api${path}`,
    { headers: binding ? { "x-revfolio-binding": binding } : {} },
  );
  return {
    status: response.status(),
    body: (await response.json().catch(() => ({}))) as T,
  };
}

async function waitForTerminal(
  page: Page,
  repositoryId: string,
  previousImportId: string | null,
) {
  let latest: Latest = null;
  await expect
    .poll(
      async () => {
        const reply = await api<RepositoryBody>(
          page,
          `/repositories/${repositoryId}`,
        );
        latest = reply.body.repository?.latestImport ?? null;
        return (
          latest !== null &&
          latest.id !== previousImportId &&
          ["succeeded", "failed", "cancelled"].includes(latest.status)
        );
      },
      { timeout: 120_000, intervals: [500] },
    )
    .toBe(true);
  return latest as unknown as NonNullable<Latest>;
}

/** U01: WCAG 2.2 AA axe scan of the current state. */
async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

async function chooseSource(page: Page, label: "ZIP" | "Local") {
  await page.getByRole("radio", { name: new RegExp(`^${label}`) }).click();
}

async function openRepository(page: Page, name: string) {
  await page.getByRole("link", { name, exact: true }).click();
  await expect(page).toHaveURL(/\/repositories\/[0-9a-f-]{36}$/);
  return page.url().split("/").pop()!;
}

test.describe("ING-003 real pipeline (opt-in)", () => {
  test.skip(
    !enabled,
    "Set ING003_E2E_REAL=1 with ING003_E2E_API_PORT, ING003_E2E_SECRETS_FILE, ING003_E2E_FIXTURES and ING003_E2E_LOCAL_FOLDER",
  );
  let baseUrl = "";
  let web: ReturnType<typeof spawn> | undefined;

  test.beforeAll(async () => {
    const webPort = await freePort();
    baseUrl = `http://127.0.0.1:${webPort}`;
    const env = { ...process.env };
    delete env.API_ORIGIN;
    web = spawn("node", ["scripts/web.mjs", "start"], {
      cwd: process.cwd(),
      env: {
        ...env,
        WEB_PORT: String(webPort),
        API_PORT: process.env.ING003_E2E_API_PORT,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
    if (process.env.ING003_E2E_WEB_PID_FILE && web.pid)
      (await import("node:fs")).writeFileSync(
        process.env.ING003_E2E_WEB_PID_FILE,
        String(web.pid),
      );
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if ((await fetch(`${baseUrl}/unlock`)).ok) return;
      } catch {
        // not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("Next server did not become ready");
  });

  test.afterAll(() => {
    web?.kill("SIGTERM");
  });

  test("uploads, previews, imports, re-imports and deletes an archive; imports a local folder", async ({
    page,
  }) => {
    test.setTimeout(600_000);
    const fixtures = process.env.ING003_E2E_FIXTURES!;

    await page.goto(`${baseUrl}/repositories`);
    await expect(page).toHaveURL(/\/unlock/);
    await page.getByLabel("Access key").fill(accessKey());
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page).toHaveURL(`${baseUrl}/repositories`);

    await page.getByRole("button", { name: "New project" }).first().click();
    await page.getByLabel("Project name").fill("Real sources");
    await page.getByRole("button", { name: "Create project" }).click();

    // UI-1: a refusal sent while the body is still arriving keeps its own status, and the
    // single upload slot is free again for the real archive below.
    await chooseSource(page, "ZIP");
    const refusal = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        /\/uploads(\?|$)/.test(response.url()),
    );
    await page.getByLabel("ZIP archive").setInputFiles({
      name: "not-an-archive.zip",
      mimeType: "application/zip",
      buffer: Buffer.alloc(40 * 1024 * 1024, 0x41),
    });
    expect((await refusal).status()).toBe(415);
    await expect(
      page
        .getByRole("alert")
        .filter({ hasText: /archive|ZIP/i })
        .first(),
    ).toBeVisible();

    // ZIP: upload through the streaming proxy, preview, change a pattern, import.
    await page
      .getByLabel("ZIP archive")
      .setInputFiles(join(fixtures, "v1.zip"));
    const preview = page
      .getByRole("region", { name: "Preview" })
      .or(page.getByLabel("Preview"));
    await expect(preview.first()).toBeVisible({ timeout: 60_000 });
    await page.getByLabel("Exclusion patterns").fill("docs/");
    const importButton = page.getByRole("button", { name: "Import archive" });
    await expect(importButton).toBeDisabled();
    await page.getByRole("button", { name: "Apply and preview again" }).click();
    await expect(importButton).toBeEnabled({ timeout: 60_000 });
    await expectNoAxeViolations(page);
    await page.getByLabel("Repository name").fill("zip-demo");
    await importButton.click();
    const zipId = await openRepository(page, "zip-demo");
    const first = await waitForTerminal(page, zipId, null);
    expect(first.status).toBe("succeeded");
    await page.reload();
    await expect(
      page.getByText(/Source snapshot without Git history, published/),
    ).toBeVisible();
    await expectNoAxeViolations(page);
    const afterFirst = await api<RepositoryBody>(
      page,
      `/repositories/${zipId}`,
    );
    expect(afterFirst.body.repository.provider).toBe("archive");
    const firstSnapshot = afterFirst.body.repository.currentSnapshot!;
    const files = await api<{
      files: Array<{
        path: string;
        included: boolean;
        exclusionReason: string | null;
      }>;
    }>(page, `/repositories/${zipId}/files?filter=all&limit=200`);
    const reasons = Object.fromEntries(
      (files.body.files ?? []).map((file) => [file.path, file.exclusionReason]),
    );
    expect(reasons["README.md"]).toBeNull();
    expect(reasons["docs/guide.md"]).toBe("user_excluded");
    expect(reasons[".env"]).toBe("sensitive");

    // Re-import from a new archive; the snapshot changes and the old one is superseded.
    await page.getByRole("button", { name: "Re-import" }).click();
    await page
      .getByLabel("ZIP archive")
      .setInputFiles(join(fixtures, "v2.zip"));
    const reimport = page.getByRole("button", {
      name: "Re-import from this archive",
    });
    await expect(reimport).toBeEnabled({ timeout: 60_000 });
    await reimport.click();
    const second = await waitForTerminal(page, zipId, first.id);
    expect(second.status).toBe("succeeded");
    const afterSecond = await api<RepositoryBody>(
      page,
      `/repositories/${zipId}`,
    );
    expect(afterSecond.body.repository.currentSnapshot!.id).not.toBe(
      firstSnapshot.id,
    );

    // Local folder, files only.
    await page.goto(`${baseUrl}/repositories`);
    await chooseSource(page, "Local");
    await page
      .getByLabel("Folder", { exact: true })
      .fill(process.env.ING003_E2E_LOCAL_FOLDER!);
    await page.getByRole("button", { name: "Preview folder" }).click();
    await page
      .getByRole("radio", { name: /^Files only/ })
      .check({ timeout: 60_000 });
    await page.getByLabel("Repository name").fill("local-demo");
    const importFolder = page.getByRole("button", { name: "Import folder" });
    await expect(importFolder).toBeEnabled({ timeout: 60_000 });
    await expectNoAxeViolations(page);
    await importFolder.click();
    const localId = await openRepository(page, "local-demo");
    const local = await waitForTerminal(page, localId, null);
    expect(local.status).toBe("succeeded");
    const localRepository = await api<RepositoryBody>(
      page,
      `/repositories/${localId}`,
    );
    expect(localRepository.body.repository.provider).toBe("local");

    // Optional large upload through the proxy (Z05); the driver samples process memory.
    if (process.env.ING003_E2E_LARGE === "1") {
      await page.goto(`${baseUrl}/repositories`);
      await chooseSource(page, "ZIP");
      const started = Date.now();
      await page
        .getByLabel("ZIP archive")
        .setInputFiles(join(fixtures, "large.zip"));
      await expect(
        page.getByRole("button", { name: "Import archive" }),
      ).toBeVisible({
        timeout: 600_000,
      });
      test.info().annotations.push({
        type: "large-upload-ms",
        description: String(Date.now() - started),
      });
      // Optional: the driver measures memory within this window.
      if (process.env.ING003_E2E_MARKS_FILE)
        writeFileSync(
          process.env.ING003_E2E_MARKS_FILE,
          JSON.stringify({ start: started, end: Date.now() }),
        );
    }

    // Delete the archive repository from the detail page.
    await page.goto(`${baseUrl}/repositories/${zipId}`);
    await page.getByRole("button", { name: "Delete" }).click();
    await page.getByLabel(/Type .* to confirm/).fill("zip-demo");
    await page
      .getByRole("button", { name: "Delete repository" })
      .last()
      .click();
    await expect
      .poll(async () => (await api(page, `/repositories/${zipId}`)).status, {
        timeout: 60_000,
      })
      .toBe(404);
  });
});
