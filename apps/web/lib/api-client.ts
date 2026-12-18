import "server-only";
import {
  apiHealthSchema,
  apiReadinessSchema,
  isAiReady,
  isCoreReady,
  type ApiHealthResponse,
  type ApiReadinessResponse,
  type SemanticStatus,
  type StatusFailureReason,
  type SystemStatusSnapshot,
} from "./status-types";

const DEFAULT_API_PORT = "3001";
const DEFAULT_TIMEOUT_MS = 4000;
/**
 * Upper bound on bytes read from each upstream status body. The real /health payload is
 * 15 bytes and /ready is about 220 bytes; 64 KiB leaves wide headroom for additive fields
 * while keeping a misbehaving local process from growing adapter memory without bound.
 */
export const MAX_STATUS_BODY_BYTES = 64 * 1024;
const ALLOWED_LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "[::1]",
]);

export class ApiOriginValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiOriginValidationError";
  }
}

export type ApiEnv = Record<string, string | undefined> & {
  API_PORT?: string;
  API_ORIGIN?: string;
};

export function resolveApiOrigin(env: ApiEnv = process.env): string {
  const rawOrigin = env.API_ORIGIN?.trim();
  if (rawOrigin) {
    let parsed: URL;
    try {
      parsed = new URL(rawOrigin);
    } catch {
      throw new ApiOriginValidationError(
        "API_ORIGIN must be a valid local loopback origin",
      );
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ApiOriginValidationError(
        "API_ORIGIN must use http or https protocol",
      );
    }

    if (parsed.username !== "" || parsed.password !== "") {
      throw new ApiOriginValidationError(
        "API_ORIGIN must not contain credentials",
      );
    }

    if (parsed.pathname !== "/" && parsed.pathname !== "") {
      throw new ApiOriginValidationError("API_ORIGIN must not include a path");
    }

    if (parsed.search !== "" || parsed.hash !== "") {
      throw new ApiOriginValidationError(
        "API_ORIGIN must not include query or fragment parameters",
      );
    }

    const hostname = parsed.hostname.toLowerCase();
    if (!ALLOWED_LOOPBACK_HOSTS.has(hostname)) {
      throw new ApiOriginValidationError(
        "API_ORIGIN must resolve strictly to a loopback host",
      );
    }

    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (
        !/^\d+$/.test(parsed.port) ||
        !Number.isInteger(portNum) ||
        portNum < 1 ||
        portNum > 65535
      ) {
        throw new ApiOriginValidationError(
          "API_ORIGIN port must be between 1 and 65535",
        );
      }
    }

    return `${parsed.protocol}//${parsed.host}`;
  }

  const rawPort = env.API_PORT?.trim() || DEFAULT_API_PORT;
  if (!/^\d+$/.test(rawPort)) {
    throw new ApiOriginValidationError(
      "API_PORT must be a decimal integer between 1 and 65535",
    );
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ApiOriginValidationError(
      "API_PORT must be a decimal integer between 1 and 65535",
    );
  }

  return `http://127.0.0.1:${port}`;
}

type DerivedStatus = Pick<
  SystemStatusSnapshot,
  "apiProcess" | "coreReady" | "aiReady" | "overallStatus" | "message"
>;

/**
 * Classifies verified readiness checks. Core readiness follows the Fastify policy exactly:
 * database, pgvector, queue and storage. A missing worker heartbeat and local AI are
 * reported separately and never turn healthy required infrastructure into an outage.
 */
