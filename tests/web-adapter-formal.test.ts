import http from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { createApp } from "../apps/api/src/app";
import {
  ApiOriginValidationError,
  fetchBackendStatus,
  resolveApiOrigin,
} from "../apps/web/lib/api-client";
import type { ApiReadinessResponse } from "../apps/web/lib/status-types";

async function startMockApiServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

const VALID_READY: ApiReadinessResponse = {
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

describe("Formal backend adapter security & origin boundary verification", () => {
  it("enforces API_ORIGIN precedence cleanly and rejects tricky non-loopback or bypass URLs", () => {
    expect(
      resolveApiOrigin({
        API_ORIGIN: "http://127.0.0.1:3888",
        API_PORT: "3001",
      }),
    ).toBe("http://127.0.0.1:3888");

    const bypassCandidates = [
      "http://127.0.0.1@evil.example:3001",
      "http://localhost.evil.example:3001",
      "http://127.0.0.2:3001",
      "http://[::ffff:127.0.0.1]:3001",
      "http://127.0.0.1:0",
      "http://127.0.0.1:65536",
      "http://127.0.0.1:3001//double-slash",
      "https://user@127.0.0.1:3001",
      "javascript:alert(1)",
    ];
    for (const candidate of bypassCandidates) {
      expect(() => resolveApiOrigin({ API_ORIGIN: candidate })).toThrow(
        ApiOriginValidationError,
      );
    }

    // WHATWG URL normalizes integer/octal notations strictly to literal 127.0.0.1
    expect(resolveApiOrigin({ API_ORIGIN: "http://0177.0.0.1:3001" })).toBe(
      "http://127.0.0.1:3001",
    );
    expect(resolveApiOrigin({ API_ORIGIN: "http://2130706433:3001" })).toBe(
      "http://127.0.0.1:3001",
    );
  });

  it("handles real HTTP 302 redirects, unexpected HTTP codes, invalid 503 bodies, contradictory health/ready, and malformed JSON", async () => {
    let scenario = "redirect";
    const srv = await startMockApiServer((req, res) => {
      if (scenario === "redirect") {
        res.writeHead(302, { Location: "http://127.0.0.1:1/steal" });
        res.end();
        return;
      }
      if (scenario === "invalid503") {
        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "ok" }));
          return;
        }
        res.writeHead(503, { "content-type": "application/json" });
        res.end("postgres://sentinel-secret:pw123@db/internal failed");
        return;
      }
      if (scenario === "contradictory") {
        if (req.url === "/health") {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "error" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(VALID_READY));
        return;
      }
      if (scenario === "unexpectedField") {
        if (req.url === "/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ status: "ok" }));
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            status: "ready",
            checks: { ...VALID_READY.checks, database: "invented-value" },
          }),
        );
      }
    });

    try {
      const redirectSnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
      });
      expect(redirectSnap.apiProcess).toBe("unavailable");

      scenario = "invalid503";
      const invalid503Snap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
      });
      expect(invalid503Snap.apiProcess).toBe("available");
      expect(invalid503Snap.coreReady).toBe(false);
      expect(invalid503Snap.readiness).toBeNull();
      expect(JSON.stringify(invalid503Snap)).not.toContain("sentinel-secret");

      scenario = "contradictory";
      const contradictorySnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
      });
      // Liveness failed while readiness answered: the process responded, but its
      // evidence is contradictory, so capabilities stay unverified.
      expect(contradictorySnap.apiProcess).toBe("available");
      expect(contradictorySnap.reason).toBe("inconsistent_response");
      expect(contradictorySnap.overallStatus).toBe("unknown");
      expect(contradictorySnap.coreReady).toBe(false);
      expect(contradictorySnap.readiness).toBeNull();

      scenario = "unexpectedField";
      const unexpectedSnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
      });
      expect(unexpectedSnap.coreReady).toBe(false);
      expect(unexpectedSnap.readiness).toBeNull();
      // A malformed body is unverified evidence, not proof of degradation.
      expect(unexpectedSnap.reason).toBe("invalid_response");
      expect(unexpectedSnap.overallStatus).toBe("unknown");
    } finally {
      await srv.close();
    }
  });

  it("enforces aggregate bounded timeout across parallel hanging endpoints and aborts cleanly", async () => {
    let mode: "both_hang" | "ready_hangs" | "body_stalls" = "both_hang";
    const srv = await startMockApiServer((req, res) => {
      if (mode === "ready_hangs" && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      if (mode === "body_stalls") {
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"status":"o');
        return;
      }
      // keep socket open cleanly without response
    });

    try {
      const t0 = performance.now();
      const bothSnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
        timeoutMs: 800,
      });
      const elapsedBoth = performance.now() - t0;
      expect(bothSnap.reason).toBe("timeout");
      expect(elapsedBoth).toBeGreaterThanOrEqual(750);
      expect(elapsedBoth).toBeLessThan(1400);

      mode = "ready_hangs";
      const t1 = performance.now();
      const readyHangSnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
        timeoutMs: 800,
      });
      const elapsedReady = performance.now() - t1;
      expect(readyHangSnap.apiProcess).toBe("available");
      expect(readyHangSnap.reason).toBe("timeout");
      expect(readyHangSnap.overallStatus).toBe("unknown");
      expect(elapsedReady).toBeGreaterThanOrEqual(750);
      expect(elapsedReady).toBeLessThan(1400);

      mode = "body_stalls";
      const t2 = performance.now();
      const stallSnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
        timeoutMs: 600,
      });
      const elapsedStall = performance.now() - t2;
      expect(stallSnap.reason).toBe("timeout");
      expect(elapsedStall).toBeLessThan(1200);

      // Caller cancellation aborts immediately well before timeoutMs
      mode = "both_hang";
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 120);
      const t3 = performance.now();
      await expect(
        fetchBackendStatus({
          env: { API_PORT: String(srv.port) },
          timeoutMs: 4000,
          signal: ac.signal,
        }),
      ).rejects.toMatchObject({ name: "AbortError" });
      const elapsedAbort = performance.now() - t3;
      expect(elapsedAbort).toBeLessThan(600);

      // Measure actual default ~4000ms aggregate timeout when timeoutMs is omitted
      const tDefault = performance.now();
      const defaultTimeoutSnap = await fetchBackendStatus({
        env: { API_PORT: String(srv.port) },
      });
      const elapsedDefault = Math.round(performance.now() - tDefault);
      console.log(`DEFAULT_TIMEOUT_ELAPSED_MS=${elapsedDefault}`);
      expect(defaultTimeoutSnap.reason).toBe("timeout");
      expect(elapsedDefault).toBeGreaterThanOrEqual(3900);
      expect(elapsedDefault).toBeLessThan(4700);
    } finally {
      await srv.close();
    }
  }, 15000);

  it("integrates directly with real Fastify createApp across ready, degraded 503 and optional AI offline states", async () => {
    let currentReadiness: ApiReadinessResponse = VALID_READY;
    const app = createApp({
      readiness: async () => currentReadiness,
    });
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const port = new URL(address).port;

    try {
      const readySnap = await fetchBackendStatus({ env: { API_PORT: port } });
      expect(readySnap.overallStatus).toBe("available");
      expect(readySnap.coreReady).toBe(true);
      expect(readySnap.aiReady).toBe(true);

      currentReadiness = {
        status: "ready",
        checks: {
          ...VALID_READY.checks,
          ollama: "unavailable",
          chatModel: "unknown",
          embeddingModel: "unknown",
        },
      };
      const aiOfflineSnap = await fetchBackendStatus({
        env: { API_PORT: port },
      });
      expect(aiOfflineSnap.coreReady).toBe(true);
      expect(aiOfflineSnap.aiReady).toBe(false);
      expect(aiOfflineSnap.overallStatus).toBe("available");

      currentReadiness = {
        status: "degraded",
        checks: {
          ...VALID_READY.checks,
          database: "unavailable",
          pgvector: "unavailable",
        },
      };
      const dbDownSnap = await fetchBackendStatus({ env: { API_PORT: port } });
      expect(dbDownSnap.apiProcess).toBe("available");
      expect(dbDownSnap.coreReady).toBe(false);
      expect(dbDownSnap.overallStatus).toBe("unavailable");
    } finally {
      await app.close();
    }
  });
});
