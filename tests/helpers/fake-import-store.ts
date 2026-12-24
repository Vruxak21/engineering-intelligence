import { randomUUID } from "node:crypto";
import type { SnapshotRowInput } from "../../packages/ingestion/src/import-job.ts";
import type {
  ImportJobStore,
  ImportPhase,
  ImportStatusValue,
} from "../../packages/ingestion/src/import-job.ts";

/**
 * In-memory stand-in for the repository store's worker methods. It mirrors the
 * compare-and-set semantics the PostgreSQL store enforces (status and worker ownership),
 * so the import job's race handling can be exercised without a database. The real store
 * is covered by the PostgreSQL integration suite.
 */
export type FakeImport = {
  id: string;
  status: ImportStatusValue;
  workerId: string | null;
  attempt: number;
  maxAttempts: number;
  phase: ImportPhase | "queued" | "done";
  percent: number;
  receivedBytes: number;
  filesDiscovered: number;
  errorCode: string | null;
  consumedRequeues: number;
  freeRequeues: number;
  /** T3-05: requeued with no job to carry it (a worker shutdown). */
  awaitingSend?: boolean;
  outcome: unknown;
};

export function createFakeImportStore(
  options: {
    owner?: string;
    name?: string;
    canonicalUrl?: string;
    attempt?: number;
    maxAttempts?: number;
    currentSnapshot?: {
      id: string;
      commitSha: string | null;
      rulesVersion: number;
      history?: "git" | "none";
      treeSha?: string | null;
      contentDigest?: Buffer | null;
      exclusionsDigest?: Buffer | null;
    } | null;
    /** ING-003: archive and local repositories. */
    provider?: "github" | "archive" | "local";
    local?: { path: string; mode: "git" | "files"; branch: string | null };
    sourceId?: string;
    exclusionPatterns?: string[];
    previewDigest?: Buffer | null;
    lifecycle?: "active" | "deleting";
    /** ING-002: how the claimed repository reaches GitHub. */
    access?:
      | { mode: "anonymous" }
      | { mode: "connection"; connectionId: string | null };
  } = {},
) {
  const repositoryId = randomUUID();
  const storageId = randomUUID();
  const importId = randomUUID();
  const state = {
    lifecycle: options.lifecycle ?? ("active" as "active" | "deleting"),
    metadata: {} as Record<string, unknown>,
    snapshots: new Map<
      string,
      {
        status: "staging" | "published";
        commitSha: string | null;
        files: SnapshotRowInput[];
        history?: "git" | "none";
        treeSha?: string | null;
        contentDigest?: Buffer | null;
        exclusionsDigest?: Buffer | null;
        refName?: string | null;
        storedBytes?: number | null;
        previewChanged?: boolean | null;
      }
    >(),
    currentSnapshot: options.currentSnapshot ?? null,
    import: {
      id: importId,
      status: "queued",
      workerId: null,
      attempt: (options.attempt ?? 1) - 1,
      maxAttempts: options.maxAttempts ?? 3,
      phase: "queued",
      percent: 0,
      receivedBytes: 0,
      filesDiscovered: 0,
      errorCode: null,
      consumedRequeues: 0,
      freeRequeues: 0,
      outcome: null,
    } as FakeImport,
    /** Hooks let a test interleave a concurrent action at a precise point. */
    beforePublish: undefined as undefined | (() => void),
    onProgress: undefined as undefined | ((phase: ImportPhase) => void),
    publishResult: undefined as undefined | "cancelled" | "deleting" | "lost",
    /** Review A-3: publish commits, then the call fails as if the reply were lost. */
    publishThrowsAfterCommit: false,
    /** Follow-up review: publish fails while the commit's outcome is not yet visible. */
    publishThrowsBeforeVisible: false,
    /** Review A-3: getSnapshotState fails (state unknown). */
    snapshotStateUnavailable: false,
  };

  const running = (workerId: string) =>
    state.import.workerId === workerId && state.import.status === "running";
  const owns = (workerId: string) =>
    state.import.workerId === workerId &&
    (state.import.status === "running" ||
      state.import.status === "cancel_requested");

  const store: ImportJobStore = {
    async claimImport(id, workerId) {
      if (
        id !== importId ||
        state.import.status !== "queued" ||
        state.lifecycle !== "active"
      )
        return null;
      state.import.status = "running";
      state.import.workerId = workerId;
      state.import.attempt += 1;
      return {
        importId,
        repositoryId,
        attempt: state.import.attempt,
        maxAttempts: state.import.maxAttempts,
        sourceId: options.sourceId ?? null,
        exclusionPatterns: options.exclusionPatterns ?? [],
        previewDigest: options.previewDigest ?? null,
        repository: {
          ...(options.provider ? { provider: options.provider } : {}),
          ...(options.local ? { local: options.local } : {}),
          owner: options.owner ?? "octo",
          name: options.name ?? "fixture",
          canonicalUrl:
            options.canonicalUrl ?? "https://github.com/octo/fixture.git",
          storageId,
          ...(options.access ? { access: options.access } : {}),
          currentSnapshot: state.currentSnapshot,
        },
      };
    },
    async reportProgress(id, workerId, progress) {
      if (!owns(workerId)) return null;
      state.import.phase = progress.phase;
      state.import.percent = Math.max(
        state.import.percent,
        Math.min(99, progress.percent),
      );
      state.import.receivedBytes = Math.max(
        state.import.receivedBytes,
        progress.receivedBytes,
      );
      state.import.filesDiscovered = Math.max(
        state.import.filesDiscovered,
        progress.filesDiscovered,
      );
      state.onProgress?.(progress.phase);
      return state.import.status;
    },
    async updateRepositoryMetadata(_id, metadata, fence) {
      // Review B-6: only the owner of the running import may write.
      if (fence.importId !== importId || !running(fence.workerId)) return false;
      Object.assign(state.metadata, metadata);
      return true;
    },
    async createStagingSnapshot(input) {
      if (!running(input.workerId)) return null;
      const id = randomUUID();
      state.snapshots.set(id, {
        status: "staging",
        commitSha: input.commitSha,
        files: [],
        history: input.history ?? "git",
        treeSha: input.treeSha ?? null,
        contentDigest: input.contentDigest ?? null,
        exclusionsDigest: input.exclusionsDigest ?? null,
        refName: input.refName,
      });
      return id;
    },
    async insertSnapshotFiles(snapshotId, files, fence) {
      const snapshot = state.snapshots.get(snapshotId);
      if (!snapshot) throw new Error("missing snapshot");
      if (snapshot.status !== "staging" || !running(fence.workerId))
        return false;
      snapshot.files.push(...files);
      return true;
    },
    async getSnapshotState(snapshotId) {
      if (state.snapshotStateUnavailable) throw new Error("connection lost");
      return state.snapshots.get(snapshotId)?.status ?? null;
    },
    async publishSnapshot(input) {
      state.beforePublish?.();
      if (state.publishThrowsBeforeVisible)
        throw new Error("Connection terminated during COMMIT");
      if (state.publishResult) return state.publishResult;
      if (state.import.workerId !== input.workerId) return "lost";
      if (state.import.status === "cancel_requested") return "cancelled";
      if (state.import.status !== "running") return "lost";
      if (state.lifecycle !== "active") return "deleting";
      const snapshot = state.snapshots.get(input.snapshotId)!;
      snapshot.status = "published";
      snapshot.storedBytes = input.storedBytes ?? null;
      snapshot.previewChanged = input.previewChanged ?? null;
      state.currentSnapshot = {
        id: input.snapshotId,
        commitSha: input.commitSha,
        rulesVersion: 1,
        history: snapshot.history,
        treeSha: snapshot.treeSha,
        contentDigest: snapshot.contentDigest,
        exclusionsDigest: snapshot.exclusionsDigest,
      };
      state.import.status = "succeeded";
      state.import.phase = "done";
      state.import.percent = 100;
      if (state.publishThrowsAfterCommit)
        throw new Error("Connection terminated after COMMIT");
      return "published";
    },
    async finishImport(id, workerId, outcome) {
      if (!owns(workerId)) return false;
      state.import.status =
        state.import.status === "cancel_requested"
          ? "cancelled"
          : outcome.status;
      state.import.phase = "done";
      state.import.outcome = outcome;
      if (outcome.status === "failed") state.import.errorCode = outcome.code;
      return true;
    },
    async requeueImport(id, workerId, input) {
      if (!owns(workerId)) return "lost";
      if (state.import.status === "cancel_requested") {
        state.import.status = "cancelled";
        return "cancelled";
      }
      state.import.status = "queued";
      state.import.workerId = null;
      state.import.errorCode = input.code;
      state.import.awaitingSend = input.awaitingSend === true;
      if (input.consumeAttempt) state.import.consumedRequeues += 1;
      else {
        state.import.freeRequeues += 1;
        state.import.attempt -= 1;
      }
      return "requeued";
    },
    async deleteSnapshotRow(snapshotId) {
      const snapshot = state.snapshots.get(snapshotId);
      if (snapshot?.status === "staging") state.snapshots.delete(snapshotId);
    },
  };

  return { store, state, repositoryId, storageId, importId };
}
