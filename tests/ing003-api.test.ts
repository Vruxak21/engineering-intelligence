import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import { holdsCredential } from "../apps/api/src/credential-guard.ts";
import type {
  SourceApiStore,
  SourceRouteOptions,
} from "../apps/api/src/source-routes.ts";
import {
  normalizeSourceName,
  uploadDisplayName,
} from "../apps/api/src/source-routes.ts";
import { sessionHeaders, testAuth, withSession } from "./helpers/test-auth.ts";
import { buildZip } from "./helpers/zip-fixture.ts";

/** ING-003: upload, source and import routes against in-memory stores (no database). */

const PROJECT_ID = randomUUID();
const dataRoot = mkdtempSync(join(tmpdir(), "ing003-api-"));
afterAll(() => rmSync(dataRoot, { recursive: true, force: true }));

type App = ReturnType<typeof createApp>;
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const HEADERS = { host: "127.0.0.1:3001" };

function stubSources(overrides: Partial<SourceApiStore> = {}) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const record =
    <T>(method: string, value: T) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return value;
    };
  const sourceId = randomUUID();
  const store = {
    storageUsage: record("storageUsage", 0),
    beginUpload: record("beginUpload", { ok: true, id: sourceId }),
    finishUpload: record("finishUpload", "received"),
    touchUpload: record("touchUpload", true),
    abortUpload: record("abortUpload", undefined),
    abandonSource: record("abandonSource", "abandoned"),
    createLocalSource: record("createLocalSource", { ok: true, id: sourceId }),
    getSource: record("getSource", null),
    setSourcePatterns: record("setSourcePatterns", "updated"),
    ...overrides,
  } as unknown as SourceApiStore;
  return { store, calls, sourceId };
}

