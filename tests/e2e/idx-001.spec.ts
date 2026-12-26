import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { createApp } from "../../apps/api/src/app";
import { createLineCollector } from "../../apps/api/src/source-reader";
import type { IndexApiStore } from "../../apps/api/src/index-routes";
import { createMemoryStore } from "./memory-store";
import {
  TEST_SESSION_BINDING,
  TEST_SESSION_COOKIE,
  testAuth,
} from "../helpers/test-auth";

/**
 * IDX-001 end-to-end in the browser: index status, symbol search and the source view through
 * the built Next.js app and the real Fastify routes, over in-memory stores. PostgreSQL, Git
 * and the parser process are covered by tests/idx001-pipeline.test.ts.
 */

const INDEX = randomUUID();
const HOSTILE =
  '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>';
const SOURCE = [
  HOSTILE,
  "if (admin\u202e) {}",
  ...Array.from(
    { length: 2_500 },
    (_, at) => `const line${at + 3} = ${at + 3};`,
  ),
].join("\n");

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function expectNoAxeViolations(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe("IDX-001 code index and source view", () => {
  let api: ReturnType<typeof createApp>;
  let web: ReturnType<typeof spawn>;
  let baseUrl: string;
  let repositoryId: string;
  let snapshotId: string;
  let status: "ready" | "running" | "cancelled" = "ready";
  let current = true;
  let gone = false;
  let shown = SOURCE;

  test.beforeAll(async () => {
    const memory = createMemoryStore();
    const project = (await memory.store.createProject("Index")) as unknown as {
      project: { id: string };
    };
    const created = (await memory.store.createRepositoryWithImport({
      projectId: project.project.id,
      owner: "octo",
      name: "indexed",
      nameKey: "indexed",
      canonicalUrl: "https://github.com/octo/indexed.git",
      maxAttempts: 3,
    } as never)) as unknown as { repositoryId: string };
    repositoryId = created.repositoryId;
    memory.completeImports();
    snapshotId = (await memory.store.getRepository(repositoryId))!
      .currentSnapshot!.id;
    const summary = () => ({
      id: INDEX,
      snapshotId,
      indexerVersion: 1,
      status,
      phase: status === "running" ? "indexing" : "done",
      filesTotal: 40,
      filesDone: status === "ready" ? 40 : 10,
      filesReused: 0,
      filesParsed: 38,
      filesPartial: 1,
      filesFallback: 1,
      symbolCount: 120,
      chunkCount: 60,
      attempt: 1,
      maxAttempts: 3,
      errorCode: null,
      requestedAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
    });
    const symbols = [
      {
        name: "line100",
        startLine: 100,
        endLine: 100,
        kind: "constant",
        uncertain: false,
      },
      {
        name: "line2400",
        startLine: 2_400,
        endLine: 2_401,
        kind: "function",
        uncertain: true,
      },
    ];
    const store = {
      getRepositoryIndex: async () => ({
        snapshotId,
        latest: summary(),
        ready: status === "ready" ? summary() : null,
      }),
      getIndexLanguages: async () => [
        {
          grammar: "typescript",
          status: "parsed",
          reason: null,
          files: 39,
          symbols: 120,
        },
        {
          grammar: null,
          status: "fallback",
          reason: "unsupported_language",
          files: 1,
          symbols: 0,
        },
      ],
      requestIndex: async () => {
        status = "running";
        return { ok: true, indexId: INDEX };
      },
      markIndexEnqueued: async () => undefined,
      requestIndexCancel: async () => {
        status = "cancelled";
        return "cancelled";
      },
      searchSymbols: async (_id: string, options: { prefix: string }) => ({
        ok: true,
        snapshotId,
        indexId: INDEX,
        indexerVersion: 1,
        symbols: symbols
          .filter((symbol) => symbol.name.startsWith(options.prefix))
          .map((symbol) => ({
            ...symbol,
            ordinal: symbol.startLine,
            qualifiedName: symbol.name,
            signature: "",
            exported: null,
            file: { ordinal: 0, path: "src/index.ts", status: "partial" },
            language: "typescript",
          })),
        next: null,
      }),
      getSnapshotFile: async (
        _id: string,
        requested: string,
        ordinal: number,
      ) =>
        gone || requested !== snapshotId
          ? { ok: false, reason: "gone" }
          : ordinal !== 0
            ? { ok: false, reason: "excluded" }
            : {
                ok: true,
                current,
                snapshot: {
                  id: snapshotId,
                  storageId: "hidden",
                  commitSha: "c".repeat(40),
                  refName: "main",
                  treeSha: null,
                  publishedAt: null,
                },
                file: {
                  ordinal,
                  path: "src/index.ts",
                  language: "typescript",
                  sizeBytes: SOURCE.length,
                  objectSha: "a".repeat(40),
                },
              },
      getFileAnalysis: async () => ({
        indexerVersion: 1,
        grammar: "typescript",
        status: "partial",
        reason: null,
        lineCount: 2_502,
        chunkCount: 9,
        symbolTotal: 2,
        moduleRefTotal: 1,
        symbols: symbols.map((symbol, ordinal) => ({
          ...symbol,
          ordinal,
          parent: null,
          qualifiedName: symbol.name,
          signature: symbol.name,
          exported: true,
        })),
        moduleRefs: [
          {
            kind: "import",
            module: "./x",
            names: [],
            isDefault: false,
            isNamespace: false,
            typeOnly: false,
            startLine: 3,
            endLine: 3,
          },
        ],
      }),
    } as unknown as IndexApiStore;
    api = createApp({
      auth: testAuth(),
      repositories: {
        store: memory.store,
        jobs: { sendImport: async () => 0, sendDelete: async () => 0 },
        maxAttempts: 3,
      },
      index: {
        store,
        jobs: { sendIndex: async () => 0 },
        source: {
          readLines: async ({ from, to }) => {
            const collector = createLineCollector(from, to);
            if (!collector.push(Buffer.from(shown))) collector.end();
            return collector.result();
          },
        },
        indexerVersion: 1,
        maxAttempts: 3,
      },
    });
    const apiPort = new URL(await api.listen({ host: "127.0.0.1", port: 0 }))
      .port;
    const webPort = await freePort();
    baseUrl = `http://127.0.0.1:${webPort}`;
    const env = { ...process.env };
    delete env.API_ORIGIN;
    web = spawn("node", ["scripts/web.mjs", "start"], {
      env: {
        ...env,
        WEB_PORT: String(webPort),
        API_PORT: apiPort,
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: "ignore",
    });
    await expect
      .poll(async () => (await fetch(`${baseUrl}/`).catch(() => null))?.ok, {
        timeout: 20_000,
      })
      .toBe(true);
  });
  test.afterAll(async () => {
    web?.kill("SIGTERM");
    await api?.close();
  });
  test.beforeEach(async ({ page, context }) => {
    status = "ready";
    current = true;
    gone = false;
    shown = SOURCE;
    await context.addCookies([
      {
        name: "revfolio_session",
        value: TEST_SESSION_COOKIE,
        url: baseUrl,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    await page.addInitScript(
      (binding) =>
        window.localStorage.setItem("revfolio.sessionBinding", binding),
      TEST_SESSION_BINDING,
    );
  });

  for (const colorScheme of ["light", "dark"] as const)
    test(`browses from search to source by keyboard (${colorScheme})`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.goto(`${baseUrl}/repositories/${repositoryId}`);
      await expect(
        page.getByText("120 symbols in 39 of 40 files."),
      ).toBeVisible();
      await expectNoAxeViolations(page);

      const search = page.getByLabel("Name", { exact: true });
      await search.focus();
      await page.keyboard.type("line24");
      const result = page.getByRole("link", { name: "line2400" });
      await expect(result).toBeVisible();
      await expect(page.getByRole("link", { name: "line100" })).toBeHidden();
      for (let press = 0; press < 6; press += 1) {
        if (
          await result.evaluate((element) => element === document.activeElement)
        )
          break;
        await page.keyboard.press("Tab");
      }
      await expect(result).toBeFocused();
      await page.keyboard.press("Enter");

      await expect(page).toHaveURL(
        `${baseUrl}/repositories/${repositoryId}/files/${snapshotId}/0#L2400-L2401`,
      );
      await expect(page.locator("#L2400")).toBeInViewport();
      await expect(page.locator("#L2400")).toHaveAttribute("data-selected");
      await expect(page.getByText("Approximate lines")).toBeVisible();
      await expect(page.locator("#L2400 code")).toHaveText(
        "const line2400 = 2400;",
      );
      await expectNoAxeViolations(page);
      const source = page.getByRole("region", { name: "Source code" });
      await source.focus();
      await expect(source).toBeFocused();
      await page.getByLabel("Go to line").fill("1");
      await page.keyboard.press("Enter");
      await expect(page.locator("#L1 code")).toHaveText(HOSTILE);
      await expect(page.locator("#L2 code")).toHaveText(
        "if (admin\\u{202e}) {}",
      );
      expect(await page.evaluate(() => "__pwned" in window)).toBe(false);
      await expect(source.locator("img, script")).toHaveCount(0);
      await expectNoAxeViolations(page);
    });

  test("opens included files from the list, and no others", async ({
    page,
  }) => {
    await page.goto(`${baseUrl}/repositories/${repositoryId}`);
    await expect(page.getByRole("cell", { name: ".env" })).toBeVisible();
    await expect(page.getByRole("link", { name: ".env" })).toHaveCount(0);
    await page.getByRole("link", { name: "src/index.ts" }).click();
    await expect(
      page.getByRole("heading", { name: "src/index.ts" }),
    ).toBeVisible();
    await expect(page.getByText("Current import")).toBeVisible();
  });

  test("keeps a link to its revision after a re-import, until it is gone", async ({
    page,
  }) => {
    const link = `${baseUrl}/repositories/${repositoryId}/files/${snapshotId}/0#L100`;
    current = false;
    await page.goto(link);
    await expect(
      page.getByText("This is not the current import"),
    ).toBeVisible();
    await expect(page.locator("#L100")).toBeInViewport();
    await expectNoAxeViolations(page);
    gone = true;
    await page.reload();
    await expect(
      page.getByText("This revision is no longer stored"),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Source code" })).toHaveCount(
      0,
    );
    await expectNoAxeViolations(page);
  });

  test("keeps the keyboard focus while more lines are loaded", async ({
    page,
  }) => {
    await page.goto(
      `${baseUrl}/repositories/${repositoryId}/files/${snapshotId}/0`,
    );
    const more = page.getByRole("button", { name: "Load more lines" });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#L2000")).toBeAttached();
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    // Nothing more to load: the focus goes to the first new line.
    await expect(more).toHaveCount(0);
    await expect(page.locator("#L2001 a")).toBeFocused();
  });

  // Review finding C-03: each of these used to freeze the page for half a minute.
  for (const [name, line] of [
    ["text that keeps changing its direction", "\u05d01".repeat(170_000)],
    [
      "changes of direction between hidden characters",
      `${"\u05d01".repeat(999)}\u200b`.repeat(99),
    ],
    ["the last right-to-left character", "\ufefd1".repeat(170_000)],
    ["one run of hidden characters", `a${"\u200b".repeat(170_000)}`],
    ["hidden characters between others", "a\u200b".repeat(100_000)],
    [
      "hidden characters in every line",
      `${"a\u200b".repeat(60)}\n`.repeat(1_000),
    ],
  ] as const)
    test(`shows ${name} without freezing`, async ({ page }) => {
      shown = `${line}\nlast\n`;
      const started = Date.now();
      await page.goto(
        `${baseUrl}/repositories/${repositoryId}/files/${snapshotId}/0`,
      );
      await expect(page.locator("#L1 code")).toContainText(
        line.startsWith("a") ? "\\u{200b}" : line.slice(0, 2),
      );
      // The page still answers.
      await page.getByLabel("Go to line").fill("1");
      expect(await page.evaluate(() => 1 + 1)).toBe(2);
      expect(Date.now() - started).toBeLessThan(8_000);
    });

  test("shows progress, cancels, and fits a small screen", async ({ page }) => {
    status = "running";
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto(`${baseUrl}/repositories/${repositoryId}`);
    await expect(
      page.getByRole("progressbar", { name: /Index progress/ }),
    ).toHaveAttribute("aria-valuenow", "25");
    await expectNoAxeViolations(page);
    await page.getByRole("button", { name: "Cancel indexing" }).click();
    await expect(page.getByText(/Indexing was cancelled/)).toBeVisible();
    await page.goto(
      `${baseUrl}/repositories/${repositoryId}/files/${snapshotId}/0`,
    );
    await expect(page.locator("#L1")).toBeVisible();
    const overflow = await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
