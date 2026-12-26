import "server-only";
import { NextResponse } from "next/server";
import { readBoundedText, resolveApiOrigin, type ApiEnv } from "./api-client";
import { isOrdinal, isUuid } from "./identifiers";

export { isUuid };

/**
 * Same-origin proxy from the browser to the loopback Fastify API (ING-001).
 *
 * Every repository route handler goes through {@link handleProxyRequest}, which enforces the
 * request-boundary policy before any byte reaches the backend:
 * - the Host header must name a loopback host (DNS-rebinding defence);
 * - cross-site browser requests are refused (Sec-Fetch-Site, Origin);
 * - mutations need an Origin matching the Host (or Sec-Fetch-Site: same-origin) and
 *   a JSON body of at most 16 KiB, so HTML forms cannot forge them;
 * - path identifiers are validated, upstream redirects are refused and upstream bodies
 *   are bounded. The backend origin is never revealed to the browser.
 * Fastify repeats the Host/Origin/content-type checks at its own boundary.
 */

export const MAX_PROXY_REQUEST_BYTES = 16 * 1024;
export const MAX_PROXY_RESPONSE_BYTES = 1024 * 1024;
const PROXY_TIMEOUT_MS = 10_000;
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;

/**
 * ING-002 local session, split in two halves (review R-01). The cookie half lives only in
 * this HttpOnly, SameSite=Strict cookie. The binding half lives in Revfolio's own page
 * storage, which browsers scope to scheme, host and port, and the page sends it as the
 * `x-revfolio-binding` header. Fastify needs both, so a cookie that reached another local
 * port is useless. Client-supplied `x-revfolio-session` headers are never forwarded.
 */
export const SESSION_COOKIE = "revfolio_session";
export const BINDING_HEADER = "x-revfolio-binding";
const SESSION_HALF = /^[0-9a-f]{64}$/;
/** Matches MAX_SESSION_CANDIDATES in apps/api/src/local-auth.ts. */
const MAX_SESSION_CANDIDATES = 4;

/**
 * The last few well-formed session cookie values, in the order the browser sent them.
 * Another local port can plant same-name cookies with longer paths, which browsers send
 * first; Revfolio's own cookie has the shortest path (`/`), so it is always sent last and
 * keeping the last candidates means planted cookies cannot push it out (R-01). Node
 * already bounds the header size, so a padded Cookie header is parsed, not refused. A
 * cookie planted with the same name, host and path replaces ours: that signs the owner
 * out but discloses nothing.
 */
export function sessionsFromRequest(request: Request): string[] {
  const header = request.headers.get("cookie");
  if (!header) return [];
  const values: string[] = [];
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== SESSION_COOKIE) continue;
    const value = part.slice(index + 1).trim();
    if (SESSION_HALF.test(value) && !values.includes(value)) values.push(value);
  }
  return values.slice(-MAX_SESSION_CANDIDATES);
}

/** The binding half the page sent, if well formed. */
export function bindingFromRequest(request: Request): string | null {
  const value = request.headers.get(BINDING_HEADER);
  return value && SESSION_HALF.test(value) ? value : null;
}

export function isLoopbackHost(host: string | null): boolean {
  if (!host || host.length > 255) return false;
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(
    host,
  );
  if (!match) return false;
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (port < 1 || port > 65535) return false;
  }
  return LOOPBACK_HOSTNAMES.has((match[1] ?? "").toLowerCase());
}

export function proxyError(status: number, code: string, message: string) {
  return NextResponse.json(
    { error: { code, message } },
    { status, headers: NO_STORE },
  );
}

export type GuardResult = { ok: true } | { ok: false; response: Response };

