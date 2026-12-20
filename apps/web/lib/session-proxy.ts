import "server-only";
import { NextResponse } from "next/server";
import {
  handleProxyRequest,
  proxyError,
  SESSION_COOKIE,
  type ProxyOptions,
} from "./backend-proxy";

type Overrides = Partial<Pick<ProxyOptions, "env" | "fetchImpl">>;

/**
 * Session routes (ING-002 Q13, review R-01). The unlock response from Fastify carries both
 * halves of the session secret. The cookie half is moved into an HttpOnly, SameSite=Strict
 * cookie here and removed from the body, so browser JavaScript never sees it. The binding
 * half is returned to the page, which keeps it in origin-scoped storage and sends it as a
 * header; it is useless without the cookie half, and the cookie half without it.
 */

const NO_STORE = { "cache-control": "no-store, max-age=0" } as const;
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

function cookie(value: string, maxAge: number) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

export async function unlock(
  request: Request,
  overrides: Overrides = {},
): Promise<Response> {
  const upstream = await handleProxyRequest(request, {
    method: "POST",
    path: "/session",
    ...overrides,
  });
  if (upstream.status !== 201) return upstream;
  let body: unknown;
  try {
    body = await upstream.json();
  } catch {
    body = null;
  }
  const record = body as {
    session?: unknown;
    binding?: unknown;
    expiresAt?: unknown;
  } | null;
  const half = /^[0-9a-f]{64}$/;
  if (
    !record ||
    typeof record.session !== "string" ||
    !half.test(record.session) ||
    typeof record.binding !== "string" ||
    !half.test(record.binding)
  )
    return proxyError(
      502,
      "backend_invalid_response",
      "The local API returned an invalid response.",
    );
  const response = NextResponse.json(
    {
      authenticated: true,
      binding: record.binding,
      expiresAt: typeof record.expiresAt === "string" ? record.expiresAt : null,
    },
    { status: 200, headers: NO_STORE },
  );
  response.headers.append(
    "set-cookie",
    cookie(record.session, MAX_AGE_SECONDS),
  );
  return response;
}

export async function signOut(
  request: Request,
  path: "/session" | "/sessions",
  overrides: Overrides = {},
): Promise<Response> {
  const upstream = await handleProxyRequest(request, {
    method: "DELETE",
    path,
    ...overrides,
  });
  const response =
    upstream.status === 204
      ? new Response(null, { status: 204, headers: NO_STORE })
      : upstream;
  // The cookie is cleared even when the API could not be reached.
  response.headers.append("set-cookie", cookie("", 0));
  return response;
}
