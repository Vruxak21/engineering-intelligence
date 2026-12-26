/**
 * Browser-side client for the same-origin repository routes (ING-001). Types mirror the
 * API's JSON; every response is treated as untrusted and rendered as text only.
 */

import { BROWSER_UPLOAD_TIMEOUT_MS } from "./upload-deadline";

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
  | "queued"
  | "resolving"
  | "cloning"
  | "reading"
  | "discovering"
  | "publishing"
  | "done";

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
  /** ING-003: whether what was published differs from the preview it was requested with. */
  previewChanged?: boolean | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type SnapshotSummary = {
  id: string;
  /** "none": a source-only snapshot (ZIP or folder without Git), with no commit. */
  history?: "git" | "none";
  commitSha: string | null;
  refName: string | null;
  treeSha?: string | null;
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
  provider: "github" | "archive" | "local";
  owner: string | null;
  name: string;
  /** GitHub only. */
  webUrl: string | null;
  /** ING-003: a local repository's folder. */
  local?: { path: string; mode: "git" | "files"; branch: string | null } | null;
  exclusionPatterns?: string[];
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
  objectType: "blob" | "commit" | "tree";
  objectSha: string | null;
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
  // With the fragment: a link to source lines comes back to them.
  const next = `${window.location.pathname}${window.location.search}${window.location.hash}`;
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
  reimport: (id: string, sourceId?: string) =>
    request<{ importId: string }>(
      `/api/repositories/${encodeURIComponent(id)}/imports`,
      {
        method: "POST",
        body: sourceId ? { sourceId } : {},
      },
    ),
  setExclusions: (id: string, patterns: string[]) =>
    request<{ exclusionPatterns: string[] }>(
      `/api/repositories/${encodeURIComponent(id)}/exclusions`,
      { method: "PUT", body: { patterns } },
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
  reading: "Reading files",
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
  user_excluded: "Excluded by your patterns",
  vcs_metadata: "Git metadata",
  special_file: "Special or hard-linked file",
  encrypted: "Encrypted entry",
  unsupported_compression: "Unsupported compression",
  unreadable: "Not readable",
  outside_root: "Outside the folder or Revfolio data",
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

// ------------------------------------------------------------------ ING-003

export type SourcePreview = {
  version: 1;
  kind: "archive" | "local";
  entries: number;
  candidates: number;
  candidateBytes: number;
  excluded: number;
  reasons: Record<string, number>;
  examples: Array<{
    path: string;
    reason: string | null;
    sizeBytes: number | null;
  }>;
  warnings: string[];
  archiveBytes?: number;
  declaredBytes?: number;
  git?: {
    present: boolean;
    usable: boolean;
    head: string | null;
    branches: string[];
  };
};

export type ImportSource = {
  id: string;
  projectId: string;
  repositoryId: string | null;
  kind: "archive" | "local";
  status:
    | "receiving"
    | "received"
    | "inspecting"
    | "ready"
    | "rejected"
    | "consumed"
    | "expired";
  byteSize: number | null;
  originalName: string | null;
  localPath: string | null;
  exclusionPatterns: string[];
  preview:
    | (SourcePreview & { rejected?: undefined })
    | { rejected: true; code: string; message: string; detail?: string }
    | null;
  error: { code: string; message: string } | null;
  createdAt: string;
  expiresAt: string;
};

export const WARNING_LABELS: Record<string, string> = {
  names_without_utf8_flag: "Some names were stored without the UTF-8 flag",
  git_metadata_not_imported:
    "The archive contains Git metadata, which is never imported",
  git_metadata_unusable:
    "This folder's Git metadata cannot be used safely: import files only",
  duplicate_of_repositories:
    "An identical archive is already the current snapshot of other repositories",
};

/** "names_without_utf8_flag:3" → "Some names were stored without the UTF-8 flag (3)". */
export function warningLabel(warning: string) {
  const [key, count] = warning.split(":");
  const label = WARNING_LABELS[key ?? ""] ?? key ?? warning;
  return count ? `${label} (${count})` : label;
}

/** Uploads a ZIP with progress (fetch cannot report upload progress). */
export function uploadArchive(
  projectId: string,
  file: File,
  onProgress: (sent: number, total: number) => void,
): { promise: Promise<{ sourceId: string }>; cancel: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<{ sourceId: string }>((resolve, reject) => {
    xhr.open("POST", `/api/projects/${encodeURIComponent(projectId)}/uploads`);
    xhr.setRequestHeader("content-type", "application/zip");
    xhr.setRequestHeader("accept", "application/json");
    xhr.setRequestHeader("x-revfolio-filename", encodeURIComponent(file.name));
    const binding = sessionBinding();
    if (binding) xhr.setRequestHeader("x-revfolio-binding", binding);
    xhr.responseType = "text";
    // Review API-2: longer than any configured limit, so the API's 408 arrives first.
    xhr.timeout = BROWSER_UPLOAD_TIMEOUT_MS;
    xhr.ontimeout = () =>
      reject(
        new RepositoryRequestError(
          408,
          "upload_timeout",
          "The upload took too long and was stopped.",
          {},
        ),
      );
    xhr.upload.onprogress = (event) =>
      onProgress(event.loaded, event.total || file.size);
    xhr.onerror = () =>
      reject(new RepositoryRequestError(0, "network", GENERIC_ERROR, {}));
    xhr.onabort = () =>
      reject(new DOMException("Upload cancelled", "AbortError"));
    xhr.onload = () => {
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText) as Record<string, unknown>;
      } catch {
        data = {};
      }
      if (xhr.status === 201 && typeof data.sourceId === "string") {
        resolve({ sourceId: data.sourceId });
        return;
      }
      const error = data.error as
        { code?: unknown; message?: unknown } | undefined;
      if (xhr.status === 401 && error?.code === "authentication_required") {
        clearSessionBinding();
        redirectToUnlock();
      }
      reject(
        new RepositoryRequestError(
          xhr.status,
          typeof error?.code === "string" ? error.code : "unknown",
          typeof error?.message === "string" ? error.message : GENERIC_ERROR,
          data,
        ),
      );
    };
    xhr.send(file);
  });
  return { promise, cancel: () => xhr.abort() };
}

