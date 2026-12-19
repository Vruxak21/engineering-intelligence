"use client";

import * as React from "react";
import { STATUS_LABELS, PHASE_LABELS } from "@/lib/repository-client";
import type { Repository } from "@/lib/repository-client";

export const POLL_INTERVAL_MS = 2000;
const MAX_BACKOFF_STEPS = 4;

/**
 * Polls while `active` (ING-001 review C-1, C-3, C-10):
 * - one request at a time: the next starts only after the previous one settled;
 * - every request gets an abort signal, aborted when polling stops or `poll` changes;
 * - nothing is requested while the tab is hidden; returning to it polls at once;
 * - `poll` returns false on failure, which backs off (2, 4, 8, 16, 32 s).
 */
export function usePolling(
  poll: (signal: AbortSignal) => Promise<boolean>,
  active: boolean,
  intervalMs = POLL_INTERVAL_MS,
) {
  React.useEffect(() => {
    if (!active) return;
    let stopped = false;
    let running = false;
    let failures = 0;
    let timer: number | undefined;
    let controller: AbortController | undefined;

    async function tick() {
      timer = undefined;
      if (stopped || running) return;
      // Resumed by the visibilitychange listener below.
      if (document.visibilityState === "hidden") return;
      running = true;
      controller = new AbortController();
      const signal = controller.signal;
      const ok = await poll(signal).catch(() => false);
      running = false;
      if (stopped || signal.aborted) return;
      failures = ok ? 0 : Math.min(failures + 1, MAX_BACKOFF_STEPS);
      timer = window.setTimeout(() => void tick(), intervalMs * 2 ** failures);
    }

    function onVisibilityChange() {
      if (document.visibilityState !== "visible" || running) return;
      if (timer !== undefined) window.clearTimeout(timer);
      void tick();
    }

    timer = window.setTimeout(() => void tick(), intervalMs);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [poll, active, intervalMs]);
}

function describe(repository: Repository) {
  const latest = repository.latestImport;
  if (
    latest &&
    (latest.status === "queued" ||
      latest.status === "running" ||
      latest.status === "cancel_requested")
  )
    return latest.status === "cancel_requested"
      ? "Cancelling"
      : PHASE_LABELS[latest.phase];
  // A repository with a snapshot stays "ready" when a re-import fails or is cancelled, so
  // the outcome of the latest import is announced explicitly.
  if (repository.status !== "deleting" && latest?.status === "failed")
    return "Import failed";
  if (repository.status !== "deleting" && latest?.status === "cancelled")
    return "Import cancelled";
  return STATUS_LABELS[repository.status];
}

/**
 * Text for a polite live region when a repository's status or import phase changes (not
 * on first load and not for every percentage step; review C-4).
 */
export function useStatusAnnouncement(repositories: Repository[] | null) {
  const previous = React.useRef<Map<string, string> | null>(null);
  const [message, setMessage] = React.useState("");
  React.useEffect(() => {
    if (!repositories) return;
    const current = new Map(
      repositories.map((repository) => [repository.id, describe(repository)]),
    );
    const before = previous.current;
    previous.current = current;
    if (!before) return;
    const changes = repositories
      .filter((repository) => {
        const earlier = before.get(repository.id);
        return earlier !== undefined && earlier !== current.get(repository.id);
      })
      .map(
        (repository) =>
          `${repository.owner}/${repository.name}: ${current.get(repository.id)}.`,
      );
    if (changes.length > 0) setMessage(changes.join(" "));
  }, [repositories]);
  return message;
}

/** A visually hidden polite live region; it is rendered before any message arrives. */
export function LiveAnnouncer({ message }: { message: string }) {
  return (
    <div
      className="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {message}
    </div>
  );
}
