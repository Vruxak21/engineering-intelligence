"use client";

import * as React from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
  GRAMMAR_LABELS,
  indexClient,
  OUTDATED_NOTICE,
  RepositoryRequestError,
  SYMBOL_KINDS,
  type SymbolResult,
} from "@/lib/repository-client";
import { sourceHref, visibleText } from "@/lib/source-text";

const SEARCH_DELAY_MS = 250;
const SELECT =
  "block h-9 rounded-md border border-input bg-card px-2 text-[13px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LABEL = "text-xs font-medium text-muted-foreground";

type Page = {
  snapshotId: string;
  outdated: boolean;
  symbols: SymbolResult[];
  nextCursor: string | null;
};

/** Finds symbols of the current import by name. `indexId` restarts it for a new index. */
export function SymbolBrowser({
  repositoryId,
  indexId,
}: {
  repositoryId: string;
  indexId: string;
}) {
  const [text, setText] = React.useState("");
  const [kind, setKind] = React.useState("");
  const [language, setLanguage] = React.useState("");
  const [page, setPage] = React.useState<Page | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const inFlight = React.useRef<AbortController | null>(null);
  const results = React.useRef<HTMLUListElement | null>(null);
  const focus = useFocusAfterLoad();
  React.useLayoutEffect(() => focus.settle(), [page, focus]);

  const search = React.useCallback(
    async (cursor?: string) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      setLoading(true);
      try {
        const result = await indexClient.searchSymbols(
          repositoryId,
          { q: text.trim(), kind, language, cursor },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setPage((current) =>
          cursor && current
            ? { ...result, symbols: [...current.symbols, ...result.symbols] }
            : result,
        );
        setError(null);
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(
          caught instanceof RepositoryRequestError
            ? caught.message
            : "The request could not be completed.",
        );
      } finally {
        if (inFlight.current === controller) {
          inFlight.current = null;
          setLoading(false);
        }
      }
    },
    [repositoryId, text, kind, language],
  );

  React.useEffect(() => {
    const timer = window.setTimeout(() => void search(), SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      inFlight.current?.abort();
    };
  }, [search, indexId]);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Symbols</CardTitle>
        <CardDescription>
          Functions, classes, types and other declarations. Search by the start
          of a name.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          role="search"
          aria-label="Symbols"
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void search();
          }}
        >
          <div className="min-w-48 flex-1 space-y-1.5">
            <label htmlFor="symbol-name" className={LABEL}>
              Name
            </label>
            <input
              id="symbol-name"
              type="search"
              value={text}
              maxLength={200}
              spellCheck={false}
              autoComplete="off"
              onChange={(event) => setText(event.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="symbol-kind" className={LABEL}>
              Kind
            </label>
            <select
              id="symbol-kind"
              value={kind}
              onChange={(event) => setKind(event.target.value)}
              className={SELECT}
            >
              <option value="">All kinds</option>
              {SYMBOL_KINDS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="symbol-language" className={LABEL}>
              Language
            </label>
            <select
              id="symbol-language"
              value={language}
              onChange={(event) => setLanguage(event.target.value)}
              className={SELECT}
            >
              <option value="">All languages</option>
              {Object.entries(GRAMMAR_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </form>
        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {page?.outdated ? (
          <p className="text-[13px] text-muted-foreground">{OUTDATED_NOTICE}</p>
        ) : null}
        {page?.symbols.length ? (
          <ul
            ref={results}
            aria-label="Results"
            className="divide-y divide-border rounded-md border border-border"
          >
            {page.symbols.map((symbol) => (
              <li
                key={`${symbol.file.ordinal}:${symbol.ordinal}`}
                className="space-y-0.5 px-3 py-2 text-[13px]"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Link
                    href={sourceHref({
                      repositoryId,
                      snapshotId: page.snapshotId,
                      ordinal: symbol.file.ordinal,
                      lines: { from: symbol.startLine, to: symbol.endLine },
                    })}
                    className="font-mono font-medium break-all text-primary-text hover:underline"
                  >
                    {visibleText(symbol.qualifiedName)}
                  </Link>
                  <Badge variant="outline">{symbol.kind}</Badge>
                  {symbol.uncertain ? (
                    <Badge variant="warning">Approximate</Badge>
                  ) : null}
                </div>
                <p className="font-mono text-xs break-all text-muted-foreground">
                  {symbol.file.path}:{symbol.startLine}
                </p>
                {symbol.uncertain ? (
                  <p className="text-xs text-muted-foreground">
                    A syntax error lies inside. The lines, parent, kind and
                    export flag may be wrong.
                  </p>
                ) : symbol.file.status === "partial" ? (
                  <p className="text-xs text-muted-foreground">
                    Parts of this file were not understood, so the lines are not
                    guaranteed.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex items-center gap-3">
          {page?.nextCursor ? (
            <LoadButton
              loading={loading}
              onLoad={() => {
                const shown = page.symbols.length;
                focus.expect(
                  () =>
                    results.current?.children[shown]?.querySelector("a") ??
                    null,
                );
                void search(page.nextCursor!);
              }}
            >
              Load more symbols
            </LoadButton>
          ) : null}
          <span
            role="status"
            className="flex items-center gap-2 text-xs text-muted-foreground"
          >
            {loading ? (
              <>
                <Loader2
                  className="h-3.5 w-3.5 animate-spin"
                  aria-hidden="true"
                />{" "}
                Searching…
              </>
            ) : page ? (
              page.symbols.length ? (
                `Showing ${page.symbols.length.toLocaleString("en-US")}${page.nextCursor ? " of more" : ""} symbols`
              ) : (
                "No symbol has a name that starts like this."
              )
            ) : null}
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
