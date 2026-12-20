import { randomUUID } from "node:crypto";
import type { RepositoryApiStore } from "../../apps/api/src/repository-routes";

/**
 * In-memory repository store for browser end-to-end specs (ING-001, ING-002). It mirrors
 * the API's JSON shapes; Git and PostgreSQL are covered by the integration suites.
 */

type Json = Record<string, unknown>;

export function createMemoryStore() {
  const projects: Json[] = [];
  const repositories = new Map<string, Json>();
  const files: Json[] = [
    {
      ordinal: 0,
      path: "src/index.ts",
      pathUtf8: true,
      objectType: "blob",
      objectSha: "a".repeat(40),
      mode: "100644",
      sizeBytes: 120,
      included: true,
      exclusionReason: null,
      language: "typescript",
    },
    {
      ordinal: 1,
      path: ".env",
      pathUtf8: true,
      objectType: "blob",
      objectSha: "b".repeat(40),
      mode: "100644",
      sizeBytes: 20,
      included: false,
      exclusionReason: "sensitive",
      language: null,
    },
    {
      ordinal: 2,
      path: "bad\\xff.ts",
      pathUtf8: false,
      objectType: "blob",
      objectSha: "c".repeat(40),
      mode: "100644",
      sizeBytes: 3,
      included: false,
      exclusionReason: "invalid_path",
      language: null,
    },
    {
      ordinal: 3,
      path: "vendor-sub",
      pathUtf8: true,
      objectType: "commit",
      objectSha: "d".repeat(40),
      mode: "160000",
      sizeBytes: null,
      included: false,
      exclusionReason: "submodule",
      language: null,
    },
  ];
  const now = () => new Date().toISOString();
  /** ING-002: labels of in-memory connections, for repository access summaries. */
  const connectionLabels = new Map<string, string>();

  function importSummary(
    repositoryId: string,
    status: string,
    progress: number,
  ): Json {
    return {
      id: randomUUID(),
      repositoryId,
      status,
      phase: status === "succeeded" ? "done" : "cloning",
      progressPercent: progress,
      receivedBytes: 0,
      filesDiscovered: 0,
      attempt: 1,
      maxAttempts: 3,
      errorCode: null,
      errorMessage: null,
      commitSha: status === "succeeded" ? "e".repeat(40) : null,
      unchanged: false,
      requestedAt: now(),
      startedAt: now(),
      finishedAt: status === "succeeded" ? now() : null,
    };
  }

  const store = {
    listProjects: async () => projects,
    createProject: async (name: string) => {
      if (
        projects.some(
          (project) =>
            String(project.name).toLowerCase() === name.toLowerCase(),
        )
      )
        return { ok: false, reason: "duplicate" };
      const project = {
        id: randomUUID(),
        name,
        repositoryCount: 0,
        createdAt: now(),
      };
      projects.push(project);
      return { ok: true, project };
    },
    deleteProject: async () => "deleted",
    listRepositories: async (projectId: string) =>
      projects.some((project) => project.id === projectId)
        ? [...repositories.values()].filter(
            (repository) => repository.projectId === projectId,
          )
        : null,
    getRepository: async (id: string) => repositories.get(id) ?? null,
    createRepositoryWithImport: async (input: {
      projectId: string;
      owner: string;
      name: string;
      nameKey: string;
      connectionId?: string;
    }) => {
      const existing = [...repositories.values()].find(
        (repository) =>
          repository.projectId === input.projectId &&
          String(repository.name).toLowerCase() === input.nameKey,
      );
      if (existing)
        return {
          ok: false,
          reason: "duplicate",
          repositoryId: existing.id,
          deleting: false,
        };
      const id = randomUUID();
      const latestImport = importSummary(id, "running", 35);
      repositories.set(id, {
        id,
        projectId: input.projectId,
        provider: "github",
        owner: input.owner,
        name: input.name,
        webUrl: `https://github.com/${input.owner}/${input.name}`,
        defaultBranch: "main",
        description: "<script>window.__pwned = true</script>",
        archived: false,
        remoteSizeKb: 1,
        status: "importing",
        access: input.connectionId
          ? {
              state: "connected",
              connectionId: input.connectionId,
              connectionLabel: connectionLabels.get(input.connectionId) ?? null,
            }
          : { state: "anonymous", connectionId: null, connectionLabel: null },
        visibility: input.connectionId ? "private" : "public",
        currentSnapshot: null,
        latestImport,
        createdAt: now(),
        updatedAt: now(),
      });
      return { ok: true, repositoryId: id, importId: latestImport.id };
    },
    requestImport: async () => ({
      ok: false,
      reason: "active_exists",
      importId: "",
    }),
    markEnqueued: async () => undefined,
    getImport: async () => null,
    listImports: async (id: string) =>
      [repositories.get(id)?.latestImport].filter(Boolean),
    requestCancel: async () => "cancel_requested",
    listFiles: async (id: string) => {
      const repository = repositories.get(id);
      if (!repository) return { ok: false, reason: "not_found" };
      if (!repository.currentSnapshot)
        return { ok: false, reason: "no_snapshot" };
      return {
        ok: true,
        snapshot: repository.currentSnapshot,
        files,
        nextCursor: null,
      };
    },
    getRebindTarget: async (id: string) => {
      const repository = repositories.get(id);
      if (!repository) return null;
      const access = repository.access as {
        state: string;
        connectionId: string | null;
      };
      return {
        owner: repository.owner,
        name: repository.name,
        accessMode: access.state === "anonymous" ? "anonymous" : "connection",
        connectionId: access.connectionId,
      };
    },
    rebindRepository: async (input: {
      repositoryId: string;
      connectionId: string;
    }) => {
      const repository = repositories.get(input.repositoryId);
      if (!repository) return "not_found";
      repository.access = {
        state: "connected",
        connectionId: input.connectionId,
        connectionLabel: connectionLabels.get(input.connectionId) ?? null,
      };
      return "rebound";
    },
    requestDelete: async (id: string) => {
      if (!repositories.delete(id)) return "not_found";
      return "accepted";
    },
  };

  function completeImports() {
    for (const repository of repositories.values()) {
      repository.status = "ready";
      repository.latestImport = importSummary(
        String(repository.id),
        "succeeded",
        100,
      );
      repository.currentSnapshot = {
        id: randomUUID(),
        commitSha: "e".repeat(40),
        refName: "main",
        rulesVersion: 1,
        fileCount: files.length,
        includedCount: 1,
        excludedCount: 3,
        includedBytes: 120,
        publishedAt: now(),
      };
    }
  }

  /** Simulates a connection being removed: bound repositories become disconnected. */
  function disconnect(connectionId: string) {
    connectionLabels.delete(connectionId);
    for (const repository of repositories.values()) {
      const access = repository.access as { connectionId: string | null };
      if (access.connectionId === connectionId)
        repository.access = {
          state: "disconnected",
          connectionId: null,
          connectionLabel: null,
        };
    }
  }

  return {
    store: store as unknown as RepositoryApiStore & {
      getRebindTarget: (id: string) => Promise<unknown>;
      rebindRepository: (input: unknown) => Promise<unknown>;
    },
    completeImports,
    connectionLabels,
    disconnect,
  };
}
