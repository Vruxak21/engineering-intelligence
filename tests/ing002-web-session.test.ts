import { describe, expect, it, vi } from "vitest";
import {
  bindingFromRequest,
  handleProxyRequest,
  sessionsFromRequest,
} from "../apps/web/lib/backend-proxy.ts";
import { signOut, unlock } from "../apps/web/lib/session-proxy.ts";
import { safeNextPath } from "../apps/web/lib/repository-client.ts";

const ENV = { API_PORT: "3001" };
const SESSION = "e".repeat(64);
const BINDING = "7".repeat(64);
const SAME_ORIGIN_JSON = {
  host: "127.0.0.1:3000",
  origin: "http://127.0.0.1:3000",
  "content-type": "application/json",
};

function jsonFetch(body: unknown, status = 200) {
  return vi.fn<
    (url: string | URL | Request, init?: RequestInit) => Promise<Response>
  >(
    async () =>
      new Response(body === null ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

describe("ING-002 web session cookie", () => {
  it("moves the cookie half into an HttpOnly SameSite=Strict cookie and returns only the binding half (R-01)", async () => {
    const fetchImpl = jsonFetch(
      { session: SESSION, binding: BINDING, expiresAt: "2026-12-26T00:00:00Z" },
      201,
    );
    const response = await unlock(
      new Request("http://127.0.0.1:3000/api/session", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: JSON.stringify({ accessKey: "b".repeat(64) }),
      }),
      { env: ENV, fetchImpl },
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(SESSION);
    expect(JSON.parse(text)).toEqual({
      authenticated: true,
      binding: BINDING,
      expiresAt: "2026-12-26T00:00:00Z",
    });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).not.toContain(BINDING);
    expect(cookie).toContain(`revfolio_session=${SESSION}`);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    expect(cookie).toMatch(/Path=\//);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("passes an unlock failure through without setting a cookie", async () => {
    const response = await unlock(
      new Request("http://127.0.0.1:3000/api/session", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: JSON.stringify({ accessKey: "0".repeat(64) }),
      }),
      {
        env: ENV,
        fetchImpl: jsonFetch(
          { error: { code: "access_key_invalid", message: "No." } },
          401,
        ),
      },
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a malformed session from the API", async () => {
    const response = await unlock(
      new Request("http://127.0.0.1:3000/api/session", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: JSON.stringify({ accessKey: "b".repeat(64) }),
      }),
      { env: ENV, fetchImpl: jsonFetch({ session: "x; Domain=evil" }, 201) },
    );
    expect(response.status).toBe(502);
    expect(response.headers.get("set-cookie")).toBeNull();
    // A session without a well-formed binding half is refused too.
    const noBinding = await unlock(
      new Request("http://127.0.0.1:3000/api/session", {
        method: "POST",
        headers: SAME_ORIGIN_JSON,
        body: JSON.stringify({ accessKey: "b".repeat(64) }),
      }),
      {
        env: ENV,
        fetchImpl: jsonFetch({ session: SESSION, binding: "zz" }, 201),
      },
    );
    expect(noBinding.status).toBe(502);
    expect(noBinding.headers.get("set-cookie")).toBeNull();
  });

  it("clears the cookie on sign-out even when the API is down", async () => {
    const response = await signOut(
      new Request("http://127.0.0.1:3000/api/session", {
        method: "DELETE",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          cookie: `revfolio_session=${SESSION}`,
        },
      }),
      "/session",
      {
        env: ENV,
        fetchImpl: vi.fn(async () => {
          throw new TypeError("connection refused");
        }),
      },
    );
    expect(response.headers.get("set-cookie")).toMatch(
      /revfolio_session=;.*Max-Age=0/,
    );
  });

  it("forwards the cookie half with the page's binding half, never a client session header", async () => {
    const fetchImpl = jsonFetch({ projects: [] });
    await handleProxyRequest(
      new Request("http://127.0.0.1:3000/api/projects", {
        headers: {
          host: "127.0.0.1:3000",
          cookie: `theme=dark; revfolio_session=${SESSION}`,
          "x-revfolio-session": "f".repeat(64),
          "x-revfolio-binding": BINDING,
        },
      }),
      { method: "GET", path: "/projects", env: ENV, fetchImpl },
    );
    const headers = new Headers(fetchImpl.mock.calls[0]![1]!.headers);
    expect(headers.get("x-revfolio-session")).toBe(SESSION);
    expect(headers.get("x-revfolio-binding")).toBe(BINDING);
    expect(headers.get("cookie")).toBeNull();
  });

  it("forwards no session when the binding half is missing (R-01: a cookie alone is useless)", async () => {
    const fetchImpl = jsonFetch({ projects: [] });
    await handleProxyRequest(
      new Request("http://127.0.0.1:3000/api/projects", {
        headers: {
          host: "127.0.0.1:3000",
          cookie: `revfolio_session=${SESSION}`,
        },
      }),
      { method: "GET", path: "/projects", env: ENV, fetchImpl },
    );
    const headers = new Headers(fetchImpl.mock.calls[0]![1]!.headers);
    expect(headers.get("x-revfolio-session")).toBeNull();
    expect(headers.get("x-revfolio-binding")).toBeNull();
  });

  it("reads every same-name cookie so a planted one cannot hide the real one (R-01)", () => {
    const read = (cookie: string) =>
      sessionsFromRequest(new Request("http://x/", { headers: { cookie } }));
    expect(read(`revfolio_session=${SESSION}`)).toEqual([SESSION]);
    expect(
      read(
        `revfolio_session=junk; revfolio_session=${"9".repeat(64)}; revfolio_session=${SESSION}`,
      ),
    ).toEqual(["9".repeat(64), SESSION]);
    expect(read("revfolio_session=short")).toEqual([]);
    expect(read(`revfolio_session=${SESSION.toUpperCase()}`)).toEqual([]);
    expect(read("other=1")).toEqual([]);
    expect(
      read(
        Array.from(
          { length: 6 },
          (_, i) => `revfolio_session=${String(i).repeat(64)}`,
        ).join("; "),
      ),
    ).toHaveLength(4);
  });

  it("keeps the real cookie when four or more longer-path cookies are planted, or the header is padded (R-01)", () => {
    const read = (cookie: string) =>
      sessionsFromRequest(new Request("http://x/", { headers: { cookie } }));
    // Browsers send longer-path cookies first; Revfolio's Path=/ cookie comes last.
    const planted = ["1", "2", "3", "4", "5"].map(
      (digit) => `revfolio_session=${digit.repeat(64)}`,
    );
    const many = read([...planted, `revfolio_session=${SESSION}`].join("; "));
    expect(many).toHaveLength(4);
    expect(many.at(-1)).toBe(SESSION);
    const padding = Array.from(
      { length: 400 },
      (_, i) => `junk${i}=${"x".repeat(20)}`,
    ).join("; ");
    expect(padding.length).toBeGreaterThan(8192);
    expect(read(`${padding}; revfolio_session=${SESSION}`)).toEqual([SESSION]);
  });

  it("accepts only a well-formed binding header", () => {
    const read = (value: string) =>
      bindingFromRequest(
        new Request("http://x/", { headers: { "x-revfolio-binding": value } }),
      );
    expect(read(BINDING)).toBe(BINDING);
    expect(read("short")).toBeNull();
    expect(read(`${BINDING},${BINDING}`)).toBeNull();
  });

  it("returns to same-origin paths only after unlocking", () => {
    expect(safeNextPath("/repositories?x=1")).toBe("/repositories?x=1");
    expect(safeNextPath("//evil.example")).toBe("/");
    expect(safeNextPath("https://evil.example")).toBe("/");
    expect(safeNextPath("/\\evil.example")).toBe("/");
    expect(safeNextPath("/unlock?next=/")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
  });
});