export const sourceClient = {
  getSource: (id: string, signal?: AbortSignal) =>
    request<{ source: ImportSource }>(
      `/api/sources/${encodeURIComponent(id)}`,
      { signal },
    ),
  abandon: (id: string) =>
    request<void>(`/api/sources/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  setPatterns: (id: string, patterns: string[]) =>
    request<{ sourceId: string }>(
      `/api/sources/${encodeURIComponent(id)}/exclusions`,
      {
        method: "PUT",
        body: { patterns },
      },
    ),
  localRoots: (signal?: AbortSignal) =>
    request<{ enabled: boolean; supported: boolean | null; roots: string[] }>(
      "/api/local/roots",
      {
        signal,
      },
    ),
  browse: (path: string, signal?: AbortSignal) =>
    request<{
      path: string;
      root: string;
      parent: string | null;
      directories: string[];
      truncated: boolean;
      hasGit: boolean;
    }>(`/api/local/browse?${new URLSearchParams({ path })}`, { signal }),
  createLocalSource: (
    projectId: string,
    path: string,
    exclusionPatterns: string[],
  ) =>
    request<{ sourceId: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/local-sources`,
      { method: "POST", body: { path, exclusionPatterns } },
    ),
  importArchive: (projectId: string, sourceId: string, name: string) =>
    request<{ repositoryId: string; importId: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/repositories/archive`,
      { method: "POST", body: { sourceId, name } },
    ),
  importLocal: (
    projectId: string,
    input: {
      sourceId: string;
      name: string;
      mode: "git" | "files";
      branch?: string;
    },
  ) =>
    request<{ repositoryId: string; importId: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/repositories/local`,
      { method: "POST", body: input },
    ),
};

/** Patterns typed one per line: blank lines ignored, at most 100. */
export function parsePatternText(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 100);
}

// ------------------------------------------------------------------ IDX-001

export type IndexStatus =
  | "queued"
  | "running"
  | "cancel_requested"
  | "ready"
  | "failed"
  | "cancelled"
  | "superseded";

export type IndexSummary = {
  id: string;
  snapshotId: string;
  indexerVersion: number;
  status: IndexStatus;
  phase: "queued" | "preparing" | "indexing" | "publishing" | "done";
  filesTotal: number;
  filesDone: number;
  filesReused: number;
  filesParsed: number;
  filesPartial: number;
  filesFallback: number;
  symbolCount: number;
  chunkCount: number;
  attempt: number;
  maxAttempts: number;
  errorCode: string | null;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
};

export type RepositoryIndex = {
  snapshotId: string | null;
  indexerVersion: number;
  /** The index in use was made by an older indexer. */
  outdated: boolean;
  latest: IndexSummary | null;
  ready: IndexSummary | null;
  languages: Array<{
    grammar: string | null;
    status: "parsed" | "partial" | "fallback";
    reason: string | null;
    files: number;
    symbols: number;
  }>;
};

export type SymbolResult = {
  ordinal: number;
  name: string;
  qualifiedName: string;
  kind: string;
  signature: string;
  exported: boolean | null;
  startLine: number;
  endLine: number;
  /**
   * A syntax error lies inside: lines, parent, kind and export flag are approximate. False is
   * no guarantee in a file whose status is "partial".
   */
  uncertain: boolean;
  file: { ordinal: number; path: string; status: "parsed" | "partial" };
  language: string | null;
};

export type SnapshotFileInfo = {
  snapshot: {
    id: string;
    commitSha: string | null;
    refName: string | null;
    treeSha: string | null;
    publishedAt: string | null;
  };
  /** False once a later import replaced this snapshot. */
  current: boolean;
  file: {
    ordinal: number;
    path: string;
    language: string | null;
    sizeBytes: number;
    objectSha: string;
  };
};

