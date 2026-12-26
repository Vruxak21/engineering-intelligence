import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  handOverImport,
  startRepositoryWorker,
  type RepositoryWorker,
} from "../apps/worker/src/repository-worker.ts";
import {
  importEnv,
  indexEnv,
  securityEnv,
} from "../packages/config/src/index.ts";
import { createLocalStorage } from "../packages/storage/src/index.ts";

/** The queue and the two store calls the worker's import handler can reach. */
const fake = vi.hoisted(() => ({
  importHandler: undefined as ((importId: string) => Promise<void>) | undefined,
  calls: [] as string[],
  sendFails: false,
}));

vi.mock("../packages/queue/src/index.ts", async (original) => ({
  ...(await original<object>()),
  createRepositoryJobQueue: async () => ({
    registerImportWorker: async (
      _concurrency: number,
      handler: (importId: string) => Promise<void>,
    ) => {
      fake.importHandler = handler;
    },
    registerInspectWorker: async () => undefined,
    registerIndexWorker: async () => undefined,
    registerDeleteWorker: async () => undefined,
    sendImport: async (id: string) => {
      fake.calls.push(`send ${id}`);
      if (fake.sendFails) throw new Error("queue stopped");
    },
    stopWorkers: async () => undefined,
    close: async () => undefined,
  }),
}));

vi.mock("../packages/database/src/index.ts", async (original) => {
  const actual =
    await original<typeof import("../packages/database/src/index.ts")>();
  return {
    ...actual,
    createRepositoryStore: (
      pool: Parameters<typeof actual.createRepositoryStore>[0],
    ) => ({
      ...actual.createRepositoryStore(pool),
      claimImport: async (id: string) => {
        fake.calls.push(`claim ${id}`);
        return null;
      },
      markEnqueued: async (id: string) => {
        fake.calls.push(`mark ${id}`);
      },
    }),
  };
});

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  fake.calls.length = 0;
  fake.sendFails = false;
});
afterEach(() => vi.restoreAllMocks());

/** Review DB-3: an import fetched while the worker shuts down is passed on, never dropped. */
describe("import hand-over during a shutdown", () => {
  it("reports whether the replacement job was sent and recorded", async () => {
    const calls: string[] = [];
    const jobs = {
      sendImport: async (id: string) => void calls.push(`send ${id}`),
      markEnqueued: async (id: string) => void calls.push(`mark ${id}`),
    };
    expect(await handOverImport(jobs, "a")).toBe(true);
    expect(calls).toEqual(["send a", "mark a"]);
    const refuse = async () => {
      throw new Error("queue stopped");
    };
    expect(await handOverImport({ ...jobs, sendImport: refuse }, "b")).toBe(
      false,
    );
    expect(await handOverImport({ ...jobs, markEnqueued: refuse }, "c")).toBe(
      false,
    );
    expect(calls).toEqual(["send a", "mark a", "send c"]);
  });

  describe("in the worker's own import handler", () => {
    let directory: string;
    let worker: RepositoryWorker;

    beforeEach(async () => {
      directory = await mkdtemp(join(tmpdir(), "worker-handover-"));
      worker = await startRepositoryWorker({
        // Nothing listens there: any other database call fails instead of reaching data.
        databaseUrl: "postgresql://nobody@127.0.0.1:1/none",
        queueDatabaseUrl: "postgresql://nobody@127.0.0.1:1/none",
        storage: await createLocalStorage(join(directory, "data")),
        settings: importEnv({ GIT_BINARY: process.execPath }),
        indexSettings: indexEnv({}),
        security: securityEnv({
          EI_CREDENTIAL_KEY_FILE: join(directory, "credentials.key"),
          EI_ACCESS_KEY_FILE: join(directory, "access.key"),
        }),
        repositoryRoot: directory,
        workerId: "handover-test",
        isStopped: () => true,
      });
    });
    afterEach(async () => {
      await worker.close();
      await rm(directory, { recursive: true, force: true });
    });

    it("claims an import while it is running", async () => {
      await fake.importHandler!("a");
      expect(fake.calls).toEqual(["claim a"]);
    });

    it("passes a late job on without claiming the import", async () => {
      worker.interrupt();
      await expect(fake.importHandler!("b")).resolves.toBeUndefined();
      expect(fake.calls).toEqual(["send b", "mark b"]);
    });

    it("fails the job when it cannot be passed on, so pg-boss retries it", async () => {
      worker.interrupt();
      fake.sendFails = true;
      await expect(fake.importHandler!("c")).rejects.toThrow(
        "import handover failed",
      );
      expect(fake.calls).toEqual(["send c"]);
    });
  });
});
