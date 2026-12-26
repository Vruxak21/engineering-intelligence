import { createRepositoryPool } from "../../packages/database/src/index.ts";
import { runSnapshotIndex } from "../../packages/indexing/src/index.ts";
import { createIndexFixtures } from "./index-fixture.ts";

/** Runs one index job in a process of its own, for the suites that kill it part-way. */
const [indexId, dataRoot] = process.argv.slice(2) as [string, string];
const pool = createRepositoryPool(process.env.DATABASE_URL!, {
  max: 4,
  statementTimeoutMs: 60_000,
});
const fixtures = createIndexFixtures({
  pool,
  dataRoot,
  gitBinary: process.env.GIT_BINARY!,
});
process.send?.("ready");
const result = await runSnapshotIndex(
  fixtures.dependencies({ workerId: `child-${process.pid}` }),
  indexId,
);
process.send?.(result.outcome);
await pool.end();
process.disconnect?.();
