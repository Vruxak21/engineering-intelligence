import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { importEnv } from "../packages/config/src/index.ts";
import { containsGitHubCredential } from "../packages/ingestion/src/credentials.ts";
import { looksLikeGitHubCredential } from "../apps/web/lib/credential-pattern.ts";
import { alignRequestTimeout } from "../apps/web/lib/server-request-timeout.ts";
import {
  BROWSER_UPLOAD_TIMEOUT_MS,
  DEFAULT_UPLOAD_TOTAL_MS,
  MAX_UPLOAD_TOTAL_MS,
  MIN_UPLOAD_TOTAL_MS,
  uploadDeadlines,
} from "../apps/web/lib/upload-deadline.ts";
import type { UploadTransport } from "../apps/web/lib/upload-transport.ts";
import { handleUploadProxy } from "../apps/web/lib/upload-proxy.ts";
import { handleProxyRequest } from "../apps/web/lib/backend-proxy.ts";

/** ING-003: the streaming upload proxy keeps the boundary policy of the JSON proxy. */

const ID = "6f1c1f5e-3c55-4b8e-9d0a-1c2b3c4d5e6f";
const ENV = { API_PORT: "3001" };
const BINDING = "a".repeat(64);

function upload(
  headers: Record<string, string> = {},
  body: BodyInit | null = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]),
  url = `http://127.0.0.1:3000/api/projects/${ID}/uploads`,
) {
  return new Request(url, {
    method: "POST",
    headers: {
      host: "127.0.0.1:3000",
      origin: "http://127.0.0.1:3000",
      "content-type": "application/zip",
      "content-length": "7",
      "x-revfolio-filename": "project.zip",
      cookie: "revfolio_session=" + "b".repeat(64),
      "x-revfolio-binding": BINDING,
      ...headers,
    },
    body,
    // @ts-expect-error Node's Request needs duplex for a body.
    duplex: "half",
  });
}

function answer(body: unknown = { sourceId: ID }, status = 201) {
  return vi.fn<UploadTransport>(
    async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      }),
  );
}

