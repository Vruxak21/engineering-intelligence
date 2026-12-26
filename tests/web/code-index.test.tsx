import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileView } from "@/components/repositories/file-view";
import {
  IndexCard,
  useRepositoryIndex,
} from "@/components/repositories/index-status";
import { SymbolBrowser } from "@/components/repositories/symbol-browser";
import type { IndexSummary, RepositoryIndex } from "@/lib/repository-client";
import {
  lineHash,
  MAX_LINE_CHARACTERS,
  parseLineHash,
  directionPieces,
  needsDirectionPieces,
  sourceHref,
  visibleLine,
  visibleText,
} from "@/lib/source-text";

/** IDX-001 UI: index status, symbol search and the source view (plan U01, refinement A8). */

const REPOSITORY = "22222222-2222-4222-8222-222222222222";
const SNAPSHOT = "44444444-4444-4444-8444-444444444444";
const INDEX = "66666666-6666-4666-8666-666666666666";

type Reply = { status: number; body?: unknown };
function mockFetch(route: (url: URL, init: RequestInit) => Reply | undefined) {
  const calls: { url: string; method: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init: RequestInit = {}) => {
      calls.push({ url: path, method: init.method ?? "GET" });
      const reply = route(new URL(path, "http://127.0.0.1"), init) ?? {
        status: 404,
        body: { error: { code: "not_found", message: "Not found." } },
      };
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}
beforeEach(async () => {
  window.location.hash = "";
  // Its event comes later, and would make the next test's page load once more.
  await new Promise((done) => setTimeout(done, 0));
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => vi.unstubAllGlobals());

const run = (overrides: Partial<IndexSummary> = {}): IndexSummary => ({
  id: INDEX,
  snapshotId: SNAPSHOT,
  indexerVersion: 1,
  status: "ready",
  phase: "done",
  filesTotal: 1_200,
  filesDone: 1_200,
  filesReused: 0,
  filesParsed: 1_000,
  filesPartial: 1,
  filesFallback: 199,
  symbolCount: 5_432,
  chunkCount: 3_000,
  attempt: 1,
  maxAttempts: 3,
  errorCode: null,
  requestedAt: "2026-12-24T00:00:00Z",
  startedAt: null,
  finishedAt: null,
  ...overrides,
});
const state = (overrides: Partial<RepositoryIndex> = {}): RepositoryIndex => ({
  snapshotId: SNAPSHOT,
  indexerVersion: 1,
  outdated: false,
  latest: run(),
  ready: run(),
  languages: [
    {
      grammar: "typescript",
      status: "parsed",
      reason: null,
      files: 999,
      symbols: 5_400,
    },
    {
      grammar: "typescript",
      status: "partial",
      reason: null,
      files: 1,
      symbols: 2,
    },
    { grammar: "go", status: "parsed", reason: null, files: 1, symbols: 30 },
    {
      grammar: null,
      status: "fallback",
      reason: "unsupported_language",
      files: 198,
      symbols: 0,
    },
    {
      grammar: "typescript",
      status: "fallback",
      reason: "memory_limit",
      files: 1,
      symbols: 0,
    },
  ],
  ...overrides,
});

function Card() {
  const index = useRepositoryIndex(REPOSITORY, SNAPSHOT);
  return <IndexCard repositoryId={REPOSITORY} state={index} />;
}

describe("index card", () => {
  it("summarises a finished index, honestly about what was not analysed", async () => {
    mockFetch(() => ({ status: 200, body: state() }));
    render(<Card />);
    expect(await screen.findByText("Ready")).toBeInTheDocument();
    expect(
      screen.getByText(/5,432 symbols in 1,001 of 1,200 files/),
    ).toBeInTheDocument();
    expect(screen.getByText("TypeScript").closest("li")).toHaveTextContent(
      "1,000 files, 5,402 symbols",
    );
    expect(screen.getByText("Go").closest("li")).toHaveTextContent(
      "1 file, 30 symbols",
    );
    expect(
      screen.getByText(/1 file has parts the parser did not understand/),
    ).toBeInTheDocument();
    expect(screen.getByText("199 files without symbols")).toBeInTheDocument();
    expect(screen.getByText("198: language not analysed")).toBeInTheDocument();
    expect(
      screen.getByText("1: analysis needed too much memory"),
    ).toBeInTheDocument();
  });

  it("shows progress, cancels, and announces the change of state once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let current = state({
        latest: run({ status: "running", phase: "indexing", filesDone: 300 }),
        ready: null,
      });
      const calls = mockFetch((url, init) => {
        if (
          init.method === "POST" &&
          url.pathname === `/api/indexes/${INDEX}/cancel`
        ) {
          current = state({
            latest: run({ status: "cancelled", filesDone: 300 }),
            ready: null,
          });
          return { status: 202, body: { status: "cancel_requested" } };
        }
        return { status: 200, body: current };
      });
      render(<Card />);
      const bar = await screen.findByRole("progressbar");
      expect(bar).toHaveAttribute("aria-valuenow", "25");
      expect(screen.getByText("300 of 1,200 files")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Cancel indexing" }));
      expect(
        await screen.findByText(/Indexing was cancelled/),
      ).toBeInTheDocument();
      // The announcement and the button follow in renders of their own.
      await waitFor(() => {
        expect(
          document.querySelector('[aria-live="polite"]'),
        ).toHaveTextContent("Code index: Cancelled.");
        expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
      });
      // A finished run is not polled.
      const before = calls.length;
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(calls).toHaveLength(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("explains a failure and keeps the earlier results in view", async () => {
    mockFetch(() => ({
      status: 200,
      body: state({
        latest: run({
          id: "x",
          status: "failed",
          errorCode: "parser_unavailable",
        }),
      }),
    }));
    render(<Card />);
    expect(await screen.findByText("Indexing failed")).toBeInTheDocument();
    expect(
      screen.getByText(
        /The parser could not be started\. The imported files are not affected\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/are of an earlier run and stay in use/),
    ).toBeInTheDocument();
  });

  it("says that an index is outdated, and what to do about it", async () => {
    let body = state({
      outdated: true,
      indexerVersion: 2,
      latest: run({ id: "x", status: "cancelled" }),
    });
    mockFetch(() => ({ status: 200, body }));
    const view = render(<Card />);
    expect(await screen.findByText("Outdated index")).toBeInTheDocument();
    expect(
      screen.getByText(/Choose \u201cTry again\u201d/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/until the new index is ready/)).toBeNull();
    view.unmount();
    body = state({
      outdated: true,
      latest: run({ id: "x", status: "running", phase: "indexing" }),
    });
    render(<Card />);
    expect(
      await screen.findByText(/A new index is being made/),
    ).toBeInTheDocument();
  });

  it("recovers when only the first request failed (review finding C-05)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let broken = true;
      mockFetch(() =>
        broken ? { status: 502, body: {} } : { status: 200, body: state() },
      );
      render(<Card />);
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      broken = false;
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(await screen.findByText("Ready")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      // And when a later one fails while an earlier answer is shown.
      fireEvent.click(screen.getByRole("button", { name: "Index again" }));
      broken = true;
      expect(await screen.findByRole("alert")).toBeInTheDocument();
      broken = false;
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("symbol search", () => {
  const symbol = (name: string, ordinal = 7) => ({
    name,
    qualifiedName: `Box.${name}`,
    kind: "method",
    signature: `${name}()`,
    exported: null,
    startLine: 10,
    endLine: 12,
    ordinal: 0,
    uncertain: false,
    file: { ordinal, path: "src/box.ts", status: "parsed" },
    language: "typescript",
  });

  it("marks approximate symbols, partial files and outdated results (C-01)", async () => {
    mockFetch(() => ({
      status: 200,
      body: {
        snapshotId: SNAPSHOT,
        outdated: true,
        symbols: [
          {
            ...symbol("broken", 1),
            uncertain: true,
            file: { ordinal: 1, path: "a.ts", status: "partial" },
          },
          {
            ...symbol("beside", 2),
            file: { ordinal: 2, path: "b.ts", status: "partial" },
          },
          symbol("fine", 3),
        ],
        nextCursor: null,
      },
    }));
    render(<SymbolBrowser repositoryId={REPOSITORY} indexId={INDEX} />);
    const item = async (name: string) =>
      (await screen.findByRole("link", { name })).closest("li")!;
    expect(await item("Box.broken")).toHaveTextContent(
      /Approximate.*lines, parent, kind and export flag may be wrong/,
    );
    expect(await item("Box.beside")).toHaveTextContent(
      "Parts of this file were not understood, so the lines are not guaranteed.",
    );
    expect(await item("Box.beside")).not.toHaveTextContent("Approximate");
    expect(await item("Box.fine")).not.toHaveTextContent(
      /pproximate|not under/,
    );
    expect(
      screen.getByText(/older version of the indexer/),
    ).toBeInTheDocument();
  });

  it("shows exactly what was found when declarations are alike (C-02)", async () => {
    const same = (ordinal: number) => ({ ...symbol("f"), ordinal });
    const other = { ...symbol("g"), ordinal: 2 };
    mockFetch((url) => ({
      status: 200,
      body: {
        snapshotId: SNAPSHOT,
        outdated: false,
        symbols: url.searchParams.get("q")
          ? [other]
          : [same(0), same(1), other],
        nextCursor: null,
      },
    }));
    render(<SymbolBrowser repositoryId={REPOSITORY} indexId={INDEX} />);
    const names = () =>
      within(screen.getByRole("list", { name: "Results" }))
        .getAllByRole("link")
        .map((link) => link.textContent);
    await screen.findByRole("list", { name: "Results" });
    for (let round = 0; round < 3; round += 1) {
      await waitFor(() => expect(names()).toEqual(["Box.f", "Box.f", "Box.g"]));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "g" },
      });
      await waitFor(() => expect(names()).toEqual(["Box.g"]));
      fireEvent.change(screen.getByLabelText("Name"), {
        target: { value: "" },
      });
    }
  });

  it("links every result to its lines in the exact snapshot, and pages", async () => {
    const calls = mockFetch((url) => ({
      status: 200,
      body: url.searchParams.get("cursor")
        ? {
            snapshotId: SNAPSHOT,
            symbols: [symbol("second", 8)],
            nextCursor: null,
          }
        : {
            snapshotId: SNAPSHOT,
            symbols: [symbol("first")],
            nextCursor: "abc",
          },
    }));
    render(<SymbolBrowser repositoryId={REPOSITORY} indexId={INDEX} />);
    const link = await screen.findByRole("link", { name: "Box.first" });
    expect(link).toHaveAttribute(
      "href",
      `/repositories/${REPOSITORY}/files/${SNAPSHOT}/7#L10-L12`,
    );
    const more = screen.getByRole("button", { name: "Load more symbols" });
    more.focus();
    fireEvent.click(more);
    // Still focused while it loads; then its place is taken by the first new result (C-09).
    expect(more).toHaveFocus();
    expect(more).toHaveAttribute("aria-disabled", "true");
    const second = await screen.findByRole("link", { name: "Box.second" });
    await waitFor(() => expect(second).toHaveFocus());
    expect(screen.getByRole("link", { name: "Box.first" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "se" },
    });
    fireEvent.change(screen.getByLabelText("Kind"), {
      target: { value: "method" },
    });
    await waitFor(() =>
      expect(calls.at(-1)!.url).toBe(
        `/api/repositories/${REPOSITORY}/symbols?q=se&kind=method`,
      ),
    );
  });

  it("says when nothing matches, and shows a refusal", async () => {
    let reply: Reply = {
      status: 200,
      body: { snapshotId: SNAPSHOT, symbols: [], nextCursor: null },
    };
    mockFetch(() => reply);
    render(<SymbolBrowser repositoryId={REPOSITORY} indexId={INDEX} />);
    expect(
      await screen.findByText("No symbol has a name that starts like this."),
    ).toBeInTheDocument();
    reply = {
      status: 409,
      body: { error: { code: "index_changed", message: "Search again." } },
    };
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Search again.");
  });
});

describe("source view", () => {
  const info = (overrides: object = {}) => ({
    snapshot: {
      id: SNAPSHOT,
      commitSha: "c".repeat(40),
      refName: "main",
      treeSha: null,
      publishedAt: null,
    },
    current: true,
    file: {
      ordinal: 7,
      path: "src/box.ts",
      language: "typescript",
      sizeBytes: 2_048,
      objectSha: "d".repeat(40),
    },
    ...overrides,
  });
  const analysis = {
    outdated: false,
    grammar: "typescript",
    status: "partial",
    reason: null,
    lineCount: 5_000,
    chunkCount: 1,
    symbolTotal: 9,
    moduleRefTotal: 1,
    symbols: [
      {
        ordinal: 0,
        parent: null,
        kind: "class",
        name: "Box",
        qualifiedName: "Box",
        signature: "class Box",
        exported: true,
        startLine: 3,
        endLine: 9,
        uncertain: true,
      },
      {
        ordinal: 1,
        parent: 0,
        kind: "method",
        name: "open",
        qualifiedName: "Box.open",
        signature: "open()",
        exported: null,
        startLine: 3_000,
        endLine: 3_002,
        uncertain: false,
      },
    ],
    moduleRefs: [
      {
        kind: "import",
        module: "./lid",
        names: [],
        isDefault: false,
        isNamespace: true,
        typeOnly: false,
        startLine: 1,
        endLine: 1,
      },
    ],
  };
  const open = () =>
    render(
      <FileView repositoryId={REPOSITORY} snapshotId={SNAPSHOT} ordinal={7} />,
    );
  /** A file of 5,000 numbered lines. */
  function serve(line = (at: number) => `line ${at}`, extra: object = {}) {
    return mockFetch((url) => {
      if (!url.pathname.endsWith("/content"))
        return { status: 200, body: { ...info(extra), analysis } };
      const from = Number(url.searchParams.get("from"));
      const to = Math.min(Number(url.searchParams.get("to")), 5_000);
      return {
        status: 200,
        body: {
          ...info(extra),
          content: {
            from,
            lines: Array.from({ length: Math.max(0, to - from + 1) }, (_, at) =>
              line(from + at),
            ),
            lineCount:
              Number(url.searchParams.get("to")) > 5_000 ? 5_000 : null,
            cut: false,
            replaced: false,
          },
        },
      };
    });
  }

  it("shows untrusted source as inert text with hidden characters visible", async () => {
    const hostile = [
      '<img src=x onerror="alert(1)"><script>alert(1)</script>',
      "if (admin\u202e\u2066) { // \u200bcheck\u2069",
      "tab\there\r",
      "javascript:alert(1)",
    ];
    serve((at) => hostile[(at - 1) % hostile.length]!);
    const { container } = open();
    const source = await screen.findByRole("region", { name: "Source code" });
    expect(container.querySelector("img, script, iframe")).toBeNull();
    const line = (at: number) =>
      document.getElementById(`L${at}`)!.querySelector("code")!.textContent;
    expect(line(1)).toBe(hostile[0]);
    expect(line(2)).toBe(
      "if (admin\\u{202e}\\u{2066}) { // \\u{200b}check\\u{2069}",
    );
    expect(line(3)).toBe("tab\there");
    expect(
      within(source).getAllByTitle("Hidden character").length,
    ).toBeGreaterThan(3);
    // Marked up to a number on the page, and written out everywhere.
    expect(line(998)).toBe(line(2));
    for (const link of within(source)
      .getAllByRole("link", { hidden: true })
      .slice(0, 20))
      expect(link.getAttribute("href")).toMatch(/^#L\d+$/u);
  });

  it("keeps a failed file request in view, and tries both again (C-04)", async () => {
    let broken = true;
    const good = serve();
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
      if (!broken) return inner(path, init);
      if (path.includes("/content")) {
        await new Promise((done) => setTimeout(done, 30));
        return inner(path, init);
      }
      return new Response("{}", {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    });
    open();
    expect(
      await screen.findByText("The file could not be shown"),
    ).toBeInTheDocument();
    await waitFor(() => expect(good).toHaveLength(1));
    await act(() => new Promise((done) => setTimeout(done, 60)));
    expect(screen.getByText("The file could not be shown")).toBeInTheDocument();
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("region", { name: "Source code" }),
    ).toBeInTheDocument();
  });

  it("does not present the lines of a damaged symbol as exact (C-01)", async () => {
    window.location.hash = "#L3-L9";
    serve();
    open();
    expect(await screen.findByText("Approximate lines")).toBeInTheDocument();
    const outline = screen.getByRole("navigation", { name: "Outline" });
    expect(
      within(outline).getByText(/class, exported, approximate/),
    ).toBeInTheDocument();
    const select = (hash: string) => {
      window.location.hash = hash;
      act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    };
    // One line of it is as doubtful as all of it.
    select("#L4");
    await waitFor(() =>
      expect(document.getElementById("L9")).not.toHaveAttribute(
        "data-selected",
      ),
    );
    expect(screen.getByText("Approximate lines")).toBeInTheDocument();
    // Another symbol of the damaged file is probably right, and still not guaranteed.
    select("#L3000-L3002");
    expect(await screen.findByText("Lines not guaranteed")).toBeInTheDocument();
    expect(screen.queryByText("Approximate lines")).toBeNull();
    expect(
      screen.getByText(/the symbol, import or export here may/),
    ).toBeInTheDocument();
  });

  it("does not present an import of a damaged file as exact either", async () => {
    window.location.hash = "#L1";
    let complete = { ...analysis, symbolTotal: 2 };
    mockFetch((url) =>
      url.pathname.endsWith("/content")
        ? {
            status: 200,
            body: {
              ...info(),
              content: {
                from: 1,
                lines: Array.from({ length: 30 }, (_, at) => `line ${at + 1}`),
                lineCount: 30,
                cut: false,
                replaced: false,
              },
            },
          }
        : { status: 200, body: { ...info(), analysis: complete } },
    );
    const view = open();
    expect(await screen.findByText("Lines not guaranteed")).toBeInTheDocument();
    // A line of nothing known is just a line.
    window.location.hash = "#L20";
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() =>
      expect(document.getElementById("L20")).toHaveAttribute("data-selected"),
    );
    expect(screen.queryByText("Lines not guaranteed")).toBeNull();
    view.unmount();
    // Unless the list of imports is not all of it.
    complete = { ...complete, moduleRefTotal: 2 };
    open();
    expect(await screen.findByText("Lines not guaranteed")).toBeInTheDocument();
  });

  it("forgets a failed jump once the reader is elsewhere", async () => {
    let broken = false;
    const calls = serve();
    const inner = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, init: RequestInit) =>
      broken && path.includes("/content")
        ? new Response("{}", { status: 502 })
        : inner(path, init),
    );
    open();
    await waitFor(() => expect(document.getElementById("L10")).not.toBeNull());
    const go = (hash: string) => {
      window.location.hash = hash;
      act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    };
    broken = true;
    go("#L4000");
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    broken = false;
    go("#L10");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(document.getElementById("L10")).toHaveAttribute("data-selected");
    expect(calls.some((call) => call.url.includes("from=3960"))).toBe(false);
  });

  it("finds a linked line behind long ones, or says that there is none (C-07)", async () => {
    window.location.hash = "#L60";
    const content = (
      from: number,
      count: number,
      lineCount: number | null,
    ) => ({
      status: 200,
      body: {
        ...info(),
        content: {
          from,
          lines: Array.from({ length: count }, (_, at) => `line ${from + at}`),
          lineCount,
          cut: false,
          replaced: false,
        },
      },
    });
    mockFetch((url) => {
      if (!url.pathname.endsWith("/content"))
        return { status: 200, body: { ...info(), analysis } };
      const from = Number(url.searchParams.get("from"));
      // Long lines: an answer is full after ten of them.
      if (from > 100) return content(from, 100 + 1 - Math.min(101, from), 100);
      return content(from, Math.min(10, 101 - from), from > 90 ? 100 : null);
    });
    open();
    await waitFor(() =>
      expect(document.getElementById("L60")).toHaveAttribute("data-selected"),
    );
    window.location.hash = "#L120";
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() => {
      expect(screen.getByText(/there is no line 120/)).toBeInTheDocument();
      expect(document.getElementById("L80")).not.toBeNull();
    });
    // Far past the end: the last lines, and the number of lines the file has.
    window.location.hash = "#L99999";
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() => {
      expect(screen.getByText(/there is no line 99,999/)).toBeInTheDocument();
      expect(document.getElementById("L1")).not.toBeNull();
    });
  });

  it("keeps saying which line was cut, and where the focus goes (C-08, C-09)", async () => {
    mockFetch((url) => {
      if (!url.pathname.endsWith("/content"))
        return { status: 200, body: { ...info(), analysis } };
      const first = url.searchParams.get("from") === "1";
      return {
        status: 200,
        body: {
          ...info({ current: first }),
          content: {
            from: first ? 1 : 2,
            lines: first ? ["long"] : ["second", "third"],
            lineCount: first ? null : 3,
            cut: first,
            replaced: false,
          },
        },
      };
    });
    open();
    const more = await screen.findByRole("button", { name: "Load more lines" });
    const line = (at: number) => document.getElementById(`L${at}`)!;
    expect(line(1)).toHaveTextContent("line too long to show in full");
    more.focus();
    fireEvent.click(more);
    expect(more).toHaveFocus();
    await waitFor(() => expect(line(3)).not.toBeNull());
    expect(line(1)).toHaveTextContent("line too long to show in full");
    expect(line(2)).not.toHaveTextContent("too long");
    await waitFor(() => expect(line(2).querySelector("a")).toHaveFocus());
    // The later answer also said that this is no longer the current import.
    expect(screen.getByText("Earlier import")).toBeInTheDocument();
  });

  it("states the revision, and warns when it is not the current one", async () => {
    serve(undefined, { current: false });
    open();
    expect(await screen.findByText("Earlier import")).toBeInTheDocument();
    expect(
      screen.getByText(`commit ${"c".repeat(12)} (main)`),
    ).toBeInTheDocument();
    expect(
      screen.getByText("This is not the current import"),
    ).toBeInTheDocument();
    expect(screen.getByText("5,000 lines")).toBeInTheDocument();
  });

  it("opens at the linked lines, follows the outline, and loads around them", async () => {
    window.location.hash = "#L2000-L2001";
    const calls = serve();
    open();
    await waitFor(() =>
      expect(document.getElementById("L2000")).not.toBeNull(),
    );
    expect(document.getElementById("L2000")).toHaveAttribute("data-selected");
    expect(document.getElementById("L2002")).not.toHaveAttribute(
      "data-selected",
    );
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(
      calls.some((call) => call.url.endsWith("/content?from=1960&to=2959")),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Load earlier lines" }));
    await waitFor(() => expect(document.getElementById("L960")).not.toBeNull());
    expect(document.getElementById("L2959")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Load more lines" }));
    await waitFor(() =>
      expect(document.getElementById("L3959")).not.toBeNull(),
    );
    const outline = screen.getByRole("navigation", { name: "Outline" });
    expect(within(outline).getByRole("link", { name: "open" })).toHaveAttribute(
      "href",
      "#L3000-L3002",
    );
    fireEvent.change(screen.getByLabelText("Go to line"), {
      target: { value: "4990" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    act(() => void window.dispatchEvent(new HashChangeEvent("hashchange")));
    await waitFor(() =>
      expect(document.getElementById("L4990")).toHaveAttribute("data-selected"),
    );
    expect(document.getElementById("L960")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Load more lines" }),
    ).toBeNull();
  });

  it("says that a revision is gone, and never shows another", async () => {
    const calls = mockFetch(() => ({
      status: 410,
      body: {
        error: {
          code: "snapshot_gone",
          message: "This link is to an earlier import.",
        },
      },
    }));
    open();
    expect(
      await screen.findByText("This revision is no longer stored"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Source code" })).toBeNull();
    expect(calls.every((call) => call.url.includes(SNAPSHOT))).toBe(true);
    expect(screen.getByRole("link", { name: "Repository" })).toHaveAttribute(
      "href",
      `/repositories/${REPOSITORY}`,
    );
  });

  it("explains an outline that is missing, cut or incomplete", async () => {
    serve();
    const view = open();
    expect(
      await screen.findByText(/Symbols may be missing/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Showing 2 of 9 declarations."),
    ).toBeInTheDocument();
    view.unmount();
    mockFetch((url) =>
      url.pathname.endsWith("/content")
        ? {
            status: 200,
            body: {
              ...info(),
              content: {
                from: 1,
                lines: [],
                lineCount: 0,
                cut: false,
                replaced: false,
              },
            },
          }
        : {
            status: 200,
            body: {
              ...info(),
              analysis: {
                ...analysis,
                status: "fallback",
                reason: "timeout",
                symbols: [],
                moduleRefs: [],
                symbolTotal: 0,
                moduleRefTotal: 0,
                lineCount: 0,
              },
            },
          },
    );
    open();
    expect(
      await screen.findByText("No outline: analysis took too long."),
    ).toBeInTheDocument();
    expect(await screen.findByText("The file is empty.")).toBeInTheDocument();
  });
});

describe("source links and text", () => {
  it("reads and writes line fragments strictly", () => {
    expect(parseLineHash("#L5")).toEqual({ from: 5, to: 5 });
    expect(parseLineHash("#L9-L5")).toEqual({ from: 5, to: 9 });
    for (const bad of [
      "",
      "#",
      "#L0",
      "#L05",
      "#L1-",
      "#L1-5",
      "#L1-L2x",
      "#x",
      "#L9999999999",
    ])
      expect(parseLineHash(bad)).toBeNull();
    expect(lineHash({ from: 2, to: 2 })).toBe("#L2");
    expect(
      sourceHref({
        repositoryId: "r",
        snapshotId: "s",
        ordinal: 0,
        lines: { from: 1, to: 3 },
      }),
    ).toBe("/repositories/r/files/s/0#L1-L3");
  });

  it("shows every hidden character and leaves ordinary text alone", () => {
    expect(visibleText("naïve 日本語 🎉\t{}")).toBe("naïve 日本語 🎉\t{}");
    expect(visibleText("a\u0000b\u2028c\ufeffd\u{e0041}e")).toBe(
      "a\\u{0}b\\u{2028}c\\u{feff}d\\u{e0041}e",
    );
  });
});

describe("hidden characters (review findings C-03, C-06)", () => {
  it("escapes everything Unicode says is not shown, and look-alike spaces", () => {
    for (const code of [
      0x00, 0x1b, 0x85, 0xa0, 0xad, 0x34f, 0x61c, 0x180b, 0x180e, 0x2003,
      0x200b, 0x200d, 0x2028, 0x202e, 0x2066, 0x2800, 0x3164, 0xfe00, 0xfe0f,
      0xfeff, 0xfff9, 0xfffc, 0x13430, 0x16fe4, 0x1d159, 0x1bca0, 0x1d173,
      0xe0001, 0xe0100,
    ])
      expect(visibleText(`a${String.fromCodePoint(code)}b`)).toBe(
        `a\\u{${code.toString(16)}}b`,
      );
    for (const plain of [
      "a\tb",
      "日本\u3000語",
      "e\u0301",
      "\u2764\ufe0f",
      "नमस्ते",
    ])
      expect(visibleText(plain)).toBe(plain);
    expect(visibleText("a\ufe01\ufe02\ufe0f")).toBe(
      "a\\u{fe01}\\u{fe02}\\u{fe0f}",
    );
  });

  it("shows any line in few pieces and bounded text", () => {
    const { parts: run } = visibleLine(`a${"\u200b".repeat(170_000)}b`);
    expect(run).toHaveLength(3);
    expect(run[1]!.text).toMatch(/\(169,984 more hidden characters\)$/u);
    const mixed = visibleLine(`${"a\u200b".repeat(66_700)}evil()`);
    expect(mixed.parts).toHaveLength(1);
    expect(mixed.parts[0]!.text).toMatch(/^(?:a\\u\{200b\})+a?$/u);
    expect(mixed.parts[0]!.text.length).toBeLessThanOrEqual(
      MAX_LINE_CHARACTERS,
    );
    // Shortened, and said so.
    expect(mixed.cut).toBe(true);
    expect(visibleLine("a\u200b".repeat(1_000)).cut).toBe(false);
    expect(visibleLine("a".repeat(MAX_LINE_CHARACTERS + 1)).cut).toBe(true);
  });

  it("shows long lines with changing directions in pieces", () => {
    const needs = (line: string) =>
      needsDirectionPieces(visibleLine(line).parts);
    expect(needs("\u05d01".repeat(100))).toBe(false);
    expect(needs("a1".repeat(100_000))).toBe(false);
    // The first and last characters that browsers draw from right to left, block by block.
    for (const code of [
      0x590, 0x5d0, 0x627, 0x8ff, 0xfb1d, 0xfdff, 0xfe70, 0xfefc, 0xfefd,
      0x10800, 0x10fff, 0x1e800, 0x1efff,
    ])
      expect(needs(`${String.fromCodePoint(code)}1`.repeat(5_000))).toBe(true);
    // Also when hidden characters split the line into short parts.
    expect(needs(`${"\u05d01".repeat(999)}\u200b`.repeat(99))).toBe(true);
    expect(needs(`${"a".repeat(3_000)}\u200b\u05d0`)).toBe(true);
    const text = `${"\u05d01".repeat(5_000)}${"\u{1e900}".repeat(5_000)}`;
    const pieces = directionPieces(text);
    expect(pieces.join("")).toBe(text);
    expect(pieces.every((piece) => piece.length <= 1_001)).toBe(true);
    expect(pieces.some((piece) => /\p{Surrogate}/u.test(piece))).toBe(false);
  });

  it("marks hidden characters up to a number per page", async () => {
    mockFetch((url) => ({
      status: 200,
      body: url.pathname.endsWith("/content")
        ? {
            current: true,
            content: {
              from: 1,
              lines: Array.from({ length: 400 }, () => "a\u200b".repeat(10)),
              lineCount: 400,
              cut: false,
              replaced: false,
            },
          }
        : {
            snapshot: {
              id: SNAPSHOT,
              commitSha: null,
              refName: null,
              treeSha: null,
            },
            current: true,
            file: { ordinal: 7, path: "a", sizeBytes: 1 },
            analysis: null,
          },
    }));
    render(
      <FileView repositoryId={REPOSITORY} snapshotId={SNAPSHOT} ordinal={7} />,
    );
    await screen.findByRole("region", { name: "Source code" });
    expect(document.querySelectorAll("mark").length).toBeLessThanOrEqual(2_000);
    expect(document.querySelectorAll("mark").length).toBeGreaterThan(1_900);
    expect(document.getElementById("L400")!.textContent).toBe(
      `400${"a\\u{200b}".repeat(10)}`,
    );
  });
});
