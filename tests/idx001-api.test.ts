import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../apps/api/src/app.ts";
import type {
  IndexApiStore,
  IndexRouteOptions,
} from "../apps/api/src/index-routes.ts";
import {
  createLineCollector,
  createSourceReader,
  TooManyReadsError,
  type SourceLines,
  type SourceReader,
} from "../apps/api/src/source-reader.ts";
import { sessionHeaders, testAuth, withSession } from "./helpers/test-auth.ts";

/** IDX-001 routes and the source reader against stubs: plan S04, refinements A6 and A8. */

const HOST = { host: "127.0.0.1:3001" };
const REPOSITORY = randomUUID();
const SNAPSHOT = randomUUID();
const INDEX = randomUUID();
const STORAGE = randomUUID();

type App = ReturnType<typeof createApp>;
let app: App | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

const FOUND = {
  ok: true as const,
  current: true,
  snapshot: {
    id: SNAPSHOT,
    storageId: STORAGE,
    commitSha: "a".repeat(40),
    refName: "main",
    treeSha: null,
    publishedAt: "2026-12-24T00:00:00.000Z",
  },
  file: {
    ordinal: 3,
    path: "src/a.ts",
    language: "typescript",
    sizeBytes: 10,
    objectSha: "b".repeat(40),
  },
};
const CONTENT: SourceLines = {
  from: 1,
  lines: ["const a = 1;"],
  lineCount: 1,
  cut: false,
  replaced: false,
};
const symbol = (name: string) => ({
  ordinal: 0,
  name,
  qualifiedName: name,
  kind: "function",
  signature: `function ${name}()`,
  exported: true,
  startLine: 1,
  endLine: 2,
  uncertain: false,
  file: { ordinal: 0, path: "a.ts", status: "parsed" as const },
  language: "typescript",
});

function build(
  store: Partial<IndexApiStore> = {},
  overrides: Partial<IndexRouteOptions> = {},
) {
  const events: object[] = [];
  const sent: string[] = [];
  const calls = {
    readLines: vi.fn<SourceReader["readLines"]>(async () => CONTENT),
    searchSymbols: vi.fn(async () => ({
      ok: true as const,
      snapshotId: SNAPSHOT,
      indexId: INDEX,
      indexerVersion: 1,
      symbols: [symbol("alpha")],
      next: null as { name: string; ordinal: number; symbol: number } | null,
    })),
  };
  app = withSession(
    createApp({
      auth: testAuth(),
      index: {
        store: {
          getRepositoryIndex: async () => ({
            snapshotId: SNAPSHOT,
            latest: null,
            ready: null,
          }),
          getIndexLanguages: async () => [],
          requestIndex: async () => ({ ok: true, indexId: INDEX }),
          markIndexEnqueued: async () => undefined,
          requestIndexCancel: async () => "cancel_requested",
          searchSymbols: calls.searchSymbols,
          getSnapshotFile: async () => FOUND,
          getFileAnalysis: async () => null,
          ...store,
        } as IndexApiStore,
        jobs: { sendIndex: async (id) => sent.push(id) },
        source: { readLines: calls.readLines },
        indexerVersion: 1,
        maxAttempts: 3,
        log: (event) => events.push(event),
        ...overrides,
      },
    }),
  );
  return { app, events, sent, calls };
}
const get = (target: App, url: string) =>
  target.inject({ method: "GET", url, headers: HOST });
const post = (target: App, url: string, payload: object = {}) =>
  target.inject({
    method: "POST",
    url,
    headers: { ...HOST, "content-type": "application/json" },
    payload,
  });
const FILE = `/repositories/${REPOSITORY}/snapshots/${SNAPSHOT}/files/3`;