describe("upload proxy", () => {
  it("streams the body to the API with the session, name and declared length", async () => {
    const transport = answer();
    const response = await handleUploadProxy(upload(), ID, {
      env: ENV,
      transport,
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ sourceId: ID });
    const [url, init] = transport.mock.calls[0]!;
    expect(url).toBe(`http://127.0.0.1:3001/projects/${ID}/uploads`);
    const { headers } = init;
    expect(headers["content-type"]).toBe("application/zip");
    expect(headers["content-length"]).toBe("7");
    expect(headers["x-revfolio-filename"]).toBe("project.zip");
    expect(headers["x-revfolio-binding"]).toBe(BINDING);
    expect(headers["x-revfolio-session"]).toBe("b".repeat(64));
    // The body is passed through as a stream, never buffered into a string.
    expect(init.body).toBeInstanceOf(ReadableStream);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    [{ host: "evil.example" }, 421],
    [{ origin: "http://evil.example" }, 403],
    [{ "sec-fetch-site": "cross-site" }, 403],
    [{ "content-type": "application/json" }, 415],
    [{ "content-type": "multipart/form-data; boundary=x" }, 415],
    [{ "content-length": "" }, 411],
    [{ "content-length": "-1" }, 411],
    [{ "content-length": "0" }, 411],
    [{ "content-length": "7.5" }, 411],
    [{ "content-length": String(9 * 1024 ** 3) }, 413],
    [{ "x-revfolio-filename": "" }, 400],
    [{ "x-revfolio-filename": "../../etc/passwd" }, 400],
    [{ "x-revfolio-filename": "a b.zip" }, 400],
  ])(
    "refuses %j with %i before contacting the API",
    async (headers, status) => {
      const transport = answer();
      const response = await handleUploadProxy(upload(headers), ID, {
        env: ENV,
        transport,
      });
      expect(response.status).toBe(status);
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("refuses query parameters", async () => {
    const transport = answer();
    const response = await handleUploadProxy(
      upload(
        {},
        undefined,
        `http://127.0.0.1:3000/api/projects/${ID}/uploads?x=1`,
      ),
      ID,
      { env: ENV, transport },
    );
    expect(response.status).toBe(400);
    expect(transport).not.toHaveBeenCalled();
  });

  it("relays API refusals and maps unreachable or invalid responses", async () => {
    const refused = await handleUploadProxy(upload(), ID, {
      env: ENV,
      transport: answer(
        { error: { code: "storage_quota", message: "Full." } },
        507,
      ),
    });
    expect(refused.status).toBe(507);
    expect(await refused.json()).toEqual({
      error: { code: "storage_quota", message: "Full." },
    });

    const down = await handleUploadProxy(upload(), ID, {
      env: ENV,
      transport: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    });
    expect(down.status).toBe(502);

    const garbage = await handleUploadProxy(upload(), ID, {
      env: ENV,
      transport: vi.fn(async () => new Response("<html>", { status: 200 })),
    });
    expect(garbage.status).toBe(502);
  });
});

describe("upload proxy over HTTP (review UI-1)", () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.closeAllConnections();
    server?.close();
    server = undefined;
  });

  /** A loopback stand-in for the API; tests/ing003-upload-chain.test.ts uses the real one. */
  async function api(
    handler: (request: IncomingMessage, response: ServerResponse) => void,
  ) {
    server = createServer(handler);
    server.on("clientError", (_error, socket) => socket.destroy());
    await new Promise<void>((done) => server!.listen(0, "127.0.0.1", done));
    return { API_PORT: String((server.address() as AddressInfo).port) };
  }

  /** A browser upload of `mib` MiB, produced on demand; `sent` counts what was read. */
  function big(mib: number, signal?: AbortSignal) {
    const total = mib * 1024 * 1024;
    const counter = { sent: 0 };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (counter.sent >= total) return controller.close();
        counter.sent += 1024 * 1024;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const request = new Request(
      `http://127.0.0.1:3000/api/projects/${ID}/uploads`,
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/zip",
          "content-length": String(total),
          "x-revfolio-filename": "project.zip",
        },
        body,
        signal,
        // @ts-expect-error Node's Request needs duplex for a body.
        duplex: "half",
      },
    );
    return { request, counter, total };
  }

  function answerWith(status: number, code: string) {
    return (_request: IncomingMessage, response: ServerResponse) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { code, message: "Because." } }));
    };
  }

  it("delivers an early refusal of a large body, and lets the browser finish sending", async () => {
    for (const [status, code] of [
      [507, "storage_quota"],
      [409, "upload_busy"],
      [404, "not_found"],
    ] as const) {
      const env = await api(() => undefined);
      let received = 0;
      server!.on(
        "checkContinue",
        (request: IncomingMessage, response: ServerResponse) => {
          request.on("data", (chunk: Buffer) => (received += chunk.length));
          response.setHeader("connection", "close");
          answerWith(status, code)(request, response);
        },
      );
      const { request, counter, total } = big(64);
      const response = await handleUploadProxy(request, ID, { env });
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { code, message: "Because." },
      });
      // Nothing was sent to the API; the browser's body is taken, so it is not reset either.
      expect(received).toBe(0);
      await vi.waitFor(() => expect(counter.sent).toBe(total));
      server!.closeAllConnections();
      server!.close();
    }
  });

  it("answers while the browser is still sending slowly", async () => {
    const env = await api(answerWith(408, "upload_timeout"));
    const request = upload(
      { "content-length": "1000000" },
      new ReadableStream({
        start: (controller) => controller.enqueue(new Uint8Array(10)),
      }),
    );
    const response = await handleUploadProxy(request, ID, { env });
    expect(response.status).toBe(408);
    expect(await response.json()).toMatchObject({
      error: { code: "upload_timeout" },
    });
  });

  it("sends every byte in order with the declared length", async () => {
    let seen:
      | { length: number; headers: IncomingMessage["headers"]; body: Buffer }
      | undefined;
    const env = await api((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const body = Buffer.concat(chunks);
        seen = { length: body.length, headers: request.headers, body };
        response.writeHead(201, { "content-type": "application/json" });
        response.end(JSON.stringify({ sourceId: ID }));
      });
    });
    const content = Buffer.alloc(3 * 1024 * 1024 + 17);
    for (let i = 0; i < content.length; i += 1) content[i] = (i * 31) % 251;
    const response = await handleUploadProxy(
      upload({ "content-length": String(content.length) }, content),
      ID,
      { env },
    );
    expect(response.status).toBe(201);
    expect(seen!.headers["content-length"]).toBe(String(content.length));
    expect(seen!.headers["transfer-encoding"]).toBeUndefined();
    expect(seen!.body.equals(content)).toBe(true);
  });

  it("does not read ahead of the API (backpressure)", async () => {
    const env = await api(() => undefined); // Never reads, never answers.
    const controller = new AbortController();
    const { request, counter } = big(256, controller.signal);
    const response = handleUploadProxy(request, ID, { env });
    await new Promise((done) => setTimeout(done, 500));
    expect(counter.sent).toBeLessThan(32 * 1024 * 1024);
    controller.abort();
    expect((await response).status).toBe(499);
  });

  it("closes the API connection when the browser goes away", async () => {
    let closed = false;
    const env = await api((request) => {
      request.on("error", () => undefined);
      request.on("close", () => (closed = true));
      request.resume();
    });
    const controller = new AbortController();
    const request = new Request(
      `http://127.0.0.1:3000/api/projects/${ID}/uploads`,
      {
        method: "POST",
        headers: {
          host: "127.0.0.1:3000",
          origin: "http://127.0.0.1:3000",
          "content-type": "application/zip",
          "content-length": "1000",
          "x-revfolio-filename": "project.zip",
        },
        body: new ReadableStream({
          start: (c) => c.enqueue(new Uint8Array(10)),
        }),
        signal: controller.signal,
        // @ts-expect-error Node's Request needs duplex for a body.
        duplex: "half",
      },
    );
    const response = handleUploadProxy(request, ID, { env });
    await new Promise((done) => setTimeout(done, 100));
    controller.abort();
    expect((await response).status).toBe(499);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("speaks TLS to an https API origin", async () => {
    // The first byte a TLS client sends is a handshake record (22), never "P" of "POST".
    const first = await new Promise<number>((resolve, reject) => {
      const listener = createTcpServer((socket) => {
        socket.on("error", () => undefined);
        socket.once("data", (data) => {
          socket.destroy();
          listener.close();
          resolve(data[0]!);
        });
      });
      listener.listen(0, "127.0.0.1", () => {
        const { port } = listener.address() as AddressInfo;
        handleUploadProxy(upload(), ID, {
          env: { API_ORIGIN: `https://127.0.0.1:${port}` },
        }).then((response) => {
          if (response.status !== 502) reject(new Error("unexpected answer"));
        }, reject);
      });
    });
    expect(first).toBe(22);
  });

  it("maps an unreachable API, a redirect and an oversized answer to 502", async () => {
    const env = await api((_request, response) => {
      response.writeHead(302, { location: "http://evil.example/" });
      response.end();
    });
    expect((await handleUploadProxy(upload(), ID, { env })).status).toBe(502);
    server!.closeAllConnections();
    await new Promise((done) => server!.close(done));
    const down = await handleUploadProxy(upload(), ID, { env });
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({
      error: { code: "backend_unavailable" },
    });
    const large = await api((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ x: "y".repeat(8 * 1024 * 1024) }));
    });
    expect((await handleUploadProxy(upload(), ID, { env: large })).status).toBe(
      502,
    );
  });
});

