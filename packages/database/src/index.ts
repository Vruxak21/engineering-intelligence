import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { PrismaClient } from "../generated/prisma/client.ts";

export * from "./repositories.ts";
export * from "./import-sources.ts";
export * from "./code-index.ts";
export * from "./github-connections.ts";
export * from "./local-sessions.ts";

export type DatabaseStatus = {
  database: "ready" | "unavailable";
  pgvector: "ready" | "unavailable";
};

export type InfrastructureDatabase = {
  pool: pg.Pool;
  prisma: PrismaClient;
  checkDatabase: () => Promise<boolean>;
  checkPgVector: () => Promise<boolean>;
  vectorSmoke: () => Promise<number[]>;
  upsertHeartbeat: (instanceId: string) => Promise<Date>;
  readHeartbeat: (instanceId: string) => Promise<Date | null>;
  checkWorkerHeartbeat: (leaseMilliseconds: number) => Promise<boolean>;
  invalidateHeartbeat: (instanceId: string) => Promise<void>;
  cleanupStaleHeartbeats: (retentionMilliseconds: number) => Promise<number>;
  close: () => Promise<void>;
};

export async function createInfrastructureDatabase(
  connectionString: string,
  maxPoolConnections = 10,
): Promise<InfrastructureDatabase> {
  const pool = new pg.Pool({
    connectionString,
    max: maxPoolConnections,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 3000,
    statement_timeout: 2500,
  });
  pool.on("error", () => {
    // Pool-level failures are observed by explicit readiness and operation checks.
  });
  const adapter = new PrismaPg({
    connectionString,
    max: maxPoolConnections,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 3000,
  });
  const prisma = new PrismaClient({ adapter });

  async function checkDatabase() {
    try {
      await pool.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  async function checkPgVector() {
    try {
      const result = await pool.query(
        "SELECT 1 FROM pg_available_extensions WHERE name = 'vector'",
      );
      if (result.rowCount !== 1) return false;
      const extension = await pool.query(
        "SELECT 1 FROM pg_extension WHERE extname = 'vector'",
      );
      return extension.rowCount === 1;
    } catch {
      return false;
    }
  }

  async function vectorSmoke() {
    const result = await pool.query(
      "SELECT id FROM (VALUES (1,$1::vector),(2,$2::vector),(3,$3::vector)) AS samples(id,embedding) ORDER BY embedding <=> $2::vector,id",
      ["[3,0,0]", "[1,0,0]", "[0,1,0]"],
    );
    return result.rows.map((row: { id: number }) => row.id);
  }

  async function upsertHeartbeat(instanceId: string) {
    const heartbeat = await prisma.infrastructureHeartbeat.upsert({
      where: { instanceId },
      create: { instanceId },
      update: { lastHeartbeatAt: new Date() },
    });
    return heartbeat.lastHeartbeatAt;
  }

  async function readHeartbeat(instanceId: string) {
    const heartbeat = await prisma.infrastructureHeartbeat.findUnique({
      where: { instanceId },
    });
    return heartbeat?.lastHeartbeatAt ?? null;
  }

  async function checkWorkerHeartbeat(leaseMilliseconds: number) {
    try {
      const result = await pool.query(
        `SELECT EXISTS (
          SELECT 1
          FROM infra.worker_heartbeats
          WHERE last_heartbeat_at >= NOW() - ($1::double precision * interval '1 millisecond')
        ) AS active`,
        [leaseMilliseconds],
      );
      return result.rows[0]?.active === true;
    } catch {
      return false;
    }
  }

  async function invalidateHeartbeat(instanceId: string) {
    await prisma.infrastructureHeartbeat.deleteMany({
      where: { instanceId },
    });
  }

  async function cleanupStaleHeartbeats(retentionMilliseconds: number) {
    const result = await prisma.infrastructureHeartbeat.deleteMany({
      where: {
        lastHeartbeatAt: {
          lt: new Date(Date.now() - retentionMilliseconds),
        },
      },
    });
    return result.count;
  }

  async function close() {
    try {
      await prisma.$disconnect();
    } finally {
      await pool.end();
    }
  }

  return {
    pool,
    prisma,
    checkDatabase,
    checkPgVector,
    vectorSmoke,
    upsertHeartbeat,
    readHeartbeat,
    checkWorkerHeartbeat,
    invalidateHeartbeat,
    cleanupStaleHeartbeats,
    close,
  };
}

/**
 * A dedicated pool for the repository store. Snapshot publication and deletion touch up
 * to hundreds of thousands of rows, so they get a longer statement timeout than the
 * infrastructure checks (2.5 s) without loosening those checks.
 */
export function createRepositoryPool(
  connectionString: string,
  options: { max: number; statementTimeoutMs: number },
): pg.Pool {
  const pool = new pg.Pool({
    connectionString,
    max: options.max,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 3000,
    statement_timeout: options.statementTimeoutMs,
  });
  pool.on("error", () => {
    // Failures surface through the calling operation.
  });
  return pool;
}
