"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  LoadButton,
  useFocusAfterLoad,
} from "@/components/repositories/load-button";
import {
  FALLBACK_LABELS,
  formatBytes,
  GRAMMAR_LABELS,
  indexClient,
  OUTDATED_NOTICE,
  PARTIAL_NOTICE,
  RepositoryRequestError,
  type FileAnalysis,
  type SnapshotFileInfo,
} from "@/lib/repository-client";
import {
  directionPieces,
  lineHash,
  needsDirectionPieces,
  parseLineHash,
  visibleLine,
  visibleText,
  type LineRange,
  type TextPart,
} from "@/lib/source-text";

/** Lines fetched at a time, and kept above a line that a link points to. */
const PAGE_LINES = 1_000;
const LINES_ABOVE = 40;

type Target = { repositoryId: string; snapshotId: string; ordinal: number };
type Source = {
  from: number;
  lines: string[];
  /** Whether the file goes on after the last loaded line. */
  more: boolean;
  /** Numbers of lines that were cut because they are too long to send. */
  cut: number[];
  replaced: boolean;
  /** Lines of the whole file, once its end was reached. */
  lineCount: number | null;
};
type Failure = { gone: boolean; message: string };

const failure = (error: unknown): Failure => ({
  gone:
    error instanceof RepositoryRequestError && error.code === "snapshot_gone",
  message:
    error instanceof RepositoryRequestError
      ? error.message
      : "The request could not be completed.",
});