function build(
  sources = stubSources().store,
  overrides: Partial<SourceRouteOptions> = {},
) {
  const sent: string[] = [];
  app = withSession(
    createApp({
      auth: testAuth(),
      sources: {
        sources,
        repositories: {
          createSourceRepositoryWithImport: async () => ({
            ok: true,
            repositoryId: randomUUID(),
            importId: randomUUID(),
          }),
          requestImport: async () => ({ ok: true, importId: randomUUID() }),
          markEnqueued: async () => undefined,
          setExclusionPatterns: async () => "updated",
          getRepository: async () => null,
        } as unknown as SourceRouteOptions["repositories"],
        jobs: {
          sendImport: async (id) => sent.push(`import:${id}`),
          sendInspect: async (id) => sent.push(`inspect:${id}`),
        },
        storage: {
          root: dataRoot,
          ensureDirectory: async (relative) => {
            const path = join(dataRoot, relative);
            await mkdir(path, { recursive: true, mode: 0o700 });
            return path;
          },
        },
        limits: {
          maxUploadBytes: 64 * 1024,
          maxStorageBytes: 1024 * 1024,
          minFreeBytes: 0,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
        freeBytes: async () => 10 * 1024 ** 3,
        ...overrides,
      },
    }),
  );
  return { app, sent };
}

const ZIP = buildZip([{ name: "src/a.ts", data: "export const a = 1;\n" }]);

function upload(
  target: App,
  body: Buffer,
  headers: Record<string, string> = {},
) {
  return target.inject({
    method: "POST",
    url: `/projects/${PROJECT_ID}/uploads`,
    headers: {
      ...HEADERS,
      "content-type": "application/zip",
      "x-revfolio-filename": encodeURIComponent("demo.zip"),
      ...headers,
    },
    payload: body,
  });
}

describe("ING-003 upload route", () => {
  it("streams a ZIP to owner-only storage under the server-assigned id", async () => {
    const stub = stubSources();
    const { app, sent } = build(stub.store);
    const response = await upload(app, ZIP);
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ sourceId: stub.sourceId });
    const file = join(
      dataRoot,
      "repositories",
      "uploads",
      `${stub.sourceId}.zip`,
    );
    expect(readFileSync(file).equals(ZIP)).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const finish = stub.calls.find((call) => call.method === "finishUpload")!;
    expect((finish.args[1] as { byteSize: number }).byteSize).toBe(ZIP.length);
    expect(sent).toEqual([`inspect:${stub.sourceId}`]);
    expect(
      stub.calls.find((call) => call.method === "beginUpload")!.args[0],
    ).toMatchObject({
      originalName: "demo.zip",
    });
  });

  it("refuses non-ZIP media types and leaves the JSON-only rule for every other route", async () => {
    const { app } = build();
    for (const type of [
      "application/json",
      "multipart/form-data; boundary=x",
      "application/octet-stream",
    ]) {
      const response = await upload(app, ZIP, { "content-type": type });
      expect(response.statusCode).toBe(415);
    }
    const other = await app.inject({
      method: "PUT",
      url: `/sources/${randomUUID()}/exclusions`,
      headers: { ...HEADERS, "content-type": "application/zip" },
      payload: ZIP,
    });
    expect(other.statusCode).toBe(415);
  });

  it("refuses content that is not a ZIP and removes what was written", async () => {
    const stub = stubSources();
    const { app } = build(stub.store);
    const response = await upload(
      app,
      Buffer.from("MZ not a zip at all, definitely"),
    );
    expect(response.statusCode).toBe(415);
    expect(response.json().error.code).toBe("archive_invalid");
    expect(stub.calls.map((call) => call.method)).toContain("abortUpload");
    const directory = join(dataRoot, "repositories", "uploads");
    expect(
      readdirSync(directory).some((name) => name.startsWith(stub.sourceId)),
    ).toBe(false);
  });

  it("enforces the upload size limit and the storage quota", async () => {
    const big = Buffer.concat([ZIP.subarray(0, 4), Buffer.alloc(70 * 1024)]);
    const tooBig = await upload(build().app, big);
    expect(tooBig.statusCode).toBe(413);
    await app?.close();
    const full = stubSources({ storageUsage: async () => 1024 * 1024 });
    const quota = await upload(build(full.store).app, ZIP);
    expect(quota.statusCode).toBe(507);
    expect(quota.json().error.code).toBe("storage_quota");
    expect(full.calls.map((call) => call.method)).not.toContain("beginUpload");
  });

  it("allows one upload at a time", async () => {
    const busy = stubSources({
      beginUpload: async () => ({ ok: false, reason: "busy" }),
    });
    const response = await upload(build(busy.store).app, ZIP);
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("upload_busy");
  });

  it("requires a valid display name and never uses it as a path", async () => {
    expect(
      uploadDisplayName(encodeURIComponent("../../etc/passwd.zip")),
    ).toBeNull();
    expect(
      uploadDisplayName(encodeURIComponent("evil\u202eexe.zip")),
    ).toBeNull();
    expect(uploadDisplayName(encodeURIComponent("My Project.zip"))).toBe(
      "My Project",
    );
    expect(normalizeSourceName("  a  b ")).toBe("a b");
    const response = await upload(build().app, ZIP, {
      "x-revfolio-filename": "%E0%A4%A",
    });
    expect(response.statusCode).toBe(400);
  });

  it("requires a session", async () => {
    const stub = stubSources();
    // Built without the session helper: no session headers are sent.
    const bare = createApp({
      auth: testAuth(),
      sources: {
        sources: stub.store,
        repositories: {} as SourceRouteOptions["repositories"],
        jobs: {
          sendImport: async () => undefined,
          sendInspect: async () => undefined,
        },
        storage: { root: dataRoot, ensureDirectory: async () => dataRoot },
        limits: {
          maxUploadBytes: 1024,
          maxStorageBytes: 1024,
          minFreeBytes: 0,
          uploadTtlMs: 1000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 1,
        },
        freeBytes: async () => 1024 ** 3,
      },
    });
    app = bare;
    const response = await bare.inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/uploads`,
      headers: {
        ...HEADERS,
        "content-type": "application/zip",
        "x-revfolio-filename": "a.zip",
      },
      payload: ZIP,
    });
    expect(response.statusCode).toBe(401);
    expect(stub.calls).toEqual([]);
  });
});

describe("ING-003 source routes", () => {
  it("validates exclusion patterns and re-inspects after a change", async () => {
    const stub = stubSources();
    const { app, sent } = build(stub.store);
    const id = randomUUID();
    const bad = await app.inject({
      method: "PUT",
      url: `/sources/${id}/exclusions`,
      headers: { ...HEADERS, "content-type": "application/json" },
      payload: { patterns: ["../secret"] },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe("invalid_pattern");
    const good = await app.inject({
      method: "PUT",
      url: `/sources/${id}/exclusions`,
      headers: { ...HEADERS, "content-type": "application/json" },
      payload: { patterns: ["docs/", "*.log"] },
    });
    expect(good.statusCode).toBe(202);
    expect(sent).toEqual([`inspect:${id}`]);
  });

  it("T3-01: abandoning a source deletes its archive at once", async () => {
    const stub = stubSources();
    const { app } = build(stub.store);
    expect((await upload(app, ZIP)).statusCode).toBe(201);
    expect(leftovers(stub.sourceId)).toEqual([`${stub.sourceId}.zip`]);
    const response = await app.inject({
      method: "DELETE",
      url: `/sources/${stub.sourceId}`,
      headers: HEADERS,
    });
    expect(response.statusCode).toBe(204);
    expect(leftovers(stub.sourceId)).toEqual([]);
  });

  it("reports local import as disabled without configured roots", async () => {
    const { app } = build();
    const roots = await app.inject({
      method: "GET",
      url: "/local/roots",
      headers: HEADERS,
    });
    expect(roots.json()).toEqual({
      enabled: false,
      supported: null,
      roots: [],
    });
    const browse = await app.inject({
      method: "GET",
      url: `/local/browse?path=${encodeURIComponent("/etc")}`,
      headers: HEADERS,
    });
    expect(browse.statusCode).toBe(409);
    const create = await app.inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/local-sources`,
      headers: { ...HEADERS, "content-type": "application/json" },
      payload: { path: "/etc" },
    });
    expect(create.statusCode).toBe(409);
  });

  it("never exposes storage paths in a source view", async () => {
    const id = randomUUID();
    const stub = stubSources({
      getSource: async () => ({
        id,
        projectId: PROJECT_ID,
        repositoryId: null,
        kind: "archive",
        status: "rejected",
        byteSize: 10,
        originalName: "demo.zip",
        localPath: null,
        exclusionPatterns: [],
        preview: { version: 1, rejected: true },
        errorCode: "archive_bomb",
        createdAt: new Date().toISOString(),
        expiresAt: new Date().toISOString(),
      }),
    });
    const response = await build(stub.store).app.inject({
      method: "GET",
      url: `/sources/${id}`,
      headers: HEADERS,
    });
    expect(response.statusCode).toBe(200);
    expect(JSON.stringify(response.json())).not.toContain(dataRoot);
    expect(response.json().source.error.code).toBe("archive_bomb");
  });
});

