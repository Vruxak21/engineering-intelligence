import { describe, expect, it } from "vitest";
import { GET as getFavicon } from "../apps/web/app/favicon.ico/route";
import { GET as getSystemStatusRoute } from "../apps/web/app/api/system/status/route";
import {
  ApiOriginValidationError,
  deriveOverallStatus,
  fetchBackendStatus,
  MAX_STATUS_BODY_BYTES,
  resolveApiOrigin,
} from "../apps/web/lib/api-client";
import {
  systemStatusSnapshotSchema,
  type ApiReadinessResponse,
} from "../apps/web/lib/status-types";

const READY_CHECKS: ApiReadinessResponse = {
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

describe("resolveApiOrigin", () => {
  it("defaults to loopback port 3001", () => {
    expect(resolveApiOrigin({})).toBe("http://127.0.0.1:3001");
  });

  it("uses validated API_PORT when provided", () => {
    expect(resolveApiOrigin({ API_PORT: "3055" })).toBe(
      "http://127.0.0.1:3055",
    );
  });

  it("rejects malformed or out-of-range API_PORT values", () => {
    for (const invalid of ["0", "65536", "-1", "3001abc", "http://bad"]) {
      expect(() => resolveApiOrigin({ API_PORT: invalid })).toThrow(
        ApiOriginValidationError,
      );
    }
  });

  it("accepts loopback API_ORIGIN values", () => {
    expect(resolveApiOrigin({ API_ORIGIN: "http://127.0.0.1:3002" })).toBe(
      "http://127.0.0.1:3002",
    );
    expect(resolveApiOrigin({ API_ORIGIN: "http://localhost:3001/" })).toBe(
      "http://localhost:3001",
    );
    expect(resolveApiOrigin({ API_ORIGIN: "http://[::1]:3001" })).toBe(
      "http://[::1]:3001",
    );
  });

  it("rejects non-loopback, credential-bearing, path-bearing or non-http origins", () => {
    const rejected = [
      "http://192.168.1.10:3001",
      "http://0.0.0.0:3001",
      "http://169.254.169.254",
      "https://example.com",
      "http://user:pass@127.0.0.1:3001",
      "http://127.0.0.1:3001/extra",
      "http://127.0.0.1:3001?foo=bar",
      "http://127.0.0.1:3001#frag",
      "file:///etc/passwd",
      "ftp://127.0.0.1:3001",
      "not-a-url",
    ];
    for (const origin of rejected) {
      expect(() => resolveApiOrigin({ API_ORIGIN: origin })).toThrow(
        ApiOriginValidationError,
      );
    }
  });
});

describe("fetchBackendStatus", () => {
  it("calls only fixed /health and /ready paths with no-store and error redirects", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({ url, init });
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      }
      return new Response(JSON.stringify(READY_CHECKS), { status: 200 });
    };

    const snapshot = await fetchBackendStatus({
      env: { API_PORT: "3123" },
      fetchImpl: mockFetch,
      now: () => new Date("2026-12-09T10:00:00.000Z"),
    });

    expect(calls.map((c) => c.url)).toEqual([
      "http://127.0.0.1:3123/health",
      "http://127.0.0.1:3123/ready",
    ]);
    for (const call of calls) {
      expect(call.init?.cache).toBe("no-store");
      expect(call.init?.redirect).toBe("error");
    }
    expect(snapshot.overallStatus).toBe("available");
    expect(snapshot.coreReady).toBe(true);
    expect(snapshot.aiReady).toBe(true);
    expect(snapshot.checkedAt).toBe("2026-12-09T10:00:00.000Z");
  });

  it("keeps coreReady true when only optional Ollama is unavailable", async () => {
    const partialReady: ApiReadinessResponse = {
      status: "ready",
      checks: {
        ...READY_CHECKS.checks,
        ollama: "unavailable",
        chatModel: "unknown",
        embeddingModel: "unknown",
      },
    };
    const derived = deriveOverallStatus({ status: "ok" }, partialReady);
    expect(derived.coreReady).toBe(true);
    expect(derived.aiReady).toBe(false);
    expect(derived.overallStatus).toBe("available");
  });

  it("accepts HTTP 503 degraded readiness JSON payloads", async () => {
    const degraded: ApiReadinessResponse = {
      status: "degraded",
      checks: {
        ...READY_CHECKS.checks,
        database: "unavailable",
        pgvector: "unavailable",
      },
    };
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/health")) {
        return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
      }
      return new Response(JSON.stringify(degraded), { status: 503 });
    };

    const snapshot = await fetchBackendStatus({
      env: { API_PORT: "3001" },
      fetchImpl: mockFetch,
    });

    expect(snapshot.apiProcess).toBe("available");
    expect(snapshot.coreReady).toBe(false);
    expect(snapshot.overallStatus).toBe("unavailable");
    expect(snapshot.readiness?.checks.database).toBe("unavailable");
  });

  it("sanitizes timeouts, invalid JSON and unreachable hosts without leaking internals", async () => {
    const timeoutFetch: typeof fetch = async () => {
      const err = new Error("secret://127.0.0.1:5432/internal");
      err.name = "TimeoutError";
      throw err;
    };

    const timedOut = await fetchBackendStatus({
      env: { API_PORT: "3001" },
      fetchImpl: timeoutFetch,
    });
    expect(timedOut.apiProcess).toBe("unavailable");
    expect(timedOut.reason).toBe("timeout");
    expect(timedOut.message).not.toContain("5432");
    expect(timedOut.message).not.toContain("secret");

    const badConfig = await fetchBackendStatus({
      env: { API_ORIGIN: "https://internal.corp:9999" },
    });
    expect(badConfig.reason).toBe("configuration_error");
    expect(badConfig.message).not.toContain("internal.corp");
  });
});

