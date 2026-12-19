import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { createApp, type ReadinessResponse } from "../../apps/api/src/app";
import type { SystemStatusSnapshot } from "../../apps/web/lib/status-types";
import {
  measureContrast,
  type ContrastResult,
  type ContrastSpec,
} from "./contrast";

/** A developer's API_ORIGIN would take precedence over the fixture API_PORT. */
function withoutApiOrigin(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.API_ORIGIN;
  return env;
}

// Routine runs must not overwrite the historical evidence in docs/design/reviews/UI-001/formal.
const FORMAL_DIR = path.resolve(
  process.cwd(),
  "test-results/ui-001-formal-screenshots",
);

function snapshot(
  overrides: Partial<SystemStatusSnapshot> = {},
): SystemStatusSnapshot {
  return {
    checkedAt: new Date().toISOString(),
    apiProcess: "available",
    coreReady: true,
    aiReady: true,
    overallStatus: "available",
    reason: "none",
    message: "All required infrastructure and optional local AI checks passed.",
    health: { status: "ok" },
    readiness: {
      status: "ready",
      checks: {
        database: "ready",
        pgvector: "ready",
        queue: "ready",
        storage: "ready",
        worker: "ready",
        ollama: "available",
        chatModel: "available",
        embeddingModel: "available",
      },
    },
    ...overrides,
  };
}

