import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import net from "node:net";
import { expect, test, type Page } from "@playwright/test";

/**
 * Opt-in real end-to-end check for ING-002: browser -> Next.js -> the built Fastify API ->
 * PostgreSQL -> pg-boss -> the built worker -> patched Git, with GitHub replaced by loopback
 * test servers (EI_TEST_MODE). An operator-run driver starts an isolated database, the API,
 * the worker and the servers, and passes:
 * - ING002_E2E_API_PORT: the API's loopback port;
 * - ING002_E2E_SECRETS_FILE: an owner-only JSON file with the scratch access key and two
 *   test-only token-shaped strings (never real credentials);
 * - ING002_E2E_CONTROL_URL: the driver's loopback control endpoint, used to make the fake
 *   GitHub accept only the second token (a revoked first token).
 * Skipped unless ING002_E2E_REAL=1.
 */

const API_PORT = process.env.ING002_E2E_API_PORT ?? "";
const enabled =
  process.env.ING002_E2E_REAL === "1" &&
  /^\d+$/.test(process.env.ING002_E2E_API_PORT ?? "") &&
  Boolean(process.env.ING002_E2E_SECRETS_FILE) &&
  /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.ING002_E2E_CONTROL_URL ?? "");

type Secrets = { accessKey: string; tokenA: string; tokenB: string };