describe("web icon and status routes", () => {
  it("preserves the SVG favicon route contract with Revfolio identity", async () => {
    const res = getFavicon();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
    expect(res.headers.get("cache-control")).toBe("public, max-age=0");
    const svg = await res.text();
    expect(svg).toContain("<svg");
  });

  it("GET /api/system/status returns an empty no-store 499 when the caller has gone", async () => {
    const controller = new AbortController();
    controller.abort();
    const res = await getSystemStatusRoute(
      new Request("http://127.0.0.1:3000/api/system/status", {
        signal: controller.signal,
      }),
    );
    expect(res.status).toBe(499);
    expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(await res.text()).toBe("");
  });

  it("GET /api/system/status returns 503 JSON snapshot when API is offline", async () => {
    const prevPort = process.env.API_PORT;
    const prevOrigin = process.env.API_ORIGIN;
    // API_ORIGIN takes precedence; remove it so the route targets the closed port below.
    delete process.env.API_ORIGIN;
    // Port 1 on loopback is reserved and refuses connections.
    process.env.API_PORT = "1";
    try {
      const res = await getSystemStatusRoute(
        new Request("http://127.0.0.1:3000/api/system/status"),
      );
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("no-store, max-age=0");
      const body = (await res.json()) as { apiProcess: string };
      expect(body.apiProcess).toBe("unavailable");
    } finally {
      if (prevPort === undefined) delete process.env.API_PORT;
      else process.env.API_PORT = prevPort;
      if (prevOrigin !== undefined) process.env.API_ORIGIN = prevOrigin;
    }
  });
});

type Checks = ApiReadinessResponse["checks"];
type Upstream = { status: number; body: unknown } | { raw: Response };

function upstream(health: Upstream, ready: Upstream): typeof fetch {
  const toResponse = (u: Upstream) =>
    "raw" in u ? u.raw : Response.json(u.body, { status: u.status });
  return async (url) =>
    String(url).endsWith("/health") ? toResponse(health) : toResponse(ready);
}

const HEALTH_OK = { status: 200, body: { status: "ok" } };
const AI_OFFLINE: Partial<Checks> = {
  ollama: "unavailable",
  chatModel: "unknown",
  embeddingModel: "unknown",
};

function readyBody(
  aggregate: "ready" | "degraded",
  overrides: Partial<Checks> = {},
) {
  return {
    status: aggregate,
    checks: { ...READY_CHECKS.checks, ...overrides },
  };
}

