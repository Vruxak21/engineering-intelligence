import { PgBoss } from "pg-boss";
import { z } from "zod";

/**
 * pg-boss queues for repository import and deletion.
 *
 * pg-boss only delivers work; user-visible state lives in the `app` tables. Deliveries are
 * idempotent (the import claim is a compare-and-set), so duplicate or retried jobs are
 * harmless. The database attempt counter, not pg-boss, decides when an import gives up,
 * so the pg-boss retry limit is deliberately higher than the import attempt limit.
 */

export const REPOSITORY_IMPORT_QUEUE = "repository.import";
export const REPOSITORY_DELETE_QUEUE = "repository.delete";
/** ING-003: inspects an uploaded archive or a selected folder (payload: source id only). */
export const SOURCE_INSPECT_QUEUE = "source.inspect";

/** IDX-001: indexes a snapshot's source files (payload: index id only). */
export const SNAPSHOT_INDEX_QUEUE = "snapshot.index";

export const repositoryImportPayloadSchema = z.object({ importId: z.uuid() });
export const repositoryDeletePayloadSchema = z.object({
  repositoryId: z.uuid(),
});
export const sourceInspectPayloadSchema = z.object({ sourceId: z.uuid() });

export const snapshotIndexPayloadSchema = z.object({ indexId: z.uuid() });

export type RepositoryJobQueueOptions = {
  connectionString: string;
  importExpireSeconds: number;
  maxPoolConnections?: number;
  /** Producers (the API) only send jobs and do not run pg-boss maintenance. */
  role: "producer" | "worker";
};

const IMPORT_RETRY = {
  retryLimit: 10,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 600,
} as const;
const INSPECT_RETRY = {
  retryLimit: 5,
  retryDelay: 10,
  retryBackoff: true,
  retryDelayMax: 120,
} as const;
const INDEX_RETRY = {
  retryLimit: 10,
  retryDelay: 10,
  retryBackoff: true,
  retryDelayMax: 300,
} as const;
const DELETE_RETRY = {
  retryLimit: 20,
  retryDelay: 15,
  retryBackoff: true,
  retryDelayMax: 300,
} as const;

export type RepositoryJobQueue = Awaited<
  ReturnType<typeof createRepositoryJobQueue>
>;

