import { ImportError } from "./errors.ts";
import {
  classifyGitHubFailure,
  GITHUB_API_ORIGIN,
  readBounded,
  type FetchLike,
} from "./github-api.ts";

export type { FetchLike } from "./github-api.ts";

/**
 * Optional GitHub REST metadata (description, archived flag, approximate size, visibility).
 * Anonymous for public imports; authenticated with the connection's token for private
 * imports (ING-002).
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
  visibility: "public" | "private" | null;
};

export type GitHubMetadataResult =
  | { status: "ok"; metadata: GitHubMetadata }
  | {
      status: "unavailable";
      reason: "rate_limited" | "network" | "unexpected";
    };

const MAX_DESCRIPTION_LENGTH = 500;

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
    /** The connection's token, for private repositories (never logged or returned). */
    token?: string;
    /** Test-only loopback API origin; production always uses api.github.com. */
    apiOrigin?: string;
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
      `${options.apiOrigin ?? GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
      {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        signal,
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "revfolio-local-import",
          "x-github-api-version": "2022-11-28",
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
        },
      },
    );
  } catch {
    options.signal?.throwIfAborted();
    return { status: "unavailable", reason: "network" };
  }

  if (options.token && response.status !== 200) {
    // Authenticated: tell an invalid token apart from missing access and rate limits.
    await response.body?.cancel().catch(() => undefined);
    const failure = classifyGitHubFailure(response);
    if (failure === "github_rate_limited")
      return { status: "unavailable", reason: "rate_limited" };
    if (failure === "credential_invalid")
      throw new ImportError("credential_invalid");
    if (failure === "not_found_or_no_access")
      throw new ImportError("access_denied");
    if (response.status >= 300 && response.status < 400)
      throw new ImportError("repository_moved");
    return { status: "unavailable", reason: "unexpected" };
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
  const isPrivate = record.private === true || record.visibility === "private";
  // An anonymous import must never fetch a private repository (ING-001 rule).
  if (isPrivate && !options.token)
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
      visibility: isPrivate
        ? "private"
        : record.private === false
          ? "public"
          : null,
    },
  };
}
