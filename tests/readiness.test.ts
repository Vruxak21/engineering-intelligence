import { describe, expect, it, vi } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import { createApiReadiness } from "../apps/api/src/readiness.ts";

function healthyOllama() {
  return {
    available: true,
    version: "0.40.21",
    chatModelAvailable: true,
    embeddingModelAvailable: true,
  };
}

describe("API readiness deadline and dependency behavior", () => {
  it("returns 503 when multiple required dependencies fail", async () => {
    const app = createApp({
      readiness: createApiReadiness({
        checkDatabase: async () => false,
        checkPgVector: async () => false,
        checkQueue: async () => false,
        checkStorage: async () => false,
        checkWorkerHeartbeat: async () => false,
        checkOllama: async () => healthyOllama(),
      }),
    });
    try {
      const response = await app.inject({ method: "GET", url: "/ready" });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toStrictEqual({
        status: "degraded",
        checks: {
          database: "unavailable",
          pgvector: "unavailable",
          queue: "unavailable",
          storage: "unavailable",
          worker: "unavailable",
          ollama: "available",
          chatModel: "available",
          embeddingModel: "available",
        },
      });
    } finally {
      await app.close();
    }
  });

  it("enforces the aggregate 3000 ms readiness budget when required dependencies hang and keeps /health fast", async () => {
    const never = () => new Promise<boolean>(() => {});
    const app = createApp({
      readiness: createApiReadiness({
        checkDatabase: never,
        checkPgVector: never,
        checkQueue: never,
        checkStorage: async () => true,
        checkWorkerHeartbeat: async () => true,
        checkOllama: async () => healthyOllama(),
        deadlineMs: 3000,
      }),
    });
    try {
      const readyPromise = app.inject({ method: "GET", url: "/ready" });
      const healthStart = performance.now();
      const health = await app.inject({ method: "GET", url: "/health" });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toStrictEqual({ status: "ok" });
      expect(performance.now() - healthStart).toBeLessThan(200);

      const started = performance.now();
      const ready = await readyPromise;
      const elapsed = performance.now() - started;
      expect(ready.statusCode).toBe(503);
      expect(ready.json().status).toBe("degraded");
      expect(elapsed).toBeGreaterThanOrEqual(2900);
      expect(elapsed).toBeLessThan(3500);
    } finally {
      await app.close();
    }
  }, 10000);

  it("keeps optional Ollama timeout and missing models from returning 503", async () => {
    const appTimeout = createApp({
      readiness: createApiReadiness({
        checkDatabase: async () => true,
        checkPgVector: async () => true,
        checkQueue: async () => true,
        checkStorage: async () => true,
        checkWorkerHeartbeat: async () => true,
        checkOllama: () => new Promise(() => {}),
        deadlineMs: 3000,
      }),
    });
    try {
      const started = performance.now();
      const response = await appTimeout.inject({
        method: "GET",
        url: "/ready",
      });
      const elapsed = performance.now() - started;
      expect(response.statusCode).toBe(200);
      expect(response.json()).toStrictEqual({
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
      });
      expect(elapsed).toBeLessThan(3500);
    } finally {
      await appTimeout.close();
    }

    const appMissingModels = createApp({
      readiness: createApiReadiness({
        checkDatabase: async () => true,
        checkPgVector: async () => true,
        checkQueue: async () => true,
        checkStorage: async () => true,
        checkWorkerHeartbeat: async () => false,
        checkOllama: async () => ({
          available: true,
          version: "0.40.21",
          chatModelAvailable: false,
          embeddingModelAvailable: false,
        }),
      }),
    });
    try {
      const response = await appMissingModels.inject({
        method: "GET",
        url: "/ready",
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().checks).toMatchObject({
        ollama: "available",
        chatModel: "unavailable",
        embeddingModel: "unavailable",
        worker: "unavailable",
      });
    } finally {
      await appMissingModels.close();
    }
  }, 10000);

  it("deduplicates concurrent and repeated timed-out probes and reflects database recovery", async () => {
    let releaseHungProbe: (() => void) | undefined;
    let dbHealthy = false;
    const checkDatabase = vi.fn(() => {
      if (!dbHealthy) {
        return new Promise<boolean>((resolve) => {
          releaseHungProbe = () => resolve(false);
        });
      }
      return Promise.resolve(true);
    });

    const app = createApp({
      readiness: createApiReadiness({
        checkDatabase,
        checkPgVector: async () => true,
        checkQueue: async () => true,
        checkStorage: async () => true,
        checkWorkerHeartbeat: async () => true,
        checkOllama: async () => healthyOllama(),
        deadlineMs: 60,
      }),
    });

    try {
      const concurrent = await Promise.all([
        app.inject({ method: "GET", url: "/ready" }),
        app.inject({ method: "GET", url: "/ready" }),
        app.inject({ method: "GET", url: "/ready" }),
      ]);
      for (const res of concurrent) {
        expect(res.statusCode).toBe(503);
      }
      expect(checkDatabase).toHaveBeenCalledTimes(1);

      // Repeated request while the prior underlying operation is still in flight
      const repeated = await app.inject({ method: "GET", url: "/ready" });
      expect(repeated.statusCode).toBe(503);
      expect(checkDatabase).toHaveBeenCalledTimes(1);

      // Release hung probe and recover database
      releaseHungProbe?.();
      await new Promise((resolve) => setTimeout(resolve, 10));
      dbHealthy = true;

      const recovered = await app.inject({ method: "GET", url: "/ready" });
      expect(recovered.statusCode).toBe(200);
      expect(recovered.json().status).toBe("ready");
      expect(recovered.json().checks.database).toBe("ready");
      expect(checkDatabase).toHaveBeenCalledTimes(2);
    } finally {
      releaseHungProbe?.();
      await app.close();
    }
  });
});