export function deriveOverallStatus(
  health: ApiHealthResponse | null,
  readiness: ApiReadinessResponse | null,
): DerivedStatus {
  if (!health) {
    return {
      apiProcess: "unavailable",
      coreReady: false,
      aiReady: false,
      overallStatus: "unavailable",
      message: "Local API process is not reachable.",
    };
  }

  if (!readiness) {
    return {
      apiProcess: "available",
      coreReady: false,
      aiReady: false,
      overallStatus: "unknown",
      message:
        "Local API responded to health checks, but readiness diagnostics could not be verified.",
    };
  }

  const { checks } = readiness;
  const coreReady = isCoreReady(checks);
  const aiReady = isAiReady(checks);
  const workerActive = checks.worker === "ready";

  if (!coreReady) {
    return {
      apiProcess: "available",
      coreReady: false,
      aiReady,
      overallStatus: "unavailable",
      message:
        "One or more required local infrastructure checks are unavailable.",
    };
  }

  const aiNote = aiReady
    ? "Optional local AI reported its service and configured models available."
    : "Optional local AI is unavailable or incomplete.";

  if (!workerActive) {
    return {
      apiProcess: "available",
      coreReady: true,
      aiReady,
      overallStatus: "degraded",
      message: `Core infrastructure ready. Background worker unavailable: recent worker activity was not detected, so background processing may be unavailable. ${aiNote}`,
    };
  }

  return {
    apiProcess: "available",
    coreReady: true,
    aiReady,
    overallStatus: "available",
    message: `Core infrastructure ready. Recent background worker activity detected. ${aiNote}`,
  };
}

export interface FetchBackendStatusOptions {
  env?: ApiEnv;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  now?: () => Date;
  maxBodyBytes?: number;
}

type EndpointResult =
  | { ok: true; data: unknown; status: number }
  | {
      ok: false;
      reason: "timeout" | "unreachable" | "http_error" | "invalid_response";
    };

/** Reads at most `limit` bytes, cancelling the stream as soon as the bound is exceeded. */
export async function readBoundedText(
  body: ReadableStream<Uint8Array>,
  declaredLength: string | null,
  limit: number,
  signal: AbortSignal,
): Promise<string | null> {
  const reader = body.getReader();
  const cancel = () => void reader.cancel().catch(() => {});
  // End a stalled read on deadline or caller cancellation even if the fetch
  // implementation does not propagate the abort to the body stream.
  signal.addEventListener("abort", cancel, { once: true });
  try {
    // An abort that fired before the listener was attached would never reach it.
    if (signal.aborted) {
      cancel();
      signal.throwIfAborted();
    }
    if (declaredLength !== null && Number(declaredLength) > limit) {
      cancel();
      return null;
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        cancel();
        return null;
      }
      try {
        text += decoder.decode(chunk.value, { stream: true });
      } catch {
        cancel();
        return null;
      }
    }
    try {
      return text + decoder.decode();
    } catch {
      return null;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

async function fetchJsonEndpoint(
  url: string,
  allowedStatuses: readonly number[],
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  maxBodyBytes: number,
): Promise<EndpointResult> {
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/json",
      },
      cache: "no-store",
      redirect: "error",
      signal,
    });

    if (!allowedStatuses.includes(response.status)) {
      void response.body?.cancel().catch(() => {});
      return { ok: false, reason: "http_error" };
    }

    if (!response.body) return { ok: false, reason: "invalid_response" };
    const text = await readBoundedText(
      response.body,
      response.headers.get("content-length"),
      maxBodyBytes,
      signal,
    );
    if (text === null) return { ok: false, reason: "invalid_response" };
    try {
      return { ok: true, data: JSON.parse(text), status: response.status };
    } catch {
      return { ok: false, reason: "invalid_response" };
    }
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      return { ok: false, reason: "timeout" };
    }
    return { ok: false, reason: "unreachable" };
  }
}

function unverifiedSnapshot(
  checkedAt: string,
  apiProcess: "available" | "unavailable",
  overallStatus: SemanticStatus,
  reason: Exclude<StatusFailureReason, "none">,
  message: string,
  health: ApiHealthResponse | null,
): SystemStatusSnapshot {
  return {
    checkedAt,
    apiProcess,
    coreReady: false,
    aiReady: false,
    overallStatus,
    reason,
    message,
    health,
    readiness: null,
  };
}

const INCONSISTENT_MESSAGE =
  "The local API returned contradictory readiness evidence. Current capability status is unverified.";