export type FileAnalysis = {
  outdated: boolean;
  grammar: string | null;
  status: "parsed" | "partial" | "fallback";
  reason: string | null;
  lineCount: number;
  chunkCount: number;
  symbolTotal: number;
  moduleRefTotal: number;
  symbols: Array<{
    ordinal: number;
    parent: number | null;
    kind: string;
    name: string;
    qualifiedName: string;
    signature: string;
    exported: boolean | null;
    startLine: number;
    endLine: number;
    /** See {@link SymbolResult}. */
    uncertain: boolean;
  }>;
  moduleRefs: Array<{
    kind: "import" | "export" | "reexport";
    module: string | null;
    names: Array<{ name: string; alias?: string }>;
    isDefault: boolean;
    isNamespace: boolean;
    typeOnly: boolean;
    startLine: number;
    endLine: number;
  }>;
};

export type SourceContent = {
  from: number;
  lines: string[];
  lineCount: number | null;
  cut: boolean;
  replaced: boolean;
};

export const GRAMMAR_LABELS: Record<string, string> = {
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  python: "Python",
  go: "Go",
  java: "Java",
};

/** What readers are told wherever the parser met a syntax error (owner decision on P03). */
export const PARTIAL_NOTICE =
  "Symbols may be missing. The lines, parent, kind and export flag of any symbol, import or export here can be wrong, and those marked approximate are the most doubtful. The source itself is exact.";
export const OUTDATED_NOTICE =
  "These results were made by an older version of the indexer and can have errors it no longer makes.";

export const SYMBOL_KINDS = [
  "function",
  "method",
  "constructor",
  "class",
  "interface",
  "type",
  "enum",
  "struct",
  "module",
  "constant",
] as const;

/** Why a file has no symbols. */
export const FALLBACK_LABELS: Record<string, string> = {
  unsupported_language: "language not analysed",
  too_large: "too large to analyse",
  not_utf8: "not valid UTF-8",
  timeout: "analysis took too long",
  memory_limit: "analysis needed too much memory",
  parser_crashed: "the parser failed on it",
  result_too_large: "too many declarations",
  symbol_quota: "the repository's symbol limit was reached",
};

export const INDEX_ERROR_LABELS: Record<string, string> = {
  worker_lost: "The worker stopped unexpectedly.",
  parser_unavailable: "The parser could not be started.",
  integrity_failed: "The stored snapshot is damaged. Import it again.",
  snapshot_unavailable: "The stored snapshot is missing. Import it again.",
  storage_unverified:
    "The repository storage could not be verified. See SETUP.md, Repository storage ownership.",
  git_unavailable: "Git is not available to the worker.",
  git_unsupported:
    "The installed Git version has known security vulnerabilities. Install Git 2.56.1 or a patched backport, set GIT_BINARY if needed, restart the worker and index again.",
  internal: "An unexpected error occurred.",
};

export function isIndexActive(status: IndexStatus | undefined) {
  return (
    status === "queued" || status === "running" || status === "cancel_requested"
  );
}

const filePath = (repositoryId: string, snapshotId: string, ordinal: number) =>
  `/api/repositories/${id(repositoryId)}/snapshots/${id(snapshotId)}/files/${ordinal}`;

export const indexClient = {
  getIndex: (repositoryId: string, signal?: AbortSignal) =>
    request<RepositoryIndex>(`/api/repositories/${id(repositoryId)}/index`, {
      signal,
    }),
  requestIndex: (repositoryId: string) =>
    request<{ indexId: string }>(
      `/api/repositories/${id(repositoryId)}/index`,
      { method: "POST", body: {} },
    ),
  cancelIndex: (indexId: string) =>
    request<{ status: string }>(`/api/indexes/${id(indexId)}/cancel`, {
      method: "POST",
      body: {},
    }),
  searchSymbols: (
    repositoryId: string,
    options: { q: string; kind?: string; language?: string; cursor?: string },
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams({ q: options.q });
    if (options.kind) query.set("kind", options.kind);
    if (options.language) query.set("language", options.language);
    if (options.cursor) query.set("cursor", options.cursor);
    return request<{
      snapshotId: string;
      outdated: boolean;
      symbols: SymbolResult[];
      nextCursor: string | null;
    }>(`/api/repositories/${id(repositoryId)}/symbols?${query}`, { signal });
  },
  getFile: (
    repositoryId: string,
    snapshotId: string,
    ordinal: number,
    signal?: AbortSignal,
  ) =>
    request<SnapshotFileInfo & { analysis: FileAnalysis | null }>(
      filePath(repositoryId, snapshotId, ordinal),
      { signal },
    ),
  getContent: (
    repositoryId: string,
    snapshotId: string,
    ordinal: number,
    range: { from: number; to: number },
    signal?: AbortSignal,
  ) =>
    request<SnapshotFileInfo & { content: SourceContent }>(
      `${filePath(repositoryId, snapshotId, ordinal)}/content?from=${range.from}&to=${range.to}`,
      { signal },
    ),
};
