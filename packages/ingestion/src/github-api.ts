import { parseGitHubRepositoryUrl } from "./github-url.ts";

/**
 * Authenticated GitHub REST client for ING-002: token validation, repository discovery and
 * access checks. Shared rules with ING-001 metadata:
 * - one fixed origin (api.github.com; a loopback origin only in tests), redirects refused,
 *   bounded bodies, timeouts, a pinned API version and a generic user agent;
 * - the token travels only in the Authorization header of requests to that origin and is
 *   never placed in a URL, an error, a log or a return value;
 * - rate limits follow GitHub's guidance: honour retry-after, else wait until
 *   x-ratelimit-reset when the remaining count is 0, else at least one minute.
 */

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export async function readBounded(
  response: Response,
  signal: AbortSignal,
  maxBytes = 256 * 1024,
) {
  if (!response.body) return null;
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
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

export const GITHUB_API_ORIGIN = "https://api.github.com";
const API_VERSION = "2022-11-28";
const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;
/** Discovery stops after this many pages of 100 (5,000 repositories). */
export const MAX_DISCOVERY_PAGES = 50;

export type GitHubFailureCode =
  | "credential_invalid"
  | "github_rate_limited"
  | "not_found_or_no_access"
  | "github_unavailable"
  | "github_unexpected";

export type GitHubFailure = {
  ok: false;
  code: GitHubFailureCode;
  /** ISO time after which a rate-limited request may be retried. */
  retryAt?: string;
};

export type GitHubUser = { id: number; login: string };

export type GitHubRepository = {
  owner: string;
  name: string;
  canonicalUrl: string;
  ownerKey: string;
  nameKey: string;
  private: boolean;
  archived: boolean;
  defaultBranch: string | null;
  description: string | null;
  sizeKb: number | null;
};

/**
 * Classifies a non-200 GitHub response. A 403 is a rate limit only when GitHub says so
 * (remaining 0, retry-after, or a rate-limit message); otherwise it is missing access.
 */
export function classifyGitHubFailure(
  response: Response,
  bodyText = "",
): GitHubFailureCode {
  const status = response.status;
  if (status === 401) return "credential_invalid";
  if (status === 429) return "github_rate_limited";
  if (status === 403) {
    if (
      response.headers.get("x-ratelimit-remaining") === "0" ||
      response.headers.get("retry-after") !== null ||
      /rate limit/i.test(bodyText)
    )
      return "github_rate_limited";
    return "not_found_or_no_access";
  }
  if (status === 404) return "not_found_or_no_access";
  if (status >= 500) return "github_unavailable";
  return "github_unexpected";
}

/** When a rate-limited request may be retried, per GitHub's documented order. */
export function rateLimitRetryAt(response: Response, now = Date.now()): string {
  const retryAfter = response.headers.get("retry-after");
  if (retryAfter !== null && /^\d{1,6}$/.test(retryAfter))
    return new Date(now + Number(retryAfter) * 1000).toISOString();
  const remaining = response.headers.get("x-ratelimit-remaining");
  const reset = response.headers.get("x-ratelimit-reset");
  if (remaining === "0" && reset !== null && /^\d{1,12}$/.test(reset)) {
    const resetMs = Number(reset) * 1000;
    if (resetMs > now) return new Date(resetMs).toISOString();
  }
  return new Date(now + 60_000).toISOString();
}

/**
 * Parses the expiry header GitHub may send for personal access tokens, for example
 * `2026-12-31 12:00:00 UTC` or `2026-12-31 12:00:00 +0100`. Unknown formats give null:
 * the owner can then enter the expiry date shown by GitHub (owner decision Q9).
 */
export function parseTokenExpiration(value: string | null): string | null {
  if (!value || value.length > 64) return null;
  const match =
    /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) (UTC|[+-]\d{4})$/.exec(
      value.trim(),
    );
  if (!match) return null;
  const zone =
    match[7] === "UTC" ? "Z" : `${match[7]!.slice(0, 3)}:${match[7]!.slice(3)}`;
  const date = new Date(
    `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${zone}`,
  );
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Reads the next page number from a Link header. Only a `rel="next"` link on the same API
 * origin and the expected path is accepted, and its page must be the following page.
 */
export function nextPageFromLink(
  link: string | null,
  apiOrigin: string,
  expectedPath: string,
  currentPage: number,
): number | null {
  if (!link || link.length > 4096) return null;
  for (const part of link.split(",")) {
    const match = /^\s*<([^>]+)>\s*;\s*rel="([^"]+)"\s*$/.exec(part);
    if (!match || match[2] !== "next") continue;
    let url: URL;
    try {
      url = new URL(match[1]!);
    } catch {
      return null;
    }
    if (url.origin !== apiOrigin || url.pathname !== expectedPath) return null;
    const page = url.searchParams.get("page");
    if (!page || !/^\d{1,4}$/.test(page)) return null;
    const value = Number(page);
    return value === currentPage + 1 ? value : null;
  }
  return null;
}

