/**
 * Browser-side client for the same-origin repository routes (ING-001). Types mirror the
 * API's JSON; every response is treated as untrusted and rendered as text only.
 */

export type RepositoryDisplayStatus =
  "pending" | "importing" | "ready" | "failed" | "cancelled" | "deleting";

export type ImportStatus =
  | "queued"
  | "running"
  | "cancel_requested"
  | "succeeded"
  | "failed"
  | "cancelled";

export type ImportPhase =
  "queued" | "resolving" | "cloning" | "discovering" | "publishing" | "done";

export type Project = {
  id: string;
  name: string;
  repositoryCount: number;
  createdAt: string;
};

export type ImportSummary = {
  id: string;
  repositoryId: string;
  status: ImportStatus;
  phase: ImportPhase;
  progressPercent: number;
  receivedBytes: number;
  filesDiscovered: number;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  errorMessage: string | null;
  commitSha: string | null;
  unchanged: boolean;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type SnapshotSummary = {
  id: string;
  commitSha: string;
  refName: string;
  rulesVersion: number;
  fileCount: number;
  includedCount: number;
  excludedCount: number;
  includedBytes: number;
  publishedAt: string | null;
};

export type Repository = {
  id: string;
  projectId: string;
  provider: "github";
  owner: string;
  name: string;
  webUrl: string;
  defaultBranch: string | null;
  description: string | null;
  archived: boolean | null;
  remoteSizeKb: number | null;
  status: RepositoryDisplayStatus;
  /** ING-002: how imports reach GitHub. `disconnected` = private, connection removed. */
  access: {
    state: "anonymous" | "connected" | "disconnected";
    connectionId: string | null;
    connectionLabel: string | null;
  };
  visibility: "public" | "private" | null;
  currentSnapshot: SnapshotSummary | null;
  latestImport: ImportSummary | null;
  createdAt: string;
  updatedAt: string;
};

export type SnapshotFile = {
  ordinal: number;
  path: string;
  pathUtf8: boolean;
  objectType: "blob" | "commit";
  objectSha: string;
  mode: string;
  sizeBytes: number | null;
  included: boolean;
  exclusionReason: string | null;
  language: string | null;
};

export type FileFilter = "all" | "included" | "excluded";

export class RepositoryRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    body: Record<string, unknown>,
  ) {
    super(message);
    this.name = "RepositoryRequestError";
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

const GENERIC_ERROR =
  "The request could not be completed. Check that the local API is running.";

/**
 * Review R-01: the binding half of the session secret. Browsers scope localStorage to
 * scheme, host and port, so another local port cannot read it, while every tab of this
 * origin shares it. It is useless without the HttpOnly cookie half.
 */
const BINDING_STORAGE_KEY = "revfolio.sessionBinding";
const BINDING_PATTERN = /^[0-9a-f]{64}$/;

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function sessionBinding(): string | null {
  const value = storage()?.getItem(BINDING_STORAGE_KEY) ?? null;
  return value && BINDING_PATTERN.test(value) ? value : null;
}

export function storeSessionBinding(value: string) {
  if (BINDING_PATTERN.test(value))
    storage()?.setItem(BINDING_STORAGE_KEY, value);
}

export function clearSessionBinding() {
  storage()?.removeItem(BINDING_STORAGE_KEY);
}

/** Sends the browser to the unlock page, returning here afterwards (ING-002 Q13). */
export function redirectToUnlock() {
  if (typeof window === "undefined") return;
  if (window.location.pathname === "/unlock") return;
  const next = `${window.location.pathname}${window.location.search}`;
  window.location.assign(`/unlock?next=${encodeURIComponent(next)}`);
}

async function request<T>(
  path: string,
  init: {
    method?: "GET" | "POST" | "PUT" | "DELETE";
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  let response: Response;
  const binding = sessionBinding();
  try {
    response = await fetch(path, {
      method: init.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(init.body !== undefined
          ? { "content-type": "application/json" }
          : {}),
        ...(binding ? { "x-revfolio-binding": binding } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: init.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    throw new RepositoryRequestError(0, "network", GENERIC_ERROR, {});
  }
  if (response.status === 204) return undefined as T;
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (
    response.status === 401 &&
    (data as { error?: { code?: unknown } } | null)?.error?.code ===
      "authentication_required"
  ) {
    clearSessionBinding();
    redirectToUnlock();
  }
  if (!response.ok) {
    const body = (data && typeof data === "object" ? data : {}) as Record<
      string,
      unknown
    >;
    const error = body.error as
      { code?: unknown; message?: unknown } | undefined;
    throw new RepositoryRequestError(
      response.status,
      typeof error?.code === "string" ? error.code : "unknown",
      typeof error?.message === "string" ? error.message : GENERIC_ERROR,
      body,
    );
  }
  return data as T;
}

export const repositoryClient = {
  listProjects: (signal?: AbortSignal) =>
    request<{ projects: Project[] }>("/api/projects", { signal }),
  createProject: (name: string) =>
    request<{ project: Project }>("/api/projects", {
      method: "POST",
      body: { name },
    }),
  deleteProject: (id: string) =>
    request<void>(`/api/projects/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  listRepositories: (projectId: string, signal?: AbortSignal) =>
    request<{ repositories: Repository[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/repositories`,
      { signal },
    ),
  importRepository: (projectId: string, url: string) =>
    request<{ repositoryId: string; importId: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/repositories`,
      { method: "POST", body: { url } },
    ),
  getRepository: (id: string, signal?: AbortSignal) =>
    request<{ repository: Repository }>(
      `/api/repositories/${encodeURIComponent(id)}`,
      {
        signal,
      },
    ),
  deleteRepository: (id: string) =>
    request<{ status: "deleting" }>(
      `/api/repositories/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
      },
    ),
  reimport: (id: string) =>
    request<{ importId: string }>(
      `/api/repositories/${encodeURIComponent(id)}/imports`,
      {
        method: "POST",
        body: {},
      },
    ),
  listImports: (id: string, signal?: AbortSignal) =>
    request<{ imports: ImportSummary[] }>(
      `/api/repositories/${encodeURIComponent(id)}/imports`,
      { signal },
    ),
  cancelImport: (importId: string) =>
    request<{ status: string }>(
      `/api/imports/${encodeURIComponent(importId)}/cancel`,
      {
        method: "POST",
        body: {},
      },
    ),
  listFiles: (
    id: string,
    options: { cursor?: string; filter: FileFilter; limit?: number },
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams({
      filter: options.filter,
      limit: String(options.limit ?? 100),
    });
    if (options.cursor) query.set("cursor", options.cursor);
    return request<{
      snapshot: SnapshotSummary;
      files: SnapshotFile[];
      nextCursor: string | null;
    }>(`/api/repositories/${encodeURIComponent(id)}/files?${query}`, {
      signal,
    });
  },
};

/** Lightweight client-side hint; the server-side parser is authoritative. */
export function looksLikeGitHubRepositoryUrl(value: string) {
  const trimmed = value.trim();
  return /^(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+?(?:\.git)?\/?$/i.test(
    trimmed,
  );
}

export const STATUS_LABELS: Record<RepositoryDisplayStatus, string> = {
  pending: "Queued",
  importing: "Importing",
  ready: "Ready",
  failed: "Failed",
  cancelled: "Cancelled",
  deleting: "Deleting",
};

export const PHASE_LABELS: Record<ImportPhase, string> = {
  queued: "Waiting for a worker",
  resolving: "Resolving default branch",
  cloning: "Cloning repository",
  discovering: "Discovering files",
  publishing: "Publishing snapshot",
  done: "Finished",
};

export const EXCLUSION_LABELS: Record<string, string> = {
  invalid_path: "Unsafe or non-UTF-8 path",
  submodule: "Submodule",
  symlink: "Symbolic link",
  sensitive: "Possibly sensitive",
  vendored_or_generated: "Vendored or generated",
  lockfile_or_minified: "Lockfile or minified",
  binary_extension: "Binary file type",
  too_large: "Too large",
  lfs_pointer: "Git LFS pointer",
  binary_content: "Binary content",
};

/** "1 file", "2 files", "1,205 files". */
export function formatFileCount(count: number) {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}`;
}

export function formatBytes(bytes: number | null) {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

export function isImportActive(status: ImportStatus | undefined) {
  return (
    status === "queued" || status === "running" || status === "cancel_requested"
  );
}

// --------------------------------------------------------------- ING-002

export type ConnectionStatus = "active" | "invalid" | "expired";

export type GitHubConnection = {
  id: string;
  label: string;
  githubLogin: string;
  status: ConnectionStatus;
  expiresAt: string | null;
  expiresSource: "github" | "owner" | "unknown";
  lastValidatedAt: string | null;
  lastErrorCode: string | null;
  repositoryCount: number;
  activeImportCount: number;
  createdAt: string;
  updatedAt: string;
};

export type DiscoveredRepository = {
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  defaultBranch: string | null;
  description: string | null;
  sizeKb: number | null;
  inProject: boolean;
};

export type BatchResult = {
  owner: string;
  name: string;
  status: string;
  repositoryId?: string;
  importId?: string;
  /** When GitHub rate-limited this item, the time it may be retried (R-09). */
  retryAt?: string;
};

export const MAX_BATCH_IMPORT = 20;
const EXPIRY_WARNING_MS = 7 * 24 * 60 * 60 * 1000;

/** True when the token expires within seven days (Q9) and has not expired yet. */
export function expiresSoon(connection: GitHubConnection, now = Date.now()) {
  if (!connection.expiresAt || connection.status !== "active") return false;
  const remaining = Date.parse(connection.expiresAt) - now;
  return remaining > 0 && remaining <= EXPIRY_WARNING_MS;
}

const id = (value: string) => encodeURIComponent(value);

export const githubClient = {
  listConnections: (signal?: AbortSignal) =>
    request<{ connections: GitHubConnection[] }>("/api/github/connections", {
      signal,
    }),
  addConnection: (body: {
    label: string;
    token: string;
    expiresOn?: string | null;
  }) =>
    request<{ connection: GitHubConnection }>("/api/github/connections", {
      method: "POST",
      body,
    }),
  validate: (connectionId: string) =>
    request<{ connection: GitHubConnection }>(
      `/api/github/connections/${id(connectionId)}/validate`,
      { method: "POST", body: {} },
    ),
  replaceToken: (
    connectionId: string,
    body: { token: string; expiresOn?: string | null },
  ) =>
    request<{ connection: GitHubConnection }>(
      `/api/github/connections/${id(connectionId)}/token`,
      { method: "PUT", body },
    ),
  update: (
    connectionId: string,
    body: { label?: string; expiresOn?: string | null },
  ) =>
    request<{ connection: GitHubConnection }>(
      `/api/github/connections/${id(connectionId)}`,
      { method: "PUT", body },
    ),
  remove: (connectionId: string) =>
    request<void>(`/api/github/connections/${id(connectionId)}`, {
      method: "DELETE",
    }),
  discover: (
    connectionId: string,
    options: {
      page: number;
      visibility: "private" | "all";
      projectId?: string;
    },
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams({
      page: String(options.page),
      visibility: options.visibility,
    });
    if (options.projectId) query.set("projectId", options.projectId);
    return request<{
      repositories: DiscoveredRepository[];
      nextPage: number | null;
    }>(`/api/github/connections/${id(connectionId)}/repositories?${query}`, {
      signal,
    });
  },
  importPrivate: (projectId: string, url: string, connectionId: string) =>
    request<{ repositoryId: string; importId: string }>(
      `/api/projects/${id(projectId)}/repositories/private`,
      { method: "POST", body: { url, connectionId } },
    ),
  importBatch: (
    projectId: string,
    connectionId: string,
    repositories: { owner: string; name: string }[],
  ) =>
    request<{ results: BatchResult[] }>(
      `/api/projects/${id(projectId)}/repositories/batch`,
      { method: "POST", body: { connectionId, repositories } },
    ),
  rebind: (repositoryId: string, connectionId: string) =>
    request<{ repository: Repository }>(
      `/api/repositories/${id(repositoryId)}/connection`,
      { method: "POST", body: { connectionId } },
    ),
};

export const sessionClient = {
  async unlock(accessKey: string) {
    const result = await request<{
      authenticated: true;
      binding?: string;
      expiresAt: string | null;
    }>("/api/session", { method: "POST", body: { accessKey } });
    if (typeof result.binding === "string") storeSessionBinding(result.binding);
    return { authenticated: true as const, expiresAt: result.expiresAt };
  },
  async signOut() {
    try {
      await request<void>("/api/session", { method: "DELETE" });
    } finally {
      clearSessionBinding();
    }
  },
  async signOutEverywhere() {
    try {
      await request<void>("/api/sessions", { method: "DELETE" });
    } finally {
      clearSessionBinding();
    }
  },
};

/** Safe post-unlock destination: a same-origin path only. */
export function safeNextPath(value: string | null) {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\") || /[\u0000-\u001f]/.test(value)) return "/";
  return value.startsWith("/unlock") ? "/" : value;
}