/** Applies the request-boundary policy. `mutation` covers POST and DELETE. */
export function guardRequest(
  request: Request,
  options: { mutation: boolean; jsonBody: boolean },
): GuardResult {
  const host = request.headers.get("host");
  if (!isLoopbackHost(host))
    return {
      ok: false,
      response: proxyError(
        421,
        "invalid_host",
        "The request host is not allowed.",
      ),
    };
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site" || fetchSite === "same-site")
    return {
      ok: false,
      response: proxyError(
        403,
        "cross_origin_forbidden",
        "Cross-site requests are not allowed.",
      ),
    };
  if (!options.mutation) return { ok: true };

  const origin = request.headers.get("origin");
  if (origin !== null) {
    let originHost: string | null = null;
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:")
        originHost = parsed.host;
    } catch {
      originHost = null;
    }
    if (!originHost || originHost.toLowerCase() !== host!.toLowerCase())
      return {
        ok: false,
        response: proxyError(
          403,
          "cross_origin_forbidden",
          "Cross-origin requests are not allowed.",
        ),
      };
  } else if (fetchSite !== "same-origin") {
    return {
      ok: false,
      response: proxyError(
        403,
        "cross_origin_forbidden",
        "The request origin could not be verified.",
      ),
    };
  }

  if (options.jsonBody) {
    const type = request.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (type !== "application/json")
      return {
        ok: false,
        response: proxyError(
          415,
          "unsupported_media_type",
          "Requests must use application/json.",
        ),
      };
  }
  return { ok: true };
}

async function readRequestJson(
  request: Request,
): Promise<{ ok: true; text: string } | { ok: false; response: Response }> {
  if (!request.body)
    return {
      ok: false,
      response: proxyError(400, "invalid_request", "A JSON body is required."),
    };
  let text: string | null;
  try {
    text = await readBoundedText(
      request.body,
      request.headers.get("content-length"),
      MAX_PROXY_REQUEST_BYTES,
      request.signal,
    );
  } catch {
    text = null;
  }
  if (text === null)
    return {
      ok: false,
      response: proxyError(
        413,
        "payload_too_large",
        "The request body is too large or invalid.",
      ),
    };
  try {
    return { ok: true, text: JSON.stringify(JSON.parse(text)) };
  } catch {
    return {
      ok: false,
      response: proxyError(
        400,
        "invalid_request",
        "The request body is not valid JSON.",
      ),
    };
  }
}

export type ProxyOptions = {
  method: "GET" | "POST" | "PUT" | "DELETE";
  /** Backend path built only from constants and validated identifiers. */
  path: string;
  /** Query parameter names the backend route declares; any other name is rejected. */
  allowedQuery?: readonly string[];
  /** ING-003: a longer bound for routes whose query carries a folder path. */
  maxQueryValueLength?: number;
  env?: ApiEnv;
  fetchImpl?: typeof fetch;
};

export async function handleProxyRequest(
  request: Request,
  options: ProxyOptions,
): Promise<Response> {
  const mutation = options.method !== "GET";
  const jsonBody = options.method === "POST" || options.method === "PUT";
  const guard = guardRequest(request, { mutation, jsonBody });
  if (!guard.ok) return guard.response;

  const query = validateQuery(
    request,
    options.allowedQuery ?? [],
    options.maxQueryValueLength,
  );
  if (!query.ok) return query.response;
  if (!jsonBody && hasBody(request))
    return proxyError(
      400,
      "invalid_request",
      "This request does not accept a body.",
    );

  let body: string | undefined;
  if (jsonBody) {
    const parsed = await readRequestJson(request);
    if (!parsed.ok) return parsed.response;
    body = parsed.text;
  }

  let origin: string;
  try {
    origin = resolveApiOrigin(options.env);
  } catch {
    return proxyError(
      503,
      "backend_misconfigured",
      "The local API target is not configured correctly.",
    );
  }

  const url = `${origin}${options.path}${[...query.query].length ? `?${query.query}` : ""}`;
  const signal = AbortSignal.any([
    request.signal,
    AbortSignal.timeout(PROXY_TIMEOUT_MS),
  ]);
  const fetchImpl = options.fetchImpl ?? fetch;
  const sessions = sessionsFromRequest(request);
  const binding = bindingFromRequest(request);
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: options.method,
      headers: {
        accept: "application/json",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...(sessions.length && binding
          ? {
              "x-revfolio-session": sessions.join(","),
              [BINDING_HEADER]: binding,
            }
          : {}),
      },
      body,
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch {
    if (request.signal.aborted)
      return new Response(null, { status: 499, headers: NO_STORE });
    return proxyError(
      502,
      "backend_unavailable",
      "The local API is not reachable.",
    );
  }

  if (response.status === 204) {
    void response.body?.cancel().catch(() => undefined);
    return new Response(null, { status: 204, headers: NO_STORE });
  }
  if (!response.body)
    return proxyError(
      502,
      "backend_invalid_response",
      "The local API returned an invalid response.",
    );
  let text: string | null;
  try {
    text = await readBoundedText(
      response.body,
      response.headers.get("content-length"),
      MAX_PROXY_RESPONSE_BYTES,
      signal,
    );
  } catch {
    text = null;
  }
  if (text === null)
    return proxyError(
      502,
      "backend_invalid_response",
      "The local API returned an invalid response.",
    );
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return proxyError(
      502,
      "backend_invalid_response",
      "The local API returned an invalid response.",
    );
  }
  const status =
    response.status >= 200 && response.status < 600 ? response.status : 502;
  return NextResponse.json(data, { status, headers: NO_STORE });
}