/** One file of one snapshot: outline and numbered source, as plain text. */
export function FileView(target: Target) {
  const { repositoryId, snapshotId, ordinal } = target;
  const [info, setInfo] = React.useState<
    (SnapshotFileInfo & { analysis: FileAnalysis | null }) | null
  >(null);
  const [source, setSource] = React.useState<Source | null>(null);
  const [selected, setSelected] = React.useState<LineRange | null>(null);
  // Apart, so that one request that succeeds cannot hide that the other one failed.
  const [fileError, setFileError] = React.useState<Failure | null>(null);
  const [contentError, setContentError] = React.useState<Failure | null>(null);
  /** Counts "Try again": each one asks for the file and its lines once more. */
  const [attempt, setAttempt] = React.useState(0);
  /** A linked line that the file does not have. */
  const [missing, setMissing] = React.useState<number | null>(null);
  const [loading, setLoading] = React.useState(true);
  /** The line to bring into view once it is on the page. */
  const [scrollTo, setScrollTo] = React.useState<number | null>(null);
  const inFlight = React.useRef<AbortController | null>(null);
  /** The request in flight is going to replace the lines on the page. */
  const replacing = React.useRef(false);
  /** Repeats the last request for lines that failed. */
  const repeat = React.useRef<(() => void) | null>(null);
  const focus = useFocusAfterLoad();
  React.useLayoutEffect(() => focus.settle(), [source, focus]);
  const pageFocus = useFocusAfterLoad();
  React.useLayoutEffect(() => pageFocus.settle(), [info, pageFocus]);

  const load = React.useCallback(
    async (
      wanted: LineRange,
      join: "replace" | "before" | "after",
      /** The line to be shown: asked for by itself when the lines above fill the answer. */
      target?: number,
    ) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      replacing.current = join === "replace";
      setLoading(true);
      try {
        const get = (range: LineRange) =>
          indexClient.getContent(
            repositoryId,
            snapshotId,
            ordinal,
            range,
            controller.signal,
          );
        let answer = await get(wanted);
        const holds = (line: number) =>
          line < answer.content.from + answer.content.lines.length;
        if (
          target !== undefined &&
          target > wanted.from &&
          !holds(target) &&
          answer.content.lineCount === null
        ) {
          const own = await get({ from: target, to: target + PAGE_LINES - 1 });
          // Without that line, the ones before it are still worth showing.
          if (own.content.lines.length > 0) answer = own;
        }
        const total = answer.content.lineCount;
        if (total && answer.content.lines.length === 0 && target !== undefined)
          // Far past the end: the last lines instead, and one more to see that they are.
          answer = await get({
            from: Math.max(1, total - PAGE_LINES + 1),
            to: total + 1,
          });
        if (controller.signal.aborted) return;
        const { content, current } = answer;
        if (target !== undefined)
          setMissing(target === 1 || holds(target) ? null : target);
        setInfo((known) =>
          known && known.current !== current ? { ...known, current } : known,
        );
        // Fewer lines than asked for: the end of the file, or an answer at its size limit.
        const next: Source = {
          from: content.from,
          lines: content.lines,
          more: content.lineCount === null,
          cut: content.cut ? [content.from + content.lines.length - 1] : [],
          replaced: content.replaced,
          lineCount: content.lineCount,
        };
        setSource((current) => {
          if (!current || join === "replace") return next;
          const replaced = current.replaced || next.replaced;
          if (join === "after")
            return {
              ...next,
              from: current.from,
              lines: [...current.lines, ...next.lines],
              cut: [...current.cut, ...next.cut],
              replaced,
            };
          // A size-limited answer may stop short of the lines already shown.
          return next.from + next.lines.length < current.from
            ? next
            : {
                ...current,
                from: next.from,
                lines: [
                  ...next.lines.slice(0, current.from - next.from),
                  ...current.lines,
                ],
                cut: [...next.cut, ...current.cut],
                replaced,
              };
        });
        setContentError(null);
        repeat.current = null;
      } catch (caught) {
        if (controller.signal.aborted) return;
        repeat.current = () => void load(wanted, join, target);
        setContentError(failure(caught));
      } finally {
        if (inFlight.current === controller) {
          inFlight.current = null;
          setLoading(false);
        }
      }
    },
    [repositoryId, snapshotId, ordinal],
  );

  React.useEffect(() => {
    const controller = new AbortController();
    indexClient
      .getFile(repositoryId, snapshotId, ordinal, controller.signal)
      .then((loaded) => {
        setInfo(loaded);
        setFileError(null);
      })
      .catch((caught: unknown) => {
        if (!controller.signal.aborted) setFileError(failure(caught));
      });
    return () => controller.abort();
  }, [repositoryId, snapshotId, ordinal, attempt]);

  const loaded = React.useRef<Source | null>(null);
  React.useEffect(() => {
    loaded.current = source;
  }, [source]);

  /** Shows the lines the address points to, loading them when they are not there yet. */
  const follow = React.useCallback(() => {
    const range = parseLineHash(window.location.hash);
    setSelected(range);
    const line = range?.from ?? 1;
    const current = loaded.current;
    setMissing(null);
    if (range) setScrollTo(line);
    if (
      current &&
      line >= current.from &&
      line < current.from + current.lines.length
    ) {
      // What is still on its way for another line must not take this one off the page.
      if (replacing.current) {
        inFlight.current?.abort();
        // Nor can one that failed be asked for again: the reader has gone elsewhere.
        repeat.current = null;
        setContentError(null);
      }
      return;
    }
    const from = Math.max(1, line - LINES_ABOVE);
    void load({ from, to: from + PAGE_LINES - 1 }, "replace", line);
  }, [load]);
  React.useEffect(() => {
    follow();
    window.addEventListener("hashchange", follow);
    return () => {
      window.removeEventListener("hashchange", follow);
      inFlight.current?.abort();
    };
  }, [follow, attempt]);

  React.useEffect(() => {
    if (scrollTo === null || !source) return;
    const element = document.getElementById(`L${scrollTo}`);
    if (!element) return;
    element.scrollIntoView({ block: "center" });
    setScrollTo(null);
  }, [scrollTo, source]);

  const back = (
    <Link
      href={`/repositories/${repositoryId}`}
      className="inline-flex items-center gap-1 text-[13px] font-medium text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" /> Repository
    </Link>
  );

  const error = contentError?.gone ? contentError : fileError;
  if (error && (error.gone || !info))
    return (
      <div className="space-y-4">
        {back}
        <h1 className="sr-only">Source file</h1>
        <Alert variant={error.gone ? "neutral" : "destructive"} role="alert">
          <AlertTitle>
            {error.gone
              ? "This revision is no longer stored"
              : "The file could not be shown"}
          </AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
        {error.gone ? null : (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              pageFocus.expect(() => document.getElementById("file-heading"));
              setAttempt((count) => count + 1);
            }}
          >
            Try again
          </Button>
        )}
      </div>
    );
  if (!info)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading
        file…
      </p>
    );

  const { file, snapshot, analysis } = info;
  const notice = selected && rangeNotice(selected, analysis);
  const lineCount = analysis?.lineCount ?? source?.lineCount ?? null;
  const revision = snapshot.commitSha
    ? `commit ${snapshot.commitSha.slice(0, 12)}${snapshot.refName ? ` (${snapshot.refName})` : ""}`
    : `source snapshot ${(snapshot.treeSha ?? snapshot.id).slice(0, 12)}`;

  return (
    <div className="space-y-6">
      {back}
      <section aria-labelledby="file-heading" className="space-y-2">
        <h1
          id="file-heading"
          tabIndex={-1}
          className="font-mono text-[18px] font-semibold tracking-tight break-all text-foreground"
        >
          {file.path}
        </h1>
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          <Badge variant={info.current ? "secondary" : "warning"}>
            {info.current ? "Current import" : "Earlier import"}
          </Badge>
          <span className="font-mono">{revision}</span>
          <span>{formatBytes(file.sizeBytes)}</span>
          {lineCount !== null ? (
            <span>
              {lineCount.toLocaleString("en-US")}{" "}
              {lineCount === 1 ? "line" : "lines"}
            </span>
          ) : null}
          {analysis?.grammar && analysis.status !== "fallback" ? (
            <span>{GRAMMAR_LABELS[analysis.grammar] ?? analysis.grammar}</span>
          ) : null}
        </div>
      </section>
      {!info.current ? (
        <Alert variant="warning" role="status">
          <AlertTitle>This is not the current import</AlertTitle>
          <AlertDescription>
            The repository was imported again since. This page still shows the
            earlier revision, until it is removed.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid items-start gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <Outline analysis={analysis} />
        <Card className="min-w-0">
          <CardHeader className="flex-row flex-wrap items-end justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>Source</CardTitle>
              <CardDescription>
                Shown as text. Hidden characters appear as escapes.
              </CardDescription>
            </div>
            <GoToLine lineCount={lineCount} />
          </CardHeader>
          <CardContent className="space-y-3">
            {contentError ? (
              <div className="space-y-2">
                <Alert variant="destructive" role="alert">
                  <AlertDescription>{contentError.message}</AlertDescription>
                </Alert>
                <LoadButton
                  loading={loading}
                  onLoad={() => {
                    focus.expect(() =>
                      document.querySelector<HTMLElement>("#source-lines"),
                    );
                    repeat.current?.();
                  }}
                >
                  Try again
                </LoadButton>
              </div>
            ) : null}
            {notice ? (
              <Alert
                variant={notice === "approximate" ? "warning" : "info"}
                role="status"
              >
                <AlertTitle>
                  {notice === "approximate"
                    ? "Approximate lines"
                    : "Lines not guaranteed"}
                </AlertTitle>
                <AlertDescription>
                  {notice === "approximate"
                    ? "A syntax error lies inside the symbol here. It may start or end elsewhere than shown."
                    : "This file has syntax errors elsewhere, so the symbol, import or export here may start or end elsewhere than shown."}
                </AlertDescription>
              </Alert>
            ) : null}
            {missing !== null && !loading ? (
              <Alert variant="info" role="status">
                <AlertDescription>
                  The file has fewer lines than this link points to: there is no
                  line {missing.toLocaleString("en-US")}.
                </AlertDescription>
              </Alert>
            ) : null}
            {source?.replaced ? (
              <Alert variant="info" role="status">
                <AlertDescription>
                  This file is not valid UTF-8. Unknown bytes are shown as
                  &#xfffd;.
                </AlertDescription>
              </Alert>
            ) : null}
            {source && source.from > 1 ? (
              <LoadButton
                loading={loading}
                onLoad={() => {
                  const from = Math.max(1, source.from - PAGE_LINES);
                  focus.expect(() => lineLink(from));
                  void load({ from, to: source.from - 1 }, "before");
                }}
              >
                Load earlier lines
              </LoadButton>
            ) : null}
            {source?.lines.length ? (
              <SourceLinesView source={source} selected={selected} />
            ) : null}
            {source?.lines.length === 0 && !loading && missing === null ? (
              <p className="text-[13px] text-muted-foreground">
                The file is empty.
              </p>
            ) : null}
            <div className="flex items-center gap-3">
              {source?.more && source.lines.length > 0 ? (
                <LoadButton
                  loading={loading}
                  onLoad={() => {
                    const from = source.from + source.lines.length;
                    focus.expect(() => lineLink(from) ?? lineLink(from - 1));
                    void load({ from, to: from + PAGE_LINES - 1 }, "after");
                  }}
                >
                  Load more lines
                </LoadButton>
              ) : null}
              <span role="status" className="text-xs text-muted-foreground">
                {loading ? "Loading lines…" : ""}
              </span>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/**
 * What to say about selected lines in a file with syntax errors, where no range of a symbol,
 * import or export is guaranteed. The smallest symbol around the lines counts, or any that
 * they cut across.
 */
function rangeNotice(
  { from, to }: LineRange,
  analysis: FileAnalysis | null,
): "approximate" | "not guaranteed" | null {
  if (analysis?.status !== "partial") return null;
  const around = analysis.symbols
    .filter((symbol) => symbol.startLine <= from && symbol.endLine >= to)
    .sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine));
  const uncertain = around[0]
    ? around[0].uncertain
    : analysis.symbols.some(
        (symbol) =>
          symbol.uncertain && symbol.startLine <= to && symbol.endLine >= from,
      );
  if (uncertain) return "approximate";
  // Lines of nothing known are just lines, unless the outline is not all of it.
  return around[0] ||
    analysis.symbols.length < analysis.symbolTotal ||
    analysis.moduleRefs.length < analysis.moduleRefTotal ||
    analysis.moduleRefs.some(
      (item) => item.startLine <= to && item.endLine >= from,
    )
    ? "not guaranteed"
    : null;
}

const lineLink = (line: number) =>
  document.getElementById(`L${line}`)?.querySelector("a") ?? null;

/** Marked hidden characters on the page; later ones are still written out, but not marked. */
const MAX_MARKS = 2_000;

const SourceLinesView = React.memo(function SourceLinesView({
  source,
  selected,
}: {
  source: Source;
  selected: LineRange | null;
}) {
  const lines = React.useMemo(() => {
    let marks = 0;
    return source.lines.map((line) => {
      // The carriage return of a Windows line end is not worth showing on every line.
      const { parts, cut } = visibleLine(
        line.endsWith("\r") ? line.slice(0, -1) : line,
      );
      marks += parts.filter((part) => part.hidden).length;
      return {
        cut,
        parts:
          marks <= MAX_MARKS
            ? parts
            : [
                {
                  text: parts.map((part) => part.text).join(""),
                  hidden: false,
                },
              ],
      };
    });
  }, [source.lines]);
  return (
    <div
      id="source-lines"
      role="region"
      aria-label="Source code"
      // Scrollable, so it must be reachable by keyboard.
      tabIndex={0}
      className="max-h-[70vh] overflow-auto rounded-md border border-border bg-card font-mono text-xs leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="w-max min-w-full py-2">
        {lines.map(({ parts, cut }, at) => {
          const number = source.from + at;
          const marked =
            selected !== null &&
            number >= selected.from &&
            number <= selected.to;
          return (
            <div
              key={number}
              id={`L${number}`}
              data-selected={marked || undefined}
              className={marked ? "flex bg-accent" : "flex"}
            >
              <a
                href={`#L${number}`}
                // One tab stop per line would trap keyboard users: "Go to line" does this.
                tabIndex={-1}
                aria-label={`Line ${number}`}
                className="w-14 shrink-0 pr-3 text-right tabular-nums text-muted-foreground select-none hover:text-foreground"
              >
                {number}
              </a>
              <code className="pr-4 whitespace-pre text-foreground [tab-size:4]">
                <SourceText parts={parts} />
                {cut || source.cut.includes(number) ? (
                  <span className="ml-1 rounded-sm bg-warning-surface px-1 text-warning-foreground select-none">
                    line too long to show in full
                  </span>
                ) : null}
              </code>
            </div>
          );
        })}
      </div>
    </div>
  );
});

function SourceText({ parts }: { parts: readonly TextPart[] }) {
  const inPieces = needsDirectionPieces(parts);
  return parts.map((part, at) =>
    part.hidden ? (
      <mark
        key={at}
        title="Hidden character"
        className="rounded-sm bg-warning-surface px-0.5 text-warning-foreground"
      >
        {part.text}
      </mark>
    ) : (
      <React.Fragment key={at}>
        {inPieces
          ? directionPieces(part.text).map((piece, index) => (
              <span
                key={index}
                className="[direction:ltr] [unicode-bidi:isolate-override]"
              >
                {piece}
              </span>
            ))
          : part.text}
      </React.Fragment>
    ),
  );
}

function GoToLine({ lineCount }: { lineCount: number | null }) {
  const [value, setValue] = React.useState("");
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const line = Number(value);
        if (!Number.isSafeInteger(line) || line < 1) return;
        const hash = lineHash({ from: line, to: line });
        // The same address again changes nothing by itself, but the page may have moved on.
        if (window.location.hash === hash)
          window.dispatchEvent(new HashChangeEvent("hashchange"));
        else window.location.hash = hash;
      }}
    >
      <div className="space-y-1.5">
        <label
          htmlFor="go-to-line"
          className="text-xs font-medium text-muted-foreground"
        >
          Go to line
        </label>
        <input
          id="go-to-line"
          type="number"
          min={1}
          max={lineCount || undefined}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          className="block h-8 w-24 rounded-md border border-input bg-background px-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
      </div>
      <Button type="submit" variant="outline" size="sm">
        Go
      </Button>
    </form>
  );
}

