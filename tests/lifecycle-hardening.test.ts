import { describe, expect, it, vi } from "vitest";
import { createWorkerShutdown } from "../apps/worker/src/shutdown.ts";
import { createApiShutdown } from "../apps/api/src/shutdown.ts";
import { INFRA_SMOKE_RETRY_POLICY } from "../packages/queue/src/index.ts";

describe("worker injected cleanup failures", () => {
  it("attempts heartbeat and database cleanup in order when queue close fails", async () => {
    const order: string[] = [];
    const errors: string[] = [];
    const infos: string[] = [];
    let exitCode: number | undefined;

    const lifecycle = createWorkerShutdown({
      initialize: Promise.resolve(),
      instanceId: "worker-1",
      getQueue: () => ({
        close: async () => {
          order.push("queue.close");
          throw new Error("queue close failed");
        },
      }),
      getDatabase: () => ({
        invalidateHeartbeat: async (id) => {
          order.push(`db.invalidateHeartbeat:${id}`);
        },
        close: async () => {
          order.push("db.close");
        },
      }),
      setExitCode: (code) => {
        exitCode = code;
      },
      logError: (msg) => errors.push(msg),
      logInfo: (msg) => infos.push(msg),
    });

    await lifecycle.shutdown();

    expect(order).toEqual([
      "queue.close",
      "db.invalidateHeartbeat:worker-1",
      "db.close",
    ]);
    expect(exitCode).toBe(1);
    expect(errors).toContain(
      JSON.stringify({
        service: "worker",
        event: "cleanup_failed",
        component: "queue",
      }),
    );
    expect(errors).toContain(
      JSON.stringify({
        service: "worker",
        event: "stopped",
        status: "failed",
      }),
    );
    expect(infos).toEqual([]);
  });

  it("attempts database close when heartbeat invalidation fails", async () => {
    const order: string[] = [];
    const errors: string[] = [];
    let exitCode: number | undefined;

    const lifecycle = createWorkerShutdown({
      initialize: Promise.resolve(),
      instanceId: "worker-2",
      getQueue: () => ({
        close: async () => {
          order.push("queue.close");
        },
      }),
      getDatabase: () => ({
        invalidateHeartbeat: async () => {
          order.push("db.invalidateHeartbeat");
          throw new Error("heartbeat delete failed");
        },
        close: async () => {
          order.push("db.close");
        },
      }),
      setExitCode: (code) => {
        exitCode = code;
      },
      logError: (msg) => errors.push(msg),
      logInfo: () => undefined,
    });

    await lifecycle.shutdown();

    expect(order).toEqual([
      "queue.close",
      "db.invalidateHeartbeat",
      "db.close",
    ]);
    expect(exitCode).toBe(1);
    expect(errors).toContain(
      JSON.stringify({
        service: "worker",
        event: "cleanup_failed",
        component: "heartbeat",
      }),
    );
    expect(errors).toContain(
      JSON.stringify({
        service: "worker",
        event: "stopped",
        status: "failed",
      }),
    );
  });

  it("reports failure when database close rejects", async () => {
    const errors: string[] = [];
    let exitCode: number | undefined;

    const lifecycle = createWorkerShutdown({
      initialize: Promise.resolve(),
      instanceId: "worker-3",
      getQueue: () => ({ close: async () => undefined }),
      getDatabase: () => ({
        invalidateHeartbeat: async () => undefined,
        close: async () => {
          throw new Error("database close failed");
        },
      }),
      setExitCode: (code) => {
        exitCode = code;
      },
      logError: (msg) => errors.push(msg),
      logInfo: () => undefined,
    });

    await lifecycle.shutdown();

    expect(exitCode).toBe(1);
    expect(errors).toContain(
      JSON.stringify({
        service: "worker",
        event: "cleanup_failed",
        component: "database",
      }),
    );
    expect(errors).toContain(
      JSON.stringify({
        service: "worker",
        event: "stopped",
        status: "failed",
      }),
    );
  });

  it("forces exit without waiting for stderr drain when cleanup exceeds deadline", async () => {
    const stderrChunks: string[] = [];
    const exitedCodes: number[] = [];

    const lifecycle = createWorkerShutdown({
      initialize: Promise.resolve(),
      instanceId: "worker-4",
      cleanupDeadlineMs: 50,
      getQueue: () => ({
        close: () => new Promise<void>(() => {}),
      }),
      getDatabase: () => undefined,
      onExit: (code) => exitedCodes.push(code),
      writeStderr: (chunk) => stderrChunks.push(chunk),
    });

    const started = performance.now();
    await lifecycle.shutdown();
    expect(performance.now() - started).toBeLessThan(500);
    expect(exitedCodes).toEqual([1]);
    expect(stderrChunks.join("")).toContain('"component":"deadline"');
  });

  it("ignores repeated termination signals once shutdown has begun", async () => {
    const queueClose = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, 25)),
    );
    const invalidate = vi.fn(async () => undefined);
    const dbClose = vi.fn(async () => undefined);

    const lifecycle = createWorkerShutdown({
      initialize: Promise.resolve(),
      instanceId: "worker-5",
      getQueue: () => ({ close: queueClose }),
      getDatabase: () => ({
        invalidateHeartbeat: invalidate,
        close: dbClose,
      }),
      logInfo: () => undefined,
    });

    await Promise.all([
      lifecycle.shutdown(),
      lifecycle.shutdown(),
      lifecycle.shutdown(),
    ]);

    expect(queueClose).toHaveBeenCalledTimes(1);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(dbClose).toHaveBeenCalledTimes(1);
  });
});