describe("upload deadlines (review API-2)", () => {
  it("mirrors the API's default and bounds", () => {
    const total = (value?: string) =>
      importEnv({
        ...(value === undefined
          ? {}
          : { IMPORT_UPLOAD_TOTAL_TIMEOUT_MS: value }),
      } as unknown as NodeJS.ProcessEnv).IMPORT_UPLOAD_TOTAL_TIMEOUT_MS;
    expect(total()).toBe(DEFAULT_UPLOAD_TOTAL_MS);
    expect(total(String(MIN_UPLOAD_TOTAL_MS))).toBe(MIN_UPLOAD_TOTAL_MS);
    expect(total(String(MAX_UPLOAD_TOTAL_MS))).toBe(MAX_UPLOAD_TOTAL_MS);
    expect(() => total(String(MIN_UPLOAD_TOTAL_MS - 1))).toThrow();
    expect(() => total(String(MAX_UPLOAD_TOTAL_MS + 1))).toThrow();
  });

  it("gives every hop more time than the one behind it", () => {
    for (const value of [
      undefined,
      "60000",
      "1800000",
      "21600000",
      "",
      "junk",
      "1",
      "1e99",
    ]) {
      const { totalMs, proxyMs, serverMs } = uploadDeadlines({
        IMPORT_UPLOAD_TOTAL_TIMEOUT_MS: value,
      });
      expect(totalMs).toBeGreaterThanOrEqual(MIN_UPLOAD_TOTAL_MS);
      expect(proxyMs).toBeGreaterThan(totalMs);
      expect(serverMs).toBeGreaterThan(proxyMs);
      expect(BROWSER_UPLOAD_TIMEOUT_MS).toBeGreaterThan(serverMs);
    }
  });

  it("raises a server's request timeout with its first request, never lowers it", async () => {
    const stop = alignRequestTimeout({
      IMPORT_UPLOAD_TOTAL_TIMEOUT_MS: "3600000",
    });
    try {
      for (const [initial, expected] of [
        [300_000, 3_720_000],
        [0, 0],
        [9_000_000, 9_000_000],
      ] as const) {
        const target = createServer((_request, response) => response.end("ok"));
        target.requestTimeout = initial;
        const headersTimeout = target.headersTimeout;
        await new Promise<void>((done) => target.listen(0, "127.0.0.1", done));
        await fetch(
          `http://127.0.0.1:${(target.address() as AddressInfo).port}/`,
        );
        expect(target.requestTimeout).toBe(expected);
        expect(target.headersTimeout).toBe(headersTimeout);
        target.closeAllConnections();
        target.close();
      }
    } finally {
      stop();
    }
  });
});