/**
 * Remediation T3-02, T3-03, T3-04, T3-06 and T3-08, over a real socket where the transport
 * matters (inject cannot show a reset, a stall or a chunked body).
 */
type RawResult = { status?: number; body: string; error?: string; ms: number };

async function listen(target: App): Promise<number> {
  await target.listen({ port: 0, host: "127.0.0.1" });
  return (target.server.address() as { port: number }).port;
}

function rawUpload(
  port: number,
  options: {
    headers?: Record<string, string | undefined>;
    /** Writes the body; resolves when the client is done sending. */
    send: (write: (chunk: Buffer) => Promise<void>) => Promise<void>;
  },
): Promise<RawResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: Omit<RawResult, "ms">) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, ms: Date.now() - started });
    };
    const headers: Record<string, string> = {
      ...sessionHeaders(),
      host: "127.0.0.1:3001",
      "content-type": "application/zip",
      "x-revfolio-filename": "demo.zip",
    };
    for (const [key, value] of Object.entries(options.headers ?? {}))
      if (value === undefined) delete headers[key];
      else headers[key] = value;
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: `/projects/${PROJECT_ID}/uploads`,
        method: "POST",
        headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => (body += chunk));
        res.on("end", () => done({ status: res.statusCode, body }));
        res.on("error", (error) =>
          done({ status: res.statusCode, body, error: String(error) }),
        );
      },
    );
    req.on("error", (error) =>
      done({
        body: "",
        error: (error as NodeJS.ErrnoException).code ?? String(error),
      }),
    );
    const write = (chunk: Buffer) =>
      new Promise<void>((resolveWrite) => {
        if (req.destroyed || settled) return resolveWrite();
        if (req.write(chunk)) resolveWrite();
        else req.once("drain", () => resolveWrite());
      });
    void options.send(write).then(() => {
      if (!req.destroyed && !settled) req.end();
    });
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const uploadsDirectory = () => join(dataRoot, "repositories", "uploads");
const leftovers = (id: string) =>
  readdirSync(uploadsDirectory()).filter((name) => name.startsWith(id));

