import { describe, expect, it, vi } from "vitest";
import {
  guardRequest,
  handleProxyRequest,
  isLoopbackHost,
  MAX_PROXY_REQUEST_BYTES,
  proxyIdRoute,
  proxySnapshotFileRoute,
  validateQuery,
} from "../apps/web/lib/backend-proxy.ts";

const ID = "6f1c1f5e-3c55-4b8e-9d0a-1c2b3c4d5e6f";
const ENV = { API_PORT: "3001" };

function request(
  url: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {},
) {
  return new Request(url, {
    method: init.method ?? "GET",
    headers: { host: "127.0.0.1:3000", ...init.headers },
    body: init.body,
  });
}

const SAME_ORIGIN_JSON = {
  origin: "http://127.0.0.1:3000",
  "content-type": "application/json",
};

function okFetch(body: unknown = { ok: true }, status = 200) {
  return vi.fn(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

describe("Next.js proxy request guard", () => {
  it.each([
    ["127.0.0.1:3000", true],
    ["localhost:3000", true],
    ["[::1]:3000", true],
    ["LOCALHOST", true],
    ["evil.example", false],
    ["127.0.0.1.evil.example", false],
    ["localhost:99999", false],
    ["", false],
  ])("Host %j loopback=%s", (host, expected) => {
    expect(isLoopbackHost(host)).toBe(expected);
  });

  it("rejects DNS-rebinding hosts on reads and writes", () => {
    const result = guardRequest(
      request("http://evil.example/api/projects", {
        headers: { host: "evil.example" },
      }),
      { mutation: false, jsonBody: false },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(421);
  });

  it("rejects cross-site fetch metadata even for reads", () => {
    const result = guardRequest(
      request("http://127.0.0.1:3000/api/projects", {
        headers: { "sec-fetch-site": "cross-site" },
      }),
      { mutation: false, jsonBody: false },
    );
    expect(result.ok).toBe(false);
  });

  it.each([
    [{ origin: "http://evil.example" }, 403],
    [{ origin: "http://127.0.0.1:4000" }, 403],
    [{ origin: "null" }, 403],
    [{}, 403],
    [{ "sec-fetch-site": "same-site" }, 403],
    [{ origin: "http://127.0.0.1:3000", "content-type": "text/plain" }, 415],
    [
      {
        origin: "http://127.0.0.1:3000",
        "content-type": "application/x-www-form-urlencoded",
      },
      415,
    ],
    [{ origin: "http://127.0.0.1:3000" }, 415],
  ])("rejects mutation headers %j with %s", (headers, status) => {
    const result = guardRequest(
      request("http://127.0.0.1:3000/api/projects", {
        method: "POST",
        headers,
      }),
      { mutation: true, jsonBody: true },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(status);
  });

  it("accepts same-origin mutations by Origin or by Sec-Fetch-Site", () => {
    expect(
      guardRequest(
        request("http://127.0.0.1:3000/api/projects", {
          method: "POST",
          headers: SAME_ORIGIN_JSON,
        }),
        {
          mutation: true,
          jsonBody: true,
        },
      ).ok,
    ).toBe(true);
    expect(
      guardRequest(
        request("http://127.0.0.1:3000/api/repositories/x", {
          method: "DELETE",
          headers: { "sec-fetch-site": "same-origin" },
        }),
        { mutation: true, jsonBody: false },
      ).ok,
    ).toBe(true);
  });
});

describe("Next.js proxy forwarding", () => {
  it("forwards a validated JSON body to the loopback API without following redirects", async () => {
    const fetchImpl = okFetch({ project: { id: ID } }, 201);
    const response = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: '{ "name": "Demo" }',
      }),
      { method: "POST", path: "/projects", env: ENV, fetchImpl },
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://127.0.0.1:3001/projects");
    expect(init.redirect).toBe("error");
    expect(init.body).toBe('{"name":"Demo"}');
    // Browser headers such as Origin and cookies are not forwarded.
    expect(Object.keys(init.headers as Record<string, string>).sort()).toEqual([
      "accept",
      "content-type",
    ]);
  });

  it("refuses oversized and non-JSON request bodies before contacting the API", async () => {
    const fetchImpl = okFetch();
    const big = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: JSON.stringify({ name: "x".repeat(MAX_PROXY_REQUEST_BYTES) }),
      }),
      { method: "POST", path: "/projects", env: ENV, fetchImpl },
    );
    expect(big.status).toBe(413);
    const invalid = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: "name=x",
      }),
      { method: "POST", path: "/projects", env: ENV, fetchImpl },
    );
    expect(invalid.status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("bounds upstream bodies and hides upstream failures", async () => {
    const huge = vi.fn(
      async () => new Response("x".repeat(2 * 1024 * 1024), { status: 200 }),
    );
    const response = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects"),
      {
        method: "GET",
        path: "/projects",
        env: ENV,
        fetchImpl: huge,
      },
    );
    expect(response.status).toBe(502);
    const down = vi.fn(async () => {
      throw new TypeError("connect ECONNREFUSED 127.0.0.1:3001");
    });
    const unavailable = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects"),
      {
        method: "GET",
        path: "/projects",
        env: ENV,
        fetchImpl: down,
      },
    );
    expect(unavailable.status).toBe(502);
    expect(await unavailable.text()).not.toContain("3001");
  });

  it("refuses a non-loopback API origin", async () => {
    const fetchImpl = okFetch();
    const response = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects"),
      {
        method: "GET",
        path: "/projects",
        env: { API_ORIGIN: "http://10.0.0.5:3001" },
        fetchImpl,
      },
    );
    expect(response.status).toBe(503);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("checks the request guard before validating identifiers", async () => {
    const handler = proxyIdRoute("DELETE", (id) => `/repositories/${id}`);
    const forged = await handler(
      request("http://127.0.0.1:3000/api/repositories/../../projects", {
        method: "DELETE",
        headers: { origin: "http://evil.example" },
      }),
      { params: Promise.resolve({ id: "../../projects" }) },
    );
    expect(forged.status).toBe(403);
    const invalid = await handler(
      request("http://127.0.0.1:3000/api/repositories/x", {
        method: "DELETE",
        headers: { origin: "http://127.0.0.1:3000" },
      }),
      { params: Promise.resolve({ id: "x" }) },
    );
    expect(invalid.status).toBe(404);
  });

  it("accepts only allowlisted, single, bounded query parameters (F-01)", () => {
    const allowed = ["cursor", "limit", "filter"];
    const url = `http://127.0.0.1:3000/api/repositories/${ID}/files`;
    const good = validateQuery(
      request(`${url}?filter=all&cursor=abc`),
      allowed,
    );
    expect(good.ok && [...good.query.keys()].sort()).toEqual([
      "cursor",
      "filter",
    ]);
    for (const bad of [
      "?filter=all&admin=1",
      "?filter=all&filter=included",
      `?limit=${"9".repeat(300)}`,
    ]) {
      const result = validateQuery(request(`${url}${bad}`), allowed);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.response.status).toBe(400);
    }
  });

  it("rejects unknown query parameters and bodies on bodiless methods before forwarding (F-01)", async () => {
    const fetchImpl = vi.fn();
    const unknown = await handleProxyRequest(
      request("http://127.0.0.1:3000/api/projects?debug=1"),
      { method: "GET", path: "/projects", env: ENV, fetchImpl },
    );
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({
      error: {
        code: "invalid_request",
        message: "The request has unsupported or invalid query parameters.",
      },
    });
    const deleteWithBody = await handleProxyRequest(
      request(`http://127.0.0.1:3000/api/repositories/${ID}`, {
        method: "DELETE",
        headers: { ...SAME_ORIGIN_JSON, "content-length": "2" },
        body: "{}",
      }),
      { method: "DELETE", path: `/repositories/${ID}`, env: ENV, fetchImpl },
    );
    expect(deleteWithBody.status).toBe(400);
    const files = await proxyIdRoute(
      "GET",
      (id) => `/repositories/${id}/files`,
      ["cursor", "limit", "filter"],
    )(request(`http://127.0.0.1:3000/api/repositories/${ID}/files?sort=name`), {
      params: Promise.resolve({ id: ID }),
    });
    expect(files.status).toBe(400);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("file routes of one snapshot (IDX-001)", () => {
  const SNAPSHOT = "7f1c1f5e-3c55-4b8e-9d0a-1c2b3c4d5e6f";
  const call = async (
    params: { id: string; snapshotId: string; ordinal: string },
    url = "http://127.0.0.1:3000/api/x",
    headers: Record<string, string> = {},
  ) => {
    const upstream = okFetch();
    vi.stubGlobal("fetch", upstream);
    vi.stubEnv("API_PORT", "3001");
    try {
      const response = await proxySnapshotFileRoute("/content", ["from", "to"])(
        request(url, { headers }),
        { params: Promise.resolve(params) },
      );
      return {
        status: response.status,
        target: (upstream.mock.calls as unknown as string[][])[0]?.[0],
      };
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  };
  const good = { id: ID, snapshotId: SNAPSHOT.toUpperCase(), ordinal: "12" };

  it("builds the backend path from checked identifiers only", async () => {
    expect(await call(good, "http://127.0.0.1:3000/api/x?from=1&to=5")).toEqual(
      {
        status: 200,
        target: `http://127.0.0.1:3001/repositories/${ID}/snapshots/${SNAPSHOT}/files/12/content?from=1&to=5`,
      },
    );
    for (const bad of [
      { ...good, id: "x" },
      { ...good, snapshotId: "../../projects" },
      { ...good, ordinal: "-1" },
      { ...good, ordinal: "1/../2" },
      { ...good, ordinal: "01" },
      { ...good, ordinal: "2147483648" },
    ])
      expect(await call(bad)).toEqual({ status: 404, target: undefined });
  });

  it("applies the request guard and the query allowlist", async () => {
    expect((await call(good, undefined, { host: "evil.example" })).status).toBe(
      421,
    );
    expect(
      (await call(good, undefined, { "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    expect(
      (await call(good, "http://127.0.0.1:3000/api/x?path=/etc")).status,
    ).toBe(400);
  });
});