describe("credentials in the upload name (review API-1)", () => {
  it("refuses a token-shaped name before contacting the API", async () => {
    const transport = answer();
    const token = `ghp_${"a1B2".repeat(9)}`;
    for (const name of [
      `${token}.zip`,
      `x%20${token}`,
      `%67hp_${"a1B2".repeat(9)}.zip`,
    ]) {
      const response = await handleUploadProxy(
        upload({ "x-revfolio-filename": name }),
        ID,
        {
          env: ENV,
          transport,
        },
      );
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({
        error: { code: "credential_in_text_field" },
      });
      expect(text).not.toContain(token);
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it("agrees with the API's detector", () => {
    for (const value of [
      `github_pat_${"A".repeat(20)}`,
      `github_pat_${"A".repeat(19)}`,
      ...["p", "o", "u", "s", "r", "x"].map(
        (kind) => `gh${kind}_${"a".repeat(30)}`,
      ),
      `ghp_${"a".repeat(29)}`,
      "project.zip",
    ])
      expect(looksLikeGitHubCredential(value), value).toBe(
        containsGitHubCredential(value),
      );
  });
});

describe("folder browsing proxy", () => {
  it("allows only the path parameter, up to 4096 characters", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const base = "http://127.0.0.1:3000/api/local/browse";
    const browse = (query: string) =>
      handleProxyRequest(
        new Request(`${base}?${query}`, {
          headers: { host: "127.0.0.1:3000" },
        }),
        {
          method: "GET",
          path: "/local/browse",
          allowedQuery: ["path"],
          maxQueryValueLength: 4096,
          env: ENV,
          fetchImpl,
        },
      );
    expect(
      (await browse(`path=${encodeURIComponent("/x/" + "a".repeat(1000))}`))
        .status,
    ).toBe(200);
    expect((await browse(`path=${"a".repeat(4097)}`)).status).toBe(400);
    expect((await browse("path=/x&other=1")).status).toBe(400);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