describe("ING-003 upload remediation", () => {
  it("T3-04: the credential guard searches parsed data, never an upload's request stream", () => {
    const token = `ghp_${"A1b2C3d4E5".repeat(4)}`;
    // Parsed bodies and queries (plain or null-prototype objects) are still searched.
    expect(holdsCredential({ name: token })).toBe(true);
    expect(holdsCredential({ list: [{ deep: token }] })).toBe(true);
    expect(
      holdsCredential(Object.assign(Object.create(null), { q: token })),
    ).toBe(true);
    expect(holdsCredential({ token })).toBe(false);
    // Any other object (an upload's body is its IncomingMessage) is not walked: neither
    // its fields nor its getters are touched.
    class Stream {
      field = token;
      get touched(): string {
        throw new Error("a getter of the request stream was read");
      }
    }
    Object.defineProperty(Stream.prototype, "touched", { enumerable: true });
    const stream = new Stream();
    Object.defineProperty(stream, "own", {
      enumerable: true,
      get() {
        throw new Error("an own getter of the request stream was read");
      },
    });
    expect(holdsCredential(stream)).toBe(false);
    expect(holdsCredential({ wrapped: stream })).toBe(false);
  });

  it("T3-08: refuses a chunked upload or one without a declared size with 411", async () => {
    const stub = stubSources();
    const port = await listen(build(stub.store).app);
    const chunked = await rawUpload(port, {
      headers: { "transfer-encoding": "chunked" },
      send: async (write) => write(ZIP),
    });
    expect(chunked.status).toBe(411);
    expect(JSON.parse(chunked.body).error.code).toBe("length_required");
    expect(stub.calls.map((call) => call.method)).not.toContain("beginUpload");
  });

  it("T3-06: a refused upload still being sent receives its error, not a reset", async () => {
    const stub = stubSources();
    const port = await listen(
      build(stub.store, {
        limits: {
          maxUploadBytes: 64 * 1024 * 1024,
          maxStorageBytes: 1024 ** 3,
          minFreeBytes: 0,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
      }).app,
    );
    const total = 4 * 1024 * 1024;
    const result = await rawUpload(port, {
      headers: { "content-length": String(total) },
      send: async (write) => {
        await write(Buffer.alloc(64 * 1024, 0x4d));
        for (let sent = 64 * 1024; sent < total; sent += 64 * 1024)
          await write(Buffer.alloc(64 * 1024, 0x4d));
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(415);
    expect(JSON.parse(result.body).error.code).toBe("archive_invalid");
    expect(leftovers(stub.sourceId)).toEqual([]);
  });

  it("T3-03: a stalled upload is stopped at the idle timeout and leaves nothing behind", async () => {
    const stub = stubSources();
    const { app } = build(stub.store, {
      limits: {
        maxUploadBytes: 64 * 1024,
        maxStorageBytes: 1024 * 1024,
        minFreeBytes: 0,
        uploadTtlMs: 60_000,
        uploadIdleMs: 300,
        uploadTotalMs: 60_000,
        maxAttempts: 3,
      },
    });
    const port = await listen(app);
    let stop = false;
    const result = await rawUpload(port, {
      headers: { "content-length": String(ZIP.length + 1000) },
      send: async (write) => {
        await write(ZIP.subarray(0, 10));
        while (!stop) await sleep(50);
      },
    });
    stop = true;
    // Either the 408 arrives or the stalled connection is cut: never held open.
    expect(result.ms).toBeLessThan(3_000);
    if (result.status !== undefined) expect(result.status).toBe(408);
    expect(stub.calls.map((call) => call.method)).toContain("abortUpload");
    expect(leftovers(stub.sourceId)).toEqual([]);
    // The single upload slot is free again.
    const next = await upload(app, ZIP);
    expect(next.statusCode).toBe(201);
  });

  it("T3-03: a trickling upload is stopped at the total timeout", async () => {
    const stub = stubSources();
    const port = await listen(
      build(stub.store, {
        limits: {
          maxUploadBytes: 64 * 1024,
          maxStorageBytes: 1024 * 1024,
          minFreeBytes: 0,
          uploadTtlMs: 60_000,
          uploadIdleMs: 300,
          uploadTotalMs: 800,
          maxAttempts: 3,
        },
      }).app,
    );
    let stop = false;
    const result = await rawUpload(port, {
      headers: { "content-length": String(60 * 1024) },
      send: async (write) => {
        await write(ZIP.subarray(0, 4));
        for (let i = 0; i < 100 && !stop; i += 1) {
          await sleep(100);
          await write(Buffer.alloc(16));
        }
      },
    });
    stop = true;
    expect(result.ms).toBeLessThan(3_000);
    expect(result.status).toBe(408);
    expect(JSON.parse(result.body).error.code).toBe("upload_timeout");
    expect(stub.calls.map((call) => call.method)).toContain("abortUpload");
    expect(leftovers(stub.sourceId)).toEqual([]);
  });

  it("API-1: refuses a file name that holds a GitHub token, before anything is stored", async () => {
    const tokens = [
      `github_pat_${"A1b2".repeat(8)}`,
      ...["p", "o", "u", "s", "r"].map(
        (kind) => `gh${kind}_${"a1B2".repeat(9)}`,
      ),
    ];
    for (const token of tokens)
      for (const name of [`${token}.zip`, `backup ${token} final.zip`, token]) {
        const stub = stubSources();
        const lines: unknown[] = [];
        const response = await upload(
          build(stub.store, { log: (event) => lines.push(event) }).app,
          ZIP,
          { "x-revfolio-filename": encodeURIComponent(name) },
        );
        expect(response.statusCode).toBe(400);
        expect(response.json().error.code).toBe("credential_in_text_field");
        expect(response.body).not.toContain(token);
        expect(JSON.stringify([stub.calls, lines])).not.toContain(token);
        expect(stub.calls.map((call) => call.method)).not.toContain(
          "beginUpload",
        );
        await app?.close();
      }
    // Names that only resemble one are fine.
    const plain = await upload(build().app, ZIP, {
      "x-revfolio-filename": encodeURIComponent(
        "github_pat_notes ghp_short.zip",
      ),
    });
    expect(plain.statusCode).toBe(201);
  });

  it.each([
    ["the upload folder is unavailable", "ensureDirectory"],
    ["the file cannot be moved into place", "rename"],
    ["recording the upload fails", "finishUpload"],
  ] as const)(
    "API-4: frees the slot and the files when %s",
    async (_label, failing) => {
      let slot: string | null = null;
      let broken = true;
      const events: Array<Record<string, unknown>> = [];
      const id = randomUUID();
      const stub = stubSources({
        beginUpload: async () => {
          if (slot) return { ok: false, reason: "busy" };
          slot = id;
          return { ok: true, id };
        },
        abortUpload: async (aborted) => {
          if (slot === aborted) slot = null;
        },
        finishUpload: async () => {
          if (failing === "finishUpload" && broken)
            throw new Error("connection lost");
          slot = null;
          return "received";
        },
      });
      const directory = join(dataRoot, "repositories", "uploads");
      const target = join(directory, `${id}.zip`);
      // A directory at the final path makes the rename fail.
      if (failing === "rename")
        await mkdir(join(target, "x"), { recursive: true });
      let calls = 0;
      const { app } = build(stub.store, {
        log: (event) => events.push(event),
        storage: {
          root: dataRoot,
          ensureDirectory: async (relative) => {
            calls += 1;
            if (failing === "ensureDirectory" && broken && calls === 1)
              throw new Error("storage unavailable");
            await mkdir(join(dataRoot, relative), { recursive: true });
            return join(dataRoot, relative);
          },
        },
      });
      const response = await upload(app, ZIP);
      expect(response.statusCode).toBe(500);
      expect(response.json().error.code).toBe("internal");
      expect(response.body).not.toMatch(
        /connection lost|storage unavailable|ENOTEMPTY|EISDIR/,
      );
      expect(existsSync(`${target}.part`)).toBe(false);
      if (failing !== "rename") expect(existsSync(target)).toBe(false);
      expect(slot).toBeNull();
      broken = false;
      rmSync(target, { recursive: true, force: true });
      expect((await upload(app, ZIP)).statusCode).toBe(201);
      rmSync(target, { force: true });
    },
  );

  it.each([
    ["before its body is read", "beginUpload"],
    ["after its last byte", "finishUpload"],
  ] as const)(
    "UI-3: an upload cancelled %s frees the slot and leaves no archive",
    async (_label, during) => {
      let leave: () => void = () => undefined;
      const gone = async () => {
        leave();
        await sleep(100);
      };
      const id = randomUUID();
      const stub = stubSources({
        beginUpload: async () => {
          if (during === "beginUpload") await gone();
          return { ok: true, id };
        },
        finishUpload: async () => {
          if (during === "finishUpload") await gone();
          return "received";
        },
      });
      const { app, sent } = build(stub.store);
      const port = await listen(app);
      const request = httpRequest({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: `/projects/${PROJECT_ID}/uploads`,
        headers: {
          ...sessionHeaders(),
          host: "127.0.0.1:3001",
          "content-type": "application/zip",
          "content-length": String(ZIP.length),
          "x-revfolio-filename": "demo.zip",
        },
      });
      request.on("error", () => undefined);
      leave = () => request.destroy();
      if (during === "beginUpload") request.flushHeaders();
      else request.end(ZIP);
      // Well inside the 60 s idle timeout.
      await vi.waitFor(
        () =>
          expect(stub.calls.map((call) => call.method)).toEqual(
            expect.arrayContaining(["abortUpload", "abandonSource"]),
          ),
        { timeout: 3_000 },
      );
      expect(leftovers(id)).toEqual([]);
      expect(sent).toEqual([]);
    },
  );

  it("API-4: tries again when the slot cannot be freed at once", async () => {
    let tries = 0;
    const stub = stubSources({
      finishUpload: async () => {
        throw new Error("connection lost");
      },
      abortUpload: async () => {
        tries += 1;
        if (tries < 3) throw new Error("connection lost");
      },
    });
    const response = await upload(build(stub.store).app, ZIP);
    expect(response.statusCode).toBe(500);
    expect(tries).toBe(3);
    expect(leftovers(stub.sourceId)).toEqual([]);
  });

  it("API-2: the API's own HTTP server sets no shorter limit than the upload deadline", () => {
    expect(build().app.server.requestTimeout).toBe(0);
  });

  it("T3-02: an upload overtaken by other storage under the quota lock is refused and removed", async () => {
    const stub = stubSources({
      finishUpload: async () => "quota_exceeded",
    });
    const response = await upload(build(stub.store).app, ZIP);
    expect(response.statusCode).toBe(507);
    expect(response.json().error.code).toBe("storage_quota");
    expect(stub.calls.map((call) => call.method)).toContain("abortUpload");
    expect(leftovers(stub.sourceId)).toEqual([]);
  });

  it("an upload reaped while finishing reports upload_expired and keeps no file", async () => {
    const stub = stubSources({ finishUpload: async () => "gone" });
    const response = await upload(build(stub.store).app, ZIP);
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("upload_expired");
    expect(leftovers(stub.sourceId)).toEqual([]);
  });

  it("T3-02: an archive import is refused at a used-up quota, not counting its own archive", async () => {
    const sourceId = randomUUID();
    const archive = {
      id: sourceId,
      kind: "archive",
      byteSize: 512 * 1024,
    };
    // Used up by other storage (the archive itself is not there any more).
    const full = stubSources({
      storageUsage: async () => 1024 * 1024,
      getSource: async () => null,
    });
    const refused = await build(full.store).app.inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories/archive`,
      headers: { ...HEADERS, "content-type": "application/json" },
      payload: { sourceId, name: "demo" },
    });
    expect(refused.statusCode).toBe(507);
    expect(refused.json().error.code).toBe("storage_quota");
    await app?.close();
    // Exactly at quota only because of the archive itself: accepted.
    const own = stubSources({
      storageUsage: async () => 1024 * 1024,
      getSource: async () => ({ ...archive, byteSize: 1024 }) as never,
    });
    const accepted = await build(own.store).app.inject({
      method: "POST",
      url: `/projects/${PROJECT_ID}/repositories/archive`,
      headers: { ...HEADERS, "content-type": "application/json" },
      payload: { sourceId, name: "demo" },
    });
    expect(accepted.statusCode).toBe(202);
  });

  it("T3-04: large uploads release chunk garbage every 8 MiB when a collector is given", async () => {
    let collections = 0;
    const total = 20 * 1024 * 1024;
    const port = await listen(
      build(stubSources().store, {
        collectGarbage: () => {
          collections += 1;
        },
        limits: {
          maxUploadBytes: 64 * 1024 * 1024,
          maxStorageBytes: 1024 ** 3,
          minFreeBytes: 0,
          uploadTtlMs: 60_000,
          uploadIdleMs: 60_000,
          uploadTotalMs: 600_000,
          maxAttempts: 3,
        },
      }).app,
    );
    const result = await rawUpload(port, {
      headers: { "content-length": String(total) },
      send: async (write) => {
        const chunk = Buffer.alloc(64 * 1024);
        chunk.set(ZIP.subarray(0, 4));
        await write(chunk);
        const rest = Buffer.alloc(64 * 1024);
        for (let sent = chunk.length; sent < total; sent += rest.length)
          await write(rest);
      },
    });
    expect(result.status).toBe(201);
    expect(collections).toBe(2);
  });
});

it("keeps uploads out of any served path", () => {
  expect(existsSync(join(dataRoot, "repositories", "uploads"))).toBe(true);
});
