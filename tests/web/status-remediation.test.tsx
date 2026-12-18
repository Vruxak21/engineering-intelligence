import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OverviewReadinessCard } from "@/components/system/overview-readiness-card";
import { StatusDashboard } from "@/components/system/status-dashboard";
import {
  CLOCK_SKEW_TOLERANCE_MS,
  isSnapshotAgedOut,
  StatusProvider,
  useSystemStatus,
} from "@/components/system/status-provider";
import type { ReadinessChecks, SystemStatusSnapshot } from "@/lib/status-types";
import { systemStatusSnapshotSchema } from "@/lib/status-types";
import { buildStatusView, type StatusCondition } from "@/lib/status-view";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
}));

const NOW = new Date("2026-12-14T10:00:00.000Z");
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

function verified(
  checks: Partial<ReadinessChecks> = {},
  checkedAt = NOW.toISOString(),
): SystemStatusSnapshot {
  const all = { ...READY, ...checks };
  const coreReady = ["database", "pgvector", "queue", "storage"].every(
    (key) => all[key as keyof ReadinessChecks] === "ready",
  );
  const aiReady =
    all.ollama === "available" &&
    all.chatModel === "available" &&
    all.embeddingModel === "available";
  return systemStatusSnapshotSchema.parse({
    checkedAt,
    apiProcess: "available",
    coreReady,
    aiReady,
    overallStatus: !coreReady
      ? "unavailable"
      : all.worker !== "ready"
        ? "degraded"
        : "available",
    reason: "none",
    message: "Synthetic verified snapshot.",
    health: { status: "ok" },
    readiness: { status: coreReady ? "ready" : "degraded", checks: all },
  });
}

function unverified(
  reason: SystemStatusSnapshot["reason"],
  apiProcess: SystemStatusSnapshot["apiProcess"] = "available",
): SystemStatusSnapshot {
  return systemStatusSnapshotSchema.parse({
    checkedAt: NOW.toISOString(),
    apiProcess,
    coreReady: false,
    aiReady: false,
    overallStatus: reason === "unreachable" ? "unavailable" : "unknown",
    reason,
    message: "Synthetic unverified snapshot.",
    health: apiProcess === "available" ? { status: "ok" } : null,
    readiness: null,
  });
}

function SummaryProbe() {
  const { headerLabel, headerStatus, view } = useSystemStatus();
  return (
    <span data-testid="summary" data-status={headerStatus}>
      {headerLabel}|{view.core.label}|{view.worker.label}
    </span>
  );
}

function renderAll(snapshot: SystemStatusSnapshot) {
  return render(
    <StatusProvider initialSnapshot={snapshot} disableInitialFetch>
      <SummaryProbe />
      <OverviewReadinessCard />
      <StatusDashboard />
    </StatusProvider>,
  );
}

