import { PgBoss, type JobWithMetadata } from "pg-boss";
import { z } from "zod";
import pg from "pg";

export * from "./repository-jobs.ts";

export const INFRA_SMOKE_QUEUE = "infra.smoke";
export const INFRA_SMOKE_RETRY_POLICY = {
  retryLimit: 2,
  retryDelay: 1,
  retryBackoff: false,
} as const;

export const infraSmokePayloadSchema = z.object({
  source: z.literal("infra-smoke"),
  nonce: z.string().min(1).max(128),
});

export type InfraSmokePayload = z.infer<typeof infraSmokePayloadSchema>;

export type InfrastructureQueue = {
  boss: PgBoss;
  submitSmokeJob: (payload: InfraSmokePayload) => Promise<string>;
  getSmokeJob: (
    id: string,
  ) => Promise<JobWithMetadata<InfraSmokePayload> | null>;
  registerSmokeWorker: (concurrency: number) => Promise<string>;
  checkQueue: () => Promise<boolean>;
  close: () => Promise<void>;
};

export async function createInfrastructureQueue(
  connectionString: string,
  maxPoolConnections = 5,
): Promise<InfrastructureQueue> {
  const boss = new PgBoss({
    connectionString,
    schema: "pgboss",
    createSchema: false,
    max: maxPoolConnections,
  });
  boss.on("error", () =>
    console.error(
      JSON.stringify({ service: "queue", event: "connection_error" }),
    ),
  );
  try {
    await boss.start();
    await boss.createQueue(INFRA_SMOKE_QUEUE, {
      ...INFRA_SMOKE_RETRY_POLICY,
      expireInSeconds: 300,
      deleteAfterSeconds: 3600,
    });
  } catch (error) {
    await boss.stop().catch(() => undefined);
    throw error;
  }

  async function submitSmokeJob(payload: InfraSmokePayload) {
    const parsed = infraSmokePayloadSchema.parse(payload);
    const id = await boss.send(INFRA_SMOKE_QUEUE, parsed, {
      ...INFRA_SMOKE_RETRY_POLICY,
      expireInSeconds: 300,
      deleteAfterSeconds: 3600,
    });
    if (!id) throw new Error("pg-boss did not return a smoke-job id");
    return id;
  }

  async function getSmokeJob(id: string) {
    return boss.getJobById<InfraSmokePayload>(INFRA_SMOKE_QUEUE, id);
  }

  async function registerSmokeWorker(concurrency: number) {
    return boss.work<InfraSmokePayload, { processed: number }>(
      INFRA_SMOKE_QUEUE,
      {
        localConcurrency: concurrency,
        batchSize: 1,
        pollingIntervalSeconds: 1,
      },
      async (jobs) => {
        if (
          process.env.NODE_ENV === "test" &&
          process.env.INFRA_TEST_HANDLER_BARRIER === "1" &&
          process.send
        ) {
          await new Promise<void>((resolve) => {
            process.once("message", () => resolve());
            process.send?.({ event: "handler_entered", id: jobs[0]?.id });
          });
        }
        for (const job of jobs) infraSmokePayloadSchema.parse(job.data);
        return { processed: jobs.length };
      },
    );
  }

  async function checkQueue() {
    try {
      await boss.getQueue(INFRA_SMOKE_QUEUE);
      return true;
    } catch {
      return false;
    }
  }

  async function close() {
    await boss.stop({ graceful: true, close: true, timeout: 4000 });
  }

  return {
    boss,
    submitSmokeJob,
    getSmokeJob,
    registerSmokeWorker,
    checkQueue,
    close,
  };
}

export async function checkQueueSchema(
  connectionString: string,
  timeoutMilliseconds = 3000,
) {
  const pool = new pg.Pool({
    connectionString,
    max: 2,
    connectionTimeoutMillis: timeoutMilliseconds,
    statement_timeout: timeoutMilliseconds,
  });
  try {
    const result = await pool.query(
      "SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss'",
    );
    return result.rowCount === 1;
  } catch {
    return false;
  } finally {
    await pool.end();
  }
}

export function createQueueReadinessChecker(
  connectionString: string,
  timeoutMilliseconds = 3000,
  maxPoolConnections = 2,
) {
  const pool = new pg.Pool({
    connectionString,
    max: maxPoolConnections,
    connectionTimeoutMillis: timeoutMilliseconds,
    statement_timeout: timeoutMilliseconds,
  });

  pool.on("error", () => {
    /* Failed idle connections are discarded by pg. */
  });
  return {
    async check() {
      try {
        const result = await pool.query(
          "SELECT 1 FROM information_schema.schemata WHERE schema_name = 'pgboss'",
        );
        return result.rowCount === 1;
      } catch {
        return false;
      }
    },
    async close() {
      await pool.end();
    },
  };
}
