import { ImportError } from "./errors.ts";

/**
 * Optional anonymous GitHub REST metadata (description, archived flag, approximate size).
 *
 * The Git transfer is authoritative; this lookup only enriches the record and enables an
 * early size check. It sends nothing but the public owner/repository path, follows no
 * redirects, reads a bounded body, and degrades to "unavailable" on rate limits, network
 * errors or unexpected responses. It is skipped entirely when an explicit proxy is
 * configured, because Node's fetch would otherwise bypass that proxy.
 */

export type GitHubMetadata = {
  description: string | null;
  archived: boolean | null;
  sizeKb: number | null;
  defaultBranch: string | null;
};

export type GitHubMetadataResult =
  | { status: "ok"; metadata: GitHubMetadata }
  | {
      status: "unavailable";
      reason: "rate_limited" | "network" | "unexpected";
    };

const API_ORIGIN = "https://api.github.com";
const MAX_BODY_BYTES = 256 * 1024;
const MAX_DESCRIPTION_LENGTH = 500;

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

async function readBounded(response: Response, signal: AbortSignal) {
  if (!response.body) return null;
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > MAX_BODY_BYTES) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sanitizeDescription(value: unknown) {
  if (typeof value !== "string") return null;

  const cleaned = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.length > MAX_DESCRIPTION_LENGTH
    ? `${cleaned.slice(0, MAX_DESCRIPTION_LENGTH - 1)}…`
    : cleaned;
}

export async function fetchGitHubMetadata(
  owner: string,
  repo: string,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    fetchImpl?: FetchLike;
  } = {},
): Promise<GitHubMetadataResult> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 5000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  const fetchImpl = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(
      `${API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        signal,
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "revfolio-local-import",
          "x-github-api-version": "2022-11-28",
        },
      },
    );
  } catch {
    options.signal?.throwIfAborted();
    return { status: "unavailable", reason: "network" };
  }

  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    throw new ImportError("not_found_or_private");
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new ImportError("repository_moved");
  }
  if (response.status === 403 || response.status === 429) {
    await response.body?.cancel().catch(() => undefined);
    return { status: "unavailable", reason: "rate_limited" };
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    return { status: "unavailable", reason: "unexpected" };
  }

  let text: string | null;
  try {
    text = await readBounded(response, signal);
  } catch {
    options.signal?.throwIfAborted();
    return { status: "unavailable", reason: "network" };
  }
  if (text === null) return { status: "unavailable", reason: "unexpected" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { status: "unavailable", reason: "unexpected" };
  }
  if (!body || typeof body !== "object")
    return { status: "unavailable", reason: "unexpected" };
  const record = body as Record<string, unknown>;
  if (record.private === true || record.visibility === "private")
    throw new ImportError("not_found_or_private");
  const size = record.size;
  return {
    status: "ok",
    metadata: {
      description: sanitizeDescription(record.description),
      archived: typeof record.archived === "boolean" ? record.archived : null,
      sizeKb:
        typeof size === "number" && Number.isSafeInteger(size) && size >= 0
          ? size
          : null,
      defaultBranch:
        typeof record.default_branch === "string"
          ? record.default_branch
          : null,
    },
  };
}
