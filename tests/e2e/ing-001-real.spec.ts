import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import { expect, test } from "@playwright/test";

/**
 * Opt-in real end-to-end check for ING-001: browser -> Next.js route handlers -> the real
 * Fastify API -> PostgreSQL -> pg-boss -> the real worker -> patched Git -> GitHub.
 *
 * The API and worker are started by the operator against an isolated database (never the
 * development database) and the API port is passed in ING_E2E_API_PORT. The production
 * worker only clones canonical github.com remotes, so this imports one tiny public
 * repository over the network. Skipped unless ING_E2E_REAL=1.
 */

const enabled =
  process.env.ING_E2E_REAL === "1" &&
  /^\d+$/.test(process.env.ING_E2E_API_PORT ?? "");
const REPOSITORY = "octocat/Hello-World";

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

test.describe("ING-001 real pipeline (opt-in)", () => {
  test.skip(
    !enabled,
    "Set ING_E2E_REAL=1 and ING_E2E_API_PORT to run against a real API and worker",
  );
  let baseUrl = "";
  let web: ReturnType<typeof spawn> | undefined;
  const apiPort = process.env.ING_E2E_API_PORT ?? "";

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
        API_PORT: apiPort,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if ((await fetch(`${baseUrl}/`)).ok) return;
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

  test("imports, re-imports, browses and deletes a public GitHub repository", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const foreignRequests: string[] = [];
    page.on("request", (item) => {
      const url = item.url();
      if (
        !url.startsWith(baseUrl) &&
        !url.startsWith("data:") &&
        !url.startsWith("blob:")
      )
        foreignRequests.push(url);
    });

    await page.goto(`${baseUrl}/repositories`);
    await page.getByRole("button", { name: "New project" }).click();
    await page
      .getByLabel("Project name")
      .fill(`Real E2E ${randomUUID().slice(0, 8)}`);
    await page.getByRole("button", { name: "Create project" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(page.getByLabel("Project", { exact: true })).toHaveValue(
      /[0-9a-f-]{36}/,
    );
    await expect(
      page.getByText("No repositories in this project"),
    ).toBeVisible();

    const started = Date.now();
    await page
      .getByLabel("GitHub repository URL")
      .fill(`https://github.com/${REPOSITORY}`);
    await page.getByRole("button", { name: "Import" }).click();
    const link = page.getByRole("link", { name: REPOSITORY });
    await expect(link).toBeVisible();
    // The list polls every 2 s; the worker polls pg-boss every 2 s.
    await expect(page.getByText("Ready", { exact: true })).toBeVisible({
      timeout: 120_000,
    });
    test.info().annotations.push({
      type: "import-to-ready-ms",
      description: String(Date.now() - started),
    });

    await link.click();
    await expect(page.getByRole("heading", { name: REPOSITORY })).toBeVisible();
    await expect(
      page.getByRole("cell", { name: "README", exact: true }),
    ).toBeVisible();

    const reimport = Date.now();
    await page.getByRole("button", { name: "Re-import" }).click();
    await page.getByText("Import history").click();
    await expect(page.getByText("No changes since last snapshot")).toBeVisible({
      timeout: 120_000,
    });
    test.info().annotations.push({
      type: "unchanged-reimport-ms",
      description: String(Date.now() - reimport),
    });

    // The real API refuses a forged cross-site request even when sent directly.
    const forged = await request.post(`http://127.0.0.1:${apiPort}/projects`, {
      headers: {
        origin: "http://evil.example",
        "content-type": "application/json",
      },
      data: { name: "Forged" },
    });
    expect(forged.status()).toBe(403);

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.getByLabel(/to confirm/).fill(REPOSITORY);
    await page.getByRole("button", { name: "Delete repository" }).click();
    await expect(page).toHaveURL(`${baseUrl}/repositories`);
    await expect(
      page.getByText("No repositories in this project"),
    ).toBeVisible();

    // The browser only ever talks to the local web app.
    expect(foreignRequests).toEqual([]);
  });
});