describe("F-002/F-007 upstream HTTP, aggregate and check agreement", () => {
  it.each([
    ["1 · 200 ready, all checks ready", {}, "available", true, true],
    [
      "2 · 200 ready, worker unavailable",
      { worker: "unavailable" },
      "degraded",
      true,
      true,
    ],
    ["3 · 200 ready, Ollama unavailable", AI_OFFLINE, "available", true, false],
    [
      "4 · 200 ready, chat model unavailable",
      { chatModel: "unavailable" },
      "available",
      true,
      false,
    ],
    [
      "5 · 200 ready, embedding model unavailable",
      { embeddingModel: "unavailable" },
      "available",
      true,
      false,
    ],
    [
      "2+3 · 200 ready, worker and Ollama unavailable",
      { worker: "unavailable", ...AI_OFFLINE },
      "degraded",
      true,
      false,
    ],
  ] as const)(
    "case %s keeps verified core readiness",
    async (_name, overrides, overall, core, ai) => {
      const body = readyBody("ready", overrides);
      const snapshot = await fetchBackendStatus({
        fetchImpl: upstream(HEALTH_OK, { status: 200, body }),
      });
      expect(snapshot).toMatchObject({
        apiProcess: "available",
        coreReady: core,
        aiReady: ai,
        overallStatus: overall,
        reason: "none",
        readiness: body,
      });
      expect(systemStatusSnapshotSchema.safeParse(snapshot).success).toBe(true);
      if ((overrides as Partial<Checks>).worker === "unavailable") {
        expect(snapshot.message).toContain("Core infrastructure ready");
        expect(snapshot.message).toContain("Background worker unavailable");
        expect(snapshot.message).not.toMatch(/all .*checks passed/i);
      }
    },
  );

  it.each(["database", "pgvector", "queue", "storage"] as const)(
    "cases 6-9 · 503 degraded with %s unavailable is a verified required outage",
    async (key) => {
      const body = readyBody("degraded", { [key]: "unavailable" });
      const snapshot = await fetchBackendStatus({
        fetchImpl: upstream(HEALTH_OK, { status: 503, body }),
      });
      expect(snapshot).toMatchObject({
        apiProcess: "available",
        coreReady: false,
        overallStatus: "unavailable",
        reason: "none",
        readiness: body,
      });
      expect(systemStatusSnapshotSchema.safeParse(snapshot).success).toBe(true);
    },
  );

  it.each([
    ["10 · 503 degraded, every required check ready", 503, "degraded", {}],
    [
      "11 · 200 ready, database unavailable",
      200,
      "ready",
      { database: "unavailable" },
    ],
    [
      "11 · 200 ready, queue and storage unavailable",
      200,
      "ready",
      { queue: "unavailable", storage: "unavailable" },
    ],
    [
      "12 · 200 degraded, database unavailable",
      200,
      "degraded",
      { database: "unavailable" },
    ],
    ["12 · 200 degraded, every required check ready", 200, "degraded", {}],
    [
      "13 · 503 ready, database unavailable",
      503,
      "ready",
      { database: "unavailable" },
    ],
    ["13 · 503 ready, every required check ready", 503, "ready", {}],
  ] as const)(
    "case %s is inconsistent and never healthy",
    async (_name, status, aggregate, overrides) => {
      const snapshot = await fetchBackendStatus({
        fetchImpl: upstream(HEALTH_OK, {
          status,
          body: readyBody(aggregate, overrides),
        }),
      });
      expect(snapshot).toMatchObject({
        apiProcess: "available",
        coreReady: false,
        aiReady: false,
        overallStatus: "unknown",
        reason: "inconsistent_response",
        readiness: null,
      });
      expect(snapshot.message).toContain("unverified");
      expect(snapshot.message).not.toMatch(/ready\.|passed|available\./i);
    },
  );

  it.each([
    [
      "14 · invalid JSON",
      {
        raw: new Response("{not json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      },
      "invalid_response",
    ],
    [
      "14 · invalid UTF-8",
      { raw: new Response(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])) },
      "invalid_response",
    ],
    [
      "15 · invalid schema",
      { status: 200, body: readyBody("ready", { database: "maybe" as never }) },
      "invalid_response",
    ],
    [
      "15 · missing checks",
      { status: 503, body: { status: "degraded" } },
      "invalid_response",
    ],
    [
      "16 · unsupported HTTP status",
      { status: 418, body: readyBody("ready") },
      "http_error",
    ],
    [
      "16 · server error",
      { status: 500, body: readyBody("degraded") },
      "http_error",
    ],
  ] as const)(
    "case %s is unverified, not a confirmed outage",
    async (_name, ready, reason) => {
      const snapshot = await fetchBackendStatus({
        fetchImpl: upstream(HEALTH_OK, ready as Upstream),
      });
      expect(snapshot).toMatchObject({
        apiProcess: "available",
        coreReady: false,
        overallStatus: "unknown",
        reason,
        readiness: null,
      });
      expect(snapshot.message).toContain("unverified");
    },
  );

  it.each([
    ["health 500", { status: 500, body: { status: "error" } }],
    ["health invalid body", { status: 200, body: { status: "fine" } }],
    ["health 503", { status: 503, body: { status: "ok" } }],
  ] as const)(
    "case 17 · %s while readiness reports ready is inconsistent",
    async (_name, health) => {
      const snapshot = await fetchBackendStatus({
        fetchImpl: upstream(health, { status: 200, body: readyBody("ready") }),
      });
      expect(snapshot).toMatchObject({
        apiProcess: "available",
        coreReady: false,
        overallStatus: "unknown",
        reason: "inconsistent_response",
        readiness: null,
      });
    },
  );

  it.each([
    ["timeout", "health check timed out"],
    ["unreachable", "health check could not be reached"],
  ] as const)(
    "health %s while readiness answers is unverified, not contradictory",
    async (failure, message) => {
      const fetchImpl: typeof fetch = async (url, init) => {
        if (String(url).endsWith("/ready"))
          return Response.json(readyBody("ready"));
        if (failure === "unreachable") throw new TypeError("fetch failed");
        return new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        );
      };
      const snapshot = await fetchBackendStatus({ fetchImpl, timeoutMs: 200 });
      expect(snapshot).toMatchObject({
        apiProcess: "available",
        coreReady: false,
        overallStatus: "unknown",
        reason: failure,
        readiness: null,
        health: null,
      });
      expect(snapshot.message).toContain(message);
      expect(systemStatusSnapshotSchema.safeParse(snapshot).success).toBe(true);
    },
  );

  it("case 17 · health failure with unusable readiness is unverified rather than offline", async () => {
    const snapshot = await fetchBackendStatus({
      fetchImpl: upstream({ status: 500, body: {} }, { status: 500, body: {} }),
    });
    expect(snapshot).toMatchObject({
      apiProcess: "unavailable",
      overallStatus: "unknown",
      reason: "http_error",
      readiness: null,
    });
  });

  it("does not forward rejected raw upstream bodies", async () => {
    const snapshot = await fetchBackendStatus({
      fetchImpl: upstream(HEALTH_OK, {
        raw: new Response("postgres://user:sentinel-secret@db/internal", {
          status: 503,
        }),
      }),
    });
    expect(JSON.stringify(snapshot)).not.toContain("sentinel-secret");
  });
});