describe("shared status view", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each<
    [string, SystemStatusSnapshot, StatusCondition, string, string, string]
  >([
    [
      "all ready",
      verified(),
      "all_ready",
      "Environment ready",
      "Ready",
      "Recent activity",
    ],
    [
      "worker only unavailable",
      verified({ worker: "unavailable" }),
      "worker_inactive",
      "Core ready · Worker inactive",
      "Ready",
      "Not detected",
    ],
    [
      "Ollama unavailable",
      verified({
        ollama: "unavailable",
        chatModel: "unknown",
        embeddingModel: "unknown",
      }),
      "ai_unavailable",
      "Core ready · AI offline",
      "Ready",
      "Recent activity",
    ],
    [
      "database unavailable",
      verified({ database: "unavailable" }),
      "core_unavailable",
      "Core unavailable",
      "Unavailable",
      "Recent activity",
    ],
    [
      "queue unavailable with worker active",
      verified({ queue: "unavailable" }),
      "core_unavailable",
      "Core unavailable",
      "Unavailable",
      "Recent activity",
    ],
    [
      "inconsistent upstream",
      unverified("inconsistent_response"),
      "inconsistent",
      "Status inconsistent",
      "Unknown",
      "Unknown",
    ],
    [
      "invalid readiness",
      unverified("invalid_response"),
      "unverified",
      "Status unverified",
      "Unknown",
      "Unknown",
    ],
    [
      "readiness endpoint unreachable while health answered",
      unverified("unreachable"),
      "unverified",
      "Status unverified",
      "Unknown",
      "Unknown",
    ],
    [
      "API offline",
      unverified("unreachable", "unavailable"),
      "api_unreachable",
      "API offline",
      "Unknown",
      "Unknown",
    ],
  ])(
    "%s renders one consistent classification in every consumer",
    (_name, snapshot, condition, summary, core, worker) => {
      expect(
        buildStatusView({ snapshot, isChecking: false, isStale: false })
          .condition,
      ).toBe(condition);
      renderAll(snapshot);
      expect(screen.getByTestId("summary")).toHaveTextContent(
        `${summary}|${core}|${worker}`,
      );
      if (condition !== "all_ready") {
        expect(
          screen.queryByText("All local checks passed"),
        ).not.toBeInTheDocument();
      }
      expect(screen.queryByText(/worker checks passed/i)).toBeNull();
    },
  );

  it("presents worker-only unavailability as core ready with a visible worker warning", () => {
    renderAll(verified({ worker: "unavailable" }));
    expect(
      screen.getByText(
        "Core infrastructure ready · Background worker unavailable",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/background processing may be unavailable/i),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Required infrastructure attention needed"),
    ).toBeNull();
    expect(
      screen.getByText("Background worker (optional)"),
    ).toBeInTheDocument();
  });

  it("presents contradictory upstream data as inconsistent without capability details", () => {
    renderAll(unverified("inconsistent_response"));
    expect(
      screen.getByText("Readiness evidence is inconsistent"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Ready")).toBeNull();
    expect(screen.queryByText("Unavailable")).toBeNull();
  });
});

describe("status freshness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("applies the documented future-timestamp policy", () => {
    const now = NOW.getTime();
    const at = (offset: number) => new Date(now + offset).toISOString();
    expect(isSnapshotAgedOut(at(0), now, 60_000)).toBe(false);
    expect(isSnapshotAgedOut(at(-60_000), now, 60_000)).toBe(false);
    expect(isSnapshotAgedOut(at(-60_001), now, 60_000)).toBe(true);
    expect(isSnapshotAgedOut(at(CLOCK_SKEW_TOLERANCE_MS), now, 60_000)).toBe(
      false,
    );
    expect(
      isSnapshotAgedOut(at(CLOCK_SKEW_TOLERANCE_MS + 1), now, 60_000),
    ).toBe(true);
    expect(isSnapshotAgedOut("not-a-date", now, 60_000)).toBe(true);
  });

  it("ages a retained snapshot to last-known without another request", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    renderAll(verified());
    expect(screen.getByTestId("summary")).toHaveTextContent(
      "Environment ready",
    );
    // The lease is re-evaluated exactly at expiry, not at the next 15 s tick.
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByTestId("summary")).toHaveTextContent(
      "Environment ready",
    );
    await act(async () => {
      vi.advanceTimersByTime(2);
    });
    expect(screen.getByTestId("summary")).toHaveTextContent(
      "Status stale|Ready (last known)|Recent activity (last known)",
    );
    expect(
      screen.getByText(/Last known: All local checks passed/),
    ).toBeVisible();
    expect(screen.queryByText("All local checks passed")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats a future-dated snapshot as stale rather than current", () => {
    renderAll(verified({}, new Date(NOW.getTime() + 60_000).toISOString()));
    expect(screen.getByTestId("summary")).toHaveTextContent("Status stale");
  });

  it("separates the failed latest attempt from the last successful retrieval", async () => {
    renderAll(verified());
    vi.setSystemTime(new Date(NOW.getTime() + 20_000));
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("network down")),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh checks/i }));
    });
    const alert = screen.getByText(/Latest attempt at/);
    expect(alert.textContent).toContain(
      "Could not reach the local status endpoint.",
    );
    expect(alert.textContent).toMatch(/Showing last-known results from/);
    expect(screen.getByTestId("summary")).toHaveTextContent("Status stale");
  });

  it("treats a non-JSON route body as a malformed retrieval and retains last-known data", async () => {
    renderAll(verified({ worker: "unavailable" }));
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("<html>error</html>", { status: 500 })),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh checks/i }));
    });
    expect(
      screen.getAllByText(/unexpected diagnostics format/).length,
    ).toBeGreaterThan(0);
    expect(screen.getByTestId("summary")).toHaveTextContent(
      "Status stale|Ready (last known)|Not detected (last known)",
    );
  });

  it("rejects an internally contradictory route snapshot instead of displaying it", async () => {
    renderAll(verified());
    const contradictory = { ...verified(), coreReady: false };
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(Response.json(contradictory)),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh checks/i }));
    });
    expect(screen.getByTestId("summary")).toHaveTextContent("Status stale");
  });

  it("does not report a superseded request as a failure", async () => {
    renderAll(verified());
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init?: RequestInit) => {
        call += 1;
        if (call === 1)
          return new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("superseded", "AbortError")),
            ),
          );
        return Promise.resolve(Response.json(verified()));
      }),
    );
    const refresh = screen.getByRole("button", { name: /Refresh checks/i });
    await act(async () => {
      fireEvent.click(refresh);
    });
    await act(async () => {
      fireEvent.click(refresh);
    });
    expect(call).toBe(2);
    expect(screen.queryByText(/Latest attempt at/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Could not reach/)).not.toBeInTheDocument();
    expect(screen.getByTestId("summary")).toHaveTextContent(
      "Environment ready",
    );
  });

  it("titles a retained error state as last-known after a failed refresh", async () => {
    renderAll(unverified("unreachable", "unavailable"));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("down")));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh checks/i }));
    });
    expect(
      screen.getByText("Last known: Local API process is offline"),
    ).toBeInTheDocument();
  });

  it("replaces an older healthy state with a valid offline snapshot", async () => {
    renderAll(verified());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json(unverified("unreachable", "unavailable"), {
          status: 503,
        }),
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /Refresh checks/i }));
    });
    expect(screen.getByTestId("summary")).toHaveTextContent("API offline");
    expect(screen.getByText("Local API process is offline")).toBeVisible();
  });

  it("keeps live-region text stable across repeated identical automatic refreshes", async () => {
    window.localStorage.setItem("revfolio-status-autorefresh", "true");
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(Response.json(verified({ worker: "unavailable" }))),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <StatusProvider
        initialSnapshot={verified({ worker: "unavailable" })}
        disableInitialFetch
        pollIntervalMs={1_000}
      >
        <StatusDashboard />
      </StatusProvider>,
    );
    await act(async () => {});
    const regions = Array.from(
      document.querySelectorAll('[role="status"], [role="alert"]'),
    );
    expect(regions.length).toBeGreaterThan(0);
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) =>
      mutations.push(...records),
    );
    for (const region of regions) {
      observer.observe(region, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
    }
    await act(async () => {});
    observer.disconnect();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(mutations).toEqual([]);
    expect(regions.every((region) => region.isConnected)).toBe(true);
    window.localStorage.clear();
  });

  it("cancels in-flight work and clears timers on unmount", async () => {
    window.localStorage.setItem("revfolio-status-autorefresh", "true");
    const signals: AbortSignal[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
        signals.push(init!.signal!);
        return new Promise(() => {});
      }),
    );
    const { unmount } = render(
      <StatusProvider initialSnapshot={verified()} pollIntervalMs={1_000}>
        <StatusDashboard />
      </StatusProvider>,
    );
    await act(async () => {});
    expect(signals.length).toBeGreaterThan(0);
    unmount();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    window.localStorage.clear();
  });
});