async function mockStatus(
  page: import("@playwright/test").Page,
  data: SystemStatusSnapshot,
  statusCode = 200,
) {
  await page.unroute("**/api/system/status");
  await page.route("**/api/system/status", async (route) => {
    await route.fulfill({
      status: statusCode,
      contentType: "application/json",
      body: JSON.stringify(data),
    });
  });
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate ephemeral port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function checkAxeAndStructure(
  page: import("@playwright/test").Page,
  label: string,
  recordedViolations?: Array<{ label: string; violations: unknown[] }>,
) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  if (recordedViolations) {
    if (results.violations.length > 0) {
      recordedViolations.push({ label, violations: results.violations });
    }
  } else {
    expect(
      results.violations,
      `Axe violations in ${label}: ${JSON.stringify(results.violations)}`,
    ).toEqual([]);
  }

  const meta = await page.evaluate(() => {
    const htmlLang = document.documentElement.getAttribute("lang");
    const h1Count = document.querySelectorAll("h1").length;
    const mainCount = document.querySelectorAll("main").length;
    const navCount = document.querySelectorAll("nav").length;
    const overflow =
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth;
    return {
      htmlLang,
      h1Count,
      mainCount,
      navCount,
      overflow,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });

  expect(meta.htmlLang, `${label} lang`).toBe("en");
  expect(meta.h1Count, `${label} single h1`).toBe(1);
  expect(meta.mainCount, `${label} main landmark`).toBe(1);
  expect(meta.navCount, `${label} nav landmarks`).toBeGreaterThanOrEqual(2);
  expect(
    meta.overflow,
    `${label} overflow (${meta.scrollWidth} > ${meta.clientWidth})`,
  ).toBe(false);
}

test.describe("UI-001 Formal Verification, Contrast, Live API & Screenshots", () => {
  test.beforeAll(() => {
    mkdirSync(FORMAL_DIR, { recursive: true });
  });

  test("measures computed WCAG contrast ratios on live browser styles (Light & Dark)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const all: ContrastResult[] = [];

    // Collect both palettes before asserting so one failure cannot hide the other theme.
    for (const theme of ["light", "dark"] as const) {
      await mockStatus(page, snapshot());
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/");
      await expect(page.getByText("Environment ready").first()).toBeVisible();
      const overview: ContrastSpec[] = [
        // ING-001: the overview's primary action is now "Import a repository".
        {
          name: "primaryButtonText",
          selector: 'a[href="/repositories"].bg-primary',
        },
        {
          name: "outlineButtonText",
          selector: 'a[href="/settings"].border-input',
        },
        {
          name: "outlineButtonBorder",
          selector: 'a[href="/settings"].border-input',
          kind: "non-text",
        },
        { name: "activeNavText", selector: 'a[aria-current="page"]' },
        {
          name: "inactiveNavText",
          selector: 'nav[aria-label="Primary navigation"] a[href="/status"]',
        },
        { name: "headingText", selector: "#overview-heading" },
        { name: "taglineText", selector: "p.text-primary-text" },
        { name: "mutedBodyText", selector: "p.text-muted-foreground" },
      ];
      all.push(
        ...(await page.evaluate(measureContrast, overview)).map((r) => ({
          ...r,
          name: `${theme} overview ${r.name}`,
        })),
      );

      await mockStatus(
        page,
        snapshot({
          coreReady: false,
          aiReady: false,
          overallStatus: "unavailable",
          readiness: {
            status: "degraded",
            checks: {
              database: "unavailable",
              pgvector: "ready",
              queue: "ready",
              storage: "ready",
              worker: "unavailable",
              ollama: "unavailable",
              chatModel: "unknown",
              embeddingModel: "unknown",
            },
          },
        }),
      );
      await page.goto("/status");
      await expect(
        page.getByText("Required infrastructure attention needed"),
      ).toBeVisible();
      const status: ContrastSpec[] = [
        "available",
        "unavailable",
        "degraded",
        "unknown",
        "not_configured",
      ].map((state) => ({
        name: `badge_${state}`,
        selector: `[data-status="${state}"]`,
        all: true,
        ...(state === "unknown"
          ? {
              inapplicableIfMissing:
                "A verified readiness snapshot reports every capability; unknown badges are measured in the unverified states of ui-001-remediation.spec.ts.",
            }
          : {}),
      }));
      status.push({
        name: "destructiveAlertTitle",
        selector: '[role="alert"] p',
      });
      all.push(
        ...(await page.evaluate(measureContrast, status)).map((r) => ({
          ...r,
          name: `${theme} status ${r.name}`,
        })),
      );
    }

    console.log("CONTRAST_RESULTS=" + JSON.stringify(all));
    expect(all.length).toBeGreaterThan(20);
    expect(
      all.filter((r) => !r.pass),
      "every expected element is present, measurable and above its threshold",
    ).toEqual([]);
  });

  test("captures full formal screenshot matrix, keyboard traversal, theme parity, and 320px reflow", async ({
    page,
  }) => {
    const recordedViolations: Array<{ label: string; violations: unknown[] }> =
      [];
    const externalUrls: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (
        !url.startsWith("http://127.0.0.1") &&
        !url.startsWith("data:") &&
        !url.startsWith("blob:")
      ) {
        externalUrls.push(url);
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await mockStatus(page, snapshot());

    // 1. Desktop Overview Light
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await expect(page.getByText("Environment ready").first()).toBeVisible();
    await checkAxeAndStructure(page, "desktop-overview-light");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "01-desktop-overview-light.png"),
      fullPage: true,
    });

    // Malformed localStorage resilience
    await page.evaluate(() => {
      window.localStorage.setItem("theme", "invalid-mode");
      window.localStorage.setItem("revfolio-sidebar-collapsed", "not-bool");
    });
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Revfolio", level: 1 }),
    ).toBeVisible();
    await page.evaluate(() => {
      window.localStorage.removeItem("theme");
      window.localStorage.removeItem("revfolio-sidebar-collapsed");
    });

    // Keyboard-only disclosure + navigation check
    const disclosure = page.getByRole("button", { name: "Coming next" });
    await disclosure.focus();
    await page.keyboard.press("Enter");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await checkAxeAndStructure(
      page,
      "desktop-coming-next-expanded",
      recordedViolations,
    );
    await page.screenshot({
      path: path.join(FORMAL_DIR, "08-desktop-coming-next-expanded.png"),
      fullPage: true,
    });

    // 2. Desktop Overview Dark via OS system change
    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await checkAxeAndStructure(page, "desktop-overview-dark");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "02-desktop-overview-dark.png"),
      fullPage: true,
    });

    // 7. Collapsed sidebar dark
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const sidebar = page.locator("aside[aria-label='Workspace sidebar']");
    await expect(sidebar).toHaveCSS("width", "56px");
    await checkAxeAndStructure(page, "desktop-sidebar-collapsed");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "07-desktop-sidebar-collapsed.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect(sidebar).toHaveCSS("width", "240px");

    // 5 & 6. Settings Light & Dark
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/settings");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await checkAxeAndStructure(page, "desktop-settings-light");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "05-desktop-settings-light.png"),
      fullPage: true,
    });

    await page.getByRole("radio", { name: /Dark/i }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await checkAxeAndStructure(page, "desktop-settings-dark");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "06-desktop-settings-dark.png"),
      fullPage: true,
    });

    // Reset back to System for responsive checks
    await page.getByRole("radio", { name: /System/i }).click();

    // 3 & 4. System Status Ready Light & Dark
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/status");
    await expect(page.getByText("All local checks passed")).toBeVisible();
    await checkAxeAndStructure(page, "desktop-status-ready-light");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "03-desktop-status-ready-light.png"),
      fullPage: true,
    });

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveClass(/dark/);
    await checkAxeAndStructure(page, "desktop-status-ready-dark");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "04-desktop-status-ready-dark.png"),
      fullPage: true,
    });

    // 9. Required infrastructure unavailable (Dark)
    await mockStatus(
      page,
      snapshot({
        coreReady: false,
        aiReady: false,
        overallStatus: "unavailable",
        message: "PostgreSQL and worker readiness failed.",
        readiness: {
          status: "degraded",
          checks: {
            database: "unavailable",
            pgvector: "unavailable",
            queue: "unavailable",
            storage: "unavailable",
            worker: "unavailable",
            ollama: "unavailable",
            chatModel: "unknown",
            embeddingModel: "unknown",
          },
        },
      }),
    );
    await page.getByRole("button", { name: /Refresh checks/i }).click();
    await expect(
      page.getByText("Required infrastructure attention needed"),
    ).toBeVisible();
    await checkAxeAndStructure(page, "desktop-status-required-down");
    await page.screenshot({
      path: path.join(
        FORMAL_DIR,
        "09-desktop-status-required-unavailable-dark.png",
      ),
      fullPage: true,
    });

    // 10. Optional Ollama unavailable (Light)
    await page.emulateMedia({ colorScheme: "light" });
    await mockStatus(
      page,
      snapshot({
        aiReady: false,
        readiness: {
          status: "ready",
          checks: {
            database: "ready",
            pgvector: "ready",
            queue: "ready",
            storage: "ready",
            worker: "ready",
            ollama: "unavailable",
            chatModel: "unknown",
            embeddingModel: "unknown",
          },
        },
      }),
    );
    await page.getByRole("button", { name: /Refresh checks/i }).click();
    await expect(
      page.getByText("Core workspace ready · Optional AI unavailable"),
    ).toBeVisible();
    await checkAxeAndStructure(page, "desktop-status-ollama-down");
    await page.screenshot({
      path: path.join(
        FORMAL_DIR,
        "10-desktop-status-ollama-unavailable-light.png",
      ),
      fullPage: true,
    });

    // 12. Stale status (failed refresh retains last snapshot marked stale)
    await page.unroute("**/api/system/status");
    await page.route("**/api/system/status", async (route) => {
      await route.abort("failed");
    });
    await page.getByRole("button", { name: /Refresh checks/i }).click();
    await expect(page.getByText("Displayed status may be stale")).toBeVisible();
    await checkAxeAndStructure(page, "desktop-status-stale");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "12-desktop-status-stale-light.png"),
      fullPage: true,
    });

    // 11. API offline (Fresh load with 503 unreachable snapshot)
    await mockStatus(
      page,
      snapshot({
        apiProcess: "unavailable",
        coreReady: false,
        aiReady: false,
        overallStatus: "unavailable",
        reason: "unreachable",
        message: "Local API process is not reachable.",
        health: null,
        readiness: null,
      }),
      503,
    );
    await page.goto("/status");
    await expect(page.getByText("Local API process is offline")).toBeVisible();
    await checkAxeAndStructure(page, "desktop-status-api-offline");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "11-desktop-status-api-offline-light.png"),
      fullPage: true,
    });

    // Restore healthy snapshot for responsive matrix
    await mockStatus(page, snapshot());

    // 13. Tablet 768px
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/");
    await checkAxeAndStructure(page, "tablet-768");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "13-tablet-overview-768.png"),
      fullPage: true,
    });

    // 14, 15, 16, 17. Mobile 375px across all routes + drawer
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await checkAxeAndStructure(page, "mobile-overview-375");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "14-mobile-overview-375.png"),
      fullPage: true,
    });

    await page.goto("/status");
    await checkAxeAndStructure(page, "mobile-status-375");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "15-mobile-status-375.png"),
      fullPage: true,
    });

    await page.emulateMedia({ colorScheme: "dark" });
    await page.goto("/settings");
    await checkAxeAndStructure(page, "mobile-settings-375");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "16-mobile-settings-375.png"),
      fullPage: true,
    });

    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await page.getByRole("button", { name: "Open navigation menu" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await checkAxeAndStructure(page, "mobile-drawer-375");
    await page.screenshot({
      path: path.join(FORMAL_DIR, "17-mobile-drawer-375.png"),
      fullPage: false,
    });
    await page.keyboard.press("Escape");

    // 320px narrow reflow check on all routes
    await page.setViewportSize({ width: 320, height: 568 });
    for (const route of ["/", "/status", "/settings"]) {
      await page.goto(route);
      await checkAxeAndStructure(
        page,
        `reflow-320-${route}`,
        recordedViolations,
      );
    }

    expect(externalUrls).toEqual([]);
    console.log(
      "AXE_VIOLATIONS_RECORDED=" + JSON.stringify(recordedViolations),
    );
    expect(recordedViolations).toEqual([]);
  });

  test("verifies live Next.js -> Fastify createApp HTTP roundtrip without mocking", async ({
    browser,
  }) => {
    let readinessState: ReadinessResponse = {
      status: "ready",
      checks: {
        database: "ready",
        pgvector: "ready",
        queue: "ready",
        storage: "ready",
        worker: "ready",
        ollama: "available",
        chatModel: "available",
        embeddingModel: "available",
      },
    };

    const api = createApp({
      readiness: async () => readinessState,
    });
    const apiAddr = await api.listen({ host: "127.0.0.1", port: 0 });
    const apiPort = new URL(apiAddr).port;
    const webPort = await getFreePort();

    const webProc = spawn("node", ["scripts/web.mjs", "start"], {
      cwd: process.cwd(),
      env: {
        ...withoutApiOrigin(),
        WEB_PORT: String(webPort),
        API_PORT: String(apiPort),
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const baseUrl = `http://127.0.0.1:${webPort}`;
    try {
      // Wait for real Next server readiness
      let serverReady = false;
      for (let i = 0; i < 40 && !serverReady; i++) {
        try {
          serverReady = (await fetch(`${baseUrl}/`)).ok;
        } catch {
          // Not listening yet.
        }
        if (!serverReady) await new Promise((r) => setTimeout(r, 150));
      }
      expect(serverReady, "Next server did not become ready").toBe(true);

      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      const page = await context.newPage();

      // Observe browser network requests — ONLY same-origin loopback webPort!
      const nonLocalOriginRequests: string[] = [];
      page.on("request", (req) => {
        const u = req.url();
        if (
          !u.startsWith(baseUrl) &&
          !u.startsWith("data:") &&
          !u.startsWith("blob:")
        ) {
          nonLocalOriginRequests.push(u);
        }
      });

      await page.goto(`${baseUrl}/status`);
      await expect(page.getByText("All local checks passed")).toBeVisible();
      await page.screenshot({
        path: path.join(FORMAL_DIR, "18-live-fastify-status-1440.png"),
        fullPage: true,
      });

      // Transition live Fastify to degraded core (503) and verify browser refresh picks it up
      readinessState = {
        status: "degraded",
        checks: {
          database: "unavailable",
          pgvector: "unavailable",
          queue: "ready",
          storage: "ready",
          worker: "ready",
          ollama: "unavailable",
          chatModel: "unknown",
          embeddingModel: "unknown",
        },
      };
      await page.getByRole("button", { name: /Refresh checks/i }).click();
      await expect(
        page.getByText("Required infrastructure attention needed"),
      ).toBeVisible();

      // Recover back to core ready (Ollama still offline)
      readinessState = {
        status: "ready",
        checks: {
          database: "ready",
          pgvector: "ready",
          queue: "ready",
          storage: "ready",
          worker: "ready",
          ollama: "unavailable",
          chatModel: "unknown",
          embeddingModel: "unknown",
        },
      };
      await page.getByRole("button", { name: /Refresh checks/i }).click();
      await expect(
        page.getByText("Core workspace ready · Optional AI unavailable"),
      ).toBeVisible();

      expect(nonLocalOriginRequests).toEqual([]);
      await context.close();
    } finally {
      webProc.kill("SIGTERM");
      await api.close();
    }
  });
});