/** Resolves Next.js dynamic params and validates the identifier. */
export async function uuidParam(
  params: Promise<{ id: string }>,
): Promise<{ ok: true; id: string } | { ok: false; response: Response }> {
  const { id } = await params;
  if (!isUuid(id))
    return {
      ok: false,
      response: proxyError(404, "not_found", "The resource was not found."),
    };
  return { ok: true, id: id.toLowerCase() };
}

type RouteContext = { params: Promise<{ id: string }> };

/**
 * Builds a route handler for `/…/[id]/…` routes: the request guard runs first, then the
 * identifier is validated, then the request is proxied.
 */
export function proxyIdRoute(
  method: ProxyOptions["method"],
  buildPath: (id: string) => string,
  queryKeys: readonly string[] = [],
  maxQueryValueLength?: number,
) {
  return async (request: Request, context: RouteContext) => {
    const guard = guardRequest(request, {
      mutation: method !== "GET",
      jsonBody: method === "POST" || method === "PUT",
    });
    if (!guard.ok) return guard.response;
    const id = await uuidParam(context.params);
    if (!id.ok) return id.response;
    return handleProxyRequest(request, {
      method,
      path: buildPath(id.id),
      allowedQuery: queryKeys,
      maxQueryValueLength,
    });
  };
}

/** IDX-001: builds a GET handler for one file of one snapshot; every identifier is checked. */
export function proxySnapshotFileRoute(
  suffix: "" | "/content" = "",
  queryKeys: readonly string[] = [],
) {
  return async (
    request: Request,
    context: {
      params: Promise<{ id: string; snapshotId: string; ordinal: string }>;
    },
  ) => {
    const guard = guardRequest(request, { mutation: false, jsonBody: false });
    if (!guard.ok) return guard.response;
    const { id, snapshotId, ordinal } = await context.params;
    if (!isUuid(id) || !isUuid(snapshotId) || !isOrdinal(ordinal))
      return proxyError(404, "not_found", "The resource was not found.");
    return handleProxyRequest(request, {
      method: "GET",
      path: `/repositories/${id.toLowerCase()}/snapshots/${snapshotId.toLowerCase()}/files/${ordinal}${suffix}`,
      allowedQuery: queryKeys,
    });
  };
}

const MAX_QUERY_VALUE_LENGTH = 200;

function hasBody(request: Request) {
  if (request.headers.get("transfer-encoding") !== null) return true;
  const length = request.headers.get("content-length");
  return length !== null && length !== "0";
}

/**
 * Accepts only allowlisted query parameters, each at most once and bounded in length
 * (ING-001 F-01). Unknown or malformed parameters are rejected with 400, never dropped.
 */
export function validateQuery(
  request: Request,
  allowed: readonly string[],
  maxValueLength = MAX_QUERY_VALUE_LENGTH,
): { ok: true; query: URLSearchParams } | { ok: false; response: Response } {
  const source = new URL(request.url).searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of source) {
    if (
      !allowed.includes(key) ||
      query.has(key) ||
      value.length > maxValueLength
    )
      return {
        ok: false,
        response: proxyError(
          400,
          "invalid_request",
          "The request has unsupported or invalid query parameters.",
        ),
      };
    query.set(key, value);
  }
  return { ok: true, query };
}