describe("API injected cleanup failures", () => {
  it("closes Fastify first and still closes remaining pools if database close fails", async () => {
    const order: string[] = [];
    const errors: string[] = [];
    let exitCode: number | undefined;

    const shutdown = createApiShutdown({
      closeServer: async () => {
        order.push("server.close");
      },
      closeQueueReadiness: async () => {
        order.push("queueReadiness.close");
      },
      closeDatabase: async () => {
        order.push("database.close");
        throw new Error("db close failed");
      },
      setExitCode: (code) => {
        exitCode = code;
      },
      logError: (msg) => errors.push(msg),
      logInfo: () => undefined,
    });

    await shutdown();

    expect(order[0]).toBe("server.close");
    expect(order).toContain("queueReadiness.close");
    expect(order).toContain("database.close");
    expect(exitCode).toBe(1);
    expect(errors).toContain(
      JSON.stringify({
        service: "api",
        event: "stopped",
        status: "failed",
      }),
    );
  });

  it("still closes database and queue readiness when Fastify close rejects", async () => {
    const closeQueue = vi.fn(async () => undefined);
    const closeDatabase = vi.fn(async () => undefined);
    let exitCode: number | undefined;

    const shutdown = createApiShutdown({
      closeServer: async () => {
        throw new Error("fastify close failed");
      },
      closeQueueReadiness: closeQueue,
      closeDatabase,
      setExitCode: (code) => {
        exitCode = code;
      },
      logError: () => undefined,
      logInfo: () => undefined,
    });

    await shutdown();

    expect(closeQueue).toHaveBeenCalledTimes(1);
    expect(closeDatabase).toHaveBeenCalledTimes(1);
    expect(exitCode).toBe(1);
  });

  it("ignores repeated termination signals once API shutdown has started", async () => {
    const closeServer = vi.fn(
      () => new Promise<void>((resolve) => setTimeout(resolve, 25)),
    );
    const closeQueue = vi.fn(async () => undefined);
    const closeDatabase = vi.fn(async () => undefined);

    const shutdown = createApiShutdown({
      closeServer,
      closeQueueReadiness: closeQueue,
      closeDatabase,
      logInfo: () => undefined,
    });

    await Promise.all([shutdown(), shutdown(), shutdown()]);

    expect(closeServer).toHaveBeenCalledTimes(1);
    expect(closeQueue).toHaveBeenCalledTimes(1);
    expect(closeDatabase).toHaveBeenCalledTimes(1);
  });

  it("forces exit when API cleanup exceeds the deadline", async () => {
    const exitedCodes: number[] = [];
    const errors: string[] = [];

    const shutdown = createApiShutdown({
      closeServer: () => new Promise<void>(() => {}),
      cleanupDeadlineMs: 50,
      onExit: (code) => exitedCodes.push(code),
      logError: (msg) => errors.push(msg),
    });

    await shutdown();

    expect(exitedCodes).toEqual([1]);
    expect(errors).toContain("API shutdown failed");
    expect(errors).toContain(
      JSON.stringify({
        service: "api",
        event: "stopped",
        status: "failed",
      }),
    );
  });
});

describe("queue retry policy contract", () => {
  it("exports the exact three-attempt smoke retry configuration", () => {
    expect(INFRA_SMOKE_RETRY_POLICY).toStrictEqual({
      retryLimit: 2,
      retryDelay: 1,
      retryBackoff: false,
    });
  });
});