export async function createRepositoryJobQueue(
  options: RepositoryJobQueueOptions,
) {
  const boss = new PgBoss({
    connectionString: options.connectionString,
    schema: "pgboss",
    createSchema: false,
    max: options.maxPoolConnections ?? 3,
    supervise: options.role === "worker",
    schedule: false,
  });
  boss.on("error", () =>
    console.error(
      JSON.stringify({ service: "queue", event: "connection_error" }),
    ),
  );
  const importQueueOptions = {
    ...IMPORT_RETRY,
    expireInSeconds: options.importExpireSeconds,
    deleteAfterSeconds: 7 * 24 * 3600,
  };
  const deleteQueueOptions = {
    ...DELETE_RETRY,
    expireInSeconds: 600,
    deleteAfterSeconds: 7 * 24 * 3600,
  };
  const inspectQueueOptions = {
    ...INSPECT_RETRY,
    expireInSeconds: 900,
    deleteAfterSeconds: 24 * 3600,
  };
  const indexQueueOptions = {
    ...INDEX_RETRY,
    // Longer than any run: the run's own heartbeat decides whether it is alive. A second
    // delivery would find it claimed and do nothing.
    expireInSeconds: 6 * 3600,
    deleteAfterSeconds: 24 * 3600,
  };
  try {
    await boss.start();
    await boss.createQueue(REPOSITORY_IMPORT_QUEUE, importQueueOptions);
    await boss.createQueue(REPOSITORY_DELETE_QUEUE, deleteQueueOptions);
    await boss.createQueue(SOURCE_INSPECT_QUEUE, inspectQueueOptions);
    await boss.createQueue(SNAPSHOT_INDEX_QUEUE, indexQueueOptions);
  } catch (error) {
    await boss.stop().catch(() => undefined);
    throw error;
  }

  async function sendImport(importId: string) {
    const payload = repositoryImportPayloadSchema.parse({ importId });
    const id = await boss.send(
      REPOSITORY_IMPORT_QUEUE,
      payload,
      importQueueOptions,
    );
    if (!id) throw new Error("pg-boss did not accept the import job");
    return id;
  }

  async function sendDelete(repositoryId: string) {
    const payload = repositoryDeletePayloadSchema.parse({ repositoryId });
    // A singleton key collapses repeated maintenance sends while one job is pending.
    await boss.send(REPOSITORY_DELETE_QUEUE, payload, {
      ...deleteQueueOptions,
      singletonKey: repositoryId,
    });
  }

  async function sendInspect(sourceId: string) {
    const payload = sourceInspectPayloadSchema.parse({ sourceId });
    // Repeated sends for one source collapse while a job is pending; the claim in the
    // database decides who inspects.
    await boss.send(SOURCE_INSPECT_QUEUE, payload, {
      ...inspectQueueOptions,
      singletonKey: sourceId,
    });
  }

  async function sendIndex(indexId: string) {
    const payload = snapshotIndexPayloadSchema.parse({ indexId });
    const id = await boss.send(
      SNAPSHOT_INDEX_QUEUE,
      payload,
      indexQueueOptions,
    );
    if (!id) throw new Error("pg-boss did not accept the index job");
  }

  /** One at a time: a run already uses a parser process and up to its memory limit. */
  async function registerIndexWorker(
    handler: (indexId: string) => Promise<void>,
  ) {
    return boss.work<{ indexId: string }>(
      SNAPSHOT_INDEX_QUEUE,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 2 },
      async (jobs) => {
        for (const job of jobs) {
          const parsed = snapshotIndexPayloadSchema.safeParse(job.data);
          if (!parsed.success) continue;
          await handler(parsed.data.indexId);
        }
      },
    );
  }

  async function registerInspectWorker(
    handler: (sourceId: string) => Promise<void>,
  ) {
    return boss.work<{ sourceId: string }>(
      SOURCE_INSPECT_QUEUE,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 2 },
      async (jobs) => {
        for (const job of jobs) {
          const parsed = sourceInspectPayloadSchema.safeParse(job.data);
          if (!parsed.success) continue;
          await handler(parsed.data.sourceId);
        }
      },
    );
  }

  async function registerImportWorker(
    concurrency: number,
    handler: (importId: string) => Promise<void>,
  ) {
    return boss.work<{ importId: string }>(
      REPOSITORY_IMPORT_QUEUE,
      {
        localConcurrency: concurrency,
        batchSize: 1,
        pollingIntervalSeconds: 2,
      },
      async (jobs) => {
        for (const job of jobs) {
          const parsed = repositoryImportPayloadSchema.safeParse(job.data);
          if (!parsed.success) continue; // Malformed payloads are dropped, not retried.
          await handler(parsed.data.importId);
        }
      },
    );
  }

  async function registerDeleteWorker(
    handler: (repositoryId: string) => Promise<void>,
  ) {
    return boss.work<{ repositoryId: string }>(
      REPOSITORY_DELETE_QUEUE,
      { localConcurrency: 1, batchSize: 1, pollingIntervalSeconds: 2 },
      async (jobs) => {
        for (const job of jobs) {
          const parsed = repositoryDeletePayloadSchema.safeParse(job.data);
          if (!parsed.success) continue;
          await handler(parsed.data.repositoryId);
        }
      },
    );
  }

  async function check() {
    try {
      await boss.getQueue(REPOSITORY_IMPORT_QUEUE);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * T3-05: stops fetching on every queue and waits, at most `timeoutMs`, for the handlers
   * already running to return. Called before close() so that an interrupted import records
   * its requeue (and sends its own replacement job) while the queue and pool are still open,
   * instead of being failed by pg-boss into a randomised, database-clock-timed retry.
   */
  async function stopWorkers(timeoutMs: number) {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([
        Promise.allSettled(
          [
            REPOSITORY_IMPORT_QUEUE,
            REPOSITORY_DELETE_QUEUE,
            SOURCE_INSPECT_QUEUE,
            SNAPSHOT_INDEX_QUEUE,
          ].map((name) => boss.offWork(name, { wait: true })),
        ),
        deadline,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** `timeoutMs` bounds the wait for handlers still running (pg-boss's minimum is 1 s). */
  async function close(timeoutMs = 3000) {
    await boss.stop({ graceful: true, close: true, timeout: timeoutMs });
  }

  return {
    boss,
    sendImport,
    sendDelete,
    sendInspect,
    sendIndex,
    registerIndexWorker,
    registerImportWorker,
    registerDeleteWorker,
    registerInspectWorker,
    check,
    stopWorkers,
    close,
  };
}
