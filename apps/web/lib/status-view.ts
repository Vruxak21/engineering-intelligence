import type {
  ReadinessChecks,
  SemanticStatus,
  SystemStatusSnapshot,
} from "./status-types";

export interface StatusIndicatorView {
  status: SemanticStatus;
  label: string;
}

export interface StatusBannerView {
  variant: "success" | "info" | "warning" | "destructive" | "neutral";
  title: string;
  description: string;
}

export type StatusCondition =
  | "checking"
  | "endpoint_unreachable"
  | "configuration_error"
  | "api_unreachable"
  | "unverified"
  | "inconsistent"
  | "core_unavailable"
  | "worker_inactive"
  | "ai_unavailable"
  | "all_ready";

export interface StatusView {
  condition: StatusCondition;
  /** True when a retained snapshot is displayed but is no longer current. */
  lastKnown: boolean;
  summary: StatusIndicatorView;
  api: StatusIndicatorView;
  core: StatusIndicatorView;
  worker: StatusIndicatorView;
  ai: StatusIndicatorView;
  checks: Record<keyof ReadinessChecks, StatusIndicatorView>;
  banner: StatusBannerView | null;
}

export interface StatusViewInput {
  snapshot: SystemStatusSnapshot | null;
  isChecking: boolean;
  isStale: boolean;
}

const CHECKING: StatusIndicatorView = { status: "checking", label: "Checking" };
const UNKNOWN: StatusIndicatorView = { status: "unknown", label: "Unknown" };

function conditionOf(
  snapshot: SystemStatusSnapshot | null,
  isChecking: boolean,
): StatusCondition {
  if (!snapshot) return isChecking ? "checking" : "endpoint_unreachable";
  if (snapshot.reason === "configuration_error") return "configuration_error";
  if (snapshot.reason === "inconsistent_response") return "inconsistent";
  const { readiness } = snapshot;
  if (!readiness) {
    return snapshot.apiProcess === "unavailable" &&
      (snapshot.reason === "unreachable" || snapshot.reason === "timeout")
      ? "api_unreachable"
      : "unverified";
  }
  if (!snapshot.coreReady) return "core_unavailable";
  if (readiness.checks.worker !== "ready") return "worker_inactive";
  if (!snapshot.aiReady) return "ai_unavailable";
  return "all_ready";
}

const SUMMARY: Record<StatusCondition, StatusIndicatorView> = {
  checking: CHECKING,
  endpoint_unreachable: { status: "unknown", label: "Status unavailable" },
  configuration_error: { status: "unavailable", label: "API misconfigured" },
  api_unreachable: { status: "unavailable", label: "API offline" },
  unverified: { status: "unknown", label: "Status unverified" },
  inconsistent: { status: "unknown", label: "Status inconsistent" },
  core_unavailable: { status: "unavailable", label: "Core unavailable" },
  worker_inactive: {
    status: "degraded",
    label: "Core ready · Worker inactive",
  },
  ai_unavailable: { status: "available", label: "Core ready · AI offline" },
  all_ready: { status: "available", label: "Environment ready" },
};

function requiredCheck(value: "ready" | "unavailable"): StatusIndicatorView {
  return value === "ready"
    ? { status: "available", label: "Ready" }
    : { status: "unavailable", label: "Unavailable" };
}

function workerCheck(value: "ready" | "unavailable"): StatusIndicatorView {
  return value === "ready"
    ? { status: "available", label: "Recent activity" }
    : { status: "degraded", label: "Not detected" };
}

function optionalCheck(
  value: "available" | "unavailable" | "unknown",
  ollamaOnline: boolean,
): StatusIndicatorView {
  if (value === "available") return { status: "available", label: "Available" };
  if (!ollamaOnline) {
    return { status: "not_configured", label: "Service offline" };
  }
  if (value === "unavailable") {
    return { status: "unavailable", label: "Not installed" };
  }
  return UNKNOWN;
}

function asLastKnown(view: StatusIndicatorView): StatusIndicatorView {
  if (view.status === "checking" || view.status === "unknown") return view;
  return { status: "stale", label: `${view.label} (last known)` };
}

