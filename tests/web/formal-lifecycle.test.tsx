import * as React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  StatusProvider,
  useSystemStatus,
} from "@/components/system/status-provider";
import type { SystemStatusSnapshot } from "@/lib/status-types";

function makeSnapshot(offsetMs = 0): SystemStatusSnapshot {
  return {
    checkedAt: new Date(Date.now() + offsetMs).toISOString(),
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
  };
}

function DualConsumerProbe() {
  const {
    headerLabel,
    autoRefresh,
    setAutoRefresh,
    refreshNow,
    isStale,
    errorMessage,
    lastCheckedAt,
  } = useSystemStatus();

  return (
    <div>
      <span data-testid="header-label">{headerLabel}</span>
      <span data-testid="stale-flag">{String(isStale)}</span>
      <span data-testid="error-msg">{errorMessage ?? "none"}</span>
      <span data-testid="checked-at">{lastCheckedAt ?? "none"}</span>
      <button type="button" onClick={() => setAutoRefresh(!autoRefresh)}>
        Toggle auto
      </button>
      <button type="button" onClick={() => void refreshNow()}>
        Refresh
      </button>
    </div>
  );
}

describe("Formal StatusProvider lifecycle, visibility polling & recovery", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T18:00:00.000Z"));
    window.localStorage.clear();
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shares a single initial fetch across consumers and pauses 30s polling while document is hidden", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(makeSnapshot()), { status: 200 }),
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const { unmount } = render(
      <StatusProvider>
        <DualConsumerProbe />
        <DualConsumerProbe />
      </StatusProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });

    // Single initial request shared by multiple consumers
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Off by default: advancing 90s triggers zero polls
    await act(async () => {
      vi.advanceTimersByTime(90_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Enable 30s auto-refresh
    fireEvent.click(screen.getAllByText("Toggle auto")[0]!);
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Hide tab -> pauses polling completely over 90s
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "hidden",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(90_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Become visible again -> resumes polling at 30s intervals
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      value: "visible",
    });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(30_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    // Unmount cleans up all timers
    unmount();
    await act(async () => {
      vi.advanceTimersByTime(90_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("marks retained healthy snapshot stale on failed refresh and recovers cleanly on retry", async () => {
    let failNext = false;
    const fetchMock = vi.fn().mockImplementation(() => {
      if (failNext) {
        return Promise.reject(new Error("network offline"));
      }
      return Promise.resolve(
        new Response(JSON.stringify(makeSnapshot()), { status: 200 }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <StatusProvider>
        <DualConsumerProbe />
      </StatusProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId("header-label")).toHaveTextContent(
      "Environment ready",
    );
    expect(screen.getByTestId("stale-flag")).toHaveTextContent("false");

    // Failed manual refresh retains snapshot but MUST show Status stale (not healthy!)
    failNext = true;
    await act(async () => {
      fireEvent.click(screen.getByText("Refresh"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("stale-flag")).toHaveTextContent("true");
    expect(screen.getByTestId("header-label")).toHaveTextContent(
      "Status stale",
    );
    expect(screen.getByTestId("error-msg")).toHaveTextContent(
      "Could not reach the local status endpoint.",
    );

    // Recovery after refresh restores healthy state cleanly
    failNext = false;
    await act(async () => {
      fireEvent.click(screen.getByText("Refresh"));
      await Promise.resolve();
    });
    expect(screen.getByTestId("stale-flag")).toHaveTextContent("false");
    expect(screen.getByTestId("header-label")).toHaveTextContent(
      "Environment ready",
    );
    expect(screen.getByTestId("error-msg")).toHaveTextContent("none");
  });
});
