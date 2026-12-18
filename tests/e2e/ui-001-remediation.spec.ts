import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type {
  ReadinessChecks,
  SystemStatusSnapshot,
} from "../../apps/web/lib/status-types";
import { PLANNED_CAPABILITIES } from "../../apps/web/lib/navigation";
import {
  convertColor,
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

/**
 * UI-001 Phase 03.6 remediation regressions: F-002/F-007 status semantics in the browser,
 * F-003 responsive modal lifecycle, F-004 planned-label contrast, F-005 contrast measurement,
 * keyboard, touch-target, reflow and zoom checks. Screenshots are written to the evidence
 * directory only when UI_001_EVIDENCE_DIR is set; routine runs write to test-results/.
 */
const SHOT_DIR = path.resolve(
  process.cwd(),
  process.env.UI_001_EVIDENCE_DIR ?? "test-results/ui-001-remediation",
);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const READY: ReadinessChecks = {
  database: "ready",
  pgvector: "ready",
  queue: "ready",
  storage: "ready",
  worker: "ready",
  ollama: "available",
  chatModel: "available",
  embeddingModel: "available",
};
const AI_OFFLINE: Partial<ReadinessChecks> = {
  ollama: "unavailable",
  chatModel: "unknown",
  embeddingModel: "unknown",
};

/** Builds a snapshot that satisfies the normalized contract invariants. */
function verified(overrides: Partial<ReadinessChecks> = {}) {
  const checks = { ...READY, ...overrides };
  const coreReady = (
    ["database", "pgvector", "queue", "storage"] as const
  ).every((key) => checks[key] === "ready");
  const aiReady =
    checks.ollama === "available" &&
    checks.chatModel === "available" &&
    checks.embeddingModel === "available";
  return {
    checkedAt: new Date().toISOString(),
    apiProcess: "available",
    coreReady,
    aiReady,
    overallStatus: !coreReady
      ? "unavailable"
      : checks.worker !== "ready"
        ? "degraded"
        : "available",
    reason: "none",
    message: "Mocked verified snapshot.",
    health: { status: "ok" },
    readiness: { status: coreReady ? "ready" : "degraded", checks },
  } satisfies SystemStatusSnapshot;
}

function unverified(
  reason: Exclude<SystemStatusSnapshot["reason"], "none">,
  apiProcess: "available" | "unavailable" = "available",
): SystemStatusSnapshot {
  return {
    checkedAt: new Date().toISOString(),
    apiProcess,
    coreReady: false,
    aiReady: false,
    overallStatus: reason === "unreachable" ? "unavailable" : "unknown",
    reason,
    message:
      reason === "inconsistent_response"
        ? "The local API returned contradictory readiness evidence. Current capability status is unverified."
        : reason === "unreachable"
          ? "Local API process is not reachable."
          : "Local API health responded, but readiness checks returned an invalid response. Current status is unverified.",
    health: apiProcess === "available" ? { status: "ok" } : null,
    readiness: null,
  };
}

async function mockStatus(page: Page, data: SystemStatusSnapshot, code = 200) {
  await page.unroute("**/api/system/status");
  await page.route("**/api/system/status", (route) =>
    route.fulfill({
      status: code,
      contentType: "application/json",
      body: JSON.stringify(data),
    }),
  );
}

function measure(page: Page, specs: ContrastSpec[]) {
  return page.evaluate(measureContrast, specs);
}

async function shot(page: Page, name: string, fullPage = true) {
  mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage });
}

async function axeViolations(page: Page, label: string) {
  const results = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  return results.violations.map((v) => ({
    label,
    id: v.id,
    nodes: v.nodes.map((n) => n.target.join(" ")),
  }));
}

async function headerLabel(page: Page) {
  const link = page.locator('header a[href="/status"]');
  return (await link.getAttribute("aria-label")) ?? "";
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") return reject(new Error("port"));
      srv.close(() => resolve(addr.port));
    });
  });
}

async function tabTo(page: Page, predicate: string, limit = 60) {
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press("Tab");
    if (await page.evaluate(predicate)) return true;
  }
  return false;
}

/** Asserts the desktop layout is interactive and no modal state remains. */
async function expectDesktopInteractive(page: Page) {
  // Count dialogs in the DOM, not only visible ones: display:none content must not pass.
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  // The media-query change and React re-render are asynchronous; allow them to settle.
  await expect(async () => {
    expect(await desktopState(page)).toMatchObject({
      hitInsideMain: true,
      hiddenAncestors: [],
      ariaHiddenCount: 0,
      scrollLocked: false,
      overlays: 0,
      activeVisible: true,
      activeInSidebar: true,
    });
  }).toPass({ timeout: 2_000 });
  const state = await desktopState(page);
  expect(state.bodyPointerEvents).not.toBe("none");
  expect(state.bodyOverflow).not.toBe("hidden");
}