function readSecrets(): Secrets {
  const path = process.env.ING002_E2E_SECRETS_FILE!;
  if ((statSync(path).mode & 0o077) !== 0)
    throw new Error("secrets file must have mode 0600");
  return JSON.parse(readFileSync(path, "utf8")) as Secrets;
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

async function addConnection(page: Page, label: string, token: string) {
  await page.getByRole("button", { name: "Add connection" }).click();
  await page.getByLabel("Label").fill(label);
  await page.getByLabel("Fine-grained personal access token").fill(token);
  await page.getByRole("button", { name: "Add connection" }).last().click();
  await expectDialogClosed(page);
}

/** Waits for the dialog to close; if it shows an error instead, fails with that text. */
async function expectDialogClosed(page: Page) {
  const alert = page.getByRole("dialog").getByRole("alert");
  await expect(page.getByRole("dialog").or(alert).first()).toBeVisible();
  await expect
    .poll(
      async () =>
        (await alert.count()) > 0
          ? `alert: ${await alert.first().innerText()}`
          : await page.getByRole("dialog").count(),
      { timeout: 20_000 },
    )
    .toBe(0);
}

function connectionItem(page: Page, label: string) {
  return page
    .getByRole("listitem")
    .filter({ has: page.getByText(label, { exact: true }) });
}

type Latest = { id: string; status: string; errorCode: string | null } | null;

async function latestImport(page: Page, repositoryId: string): Promise<Latest> {
  // R-01: API calls need the binding half the page keeps, as well as the cookie.
  const binding = await page.evaluate(() =>
    window.localStorage.getItem("revfolio.sessionBinding"),
  );
  const response = await page.request.get(
    `${new URL(page.url()).origin}/api/repositories/${repositoryId}`,
    { headers: binding ? { "x-revfolio-binding": binding } : {} },
  );
  expect(response.status()).toBe(200);
  const body = (await response.json()) as {
    repository: { latestImport: Latest };
  };
  return body.repository.latestImport;
}

/** Clicks Re-import and waits for that new import (not the previous one) to finish. */
async function reimportAndWait(page: Page, repositoryId: string) {
  const before = await latestImport(page, repositoryId);
  await page.getByRole("button", { name: "Re-import" }).click();
  let latest: Latest = null;
  await expect
    .poll(
      async () => {
        latest = await latestImport(page, repositoryId);
        return (
          latest !== null &&
          latest.id !== before?.id &&
          ["succeeded", "failed", "cancelled"].includes(latest.status)
        );
      },
      { timeout: 90_000, intervals: [500] },
    )
    .toBe(true);
  return latest as unknown as NonNullable<Latest>;
}

test.describe("ING-002 real pipeline (opt-in)", () => {
  test.skip(
    !enabled,
    "Set ING002_E2E_REAL=1 with ING002_E2E_API_PORT, ING002_E2E_SECRETS_FILE and ING002_E2E_CONTROL_URL",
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
        API_PORT: process.env.ING002_E2E_API_PORT,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "ignore", "ignore"],
    });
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

  test("unlocks, imports, rotates, disconnects and rebinds a private repository", async ({
    page,
  }) => {
    test.setTimeout(420_000);
    const secrets = readSecrets();
    const requestBodies: string[] = [];
    page.on("request", (request) => {
      const body = request.postData();
      if (body) requestBodies.push(body);
    });

    // Unlock with the scratch access key.
    await page.goto(`${baseUrl}/repositories`);
    await expect(page).toHaveURL(/\/unlock/);
    await page.getByLabel("Access key").fill(secrets.accessKey);
    await page.getByRole("button", { name: "Unlock" }).click();
    await expect(page).toHaveURL(`${baseUrl}/repositories`);

    // Add a connection; the API validates it against the (fake) GitHub API.
    await page.goto(`${baseUrl}/settings`);
    await addConnection(page, "Work", secrets.tokenA);
    await expect(
      connectionItem(page, "Work").getByText("Active", { exact: true }),
    ).toBeVisible();

    // Discover and import the private repository through the real worker and Git.
    await page.goto(`${baseUrl}/repositories`);
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Real private");
    await page.getByRole("button", { name: "Create project" }).click();
    await page.getByRole("radio", { name: "Private" }).click();
    await page.getByRole("button", { name: "Browse repositories" }).click();
    // The checkbox's name also holds the Private badge and the description.
    await page.getByRole("checkbox", { name: /^octo\/secret / }).check();
    await page.getByRole("button", { name: "Import 1 selected" }).click();
    await expect(page.getByText("Import queued")).toHaveCount(1);
    await page.getByRole("button", { name: "Close" }).first().click();
    await page.getByRole("link", { name: "octo/secret", exact: true }).click();
    const header = page.locator("section[aria-labelledby=repository-heading]");
    await expect(header.getByText("Ready", { exact: true })).toBeVisible({
      timeout: 90_000,
    });
    await expect(header.getByText("Private", { exact: true })).toBeVisible();
    const detailUrl = page.url();
    const repositoryId = detailUrl.split("/").pop()!;

    // Re-import with the same token.
    expect((await reimportAndWait(page, repositoryId)).status).toBe(
      "succeeded",
    );

    // GitHub revokes the first token: the import fails as a rejected credential and the
    // connection is marked; replacing the token recovers it.
    const rotated = await fetch(
      `${process.env.ING002_E2E_CONTROL_URL}/revoke-a`,
      {
        method: "POST",
      },
    );
    expect(rotated.status).toBe(204);
    const revoked = await reimportAndWait(page, repositoryId);
    expect([revoked.status, revoked.errorCode]).toEqual([
      "failed",
      "credential_invalid",
    ]);
    await expect(page.getByText("Last import failed")).toBeVisible();
    await page.goto(`${baseUrl}/settings`);
    await expect(
      connectionItem(page, "Work").getByText("Token rejected", { exact: true }),
    ).toBeVisible();
    await connectionItem(page, "Work")
      .getByRole("button", { name: "Replace token" })
      .click();
    await page
      .getByLabel("Fine-grained personal access token")
      .fill(secrets.tokenB);
    await page.getByRole("button", { name: "Replace token" }).last().click();
    await expectDialogClosed(page);
    await expect(
      connectionItem(page, "Work").getByText("Active", { exact: true }),
    ).toBeVisible();
    await page.goto(detailUrl);
    expect((await reimportAndWait(page, repositoryId)).status).toBe(
      "succeeded",
    );

    // Disconnect: the snapshot stays, the repository is shown without a connection, and it
    // is rebound to another connection after an access check, then re-imported.
    await page.goto(`${baseUrl}/settings`);
    await addConnection(page, "Backup", secrets.tokenB);
    await connectionItem(page, "Work")
      .getByRole("button", { name: "Disconnect" })
      .click();
    await page.getByLabel(/Type .* to confirm/).fill("Work");
    await page.getByRole("button", { name: "Disconnect" }).last().click();
    await expect(page.getByText("Work", { exact: true })).toHaveCount(0);
    await page.goto(detailUrl);
    await expect(
      page.getByText("This private repository has no connection"),
    ).toBeVisible();
    await expect(page.getByText(/Snapshot of main at/)).toBeVisible();
    await page
      .getByLabel("Connection")
      .selectOption({ label: "Backup (@octo)" });
    await page.getByRole("button", { name: "Use this connection" }).click();
    await expect(page.getByText("Imported through Backup")).toBeVisible();
    expect((await reimportAndWait(page, repositoryId)).status).toBe(
      "succeeded",
    );

    // Browser storage and page HTML never hold a token or the session secret.
    const session = (await page.context().cookies(baseUrl)).find(
      (cookie) => cookie.name === "revfolio_session",
    );
    expect(session?.httpOnly).toBe(true);
    const storage = await page.evaluate(async () => ({
      local: JSON.stringify({ ...localStorage }),
      session: JSON.stringify({ ...sessionStorage }),
      cookie: document.cookie,
      databases: (await indexedDB.databases?.())?.map((db) => db.name) ?? [],
      html: document.documentElement.outerHTML,
    }));
    const serialized = JSON.stringify(storage);
    for (const value of [secrets.tokenA, secrets.tokenB, session!.value])
      expect(serialized.includes(value)).toBe(false);
    expect(serialized.includes("github_pat_")).toBe(false);
    expect(storage.databases).toEqual([]);
    // R-01 on the real stack: the binding half is in this origin's storage, and the
    // cookie half alone is refused by Next.js and by Fastify directly.
    const binding = await page.evaluate(() =>
      window.localStorage.getItem("revfolio.sessionBinding"),
    );
    expect(binding).toMatch(/^[0-9a-f]{64}$/);
    const viaWeb = await page.request.get(`${baseUrl}/api/projects`, {
      headers: { cookie: `revfolio_session=${session!.value}` },
    });
    expect(viaWeb.status()).toBe(401);
    const direct = (headers: Record<string, string>) =>
      page.request.get(`http://127.0.0.1:${API_PORT}/projects`, {
        headers: { host: `127.0.0.1:${API_PORT}`, ...headers },
      });
    expect(
      (await direct({ "x-revfolio-session": session!.value })).status(),
    ).toBe(401);
    expect(
      (
        await direct({
          "x-revfolio-session": session!.value,
          "x-revfolio-binding": binding!,
        })
      ).status(),
    ).toBe(200);
    // Each token crossed the wire only in the request bodies that submitted it.
    expect(
      requestBodies.filter((body) => body.includes(secrets.tokenA)),
    ).toHaveLength(1);
    expect(
      requestBodies.filter((body) => body.includes(secrets.tokenB)),
    ).toHaveLength(2);
  });
});
