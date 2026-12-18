import { mkdirSync } from "node:fs";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import type { SystemStatusSnapshot } from "../../apps/web/lib/status-types";

// Routine runs must not overwrite the historical evidence in docs/design/reviews/UI-001.
const SCREENSHOT_DIR = path.resolve(
  process.cwd(),
  "test-results/ui-001-screenshots",
);

function buildSnapshot(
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

async function mockSystemStatus(
  page: import("@playwright/test").Page,
  snapshot: SystemStatusSnapshot,
  httpStatus = 200,
) {
  await page.route("**/api/system/status", async (route) => {
    await route.fulfill({
      status: httpStatus,
      contentType: "application/json",
      body: JSON.stringify(snapshot),
    });
  });
}

async function expectNoHorizontalOverflow(
  page: import("@playwright/test").Page,
) {
  const hasOverflow = await page.evaluate(() => {
    return (
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth
    );
  });
  expect(hasOverflow).toBe(false);
}

async function expectNoAxeViolations(page: import("@playwright/test").Page) {
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  expect(results.violations).toEqual([]);
}

test.describe("UI-001 Browser, Accessibility & Responsive Verification", () => {
  test.beforeAll(() => {
    mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });

  test("local favicon and SVG icon load cleanly without console or page errors", async ({
    page,
    request,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });

    await mockSystemStatus(page, buildSnapshot());
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Revfolio", level: 1 }),
    ).toBeVisible();

    const faviconRes = await request.get("/favicon.ico");
    expect(faviconRes.status()).toBe(200);
    expect(faviconRes.headers()["content-type"]).toContain("image/svg+xml");

    const iconRes = await request.get("/icon.svg");
    expect(iconRes.status()).toBe(200);
    expect(iconRes.headers()["content-type"]).toContain("image/svg+xml");

    expect(errors).toEqual([]);
  });

  test("desktop light/dark, sidebar collapse persistence, Coming next disclosure, and screenshots", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockSystemStatus(page, buildSnapshot());

    // 1. Overview Light
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await expect(page.getByText("Environment ready").first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "01-overview-desktop-light.png"),
      fullPage: true,
    });

    // Skip link keyboard check
    await page.keyboard.press("Tab");
    const skipLink = page.getByRole("link", { name: "Skip to main content" });
    await expect(skipLink).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();

    // 4. Expand Coming next disclosure
    const comingNext = page.getByRole("button", { name: "Coming next" });
    await comingNext.click();
    await expect(comingNext).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("Ask AI")).toBeVisible();
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "04-overview-coming-next-expanded.png"),
      fullPage: true,
    });

    // 2. Dark mode via header theme menu + persistence
    await page.getByRole("button", { name: /Appearance theme:/i }).click();
    await page.getByRole("menuitemradio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "02-overview-desktop-dark.png"),
      fullPage: true,
    });

    // 3. Collapse sidebar rail -> 56px and verify persistence on reload
    await page.getByRole("button", { name: "Collapse sidebar" }).click();
    const sidebar = page.locator("aside[aria-label='Workspace sidebar']");
    await expect(
      page.getByRole("button", { name: "Expand sidebar" }),
    ).toBeVisible();
    await expect(sidebar).toHaveCSS("width", "56px");
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "03-overview-sidebar-collapsed.png"),
      fullPage: true,
    });

    await page.reload();
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(sidebar).toHaveCSS("width", "56px");

    // 9. Settings page dark screenshot & WCAG check
    await page.goto("/settings");
    await expect(
      page.getByRole("heading", { name: "Settings", level: 1 }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "09-settings-desktop-dark.png"),
      fullPage: true,
    });
  });

  test("system status page states, accessibility and screenshots", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });

    // 5. All ready (light)
    await mockSystemStatus(page, buildSnapshot());
    await page.goto("/status");
    await expect(page.getByText("All local checks passed")).toBeVisible();
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "05-status-ready-light.png"),
      fullPage: true,
    });

    // 6. Core ready, optional AI offline (light)
    await page.unroute("**/api/system/status");
    await mockSystemStatus(
      page,
      buildSnapshot({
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
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "06-status-ai-offline-light.png"),
      fullPage: true,
    });

    // 8. API offline error state (light)
    await page.unroute("**/api/system/status");
    await mockSystemStatus(
      page,
      buildSnapshot({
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
    await page.getByRole("button", { name: /Refresh checks/i }).click();
    await expect(page.getByText("Local API process is offline")).toBeVisible();
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "08-status-api-offline-light.png"),
      fullPage: true,
    });

    // 7. Degraded core infrastructure (dark)
    await page.emulateMedia({ colorScheme: "dark" });
    await page.unroute("**/api/system/status");
    await mockSystemStatus(
      page,
      buildSnapshot({
        coreReady: false,
        aiReady: false,
        overallStatus: "unavailable",
        message:
          "One or more required local infrastructure checks are unavailable.",
        readiness: {
          status: "degraded",
          checks: {
            database: "unavailable",
            pgvector: "unavailable",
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
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "07-status-degraded-dark.png"),
      fullPage: true,
    });
  });

  test("responsive widths (1024px, 768px, 375px), mobile drawer focus and reduced motion", async ({
    page,
  }) => {
    await mockSystemStatus(page, buildSnapshot());
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });

    // 1024px laptop
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto("/");
    await expectNoHorizontalOverflow(page);

    // 768px tablet (screenshot #10)
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/");
    await expectNoHorizontalOverflow(page);
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "10-overview-tablet-768.png"),
      fullPage: true,
    });

    // 375px mobile drawer, Esc focus restoration, auto-close on navigation (screenshot #11)
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await expectNoHorizontalOverflow(page);

    const menuTrigger = page.getByRole("button", {
      name: "Open navigation menu",
    });
    await menuTrigger.click();
    const drawer = page.getByRole("dialog");
    await expect(drawer).toBeVisible();
    await expectNoAxeViolations(page);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, "11-mobile-drawer-375.png"),
      fullPage: false,
    });

    // Escape closes drawer and restores focus to trigger
    await page.keyboard.press("Escape");
    await expect(drawer).not.toBeVisible();
    await expect(menuTrigger).toBeFocused();

    // Navigating inside drawer closes drawer automatically
    await menuTrigger.click();
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: "System status" }).click();
    await expect(page).toHaveURL(/\/status$/);
    await expect(drawer).not.toBeVisible();
  });

  test("renders honest 404 NotFound page for nonexistent routes", async ({
    page,
  }) => {
    await mockSystemStatus(page, buildSnapshot());
    await page.goto("/nonexistent-route");
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });
});