function bannerOf(
  condition: StatusCondition,
  snapshot: SystemStatusSnapshot | null,
): StatusBannerView | null {
  const aiReady = snapshot?.aiReady ?? false;
  switch (condition) {
    case "core_unavailable":
      return {
        variant: "destructive",
        title: "Required infrastructure attention needed",
        description:
          "One or more required checks (PostgreSQL, pgvector, queue or storage) did not pass. Core workspace features are unavailable until they recover.",
      };
    case "worker_inactive":
      return {
        variant: "warning",
        title: "Core infrastructure ready · Background worker unavailable",
        description: `PostgreSQL, pgvector, queue and storage checks passed. Recent worker activity was not detected, so background processing may be unavailable.${aiReady ? "" : " Optional local AI is also unavailable."}`,
      };
    case "ai_unavailable":
      return {
        variant: "info",
        title: "Core workspace ready · Optional AI unavailable",
        description:
          "PostgreSQL, pgvector, queue and storage checks passed and recent worker activity was detected. Optional local AI is offline or missing configured models.",
      };
    case "all_ready":
      return {
        variant: "success",
        title: "All local checks passed",
        description:
          "Required infrastructure is ready, recent worker activity was detected and the local AI service listed its configured models as present.",
      };
    default:
      return null;
  }
}

/**
 * Single presentation model for every status consumer. Derived only from the normalized
 * snapshot, so the header, overview, diagnostics and settings cannot disagree.
 */
export function buildStatusView({
  snapshot,
  isChecking,
  isStale,
}: StatusViewInput): StatusView {
  const condition = conditionOf(snapshot, isChecking);
  const lastKnown = Boolean(snapshot && isStale);
  const checks = snapshot?.readiness?.checks;
  const initialChecking = !snapshot && isChecking;

  const api: StatusIndicatorView = initialChecking
    ? CHECKING
    : !snapshot
      ? UNKNOWN
      : snapshot.apiProcess === "available"
        ? { status: "available", label: "Reachable" }
        : condition === "api_unreachable" || condition === "configuration_error"
          ? { status: "unavailable", label: "Offline" }
          : UNKNOWN;

  const core: StatusIndicatorView = initialChecking
    ? CHECKING
    : !checks
      ? UNKNOWN
      : snapshot?.coreReady
        ? { status: "available", label: "Ready" }
        : { status: "unavailable", label: "Unavailable" };

  const worker: StatusIndicatorView = initialChecking
    ? CHECKING
    : checks
      ? workerCheck(checks.worker)
      : UNKNOWN;

  const ai: StatusIndicatorView = initialChecking
    ? CHECKING
    : !checks
      ? UNKNOWN
      : snapshot?.aiReady
        ? { status: "available", label: "Available" }
        : checks.ollama === "available"
          ? { status: "degraded", label: "Partial" }
          : { status: "not_configured", label: "Offline (optional)" };

  const fallback = initialChecking ? CHECKING : UNKNOWN;
  const ollamaOnline = checks?.ollama === "available";
  const detail: StatusView["checks"] = checks
    ? {
        database: requiredCheck(checks.database),
        pgvector: requiredCheck(checks.pgvector),
        queue: requiredCheck(checks.queue),
        storage: requiredCheck(checks.storage),
        worker: workerCheck(checks.worker),
        ollama:
          checks.ollama === "available"
            ? { status: "available", label: "Available" }
            : { status: "not_configured", label: "Service offline" },
        chatModel: optionalCheck(checks.chatModel, ollamaOnline),
        embeddingModel: optionalCheck(checks.embeddingModel, ollamaOnline),
      }
    : {
        database: fallback,
        pgvector: fallback,
        queue: fallback,
        storage: fallback,
        worker: fallback,
        ollama: fallback,
        chatModel: fallback,
        embeddingModel: fallback,
      };

  let banner = bannerOf(condition, snapshot);
  let summary = SUMMARY[condition];
  let rows = { api, core, worker, ai, checks: detail };

  if (lastKnown) {
    summary = { status: "stale", label: "Status stale" };
    rows = {
      api: asLastKnown(api),
      core: asLastKnown(core),
      worker: asLastKnown(worker),
      ai: asLastKnown(ai),
      checks: Object.fromEntries(
        Object.entries(detail).map(([key, value]) => [key, asLastKnown(value)]),
      ) as StatusView["checks"],
    };
    if (banner) {
      banner = {
        variant: "neutral",
        title: `Last known: ${banner.title}`,
        description: `${banner.description} This result is no longer current.`,
      };
    }
  }

  return { condition, lastKnown, summary, banner, ...rows };
}
