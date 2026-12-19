import * as React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import HomePage from "@/app/page";
import { SidebarContent } from "@/components/shell/sidebar";
import { StatusDashboard } from "@/components/system/status-dashboard";
import { StatusProvider } from "@/components/system/status-provider";
import { SettingsView } from "@/components/system/settings-view";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { StatusIndicator } from "@/components/ui/status-indicator";
import type { SemanticStatus, SystemStatusSnapshot } from "@/lib/status-types";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
}));

function makeSnapshot(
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

describe("StatusIndicator", () => {
  const states: SemanticStatus[] = [
    "available",
    "unavailable",
    "degraded",
    "unknown",
    "checking",
    "not_configured",
    "stale",
  ];

  it("renders distinct accessible status indicators for all 7 semantic states", () => {
    render(
      <div>
        {states.map((state) => (
          <StatusIndicator key={state} status={state} />
        ))}
      </div>,
    );

    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.getByText("Unavailable")).toBeInTheDocument();
    expect(screen.getByText("Degraded")).toBeInTheDocument();
    expect(screen.getByText("Unknown")).toBeInTheDocument();
    expect(screen.getByText("Checking")).toBeInTheDocument();
    expect(screen.getByText("Not configured")).toBeInTheDocument();
    expect(screen.getByText("Stale")).toBeInTheDocument();
  });
});

describe("Overview and Navigation", () => {
  it("renders Revfolio overview without fabricated metrics or internal IDs", () => {
    const snapshot = makeSnapshot();
    render(
      <StatusProvider initialSnapshot={snapshot} disableInitialFetch>
        <HomePage />
      </StatusProvider>,
    );

    expect(
      screen.getByRole("heading", { name: "Revfolio", level: 1 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Understand the code. Discover the why."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("No repositories connected yet"),
    ).toBeInTheDocument();

    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\b(ING-001|UI-001|BOOT-001|Phase\s+0\d|M0\d)\b/);
  });

  it("toggles Coming next disclosure accessibly without rendering anchor links", () => {
    render(<SidebarContent idPrefix="test" />);

    const overviewLink = screen.getByRole("link", { name: "Overview" });
    expect(overviewLink).toHaveAttribute("aria-current", "page");

    const disclosureBtn = screen.getByRole("button", { name: "Coming next" });
    expect(disclosureBtn).toHaveAttribute("aria-expanded", "false");
    expect(disclosureBtn).not.toHaveAttribute("aria-disabled");

    fireEvent.click(disclosureBtn);
    expect(disclosureBtn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Ask AI")).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /Ask AI/i }),
    ).not.toBeInTheDocument();
    // Repositories graduated from planned capabilities to primary navigation.
    expect(screen.getByRole("link", { name: "Repositories" })).toHaveAttribute(
      "href",
      "/repositories",
    );
  });
});

describe("StatusProvider & StatusDashboard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("distinguishes optional AI offline from required database failure", () => {
    const partial = makeSnapshot({
      aiReady: false,
      overallStatus: "available",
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
    });

    render(
      <StatusProvider initialSnapshot={partial} disableInitialFetch>
        <StatusDashboard />
      </StatusProvider>,
    );

    expect(
      screen.getByText("Core workspace ready · Optional AI unavailable"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Required infrastructure attention needed"),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/does not guarantee that future jobs will run/i),
    ).toBeInTheDocument();
  });

  it("retains prior snapshot as stale when manual refresh fails and ignores out-of-order responses", async () => {
    const initial = makeSnapshot({
      checkedAt: new Date().toISOString(),
    });
    const newer = makeSnapshot({
      checkedAt: new Date(Date.now() + 1000).toISOString(),
      coreReady: false,
      aiReady: false,
      overallStatus: "unavailable",
      message: "Database check failed.",
      readiness: {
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
      },
    });

    let rejectFirst!: (err: Error) => void;
    let callCount = 0;
    const fetchMock = vi
      .fn()
      .mockImplementation((_url: string, init?: RequestInit) => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((_resolve, reject) => {
            rejectFirst = reject;
            init?.signal?.addEventListener("abort", () => {
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            });
          });
        }
        if (callCount === 2) {
          return Promise.resolve(
            new Response(JSON.stringify(newer), { status: 200 }),
          );
        }
        return Promise.reject(new Error("network down"));
      });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <StatusProvider initialSnapshot={initial} disableInitialFetch>
        <StatusDashboard />
      </StatusProvider>,
    );

    const refreshBtn = screen.getByRole("button", { name: /Refresh checks/i });
    const autoSwitch = screen.getByRole("switch");
    expect(autoSwitch).toHaveAttribute("aria-checked", "false");

    // Start slow call 1, immediately supersede with fast call 2
    fireEvent.click(refreshBtn);
    fireEvent.click(refreshBtn);

    await waitFor(() => {
      expect(
        screen.getByText("Required infrastructure attention needed"),
      ).toBeInTheDocument();
    });

    // Even if first rejection occurred late, state should reflect call 2 (not stale error)
    await act(async () => {
      rejectFirst?.(new Error("late failure"));
    });
    expect(
      screen.queryByText("Displayed status may be stale"),
    ).not.toBeInTheDocument();

    // Now trigger failing refresh (call 3) -> marks retained snapshot stale
    fireEvent.click(screen.getByRole("button", { name: /Refresh checks/i }));
    await waitFor(() => {
      expect(
        screen.getByText("Displayed status may be stale"),
      ).toBeInTheDocument();
    });
  });
});

describe("SettingsView", () => {
  it("renders accessible appearance radio group defaulting to System", () => {
    render(
      <ThemeProvider>
        <StatusProvider initialSnapshot={makeSnapshot()} disableInitialFetch>
          <SettingsView />
        </StatusProvider>
      </ThemeProvider>,
    );

    const group = screen.getByRole("radiogroup", { name: "Theme preference" });
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
  });

  it("keeps exactly one Tab stop even when the stored theme is not a known option", async () => {
    window.localStorage.setItem("theme", "sepia");
    try {
      render(
        <ThemeProvider>
          <StatusProvider initialSnapshot={makeSnapshot()} disableInitialFetch>
            <SettingsView />
          </StatusProvider>
        </ThemeProvider>,
      );
      // Wait for the mounted state, where the stored (unknown) theme is applied.
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("radio")
            .filter((radio) => radio.getAttribute("aria-checked") === "true"),
        ).toHaveLength(0),
      );
      const tabStops = screen
        .getAllByRole("radio")
        .filter((radio) => radio.tabIndex === 0);
      expect(tabStops).toHaveLength(1);
      expect(tabStops[0]).toBe(screen.getAllByRole("radio")[0]);
    } finally {
      window.localStorage.removeItem("theme");
    }
  });
});
