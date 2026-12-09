import type { OllamaStatus } from "@local/ollama";
import type { ReadinessResponse } from "./app.ts";

export type ReadinessDependencies = {
  checkDatabase: () => Promise<boolean>;
  checkPgVector: () => Promise<boolean>;
  checkQueue: () => Promise<boolean>;
  checkStorage: () => Promise<boolean>;
  checkWorkerHeartbeat: () => Promise<boolean>;
  checkOllama: () => Promise<OllamaStatus>;
  deadlineMs?: number;
};

async function bounded<T>(
  operation: () => Promise<T>,
  fallback: T,
  deadlineMs: number,
) {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    operation(),
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), deadlineMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

// Keep at most one underlying operation per capability, even when a caller times out.
function probe<T>(
  operation: () => Promise<T>,
  fallback: T,
  deadlineMs: number,
) {
  let active: Promise<T> | undefined;
  return () =>
    bounded(
      () => {
        active ??= Promise.resolve()
          .then(operation)
          .catch(() => fallback)
          .finally(() => {
            active = undefined;
          });
        return active;
      },
      fallback,
      deadlineMs,
    );
}

/**
 * Builds the API readiness evaluator with single-flight capability probes and an aggregate deadline.
 */
export function createApiReadiness(
  dependencies: ReadinessDependencies,
): () => Promise<ReadinessResponse> {
  const deadlineMs = dependencies.deadlineMs ?? 3000;
  const databaseProbe = probe(dependencies.checkDatabase, false, deadlineMs);
  const vectorProbe = probe(dependencies.checkPgVector, false, deadlineMs);
  const queueProbe = probe(dependencies.checkQueue, false, deadlineMs);
  const storageProbe = probe(dependencies.checkStorage, false, deadlineMs);
  const workerProbe = probe(
    dependencies.checkWorkerHeartbeat,
    false,
    deadlineMs,
  );
  const ollamaProbe = probe(
    dependencies.checkOllama,
    {
      available: false,
      version: null,
      chatModelAvailable: null,
      embeddingModelAvailable: null,
    },
    deadlineMs,
  );

  return async () => {
    const [
      databaseReady,
      pgvectorReady,
      queueReady,
      storageReady,
      workerReady,
      ollamaStatus,
    ] = await Promise.all([
      databaseProbe(),
      vectorProbe(),
      queueProbe(),
      storageProbe(),
      workerProbe(),
      ollamaProbe(),
    ]);

    const checks: ReadinessResponse["checks"] = {
      database: databaseReady ? "ready" : "unavailable",
      pgvector: pgvectorReady ? "ready" : "unavailable",
      queue: queueReady ? "ready" : "unavailable",
      storage: storageReady ? "ready" : "unavailable",
      worker: workerReady ? "ready" : "unavailable",
      ollama: ollamaStatus.available ? "available" : "unavailable",
      chatModel:
        ollamaStatus.chatModelAvailable === true
          ? "available"
          : ollamaStatus.chatModelAvailable === false
            ? "unavailable"
            : "unknown",
      embeddingModel:
        ollamaStatus.embeddingModelAvailable === true
          ? "available"
          : ollamaStatus.embeddingModelAvailable === false
            ? "unavailable"
            : "unknown",
    };

    const requiredReady =
      checks.database === "ready" &&
      checks.pgvector === "ready" &&
      checks.queue === "ready" &&
      checks.storage === "ready";

    return {
      status: requiredReady ? "ready" : "degraded",
      checks,
    };
  };
}
