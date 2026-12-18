"use client";

import * as React from "react";
import {
  systemStatusSnapshotSchema,
  type SemanticStatus,
  type SystemStatusSnapshot,
} from "@/lib/status-types";
import { buildStatusView, type StatusView } from "@/lib/status-view";

export const STALE_THRESHOLD_MS = 60_000;
export const AUTO_REFRESH_INTERVAL_MS = 30_000;
const AUTO_REFRESH_STORAGE_KEY = "revfolio-status-autorefresh";

export interface SystemStatusContextValue {
  snapshot: SystemStatusSnapshot | null;
  isChecking: boolean;
  isStale: boolean;
  lastCheckedAt: string | null;
  /** Browser time of the most recent completed attempt, successful or not. */
  lastAttemptAt: string | null;
  lastAttemptFailed: boolean;
  errorMessage: string | null;
  autoRefresh: boolean;
  setAutoRefresh: (enabled: boolean) => void;
  refreshNow: () => Promise<void>;
  headerStatus: SemanticStatus;
  headerLabel: string;
  view: StatusView;
}

const SystemStatusContext =
  React.createContext<SystemStatusContextValue | null>(null);

export interface StatusProviderProps {
  children: React.ReactNode;
  initialSnapshot?: SystemStatusSnapshot | null;
  disableInitialFetch?: boolean;
  staleThresholdMs?: number;
  pollIntervalMs?: number;
}

/**
 * Snapshot age policy. A snapshot is current for `staleThresholdMs` after its server-side
 * check time. Timestamps more than CLOCK_SKEW_TOLERANCE_MS in the future cannot establish
 * current availability, so they are treated as stale rather than as fresh.
 */
export const CLOCK_SKEW_TOLERANCE_MS = 5_000;

export function isSnapshotAgedOut(
  checkedAt: string,
  nowMs: number,
  staleThresholdMs: number,
): boolean {
  const checkedMs = Date.parse(checkedAt);
  if (!Number.isFinite(checkedMs)) return true;
  if (checkedMs - nowMs > CLOCK_SKEW_TOLERANCE_MS) return true;
  return nowMs - checkedMs > staleThresholdMs;
}

export function deriveHeaderSummary(
  snapshot: SystemStatusSnapshot | null,
  isChecking: boolean,
  isStale: boolean,
): { status: SemanticStatus; label: string } {
  return buildStatusView({ snapshot, isChecking, isStale }).summary;
}