describe("request boundary of every index route (plan S04)", () => {
  const ROUTES = [
    ["GET", `/repositories/${REPOSITORY}/index`],
    ["POST", `/repositories/${REPOSITORY}/index`],
    ["POST", `/indexes/${INDEX}/cancel`],
    ["GET", `/repositories/${REPOSITORY}/symbols`],
    ["GET", FILE],
    ["GET", `${FILE}/content`],
  ] as const;

  it.each(ROUTES)("%s %s", async (method, url) => {
    const { app } = build();
    const send = (headers: Record<string, string>, path = url as string) =>
      app.inject({
        method,
        url: path,
        headers: {
          ...HOST,
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
          ...headers,
        },
        ...(method === "POST" ? { payload: {} } : {}),
      });
    // An explicit, unknown session replaces the test session.
    const anonymous = await send({
      "x-revfolio-session": "0".repeat(64),
      "x-revfolio-binding": "0".repeat(64),
    });
    expect(anonymous.statusCode).toBe(401);
    expect((await send({ host: "evil.example" })).statusCode).toBe(421);
    expect((await send({ "sec-fetch-site": "cross-site" })).statusCode).toBe(
      403,
    );
    expect((await send({}, `${url}?extra=1`)).statusCode).toBe(400);
    if (method === "POST") {
      expect((await send({ origin: "http://evil.example" })).statusCode).toBe(
        403,
      );
      expect((await post(app, url, { extra: 1 })).statusCode).toBe(400);
    }
    for (const bad of [
      url.replace(/[0-9a-f-]{36}/u, "nope"),
      url.replace(/[0-9a-f-]{36}/u, "..%2f.."),
    ])
      expect((await send({}, bad)).statusCode).toBe(400);
  });
});

describe("index status, requests and cancellation", () => {
  it("reports the index and its languages only when one is ready", async () => {
    const ready = { id: INDEX, status: "ready", indexerVersion: 1 };
    const { app } = build({
      getRepositoryIndex: (async () => ({
        snapshotId: SNAPSHOT,
        latest: ready,
        ready,
      })) as never,
      getIndexLanguages: async () => [
        { grammar: "go", status: "parsed", reason: null, files: 2, symbols: 5 },
      ],
    });
    const response = await get(app, `/repositories/${REPOSITORY}/index`);
    expect(response.json()).toEqual({
      snapshotId: SNAPSHOT,
      latest: ready,
      ready,
      indexerVersion: 1,
      outdated: false,
      languages: [
        { grammar: "go", status: "parsed", reason: null, files: 2, symbols: 5 },
      ],
    });
  });

  it("marks what an older indexer made, in every answer that uses it", async () => {
    const analysis = {
      indexerVersion: 1,
      grammar: "go",
      status: "parsed" as const,
      reason: null,
      lineCount: 1,
      chunkCount: 1,
      symbolTotal: 0,
      moduleRefTotal: 0,
      symbols: [],
      moduleRefs: [],
    };
    for (const [indexerVersion, outdated] of [
      [1, false],
      [2, true],
    ] as const) {
      const { app } = build(
        {
          getRepositoryIndex: (async () => ({
            snapshotId: SNAPSHOT,
            latest: null,
            ready: { id: INDEX, indexerVersion: 1 },
          })) as never,
          getFileAnalysis: async () => analysis,
        },
        { indexerVersion },
      );
      for (const url of [
        `/repositories/${REPOSITORY}/index`,
        `/repositories/${REPOSITORY}/symbols`,
      ])
        expect((await get(app, url)).json().outdated, url).toBe(outdated);
      expect((await get(app, FILE)).json().analysis.outdated).toBe(outdated);
      await app.close();
    }
  });

  it("queues a run and sends its job; a failed send is left to the worker", async () => {
    const first = build();
    const response = await post(first.app, `/repositories/${REPOSITORY}/index`);
    expect(response.statusCode).toBe(202);
    expect(response.json()).toEqual({ indexId: INDEX });
    expect(first.sent).toEqual([INDEX]);
    await first.app.close();
    const second = build(
      {},
      {
        jobs: {
          sendIndex: async () => {
            throw new Error("queue down");
          },
        },
      },
    );
    expect(
      (await post(second.app, `/repositories/${REPOSITORY}/index`)).statusCode,
    ).toBe(202);
    expect(second.events).toEqual([{ event: "index_enqueue_deferred" }]);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["no_snapshot", 409, "no_snapshot"],
    ["already_active", 409, "index_active"],
    ["newer_index", 409, "index_newer"],
  ] as const)("a refused request (%s) is %i", async (reason, status, code) => {
    const { app } = build({
      requestIndex: async () => ({ ok: false, reason }),
    });
    const response = await post(app, `/repositories/${REPOSITORY}/index`);
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
  });

  it.each([
    ["cancelled", 202],
    ["cancel_requested", 202],
    ["not_active", 409],
    ["not_found", 404],
  ] as const)("cancelling (%s) is %i", async (result, status) => {
    const { app } = build({ requestIndexCancel: async () => result });
    expect((await post(app, `/indexes/${INDEX}/cancel`)).statusCode).toBe(
      status,
    );
  });
});

