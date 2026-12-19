/**
 * Child process for the crash-recovery integration test. Runs one import attempt against
 * the isolated database, mapping the canonical remote to a local fixture, and is killed
 * with SIGKILL by the parent while cloning. Never used outside tests.
 */
import {
  createRepositoryPool,
  createRepositoryStore,
} from "../../packages/database/src/index.ts";
import { createLocalStorage } from "../../packages/storage/src/index.ts";
import { createGitRunner } from "../../packages/ingestion/src/git.ts";
import { runRepositoryImport } from "../../packages/ingestion/src/import-job.ts";

const [importId, remoteUrl, dataRoot, workerId] = process.argv.slice(2);
const databaseUrl = process.env.DATABASE_URL;
const gitBinary = process.env.GIT_BINARY;
if (
  !importId ||
  !remoteUrl ||
  !dataRoot ||
  !workerId ||
  !databaseUrl ||
  !gitBinary
)
  throw new Error("import-child: missing arguments");

const pool = createRepositoryPool(databaseUrl, {
  max: 3,
  statementTimeoutMs: 30_000,
});
const storage = await createLocalStorage(dataRoot);
const gitHome = await storage.ensureDirectory("repositories/git-home");
process.send?.({ event: "started", pid: process.pid });
const result = await runRepositoryImport(
  {
    store: createRepositoryStore(pool),
    git: createGitRunner({
      binary: gitBinary,
      homeDirectory: gitHome,
      allowFileRemotesForTests: true,
    }),
    storage,
    verifyStorage: async () => true,
    workerId,
    limits: {
      cloneTimeoutMs: 300_000,
      maxCloneBytes: 8 * 1024 ** 3,
      minFreeBytes: 0,
      maxTreeEntries: 10_000,
      maxTreePathBytes: 64 * 1024 * 1024,
      maxFileBytes: 1024 * 1024,
    },
    remoteUrlFor: () => remoteUrl,
  },
  importId,
);
process.send?.({ event: "finished", result });
await pool.end();