function desktopState(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main")!;
    const rect = main.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      Math.min(rect.top + 40, window.innerHeight - 5),
    );
    const hiddenAncestors: string[] = [];
    for (let el: Element | null = main; el; el = el.parentElement) {
      if (el.getAttribute("aria-hidden") === "true" || el.hasAttribute("inert"))
        hiddenAncestors.push(el.tagName);
    }
    const active = document.activeElement as HTMLElement | null;
    return {
      hitInsideMain: Boolean(hit && main.contains(hit)),
      hiddenAncestors,
      ariaHiddenCount: document.querySelectorAll('[data-aria-hidden="true"]')
        .length,
      bodyPointerEvents: getComputedStyle(document.body).pointerEvents,
      bodyOverflow: getComputedStyle(document.body).overflow,
      scrollLocked: document.body.hasAttribute("data-scroll-locked"),
      overlays: document.querySelectorAll("[data-radix-portal], .fixed.inset-0")
        .length,
      activeVisible: Boolean(
        active &&
        active !== document.body &&
        active.getClientRects().length > 0 &&
        getComputedStyle(active).visibility !== "hidden",
      ),
      activeInSidebar: Boolean(
        active?.closest('aside[aria-label="Workspace sidebar"]'),
      ),
    };
  });
}

test.describe("UI-001 Phase 03.6 remediation", () => {
  test("F-005 contrast helper reproduces reference values and rejects unmeasurable paint", async ({
    page,
  }) => {
    await page.setContent(`
      <html style="background:#ffffff"><body style="margin:0">
        <div style="background:#fff"><span id="bw" style="color:#000">Black on white</span></div>
        <div style="background:#777"><span id="same" style="color:#777">Same</span></div>
        <div style="background:#fff"><span id="alpha" style="color:rgb(0 0 0 / 0.5)">Alpha</span></div>
        <div style="background:#fff"><span id="opacity" style="color:#000;opacity:0.5">Opacity</span></div>
        <div style="background:#000"><p id="transparent" style="background:transparent;color:#fff">Transparent</p></div>
        <div style="background:#fff"><span id="lab" style="color:lab(0 0 0)">Lab</span></div>
        <div style="background:oklch(1 0 0)"><span id="oklch" style="color:oklch(0 0 0)">Oklch</span></div>
        <div style="background:#fff"><span id="large" style="color:#000;font-size:24px">Large</span></div>
        <div style="background-image:linear-gradient(#000,#fff)"><span id="gradient" style="color:#000">Gradient</span></div>
        <div style="background:#fff"><button id="border" style="border:1px solid #767676;background:#fff">Border</button></div>
      </body></html>`);
    const results = await measure(page, [
      { name: "bw", selector: "#bw" },
      { name: "same", selector: "#same" },
      { name: "alpha", selector: "#alpha" },
      { name: "opacity", selector: "#opacity" },
      { name: "transparent", selector: "#transparent" },
      { name: "lab", selector: "#lab" },
      { name: "oklch", selector: "#oklch" },
      { name: "large", selector: "#large" },
      { name: "gradient", selector: "#gradient" },
      { name: "border", selector: "#border", kind: "non-text" },
      { name: "missing", selector: "#does-not-exist" },
      {
        name: "inapplicable",
        selector: "#also-missing",
        inapplicableIfMissing: "state not rendered in this fixture",
      },
    ]);
    const by = Object.fromEntries(results.map((r) => [r.name, r]));

    // 50% black over white is sRGB 0.5: luminance ((0.555/1.055)^2.4) ≈ 0.2140.
    const half = 1.05 / (((0.5 + 0.055) / 1.055) ** 2.4 + 0.05);
    expect(by.bw).toMatchObject({ status: "measured", ratio: 21, pass: true });
    expect(by.same).toMatchObject({
      status: "measured",
      ratio: 1,
      pass: false,
    });
    expect(by.alpha.ratio).toBeCloseTo(half, 1);
    expect(by.opacity.ratio).toBeCloseTo(half, 1);
    expect(by.transparent).toMatchObject({ ratio: 21, background: "#000000" });
    expect(by.lab).toMatchObject({ status: "measured", ratio: 21 });
    expect(by.oklch).toMatchObject({ status: "measured", ratio: 21 });
    expect(by.large).toMatchObject({ threshold: 3, pass: true });
    expect(by.gradient).toMatchObject({
      status: "indeterminate",
      pass: false,
    });
    expect(by.border.ratio).toBeCloseTo(4.54, 1);
    expect(by.missing).toMatchObject({ status: "missing", pass: false });
    expect(by.inapplicable).toMatchObject({
      status: "inapplicable",
      pass: true,
    });

    expect(await page.evaluate(convertColor, "not-a-color")).toBeNull();
    const lab = await page.evaluate(
      convertColor,
      "lab(98.2586 -0.2231 -0.716782)",
    );
    expect(lab?.[0]).toBeGreaterThan(0.95);
  });

  test("F-004 planned labels meet 4.5:1 in both themes with the disclosure open", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockStatus(page, verified());
    const report: Record<string, unknown> = {};
    const failures: ContrastResult[] = [];
    const violations: unknown[] = [];

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.goto("/");
      await page.getByRole("button", { name: "Coming next" }).click();
      const spec: ContrastSpec[] = [
        {
          name: "planned",
          selector: "#desktop-planned-capabilities li > span:last-child",
          all: true,
        },
        {
          name: "plannedItem",
          selector: "#desktop-planned-capabilities li > span:first-child",
          all: true,
        },
        { name: "plannedNote", selector: "#desktop-planned-capabilities > p" },
      ];
      const after = await measure(page, spec);
      // Every planned capability label is measured (ING-001 moved Repositories to the
      // primary navigation, so the count follows the navigation source of truth).
      expect(after.filter((r) => r.name === "planned")).toHaveLength(
        PLANNED_CAPABILITIES.length,
      );
      failures.push(...after.filter((r) => !r.pass));
      violations.push(...(await axeViolations(page, `expanded-${theme}`)));
      await shot(page, `06-desktop-coming-next-expanded-${theme}.png`);

      // Reconstruct the reviewed styling (80% opacity) to reproduce the original failure.
      await page.evaluate(() => {
        for (const el of document.querySelectorAll<HTMLElement>(
          "#desktop-planned-capabilities li > span:last-child",
        ))
          el.style.opacity = "0.8";
      });
      const before = await measure(page, [spec[0]]);
      report[theme] = {
        after: after
          .filter((r) => r.name === "planned")
          .map((r) => `${r.ratio} ${r.foreground}/${r.background}`),
        reconstructedBefore: before.map(
          (r) => `${r.ratio} ${r.foreground}/${r.background}`,
        ),
      };
    }
    console.log("PLANNED_CONTRAST=" + JSON.stringify(report));
    expect(failures).toEqual([]);
    expect(violations).toEqual([]);
  });

  test("F-005 comprehensive computed contrast across themes, states, hover and focus", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const results: ContrastResult[] = [];
    const record = (theme: string, scope: string, rows: ContrastResult[]) =>
      results.push(
        ...rows.map((r) => ({ ...r, name: `${theme} ${scope} ${r.name}` })),
      );

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await mockStatus(page, verified());
      await page.goto("/");
      await expect(page.getByText("Environment ready").first()).toBeVisible();
      record(
        theme,
        "overview",
        await measure(page, [
          { name: "heading", selector: "#overview-heading" },
          { name: "tagline", selector: "p.text-primary-text" },
          { name: "body muted", selector: "section p.text-muted-foreground" },
          {
            name: "card title",
            selector: "main h2, main [class*='font-semibold']",
          },
          {
            name: "primary action",
            // ING-001: the overview's primary action is now "Import a repository".
            selector: 'main a[href="/repositories"].bg-primary',
          },
          {
            name: "secondary action",
            selector: 'main a[href="/settings"].border-input',
          },
          {
            name: "secondary action boundary",
            selector: 'main a[href="/settings"].border-input',
            kind: "non-text",
          },
          { name: "active nav", selector: 'aside a[aria-current="page"]' },
          {
            name: "inactive nav",
            selector: "aside nav a:not([aria-current])",
            all: true,
          },
          {
            name: "brand category",
            selector: "aside a[href='/'] span.text-muted-foreground",
          },
          {
            name: "workspace label",
            selector: "aside .uppercase.tracking-wider",
          },
          { name: "local badge", selector: "aside .font-mono" },
          {
            name: "header status",
            selector: 'header a[href="/status"] span span:last-child',
          },
          {
            name: "breadcrumb",
            selector: "header nav li, header nav a, header nav span",
            all: true,
          },
          { name: "overview rows", selector: "main dl dt", all: true },
          {
            name: "overview row status",
            selector: "main dl dd span[data-status] span:last-child",
            all: true,
          },
          {
            name: "footer timestamp",
            selector: "main .font-mono.tabular-nums",
          },
        ]),
      );

      await page.hover('aside nav a[href="/settings"]');
      record(
        theme,
        "hover",
        await measure(page, [
          { name: "nav link hover", selector: 'aside nav a[href="/settings"]' },
        ]),
      );

      for (const [label, predicate] of [
        [
          "skip link",
          "document.activeElement?.textContent === 'Skip to main content'",
        ],
        [
          "active nav",
          "document.activeElement?.matches('aside a[aria-current]')",
        ],
        [
          "disclosure",
          "document.activeElement?.textContent?.includes('Coming next')",
        ],
        [
          "primary action",
          "document.activeElement?.matches('main a.bg-primary')",
        ],
        [
          "secondary action",
          "document.activeElement?.matches('main a.border-input')",
        ],
        [
          "refresh",
          "document.activeElement?.getAttribute('aria-label') === 'Refresh environment status'",
        ],
        [
          "theme menu",
          "/Appearance theme/.test(document.activeElement?.getAttribute('aria-label') ?? '')",
        ],
      ] as const) {
        await page.goto("/");
        await expect(page.getByText("Environment ready").first()).toBeVisible();
        expect(await tabTo(page, predicate), `reach ${label}`).toBe(true);
        const rows = await measure(page, [
          { name: label, selector: ":focus-visible", kind: "focus-ring" },
        ]);
        record(theme, "focus", rows);
        if (label === "skip link") {
          record(
            theme,
            "focus",
            await measure(page, [
              { name: "skip link text", selector: ":focus-visible" },
            ]),
          );
        }
      }

      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      // Hover only after the 150 ms width transition has settled.
      await expect(
        page.locator("aside[aria-label='Workspace sidebar']"),
      ).toHaveCSS("width", "56px");
      await page.mouse.move(700, 450);
      await page.hover('aside nav a[href="/status"]');
      await expect(page.getByRole("tooltip")).toBeAttached();
      record(
        theme,
        "tooltip",
        await measure(page, [
          {
            name: "tooltip",
            selector: "[data-radix-popper-content-wrapper] > div",
          },
        ]),
      );
      await page.getByRole("button", { name: "Expand sidebar" }).click();

      for (const [scope, data, code] of [
        ["success", verified(), 200],
        ["warning", verified({ worker: "unavailable" }), 200],
        ["info", verified(AI_OFFLINE), 200],
        ["error", verified({ database: "unavailable", ...AI_OFFLINE }), 200],
        ["unknown", unverified("inconsistent_response"), 200],
        ["offline", unverified("unreachable", "unavailable"), 503],
      ] as const) {
        await mockStatus(page, data, code);
        await page.goto("/status");
        await expect(page.locator("main [data-status]").first()).toBeVisible();
        await expect(page.locator('main [data-status="checking"]')).toHaveCount(
          0,
        );
        record(
          theme,
          `status-${scope}`,
          await measure(page, [
            { name: "heading", selector: "main h1" },
            { name: "description", selector: "main h1 + p" },
            {
              name: "badges",
              selector: "main [data-status]:not([data-status='checking'])",
              all: true,
            },
            {
              name: "alert text",
              selector: "main [role='status'] p, main [role='alert'] p",
              all: true,
              inapplicableIfMissing: "no banner in this state",
            },
            {
              name: "row details",
              selector: "main .text-\\[13px\\]",
              all: true,
            },
            { name: "refresh button", selector: "main button.bg-primary" },
            {
              name: "auto-refresh switch",
              selector: "main button[role='switch']",
            },
            {
              name: "auto-refresh boundary",
              selector: "main button[role='switch']",
              kind: "non-text",
            },
            { name: "command code", selector: "main code", all: true },
          ]),
        );
      }

      await mockStatus(page, verified());
      await page.goto("/settings");
      await expect(
        page.getByRole("heading", { name: "Settings" }),
      ).toBeVisible();
      record(
        theme,
        "settings",
        await measure(page, [
          { name: "radio labels", selector: "[role='radio']", all: true },
          {
            name: "selected radio boundary",
            selector: "[role='radio'][aria-checked='true']",
            kind: "non-text",
          },
          { name: "secondary button", selector: "main button.bg-secondary" },
          {
            name: "read-only badge",
            selector: "main .bg-secondary:not(button)",
          },
          {
            name: "deferred note",
            selector: "main [role='status'] p",
            all: true,
          },
        ]),
      );
    }

    console.log("CONTRAST_MATRIX=" + JSON.stringify(results));
    expect(
      results.filter((r) => r.status === "measured").length,
    ).toBeGreaterThan(150);
    expect(
      results
        .filter((r) => !r.pass)
        .map(
          (r) =>
            `${r.name}#${r.index} ${r.status} ${r.ratio ?? ""}/${r.threshold} ${r.detail}`,
        ),
    ).toEqual([]);
  });

  test("axe has no findings across interactive and status states in both themes", async ({
    page,
  }) => {
    const violations: unknown[] = [];
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 1440, height: 900 });
      for (const [label, data, code, route] of [
        ["overview", verified(), 200, "/"],
        ["settings", verified(), 200, "/settings"],
        ["status-ready", verified(), 200, "/status"],
        [
          "required-outage",
          verified({ database: "unavailable" }),
          200,
          "/status",
        ],
        ["worker-outage", verified({ worker: "unavailable" }), 200, "/status"],
        ["ai-outage", verified(AI_OFFLINE), 200, "/status"],
        [
          "api-offline",
          unverified("unreachable", "unavailable"),
          503,
          "/status",
        ],
        ["contradictory", unverified("inconsistent_response"), 200, "/status"],
        ["invalid", unverified("invalid_response"), 200, "/status"],
      ] as const) {
        await mockStatus(page, data, code);
        await page.goto(route);
        await expect(page.locator('[data-status="checking"]')).toHaveCount(0);
        violations.push(...(await axeViolations(page, `${theme} ${label}`)));
      }

      await page.route("**/api/system/status", (route) =>
        route.abort("failed"),
      );
      await page.getByRole("button", { name: /Refresh checks/i }).click();
      await expect(
        page.getByText("Displayed status may be stale"),
      ).toBeVisible();
      violations.push(...(await axeViolations(page, `${theme} stale`)));

      await mockStatus(page, verified());
      await page.goto("/");
      await page.getByRole("button", { name: "Coming next" }).click();
      violations.push(...(await axeViolations(page, `${theme} expanded`)));
      await page.getByRole("button", { name: "Collapse sidebar" }).click();
      violations.push(...(await axeViolations(page, `${theme} collapsed`)));
      await page.getByRole("button", { name: "Expand sidebar" }).click();

      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/");
      await page.getByRole("button", { name: "Open navigation menu" }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Coming next" })
        .click();
      violations.push(...(await axeViolations(page, `${theme} drawer`)));
    }
    expect(violations).toEqual([]);
  });

  test("F-003 drawer releases modal state across breakpoint transitions", async ({
    page,
  }) => {
    await mockStatus(page, verified());
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
    const trigger = page.getByRole("button", { name: "Open navigation menu" });
    const dialog = page.getByRole("dialog");

    // Mobile to desktop while open.
    await page.setViewportSize({ width: 375, height: 640 });
    await page.goto("/status");
    await trigger.click();
    await expect(dialog).toBeVisible();
    await shot(page, "10-mobile-drawer-open-375.png", false);
    await page.setViewportSize({ width: 1440, height: 640 });
    await expectDesktopInteractive(page);
    await shot(page, "11-desktop-after-breakpoint-close.png", false);

    // Scroll, keyboard and pointer access are restored.
    await page.evaluate(() => window.scrollTo(0, 300));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const before = await page.evaluate(() => document.activeElement?.outerHTML);
    await page.keyboard.press("Tab");
    expect(
      await page.evaluate(() => document.activeElement?.outerHTML),
    ).not.toBe(before);
    await page
      .locator('aside[aria-label="Workspace sidebar"] a[href="/settings"]')
      .click();
    await expect(page).toHaveURL(/\/settings$/);
    await page
      .locator('aside[aria-label="Workspace sidebar"] a[href="/"]')
      .first()
      .focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/$/);

    // Focus moves to the current page's desktop link after a breakpoint close.
    await page.setViewportSize({ width: 375, height: 640 });
    await page.goto("/settings");
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 640 });
    await expectDesktopInteractive(page);
    await expect(
      page.locator(
        'aside[aria-label="Workspace sidebar"] a[aria-current="page"]',
      ),
    ).toBeFocused();
    await page.goto("/");

    // Tablet keeps the mobile layout: the drawer stays open and usable until 1024 px.
    await page.setViewportSize({ width: 375, height: 640 });
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(dialog).toBeVisible();
    await expect(
      page.evaluate(() =>
        Boolean(document.activeElement?.closest('[role="dialog"]')),
      ),
    ).resolves.toBe(true);
    await page.setViewportSize({ width: 1023, height: 768 });
    await expect(dialog).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 768 });
    await expectDesktopInteractive(page);

    // Desktop to mobile: trigger visible, no modal until opened.
    await page.setViewportSize({ width: 375, height: 640 });
    await expect(trigger).toBeVisible();
    await expect(dialog).toHaveCount(0);

    // Repeated transitions.
    for (let i = 0; i < 3; i += 1) {
      await page.setViewportSize({ width: 375, height: 640 });
      await trigger.click();
      await expect(dialog).toBeVisible();
      await page.setViewportSize({ width: 1440, height: 640 });
      await expectDesktopInteractive(page);
    }

    // Resize while opening and while closing.
    await page.setViewportSize({ width: 375, height: 640 });
    await trigger.click({ noWaitAfter: true });
    await page.setViewportSize({ width: 1440, height: 640 });
    await expectDesktopInteractive(page);
    await page.setViewportSize({ width: 375, height: 640 });
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await page.setViewportSize({ width: 1440, height: 640 });
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveAttribute(
      "data-scroll-locked",
    );

    // Ordinary mobile Escape and route selection still restore focus to the trigger.
    await page.setViewportSize({ width: 375, height: 640 });
    await trigger.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await dialog.getByRole("link", { name: "Settings" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("keyboard operates every implemented control with visible focus", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let statusRequests = 0;
    await page.route("**/api/system/status", (route) => {
      statusRequests += 1;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(verified()),
      });
    });
    await page.goto("/");
    await expect(page.getByText("Environment ready").first()).toBeVisible();

    // Every Tab stop on the overview has a measured focus indicator of at least 3:1.
    const stops: Array<{ name: string; indicator: boolean; detail: string }> =
      [];
    for (let i = 0; i < 20; i += 1) {
      await page.keyboard.press("Tab");
      const name = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        // Focus left the document after the last stop.
        if (el === document.body) return null;
        return (el.getAttribute("aria-label") ?? el.textContent ?? el.tagName)
          .trim()
          .slice(0, 40);
      });
      if (name === null) break;
      const [ring] = await measure(page, [
        { name, selector: ":focus-visible", kind: "focus-ring" },
      ]);
      stops.push({
        name,
        indicator: ring.pass,
        detail: `${ring.status} ${ring.ratio ?? ""}`,
      });
    }
    expect(stops.length).toBeGreaterThanOrEqual(10);
    expect(stops.filter((s) => !s.indicator)).toEqual([]);
    expect(stops[0].name).toBe("Skip to main content");

    // Shift+Tab moves backwards.
    const last = await page.evaluate(() => document.activeElement?.outerHTML);
    await page.keyboard.press("Shift+Tab");
    expect(
      await page.evaluate(() => document.activeElement?.outerHTML),
    ).not.toBe(last);

    // Skip link.
    await page.goto("/");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.locator("#main-content")).toBeFocused();

    // Disclosure.
    const disclosure = page.getByRole("button", { name: "Coming next" });
    await disclosure.focus();
    await page.keyboard.press("Enter");
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Space");
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");

    // Sidebar toggle.
    await page.getByRole("button", { name: "Collapse sidebar" }).focus();
    await page.keyboard.press("Enter");
    const expand = page.getByRole("button", { name: "Expand sidebar" });
    await expect(expand).toBeVisible();
    await expand.focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Collapse sidebar" }),
    ).toBeVisible();

    // Primary navigation.
    await page.locator('aside nav a[href="/status"]').focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/status$/);

    // Refresh control and auto-refresh switch.
    const beforeRefresh = statusRequests;
    await page.getByRole("button", { name: /Refresh checks/i }).focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => statusRequests).toBeGreaterThan(beforeRefresh);
    const autoSwitch = page.getByRole("switch");
    await autoSwitch.focus();
    await page.keyboard.press("Space");
    await expect(autoSwitch).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Space");
    await expect(autoSwitch).toHaveAttribute("aria-checked", "false");

    // Theme menu: open, choose Dark, Escape returns focus.
    const themeButton = page.getByRole("button", {
      name: /Appearance theme:/i,
    });
    await themeButton.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.getByRole("menuitemradio", { name: "Dark" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("html")).toHaveClass(/dark/);
    await expect(themeButton).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(themeButton).toBeFocused();

    // Settings radio group: single Tab stop, arrow keys move and select.
    await page.goto("/settings");
    const radios = {
      light: page.getByRole("radio", { name: /^Light/ }),
      dark: page.getByRole("radio", { name: /^Dark/ }),
      system: page.getByRole("radio", { name: /^System/ }),
    };
    await expect(radios.dark).toHaveAttribute("aria-checked", "true");
    await expect(radios.dark).toHaveAttribute("tabindex", "0");
    await expect(radios.light).toHaveAttribute("tabindex", "-1");
    await radios.dark.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(radios.light).toBeFocused();
    await expect(radios.light).toHaveAttribute("aria-checked", "true");
    await expect(page.locator("html")).not.toHaveClass(/dark/);
    await page.keyboard.press("ArrowLeft");
    await expect(radios.system).toBeFocused();
    await expect(radios.system).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("ArrowRight");
    await expect(radios.light).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(radios.dark).not.toBeFocused();
    await expect(radios.system).not.toBeFocused();
  });

  test("touch targets, 320 px reflow and browser zoom", async ({ page }) => {
    await mockStatus(page, verified());
    const smallTargets: string[] = [];
    const overflow: string[] = [];
    for (const route of ["/", "/status", "/settings"]) {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto(route);
      await expect(page.locator('[data-status="checking"]')).toHaveCount(0);
      smallTargets.push(
        ...(await page.evaluate((r) => {
          const out: string[] = [];
          const targets = Array.from(
            document.querySelectorAll<HTMLElement>(
              "a[href], button, [role='switch'], [role='radio']",
            ),
          )
            .filter((el) => !el.closest(".sr-only"))
            .map((el) => ({ el, rect: el.getBoundingClientRect() }))
            .filter(({ rect }) => rect.width > 0 && rect.height > 0);
          const small = (rect: DOMRect) => rect.width < 24 || rect.height < 24;
          const centre = (rect: DOMRect) => [
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          ];
          const circleTouches = ([x, y]: number[], rect: DOMRect) => {
            const dx = Math.max(rect.left - x, 0, x - rect.right);
            const dy = Math.max(rect.top - y, 0, y - rect.bottom);
            return dx * dx + dy * dy < 144;
          };
          for (const { el, rect } of targets) {
            if (!small(rect)) continue;
            // WCAG 2.5.8 inline exception: a link within a sentence.
            if (el.tagName === "A" && el.closest("p")) continue;
            // Spacing exception: a 24 px circle centred on the target touches no other
            // target and no other undersized target's circle.
            const c = centre(rect);
            const crowded = targets.some(({ el: other, rect: o }) => {
              if (other === el || other.contains(el) || el.contains(other))
                return false;
              const oc = centre(o);
              return (
                circleTouches(c, o) ||
                (small(o) && Math.hypot(c[0] - oc[0], c[1] - oc[1]) < 24)
              );
            });
            if (crowded)
              out.push(
                `${r} ${el.textContent?.trim() || el.getAttribute("aria-label")} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
              );
          }
          return out;
        }, route)),
      );
      // 320 CSS px and the CSS widths of 1280 px windows at 200% and 400% zoom.
      for (const [width, height] of [
        [320, 568],
        [640, 400],
        [320, 200],
      ]) {
        await page.setViewportSize({ width, height });
        const result = await page.evaluate(() => ({
          overflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
          clipped: Array.from(
            document.querySelectorAll<HTMLElement>("button, a[href]"),
          ).filter((el) => {
            const rect = el.getBoundingClientRect();
            return (
              rect.width > 0 &&
              !el.closest(".sr-only") &&
              (rect.right > window.innerWidth + 1 || rect.left < -1)
            );
          }).length,
        }));
        if (result.overflow || result.clipped > 0)
          overflow.push(
            `${route} ${width}x${height} ${JSON.stringify(result)}`,
          );
      }
    }
    expect(smallTargets).toEqual([]);
    expect(overflow).toEqual([]);
  });

  test("real adapter: required, optional and contradictory upstream states in the browser", async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    type Mode =
      | "healthy"
      | "worker"
      | "ollama"
      | "database"
      | "contradictory"
      | "mismatch200"
      | "invalidJson"
      | "oversized"
      | "healthFail"
      | "offline";
    let mode: Mode = "healthy";
    const ready = (checks: Partial<ReadinessChecks>, aggregate = "ready") =>
      JSON.stringify({ status: aggregate, checks: { ...READY, ...checks } });
    const upstream = http.createServer((req, res) => {
      if (mode === "offline") {
        req.socket.destroy();
        return;
      }
      const json = (code: number, body: string) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(body);
      };
      if (req.url === "/health")
        return mode === "healthFail"
          ? json(500, '{"status":"error"}')
          : json(200, '{"status":"ok"}');
      switch (mode) {
        case "worker":
          return json(200, ready({ worker: "unavailable", ...AI_OFFLINE }));
        case "ollama":
          return json(200, ready(AI_OFFLINE));
        case "database":
          return json(503, ready({ database: "unavailable" }, "degraded"));
        case "contradictory":
          return json(503, ready({}, "degraded"));
        case "mismatch200":
          return json(200, ready({ database: "unavailable" }));
        case "invalidJson":
          return json(200, "{not json");
        case "oversized":
          return json(200, " ".repeat(100 * 1024) + ready({}));
        default:
          return json(200, ready({}));
      }
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const apiPort = (upstream.address() as net.AddressInfo).port;
    const webPort = await freePort();
    const web = spawn("node", ["scripts/web.mjs", "start"], {
      env: {
        ...withoutApiOrigin(),
        WEB_PORT: String(webPort),
        API_PORT: String(apiPort),
        NEXT_TELEMETRY_DISABLED: "1",
      },
      stdio: "ignore",
    });
    const base = `http://127.0.0.1:${webPort}`;
    try {
      await expect
        .poll(
          async () => {
            try {
              return (await fetch(`${base}/`)).status;
            } catch {
              return 0;
            }
          },
          { timeout: 20_000 },
        )
        .toBe(200);

      const results: Record<string, unknown> = {};
      const violations: unknown[] = [];
      for (const theme of ["light", "dark"] as const) {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          colorScheme: theme,
        });
        const page = await context.newPage();
        const offOrigin: string[] = [];
        page.on("request", (r) => {
          if (!r.url().startsWith(base)) offOrigin.push(r.url());
        });

        for (const [m, label, banner, coreRow] of [
          ["healthy", "Environment ready", "All local checks passed", "Ready"],
          [
            "worker",
            "Core ready · Worker inactive",
            "Core infrastructure ready · Background worker unavailable",
            "Ready",
          ],
          [
            "ollama",
            "Core ready · AI offline",
            "Core workspace ready · Optional AI unavailable",
            "Ready",
          ],
          [
            "database",
            "Core unavailable",
            "Required infrastructure attention needed",
            "Unavailable",
          ],
          [
            "contradictory",
            "Status inconsistent",
            "Readiness evidence is inconsistent",
            "Unknown",
          ],
          [
            "mismatch200",
            "Status inconsistent",
            "Readiness evidence is inconsistent",
            "Unknown",
          ],
          [
            "invalidJson",
            "Status unverified",
            "Current status unverified",
            "Unknown",
          ],
          [
            "oversized",
            "Status unverified",
            "Current status unverified",
            "Unknown",
          ],
          [
            "healthFail",
            "Status inconsistent",
            "Readiness evidence is inconsistent",
            "Unknown",
          ],
          ["offline", "API offline", "Local API process is offline", "Unknown"],
          ["healthy", "Environment ready", "All local checks passed", "Ready"],
        ] as const) {
          mode = m;
          await page.goto(`${base}/status`);
          await expect(page.getByText(banner)).toBeVisible();
          expect(await headerLabel(page)).toContain(label);
          if (m !== "healthy")
            await expect(page.getByText("All local checks passed")).toHaveCount(
              0,
            );
          const overviewRow = await (async () => {
            await page.goto(`${base}/`);
            await expect(
              page.locator('main [data-status="checking"]'),
            ).toHaveCount(0);
            return page
              .locator("main dl div", { hasText: "Core database & queue" })
              .locator("dd")
              .innerText();
          })();
          expect(overviewRow.trim()).toBe(coreRow);
          results[`${theme} ${m}`] = { label, overviewRow };
          if (["worker", "contradictory"].includes(m)) {
            await page.goto(`${base}/status`);
            await expect(page.getByText(banner)).toBeVisible();
            violations.push(
              ...(await axeViolations(page, `${theme} live ${m}`)),
            );
            if (theme === "light")
              await shot(
                page,
                m === "worker"
                  ? "13-status-worker-unavailable-real-adapter.png"
                  : "15-status-contradictory-real-adapter.png",
              );
          }
        }
        expect(offOrigin).toEqual([]);
        await context.close();
      }
      console.log("REAL_ADAPTER_RESULTS=" + JSON.stringify(results));
      expect(violations).toEqual([]);
    } finally {
      web.kill("SIGTERM");
      await new Promise<void>((r) => {
        upstream.closeAllConnections();
        upstream.close(() => r());
      });
    }
  });

  test("captures representative mocked remediation evidence", async ({
    page,
  }) => {
    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await page.setViewportSize({ width: 1440, height: 900 });
      await mockStatus(page, verified());
      await page.goto("/");
      await expect(page.getByText("Environment ready").first()).toBeVisible();
      await shot(
        page,
        `0${theme === "light" ? 1 : 2}-desktop-overview-${theme}.png`,
      );
      await page.goto("/status");
      await expect(page.getByText("All local checks passed")).toBeVisible();
      await shot(
        page,
        `0${theme === "light" ? 3 : 4}-desktop-status-${theme}.png`,
      );
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/settings");
    await shot(page, "05-desktop-settings-light.png");

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/");
    await expect(page.getByText("Environment ready").first()).toBeVisible();
    await shot(page, "08-mobile-overview-375.png");
    await page.goto("/status");
    await expect(page.getByText("All local checks passed")).toBeVisible();
    await shot(page, "09-mobile-status-375.png");

    await page.setViewportSize({ width: 1440, height: 900 });
    await mockStatus(page, verified(AI_OFFLINE));
    await page.goto("/status");
    await expect(
      page.getByText("Core workspace ready · Optional AI unavailable"),
    ).toBeVisible();
    await shot(page, "14-status-ollama-unavailable-mocked.png");
    await page.unroute("**/api/system/status");
    await page.route("**/api/system/status", (route) => route.abort("failed"));
    await page.getByRole("button", { name: /Refresh checks/i }).click();
    await expect(page.getByText("Displayed status may be stale")).toBeVisible();
    await expect(page.getByText(/\(last known\)/).first()).toBeVisible();
    await shot(page, "16-status-stale-mocked.png");
  });
});