function sanitizeText(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

/** Validates one repository record from GitHub through the ING-001 URL parser. */
export function parseGitHubRepositoryRecord(
  value: unknown,
): GitHubRepository | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const owner =
    record.owner && typeof record.owner === "object"
      ? (record.owner as Record<string, unknown>).login
      : undefined;
  if (typeof owner !== "string" || typeof record.name !== "string") return null;
  const parsed = parseGitHubRepositoryUrl(
    `https://github.com/${owner}/${record.name}`,
  );
  if (!parsed.ok) return null;
  const size = record.size;
  return {
    owner: parsed.value.owner,
    name: parsed.value.repo,
    canonicalUrl: parsed.value.canonicalUrl,
    ownerKey: parsed.value.ownerKey,
    nameKey: parsed.value.repoKey,
    private: record.private === true || record.visibility === "private",
    archived: record.archived === true,
    defaultBranch:
      typeof record.default_branch === "string" &&
      record.default_branch.length <= 255
        ? record.default_branch
        : null,
    description: sanitizeText(record.description, 500),
    sizeKb:
      typeof size === "number" && Number.isSafeInteger(size) && size >= 0
        ? size
        : null,
  };
}

export type GitHubClientOptions = {
  /** Test-only loopback origin; production always uses api.github.com. */
  apiOrigin?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
};

export function createGitHubClient(options: GitHubClientOptions = {}) {
  const apiOrigin = options.apiOrigin ?? GITHUB_API_ORIGIN;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function call(
    token: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; body: unknown; response: Response } | GitHubFailure> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response: Response;
    try {
      response = await fetchImpl(`${apiOrigin}${path}`, {
        method: "GET",
        redirect: "manual",
        cache: "no-store",
        signal: combined,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${token}`,
          "user-agent": "revfolio-local-import",
          "x-github-api-version": API_VERSION,
        },
      });
    } catch {
      signal?.throwIfAborted();
      return { ok: false, code: "github_unavailable" };
    }
    if (response.status !== 200) {
      let text = "";
      if (response.status === 403) {
        try {
          text = (await readBounded(response, combined, 16 * 1024)) ?? "";
        } catch {
          text = "";
        }
      } else await response.body?.cancel().catch(() => undefined);
      const code = classifyGitHubFailure(response, text);
      return code === "github_rate_limited"
        ? { ok: false, code, retryAt: rateLimitRetryAt(response) }
        : { ok: false, code };
    }
    let text: string | null;
    try {
      text = await readBounded(response, combined, MAX_BODY_BYTES);
    } catch {
      signal?.throwIfAborted();
      return { ok: false, code: "github_unavailable" };
    }
    if (text === null) return { ok: false, code: "github_unexpected" };
    try {
      return { ok: true, body: JSON.parse(text), response };
    } catch {
      return { ok: false, code: "github_unexpected" };
    }
  }

  /** Identifies the token's user and reads its expiry when GitHub reports it. */
  async function getAuthenticatedUser(
    token: string,
    signal?: AbortSignal,
  ): Promise<
    { ok: true; user: GitHubUser; expiresAt: string | null } | GitHubFailure
  > {
    const result = await call(token, "/user", signal);
    if (!result.ok) return result;
    const body = result.body as Record<string, unknown> | null;
    const id = body?.id;
    const login = body?.login;
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      typeof login !== "string" ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(login)
    )
      return { ok: false, code: "github_unexpected" };
    return {
      ok: true,
      user: { id, login },
      expiresAt: parseTokenExpiration(
        result.response.headers.get("github-authentication-token-expiration"),
      ),
    };
  }

  /** One page (up to 100) of the repositories the token can read. */
  async function listRepositories(
    token: string,
    input: { page: number; visibility: "private" | "all" },
    signal?: AbortSignal,
  ): Promise<
    | {
        ok: true;
        repositories: GitHubRepository[];
        nextPage: number | null;
      }
    | GitHubFailure
  > {
    const page = Math.trunc(input.page);
    if (page < 1 || page > MAX_DISCOVERY_PAGES)
      return { ok: true, repositories: [], nextPage: null };
    const query = new URLSearchParams({
      per_page: "100",
      page: String(page),
      sort: "full_name",
      visibility: input.visibility,
    });
    const result = await call(token, `/user/repos?${query}`, signal);
    if (!result.ok) return result;
    if (!Array.isArray(result.body))
      return { ok: false, code: "github_unexpected" };
    const repositories = result.body
      .slice(0, 100)
      .map(parseGitHubRepositoryRecord)
      .filter((value): value is GitHubRepository => value !== null);
    const next = nextPageFromLink(
      result.response.headers.get("link"),
      apiOrigin,
      "/user/repos",
      page,
    );
    return {
      ok: true,
      repositories,
      nextPage: next !== null && next <= MAX_DISCOVERY_PAGES ? next : null,
    };
  }

  /** Checks that the token can read one repository and returns its details. */
  async function getRepository(
    token: string,
    owner: string,
    name: string,
    signal?: AbortSignal,
  ): Promise<{ ok: true; repository: GitHubRepository } | GitHubFailure> {
    const result = await call(
      token,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`,
      signal,
    );
    if (!result.ok) return result;
    const repository = parseGitHubRepositoryRecord(result.body);
    if (!repository) return { ok: false, code: "github_unexpected" };
    // A renamed or transferred repository answers with its new name; require an exact match.
    if (
      repository.owner.toLowerCase() !== owner.toLowerCase() ||
      repository.name.toLowerCase() !== name.toLowerCase()
    )
      return { ok: false, code: "not_found_or_no_access" };
    return { ok: true, repository };
  }

  return { getAuthenticatedUser, listRepositories, getRepository };
}

export type GitHubClient = ReturnType<typeof createGitHubClient>;