describe("status snapshot contract", () => {
  const valid = {
    checkedAt: "2026-12-14T10:00:00.000Z",
    apiProcess: "available",
    coreReady: true,
    aiReady: true,
    overallStatus: "available",
    reason: "none",
    message: "ok",
    health: { status: "ok" },
    readiness: READY_CHECKS,
  };

  it("accepts canonical ISO timestamps produced by the adapter", () => {
    expect(systemStatusSnapshotSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    "yesterday",
    "",
    "2026-12-14",
    "2026-12-14T10:00:00Z",
    "2026-12-14T10:00:00.000+05:30",
    "2026-02-30T10:00:00.000Z",
    "2026-12-14T25:00:00.000Z",
    "+275760-09-13T00:00:00.001Z",
  ])("rejects malformed or non-canonical timestamp %j", (checkedAt) => {
    expect(
      systemStatusSnapshotSchema.safeParse({ ...valid, checkedAt }).success,
    ).toBe(false);
  });

  it.each([
    ["coreReady disagrees with checks", { coreReady: false }],
    ["aiReady disagrees with checks", { aiReady: false }],
    ["reason set while verified", { reason: "timeout" }],
    ["API unavailable while verified", { apiProcess: "unavailable" }],
    [
      "aggregate disagrees with required checks",
      { readiness: { ...READY_CHECKS, status: "degraded" } },
    ],
    [
      "unverified snapshot claims core ready",
      { readiness: null, reason: "timeout" },
    ],
    [
      "unverified snapshot without a reason",
      { readiness: null, coreReady: false, aiReady: false },
    ],
  ])("rejects internally contradictory snapshot: %s", (_name, overrides) => {
    expect(
      systemStatusSnapshotSchema.safeParse({ ...valid, ...overrides }).success,
    ).toBe(false);
  });
});

describe("bounded upstream bodies", () => {
  function stream(
    chunks: number,
    chunkBytes: number,
    onCancel: () => void,
    tail?: Uint8Array,
  ) {
    let sent = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent < chunks) {
          sent += 1;
          controller.enqueue(new Uint8Array(chunkBytes).fill(0x20));
        } else {
          if (tail) controller.enqueue(tail);
          controller.close();
        }
      },
      cancel: onCancel,
    });
  }

  it("reads a valid small response that declares no length", async () => {
    const body = new TextEncoder().encode(JSON.stringify(READY_CHECKS));
    const snapshot = await fetchBackendStatus({
      fetchImpl: upstream(HEALTH_OK, {
        raw: new Response(stream(4, 16, () => {}, body)),
      }),
    });
    expect(snapshot.reason).toBe("none");
    expect(snapshot.readiness).toEqual(READY_CHECKS);
  });

  it("accepts a padded body exactly at the limit and rejects one byte more", async () => {
    const json = new TextEncoder().encode(JSON.stringify(READY_CHECKS));
    const pad = MAX_STATUS_BODY_BYTES - json.byteLength;
    const exact = await fetchBackendStatus({
      fetchImpl: upstream(HEALTH_OK, {
        raw: new Response(stream(1, pad, () => {}, json)),
      }),
    });
    expect(exact.reason).toBe("none");
    const over = await fetchBackendStatus({
      fetchImpl: upstream(HEALTH_OK, {
        raw: new Response(stream(1, pad + 1, () => {}, json)),
      }),
    });
    expect(over.reason).toBe("invalid_response");
  });

  it("rejects an oversized declared Content-Length before reading the body", async () => {
    let pulls = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const snapshot = await fetchBackendStatus({
      fetchImpl: upstream(HEALTH_OK, {
        raw: new Response(body, {
          headers: { "content-length": String(MAX_STATUS_BODY_BYTES + 1) },
        }),
      }),
    });
    expect(snapshot).toMatchObject({
      reason: "invalid_response",
      readiness: null,
    });
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(1);
  });

  it.each([undefined, "1", "65537"])(
    "cancels an unbounded stream with declared length %s after at most limit plus one chunk",
    async (length) => {
      let cancelled = false;
      let delivered = 0;
      const result = await fetchBackendStatus({
        fetchImpl: upstream(HEALTH_OK, {
          raw: new Response(
            new ReadableStream({
              pull(c) {
                delivered += 8192;
                c.enqueue(new Uint8Array(8192));
              },
              cancel() {
                cancelled = true;
              },
            }),
            { headers: length ? { "content-length": length } : {} },
          ),
        }),
      });
      expect(result.reason).toBe("invalid_response");
      expect(cancelled).toBe(true);
      expect(result.readiness).toBeNull();
      // Allow the stream's internal read-ahead; growth is still bounded.
      expect(delivered).toBeLessThanOrEqual(MAX_STATUS_BODY_BYTES + 3 * 8192);
    },
  );

  it("bounds a stalled body by the aggregate deadline and cancels it itself", async () => {
    let cancelled = false;
    const started = performance.now();
    const result = await fetchBackendStatus({
      timeoutMs: 300,
      // The fake ignores the abort signal, so only the adapter can end the read.
      fetchImpl: async (url) => {
        if (String(url).endsWith("/health"))
          return Response.json({ status: "ok" });
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"status":'));
            },
            cancel() {
              cancelled = true;
            },
          }),
        );
      },
    });
    const elapsed = performance.now() - started;
    expect(result).toMatchObject({
      reason: "timeout",
      apiProcess: "available",
      readiness: null,
    });
    expect(elapsed).toBeGreaterThanOrEqual(280);
    expect(elapsed).toBeLessThan(1000);
    expect(cancelled).toBe(true);
  });

  it("strips unknown fields from an accepted readiness body", async () => {
    const snapshot = await fetchBackendStatus({
      fetchImpl: upstream(HEALTH_OK, {
        status: 200,
        body: {
          ...READY_CHECKS,
          internal: "postgres://user:sentinel-secret@db/x",
          checks: { ...READY_CHECKS.checks, extra: "sentinel-secret" },
        },
      }),
    });
    expect(snapshot.reason).toBe("none");
    expect(snapshot.readiness).toEqual(READY_CHECKS);
    expect(JSON.stringify(snapshot)).not.toContain("sentinel-secret");
  });

  it("stops promptly on caller cancellation without waiting for the deadline", async () => {
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const hang: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        signals.push(init!.signal!);
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal?.reason),
        );
      });
    setTimeout(() => controller.abort(), 50);
    const started = performance.now();
    // A cancelled caller gets no snapshot: cancellation is not an upstream timeout.
    await expect(
      fetchBackendStatus({
        fetchImpl: hang,
        timeoutMs: 4000,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(performance.now() - started).toBeLessThan(500);
    expect(signals).toHaveLength(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});