const MAX_INDENT = 6;

function Outline({ analysis }: { analysis: FileAnalysis | null }) {
  const depths = React.useMemo(() => {
    const result = new Map<number, number>();
    for (const symbol of analysis?.symbols ?? [])
      result.set(
        symbol.ordinal,
        symbol.parent === null ? 0 : (result.get(symbol.parent) ?? 0) + 1,
      );
    return result;
  }, [analysis]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Outline</CardTitle>
        {analysis?.status === "partial" ? (
          <CardDescription>
            Parts of this file were not understood. {PARTIAL_NOTICE}
          </CardDescription>
        ) : null}
        {analysis?.outdated ? (
          <CardDescription>{OUTDATED_NOTICE}</CardDescription>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4 text-[13px]">
        {!analysis ? (
          <p className="text-muted-foreground">
            This import has not been indexed yet.
          </p>
        ) : analysis.status === "fallback" ? (
          <p className="text-muted-foreground">
            No outline:{" "}
            {FALLBACK_LABELS[analysis.reason ?? ""] ?? analysis.reason}.
          </p>
        ) : analysis.symbols.length === 0 ? (
          <p className="text-muted-foreground">No declarations.</p>
        ) : (
          <nav aria-label="Outline">
            <ul className="max-h-[50vh] space-y-1 overflow-auto">
              {analysis.symbols.map((symbol) => (
                <li
                  key={symbol.ordinal}
                  style={{
                    paddingLeft: `${Math.min(depths.get(symbol.ordinal) ?? 0, MAX_INDENT) * 0.75}rem`,
                  }}
                >
                  <a
                    href={lineHash({
                      from: symbol.startLine,
                      to: symbol.endLine,
                    })}
                    title={visibleText(symbol.signature)}
                    className="font-mono text-xs break-all text-primary-text hover:underline"
                  >
                    {visibleText(symbol.name)}
                  </a>{" "}
                  <span className="text-xs text-muted-foreground">
                    {symbol.kind}
                    {symbol.exported ? ", exported" : ""}
                    {symbol.uncertain ? ", approximate" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </nav>
        )}
        {analysis && analysis.symbols.length < analysis.symbolTotal ? (
          <p className="text-xs text-muted-foreground">
            Showing {analysis.symbols.length.toLocaleString("en-US")} of{" "}
            {analysis.symbolTotal.toLocaleString("en-US")} declarations.
          </p>
        ) : null}
        {analysis?.moduleRefs.length ? (
          <ModuleRefs analysis={analysis} />
        ) : null}
      </CardContent>
    </Card>
  );
}

function ModuleRefs({ analysis }: { analysis: FileAnalysis }) {
  const groups = [
    ["Imports", analysis.moduleRefs.filter((ref) => ref.kind === "import")],
    ["Exports", analysis.moduleRefs.filter((ref) => ref.kind !== "import")],
  ] as const;
  return (
    <>
      {groups.map(([title, refs]) =>
        refs.length ? (
          <details key={title}>
            <summary className="cursor-pointer font-medium text-foreground">
              {title} ({refs.length.toLocaleString("en-US")})
            </summary>
            <ul className="mt-2 max-h-60 space-y-1 overflow-auto">
              {refs.map((ref, at) => (
                <li key={at} className="font-mono text-xs break-all">
                  <a
                    href={lineHash({ from: ref.startLine, to: ref.endLine })}
                    className="text-primary-text hover:underline"
                  >
                    {visibleText(
                      ref.module ??
                        (ref.names.map(({ name }) => name).join(", ") ||
                          "export"),
                    )}
                  </a>
                </li>
              ))}
            </ul>
          </details>
        ) : null,
      )}
      {analysis.moduleRefs.length < analysis.moduleRefTotal ? (
        <p className="text-xs text-muted-foreground">
          Showing {analysis.moduleRefs.length.toLocaleString("en-US")} of{" "}
          {analysis.moduleRefTotal.toLocaleString("en-US")} imports and exports.
        </p>
      ) : null}
    </>
  );
}