export function StatusProvider({
  children,
  initialSnapshot = null,
  disableInitialFetch = false,
  staleThresholdMs = STALE_THRESHOLD_MS,
  pollIntervalMs = AUTO_REFRESH_INTERVAL_MS,
}: StatusProviderProps) {
  const [snapshot, setSnapshot] = React.useState<SystemStatusSnapshot | null>(
    initialSnapshot,
  );
  const [isChecking, setIsChecking] = React.useState<boolean>(
    initialSnapshot === null && !disableInitialFetch,
  );
  const [refreshFailed, setRefreshFailed] = React.useState<boolean>(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const [lastAttemptAt, setLastAttemptAt] = React.useState<string | null>(null);
  const [autoRefresh, setAutoRefreshState] = React.useState<boolean>(false);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  const abortRef = React.useRef<AbortController | null>(null);
  const requestSeqRef = React.useRef<number>(0);

  React.useEffect(() => {
    try {
      const saved = window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY);
      if (saved === "true") {
        setAutoRefreshState(true);
      }
    } catch {
      // Ignore storage access restrictions
    }
  }, []);

  const setAutoRefresh = React.useCallback((enabled: boolean) => {
    setAutoRefreshState(enabled);
    try {
      window.localStorage.setItem(
        AUTO_REFRESH_STORAGE_KEY,
        enabled ? "true" : "false",
      );
    } catch {
      // Ignore storage access restrictions
    }
  }, []);

  const refreshNow = React.useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setIsChecking(true);

    const fail = (message: string) => {
      setRefreshFailed(true);
      setErrorMessage(message);
      setLastAttemptAt(new Date().toISOString());
    };

    try {
      const response = await fetch("/api/system/status", {
        method: "GET",
        cache: "no-store",
        headers: {
          accept: "application/json",
        },
        signal: controller.signal,
      });

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        if (controller.signal.aborted || seq !== requestSeqRef.current) return;
        if (error instanceof Error && error.name === "AbortError") return;
        fail("Status adapter returned an unexpected diagnostics format.");
        return;
      }
      if (controller.signal.aborted || seq !== requestSeqRef.current) {
        return;
      }

      const parsed = systemStatusSnapshotSchema.safeParse(payload);
      if (!parsed.success) {
        fail("Status adapter returned an unexpected diagnostics format.");
        return;
      }

      setSnapshot(parsed.data);
      setRefreshFailed(false);
      setErrorMessage(null);
      setLastAttemptAt(new Date().toISOString());
      setNowMs(Date.now());
    } catch (error) {
      if (
        controller.signal.aborted ||
        (error instanceof Error && error.name === "AbortError")
      ) {
        return;
      }
      if (seq !== requestSeqRef.current) {
        return;
      }
      fail("Could not reach the local status endpoint.");
    } finally {
      if (seq === requestSeqRef.current && !controller.signal.aborted) {
        setIsChecking(false);
      }
    }
  }, []);

  React.useEffect(() => {
    if (!disableInitialFetch) {
      void refreshNow();
    }

    return () => {
      abortRef.current?.abort();
    };
  }, [disableInitialFetch, refreshNow]);

  React.useEffect(() => {
    if (!snapshot) return;
    const tick = () => setNowMs(Date.now());
    const timer = window.setInterval(tick, Math.min(staleThresholdMs, 15_000));
    // Re-evaluate exactly when the lease expires instead of at the next periodic tick.
    const expiresIn =
      Date.parse(snapshot.checkedAt) + staleThresholdMs - Date.now();
    const expiry =
      Number.isFinite(expiresIn) && expiresIn >= 0
        ? window.setTimeout(tick, expiresIn + 1)
        : null;
    return () => {
      window.clearInterval(timer);
      if (expiry !== null) window.clearTimeout(expiry);
    };
  }, [snapshot, staleThresholdMs]);

  React.useEffect(() => {
    if (!autoRefresh) return;

    let intervalId: number | null = null;

    const startPolling = () => {
      if (intervalId !== null) return;
      intervalId = window.setInterval(() => {
        if (document.visibilityState === "visible") {
          void refreshNow();
        }
      }, pollIntervalMs);
    };

    const stopPolling = () => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        startPolling();
      } else {
        stopPolling();
      }
    };

    if (document.visibilityState === "visible") {
      startPolling();
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      stopPolling();
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [autoRefresh, pollIntervalMs, refreshNow]);

  const lastCheckedAt = snapshot?.checkedAt ?? null;
  const isStale = Boolean(
    snapshot &&
    (refreshFailed ||
      isSnapshotAgedOut(snapshot.checkedAt, nowMs, staleThresholdMs)),
  );

  const view = React.useMemo(
    () => buildStatusView({ snapshot, isChecking, isStale }),
    [snapshot, isChecking, isStale],
  );

  const value: SystemStatusContextValue = React.useMemo(
    () => ({
      snapshot,
      isChecking,
      isStale,
      lastCheckedAt,
      lastAttemptAt,
      lastAttemptFailed: refreshFailed,
      errorMessage,
      autoRefresh,
      setAutoRefresh,
      refreshNow,
      headerStatus: view.summary.status,
      headerLabel: view.summary.label,
      view,
    }),
    [
      snapshot,
      isChecking,
      isStale,
      lastCheckedAt,
      lastAttemptAt,
      refreshFailed,
      errorMessage,
      autoRefresh,
      setAutoRefresh,
      refreshNow,
      view,
    ],
  );

  return (
    <SystemStatusContext.Provider value={value}>
      {children}
    </SystemStatusContext.Provider>
  );
}

export function useSystemStatus(): SystemStatusContextValue {
  const ctx = React.useContext(SystemStatusContext);
  if (!ctx) {
    throw new Error("useSystemStatus must be used within StatusProvider");
  }
  return ctx;
}