describe("symbol search", () => {
  const url = (query: string) => `/repositories/${REPOSITORY}/symbols?${query}`;

  it("passes filters on and round-trips its cursor", async () => {
    const { app, calls } = build();
    const next = { name: "é🎉", ordinal: 4, symbol: 2 };
    calls.searchSymbols.mockResolvedValueOnce({
      ok: true,
      snapshotId: SNAPSHOT,
      indexId: INDEX,
      indexerVersion: 1,
      symbols: [symbol("a")],
      next,
    });
    const first = await get(
      app,
      url("q=%20al%20&kind=class&language=go&limit=5"),
    );
    expect(calls.searchSymbols).toHaveBeenLastCalledWith(REPOSITORY, {
      prefix: "al",
      kind: "class",
      grammar: "go",
      limit: 5,
      cursor: undefined,
    });
    const { nextCursor, snapshotId } = first.json();
    expect(snapshotId).toBe(SNAPSHOT);
    await get(app, url(`cursor=${nextCursor}`));
    expect(calls.searchSymbols).toHaveBeenLastCalledWith(
      REPOSITORY,
      expect.objectContaining({ cursor: { indexId: INDEX, ...next } }),
    );
  });

  it("refuses invalid values and forged cursors", async () => {
    const { app, calls } = build();
    const cursor = (value: unknown) =>
      `cursor=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
    for (const query of [
      "kind=x",
      "language=cobol",
      "limit=0",
      "limit=201",
      `q=${"a".repeat(201)}`,
      "q=%00",
      "q=a&q=b",
      "cursor=!!",
      cursor([]),
      cursor([INDEX, "a", -1, 0]),
      cursor([INDEX, "a", 0, 2 ** 40]),
      cursor(["x", "a", 0, 0]),
      cursor([INDEX, "a\0", 0, 0]),
      cursor({ indexId: INDEX }),
    ])
      expect((await get(app, url(query))).statusCode, query).toBe(400);
    expect(calls.searchSymbols).not.toHaveBeenCalled();
    // A token typed into the search field is refused like in every other text field.
    const token = await get(app, url(`q=ghp_${"A1b2C3d4E5".repeat(4)}`));
    expect(token.statusCode).toBe(400);
  });

  it.each([
    ["not_found", 404, "not_found"],
    ["not_indexed", 409, "not_indexed"],
    ["index_changed", 409, "index_changed"],
  ] as const)("%s is %i", async (reason, status, code) => {
    const { app } = build({
      searchSymbols: async () => ({ ok: false, reason }),
    });
    const response = await get(app, url("q=a"));
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
  });
});

describe("files of one snapshot", () => {
  it("names the revision and never the storage", async () => {
    const { app } = build();
    for (const url of [FILE, `${FILE}/content`]) {
      const response = await get(app, url);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        current: true,
        snapshot: { id: SNAPSHOT, commitSha: "a".repeat(40) },
        file: { path: "src/a.ts" },
      });
      expect(response.body).not.toContain(STORAGE);
    }
  });

  it.each([
    ["gone", 410, "snapshot_gone"],
    ["excluded", 404, "file_excluded"],
    ["not_found", 404, "not_found"],
  ] as const)("%s is %i, and nothing is read", async (reason, status, code) => {
    const { app, calls } = build({
      getSnapshotFile: async () => ({ ok: false, reason }),
    });
    for (const url of [FILE, `${FILE}/content`]) {
      const response = await get(app, url);
      expect(response.statusCode).toBe(status);
      expect(response.json().error.code).toBe(code);
    }
    expect(calls.readLines).not.toHaveBeenCalled();
  });

  it("bounds the range, and answers gone when pruning began meanwhile", async () => {
    const { app, calls } = build();
    await get(app, `${FILE}/content`);
    await get(app, `${FILE}/content?from=10&to=99999`);
    await get(app, `${FILE}/content?from=5&to=6`);
    expect(
      calls.readLines.mock.calls.map(([input]) => [input.from, input.to]),
    ).toEqual([
      [1, 2_000],
      [10, 2_009],
      [5, 6],
    ]);
    for (const query of [
      "from=0",
      "from=9&to=8",
      "from=x",
      "to=-1",
      "from=1.5",
    ])
      expect(
        (await get(app, `${FILE}/content?${query}`)).statusCode,
        query,
      ).toBe(400);
    calls.readLines.mockResolvedValueOnce("gone");
    expect((await get(app, `${FILE}/content`)).statusCode).toBe(410);
  });

  it("hides and does not log why a file could not be read", async () => {
    const { app, calls, events } = build();
    calls.readLines.mockRejectedValueOnce(
      new Error("secret source text at /private/path"),
    );
    const response = await get(app, `${FILE}/content`);
    expect(response.statusCode).toBe(503);
    expect(response.body + JSON.stringify(events)).not.toMatch(
      /secret|private/u,
    );
    expect(events).toEqual([{ event: "source_read_failed" }]);
  });

  it("tells the reader of the file when the connection is closed, and refuses politely", async () => {
    let lookup: Promise<void> = Promise.resolve();
    let lookups = 0;
    const { app, calls, events } = build({
      getSnapshotFile: async () => {
        lookups += 1;
        await lookup;
        return FOUND;
      },
    });
    let left: (reason: unknown) => void = () => undefined;
    const aborted = new Promise<unknown>((done) => (left = done));
    calls.readLines.mockImplementationOnce(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal!.addEventListener("abort", () => {
            left(signal!.reason);
            reject(signal!.reason as Error);
          });
        }),
    );
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const client = new AbortController();
    const answer = fetch(`${address}${FILE}/content`, {
      headers: sessionHeaders(),
      signal: client.signal,
    }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(calls.readLines).toHaveBeenCalled());
    client.abort();
    expect(await answer).toBeInstanceOf(Error);
    expect(await aborted).toBeInstanceOf(Error);
    // Nothing failed, so nothing is logged: not now, and not once the route has ended.
    await new Promise((done) => setTimeout(done, 50));
    expect(events).toEqual([]);
    // Leaving while the file is still looked up: the read is told so from the start.
    let found = () => {};
    lookup = new Promise<void>((done) => (found = done));
    const early = new AbortController();
    const gone = fetch(`${address}${FILE}/content`, {
      headers: sessionHeaders(),
      signal: early.signal,
    }).catch((error: unknown) => error);
    await vi.waitFor(() => expect(lookups).toBe(2));
    early.abort();
    await gone;
    await new Promise((done) => setTimeout(done, 50));
    let signalAtStart: boolean | undefined;
    calls.readLines.mockImplementationOnce(async (input) => {
      signalAtStart = input.signal!.aborted;
      throw new Error("left");
    });
    found();
    await vi.waitFor(() => expect(signalAtStart).toBe(true));
    lookup = Promise.resolve();
    // A finished answer is not a reader that left.
    let signal: AbortSignal | undefined;
    calls.readLines.mockImplementationOnce(async (input) => {
      signal = input.signal;
      return CONTENT;
    });
    const second = await fetch(`${address}${FILE}/content`, {
      headers: sessionHeaders(),
    });
    expect(second.status).toBe(200);
    await second.text();
    expect(signal!.aborted).toBe(false);
    calls.readLines.mockRejectedValueOnce(new TooManyReadsError());
    const busy = await fetch(`${address}${FILE}/content`, {
      headers: sessionHeaders(),
    });
    expect(busy.status).toBe(503);
    expect(
      ((await busy.json()) as { error: { code: string } }).error.code,
    ).toBe("source_busy");
  });

  it("keeps a huge outline under the proxy's 1 MiB limit and says what is missing", async () => {
    const symbols = Array.from({ length: 5_000 }, (_, ordinal) => ({
      ordinal,
      parent: null,
      kind: "function",
      name: "\u0001".repeat(200),
      qualifiedName: "\u0001".repeat(500),
      signature: "\u0001".repeat(300),
      exported: null,
      startLine: 1,
      endLine: 1,
      uncertain: false,
    }));
    const { app } = build({
      getFileAnalysis: async () => ({
        indexerVersion: 1,
        grammar: "go",
        status: "parsed",
        reason: null,
        lineCount: 1,
        chunkCount: 1,
        symbolTotal: 5_000,
        moduleRefTotal: 0,
        symbols,
        moduleRefs: [],
      }),
    });
    const response = await get(app, FILE);
    expect(Buffer.byteLength(response.body)).toBeLessThan(700 * 1024);
    const { analysis } = response.json();
    expect(analysis.symbols.length).toBeGreaterThan(10);
    expect(analysis.symbols.length).toBeLessThan(analysis.symbolTotal);
  });
});

describe("reading lines of a blob", () => {
  function collect(
    content: Buffer,
    from: number,
    to: number,
    split: number,
    budget?: number,
  ) {
    const collector = createLineCollector(from, to, budget);
    let done = false;
    for (let at = 0; at < content.length && !done; at += split)
      done = collector.push(content.subarray(at, at + split));
    if (!done) collector.end();
    return collector.result();
  }

  it("returns exactly the lines asked for, however the bytes are split", () => {
    for (const text of [
      "",
      "a",
      "a\n",
      "a\nb",
      "a\n\nc\n",
      "\n\n",
      "é\r\n🎉\r\n日本",
    ]) {
      const content = Buffer.from(text);
      const all = text === "" ? [] : text.replace(/\n$/u, "").split("\n");
      for (let split = 1; split <= content.length + 1; split += 1)
        for (let from = 1; from <= all.length + 2; from += 1)
          for (let to = from; to <= all.length + 2; to += 1) {
            const result = collect(content, from, to, split);
            expect(result.lines).toEqual(all.slice(from - 1, to));
            expect(result.replaced).toBe(false);
            if (result.lineCount !== null)
              expect(result.lineCount).toBe(all.length);
            if (to > all.length) expect(result.lineCount).toBe(all.length);
          }
    }
  });

  it("stops at the size limit between lines, and cuts only a first line that is too long", () => {
    const lines = Buffer.from(
      "x".repeat(40) + "\n" + "y".repeat(40) + "\n" + "z".repeat(40),
    );
    expect(collect(lines, 1, 3, 7, 100)).toMatchObject({
      lines: ["x".repeat(40), "y".repeat(40)],
      lineCount: null,
      cut: false,
    });
    const long = Buffer.from(`${"🎉".repeat(1_000)}\nnext`);
    const cut = collect(long, 1, 5, 64, 101);
    expect(cut).toMatchObject({ cut: true, lineCount: null });
    expect(cut.lines).toHaveLength(1);
    expect(cut.lines[0]).toMatch(/^(?:🎉)+$/u);
    expect(Buffer.byteLength(JSON.stringify(cut.lines[0]))).toBeLessThanOrEqual(
      101,
    );
  });

  it("counts the bytes of the answer, not of the file", () => {
    // Control characters take six bytes each in JSON.
    const result = collect(
      Buffer.from(`${"\u0001".repeat(100)}\n${"\u0001".repeat(100)}\n`),
      1,
      2,
      50,
      700,
    );
    expect(result.lines).toHaveLength(1);
  });

  it("marks content that is not UTF-8, but not a real replacement character", () => {
    expect(collect(Buffer.from([0x61, 0xff, 0x0a]), 1, 1, 9)).toMatchObject({
      lines: ["a\ufffd"],
      replaced: true,
    });
    expect(collect(Buffer.from("a\ufffd\n"), 1, 1, 9)).toMatchObject({
      replaced: false,
    });
  });

  it("never takes a line that was cut for one that is not UTF-8 (review finding C-10)", () => {
    for (const character of ["é", "€", "🎉"])
      for (const start of ["", "a", "ab", "abc"]) {
        const content = Buffer.from(
          `${start}${character.repeat(500)}\nok \ufffd\n`,
        );
        for (const budget of [20, 21, 22, 23, 303, 304])
          for (let split = 1; split < 40; split += 1) {
            const cut = collect(content, 1, 2, split, budget);
            expect(cut).toMatchObject({ cut: true, replaced: false });
            expect(`${start}${character.repeat(500)}`).toContain(cut.lines[0]);
            expect(cut.lines[0]).not.toContain("\ufffd");
          }
      }
    // Bad bytes count when they are shown, and only then.
    const bad = (at: number) =>
      Buffer.concat([
        Buffer.from("a".repeat(at)),
        Buffer.from([0xff]),
        Buffer.from("b".repeat(500)),
      ]);
    expect(collect(bad(10), 1, 1, 7, 100).replaced).toBe(true);
    expect(collect(bad(150), 1, 1, 200, 100).replaced).toBe(false);
  });

  function reader(options: {
    lease?: string | null;
    stream?: (
      data: (piece: Buffer) => void,
      signal: AbortSignal,
    ) => Promise<void>;
  }) {
    const released: string[] = [];
    let running = 0;
    let most = 0;
    const source = createSourceReader({
      git: async () => ({
        streamBlobs: async (_dir, _shas, sink, input) => {
          running += 1;
          most = Math.max(most, running);
          try {
            await options.stream?.((piece) => sink.data(piece), input.signal!);
            sink.end();
          } finally {
            running -= 1;
          }
        },
      }),
      openSnapshot: async () => "/store.git",
      leases: {
        acquireSnapshotLease: async (_id, _holder, _ttl, { superseded }) => {
          expect(superseded).toBe(true);
          return options.lease === undefined ? randomUUID() : options.lease;
        },
        releaseSnapshotLease: async (id) => void released.push(id),
      },
    });
    const read = (from = 1, to = 2, signal?: AbortSignal) =>
      source.readLines({
        snapshotId: SNAPSHOT,
        storageId: STORAGE,
        objectSha: "a".repeat(40),
        from,
        to,
        signal,
      });
    return { read, released, most: () => most };
  }

  it("stops for a reader that left, and lets nobody wait without end (review finding C-11)", async () => {
    const stopped: boolean[] = [];
    const { read, released, most } = reader({
      stream: (_data, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            stopped.push(true);
            reject(new Error("stopped"));
          });
        }),
    });
    const controllers = Array.from({ length: 36 }, () => new AbortController());
    const reads = controllers.map((item) =>
      read(1, 2, item.signal).catch((error: unknown) => error),
    );
    await new Promise((done) => setTimeout(done, 20));
    // Four are read, 32 wait; more are refused at once.
    expect(await read().catch((error: unknown) => error)).toBeInstanceOf(
      TooManyReadsError,
    );
    // The ones that wait leave without having started anything.
    for (const item of controllers.slice(4)) item.abort(new Error("left"));
    await Promise.all(reads.slice(4));
    expect(stopped).toEqual([]);
    expect(released).toEqual([]);
    // The ones being read stop Git, give their lease back, and make room.
    for (const item of controllers.slice(0, 4)) item.abort(new Error("left"));
    for (const result of await Promise.all(reads))
      expect(result).toBeInstanceOf(Error);
    expect(stopped).toHaveLength(4);
    expect(released).toHaveLength(4);
    expect(most()).toBe(4);
    const last = new AbortController();
    const next = read(1, 2, last.signal).catch((error: unknown) => error);
    await new Promise((done) => setTimeout(done, 20));
    last.abort(new Error("left"));
    await next;
    expect(released).toHaveLength(5);
  });

  it("reads under a lease, stops Git early, and gives the lease back in every case", async () => {
    let stopped = false;
    const early = reader({
      stream: async (data, signal) => {
        data(Buffer.from("one\ntwo\nthree\n"));
        stopped = signal.aborted;
        signal.throwIfAborted();
      },
    });
    expect(await early.read()).toMatchObject({
      lines: ["one", "two"],
      lineCount: null,
    });
    expect(stopped).toBe(true);
    expect(early.released).toHaveLength(1);
    const broken = reader({
      stream: async () => {
        throw new Error("integrity");
      },
    });
    await expect(broken.read()).rejects.toThrow("integrity");
    expect(broken.released).toHaveLength(1);
    const gone = reader({ lease: null });
    expect(await gone.read()).toBe("gone");
  });

  it("runs only a few Git processes at a time, and serves everyone", async () => {
    const many = reader({
      stream: async (data) => {
        await new Promise((done) => setTimeout(done, 5));
        data(Buffer.from("x\n"));
      },
    });
    const results = await Promise.all(
      Array.from({ length: 30 }, () => many.read()),
    );
    expect(results).toHaveLength(30);
    expect(many.most()).toBe(4);
    expect(many.released).toHaveLength(30);
  });
});