export async function fetchBackendStatus(
  options: FetchBackendStatusOptions = {},
): Promise<SystemStatusSnapshot> {
  const checkedAt = (options.now?.() ?? new Date()).toISOString();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_STATUS_BODY_BYTES;

  let origin: string;
  try {
    origin = resolveApiOrigin(options.env);
  } catch {
    return unverifiedSnapshot(
      checkedAt,
      "unavailable",
      "unavailable",
      "configuration_error",
      "Backend API target configuration is invalid.",
      null,
    );
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  // The upstream HTTP status is kept alongside each body until normalization completes.
  const [healthRes, readyRes] = await Promise.all([
    fetchJsonEndpoint(
      `${origin}/health`,
      [200],
      fetchImpl,
      combinedSignal,
      maxBodyBytes,
    ),
    fetchJsonEndpoint(
      `${origin}/ready`,
      [200, 503],
      fetchImpl,
      combinedSignal,
      maxBodyBytes,
    ),
  ]);

  // A caller that cancelled (for example a superseded or disconnected request) receives
  // no snapshot: reporting its own cancellation as an upstream timeout would be misleading.
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new DOMException("The status request was cancelled.", "AbortError");
  }

  const parsedHealth = healthRes.ok
    ? apiHealthSchema.safeParse(healthRes.data)
    : null;
  const health = parsedHealth?.success ? parsedHealth.data : null;
  const parsedReady = readyRes.ok
    ? apiReadinessSchema.safeParse(readyRes.data)
    : null;
  const readiness = parsedReady?.success ? parsedReady.data : null;

  if (!health) {
    const reason = !healthRes.ok ? healthRes.reason : "invalid_response";
    if (readiness && (reason === "timeout" || reason === "unreachable")) {
      // Readiness answered, so the process responded, but the liveness check did not
      // complete. That is incomplete evidence, not a contradiction.
      return unverifiedSnapshot(
        checkedAt,
        "available",
        "unknown",
        reason,
        reason === "timeout"
          ? "Local API readiness responded, but its health check timed out. Current status is unverified."
          : "Local API readiness responded, but its health check could not be reached. Current status is unverified.",
        null,
      );
    }
    if (readiness) {
      // Liveness answered with an error or an invalid body while readiness answered:
      // the two endpoints disagree, so neither can be trusted alone. The process did
      // respond, so it is reported as available with unverified capabilities.
      return unverifiedSnapshot(
        checkedAt,
        "available",
        "unknown",
        "inconsistent_response",
        INCONSISTENT_MESSAGE,
        null,
      );
    }
    if (reason === "invalid_response" || reason === "http_error") {
      return unverifiedSnapshot(
        checkedAt,
        "unavailable",
        "unknown",
        reason,
        "Local API returned an unexpected health response. Current status is unverified.",
        null,
      );
    }
    return unverifiedSnapshot(
      checkedAt,
      "unavailable",
      "unavailable",
      reason,
      reason === "timeout"
        ? "Timed out waiting for the local API process."
        : "Local API process is not reachable.",
      null,
    );
  }

  if (!readyRes.ok || !readiness) {
    const reason = !readyRes.ok ? readyRes.reason : "invalid_response";
    return unverifiedSnapshot(
      checkedAt,
      "available",
      "unknown",
      reason,
      reason === "timeout"
        ? "Local API health responded, but readiness checks timed out. Current status is unverified."
        : "Local API health responded, but readiness checks returned an invalid response. Current status is unverified.",
      health,
    );
  }

  const coreReady = isCoreReady(readiness.checks);
  const consistent =
    (readyRes.status === 200) === coreReady &&
    (readiness.status === "ready") === coreReady;
  if (!consistent) {
    return unverifiedSnapshot(
      checkedAt,
      "available",
      "unknown",
      "inconsistent_response",
      INCONSISTENT_MESSAGE,
      health,
    );
  }

  return {
    checkedAt,
    ...deriveOverallStatus(health, readiness),
    reason: "none",
    health,
    readiness,
  };
}
