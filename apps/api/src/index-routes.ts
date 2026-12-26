import type { FastifyInstance, FastifyReply } from "fastify";
import type { CodeIndexStore } from "@local/database";
import { sendApiError } from "./request-security.ts";
import {
  TooManyReadsError,
  type SourceLines,
  type SourceReader,
} from "./source-reader.ts";

/**
 * IDX-001: the code index and the source of indexed files (plan 5.10).
 *
 * File routes name the snapshot as well as the file, so a link always means one revision: it
 * answers with that revision, or says that it is gone, and never with another one
 * (refinement A6). Excluded files are refused; their content is never read here. Answers
 * stay well below the web proxy's 1 MiB limit whatever the names and text contain.
 */

export type IndexApiStore = Pick<
  CodeIndexStore,
  | "getRepositoryIndex"
  | "getIndexLanguages"
  | "requestIndex"
  | "markIndexEnqueued"
  | "requestIndexCancel"
  | "searchSymbols"
  | "getSnapshotFile"
  | "getFileAnalysis"
>;

export type IndexRouteOptions = {
  store: IndexApiStore;
  jobs: { sendIndex(indexId: string): Promise<unknown> };
  /** Reads lines of a stored blob, under a lease on its snapshot. */
  source: SourceReader;
  indexerVersion: number;
  maxAttempts: number;
  /** Event names and codes only: never paths, names or source text (refinement A8). */
  log?: (event: Record<string, string | number | boolean>) => void;
};

const UUID =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const UUID_PATTERN = new RegExp(UUID, "u");
const MAX_INTEGER = 2_147_483_647;

const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", pattern: UUID } },
} as const;
const fileParams = {
  type: "object",
  required: ["id", "snapshotId", "ordinal"],
  additionalProperties: false,
  properties: {
    id: { type: "string", pattern: UUID },
    snapshotId: { type: "string", pattern: UUID },
    ordinal: { type: "integer", minimum: 0, maximum: MAX_INTEGER },
  },
} as const;
const noQuery = {
  type: "object",
  additionalProperties: false,
  properties: {},
} as const;
const emptyBody = {
  type: "object",
  additionalProperties: false,
  properties: {},
} as const;

const KINDS = [
  "function",
  "method",
  "constructor",
  "class",
  "interface",
  "type",
  "enum",
  "struct",
  "module",
  "constant",
];
const GRAMMARS = ["typescript", "tsx", "javascript", "python", "go", "java"];

/** Bytes of JSON for the lists of an outline, each. */
const MAX_LIST_BYTES = 256 * 1024;
export const MAX_SOURCE_LINES = 2_000;

/** The longest start of a list whose JSON fits the budget. */
function withinBudget<T>(items: readonly T[], budget = MAX_LIST_BYTES): T[] {
  let bytes = 0;
  const kept: T[] = [];
  for (const item of items) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > budget) break;
    kept.push(item);
  }
  return kept;
}

type Cursor = {
  indexId: string;
  name: string;
  ordinal: number;
  symbol: number;
};

const encodeCursor = (cursor: Cursor) =>
  Buffer.from(
    JSON.stringify([
      cursor.indexId,
      cursor.name,
      cursor.ordinal,
      cursor.symbol,
    ]),
  ).toString("base64url");

function decodeCursor(value: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    if (!Array.isArray(parsed) || parsed.length !== 4) return null;
    const [indexId, name, ordinal, symbol] = parsed as unknown[];
    const position = (item: unknown): item is number =>
      Number.isSafeInteger(item) &&
      (item as number) >= 0 &&
      (item as number) <= MAX_INTEGER;
    return typeof indexId === "string" &&
      UUID_PATTERN.test(indexId) &&
      typeof name === "string" &&
      name.length <= 400 &&
      !name.includes("\0") &&
      position(ordinal) &&
      position(symbol)
      ? { indexId, name, ordinal, symbol }
      : null;
  } catch {
    return null;
  }
}

export function registerIndexRoutes(
  app: FastifyInstance,
  options: IndexRouteOptions,
) {
  const { store } = options;
  const log = options.log ?? (() => undefined);

  /**
   * Made by an older indexer: still shown until a new index is ready, and marked. Not to be
   * used for retrieval or citations (ADR 0010).
   */
  const isOutdated = (index: { indexerVersion: number } | null) =>
    index !== null && index.indexerVersion < options.indexerVersion;

  const notFound = (reply: FastifyReply, what = "repository") =>
    sendApiError(reply, 404, "not_found", `The ${what} was not found.`);

  app.get<{ Params: { id: string } }>(
    "/repositories/:id/index",
    { schema: { params: idParams, querystring: noQuery } },
    async (request, reply) => {
      const index = await store.getRepositoryIndex(
        request.params.id.toLowerCase(),
      );
      if (!index) return notFound(reply);
      return {
        ...index,
        /** An index of another version is still used until the new one is ready. */
        indexerVersion: options.indexerVersion,
        outdated: isOutdated(index.ready),
        languages: index.ready
          ? await store.getIndexLanguages(index.ready.id)
          : [],
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/repositories/:id/index",
    { schema: { params: idParams, querystring: noQuery, body: emptyBody } },
    async (request, reply) => {
      const result = await store.requestIndex({
        repositoryId: request.params.id.toLowerCase(),
        indexerVersion: options.indexerVersion,
        maxAttempts: options.maxAttempts,
      });
      if (!result.ok) {
        if (result.reason === "not_found") return notFound(reply);
        if (result.reason === "newer_index")
          return sendApiError(
            reply,
            409,
            "index_newer",
            "A newer version of Revfolio made the current index. Update this one to index again.",
          );
        return result.reason === "no_snapshot"
          ? sendApiError(
              reply,
              409,
              "no_snapshot",
              "The repository has not been imported yet.",
            )
          : sendApiError(
              reply,
              409,
              "index_active",
              "The repository is already being indexed.",
            );
      }
      try {
        await options.jobs.sendIndex(result.indexId);
        await store.markIndexEnqueued(result.indexId);
      } catch {
        // The worker's maintenance pass sends queued indexes that have no job.
        log({ event: "index_enqueue_deferred" });
      }
      return reply.code(202).send({ indexId: result.indexId });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/indexes/:id/cancel",
    { schema: { params: idParams, querystring: noQuery, body: emptyBody } },
    async (request, reply) => {
      const result = await store.requestIndexCancel(
        request.params.id.toLowerCase(),
      );
      if (result === "not_found") return notFound(reply, "index");
      if (result === "not_active")
        return sendApiError(
          reply,
          409,
          "index_not_active",
          "The index is not being built.",
        );
      return reply.code(202).send({ status: result });
    },
  );

  app.get<{
    Params: { id: string };
    Querystring: {
      q?: string;
      kind?: string;
      language?: string;
      cursor?: string;
      limit?: number;
    };
  }>(
    "/repositories/:id/symbols",
    {
      schema: {
        params: idParams,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            q: { type: "string", maxLength: 200 },
            kind: { type: "string", enum: KINDS },
            language: { type: "string", enum: GRAMMARS },
            cursor: {
              type: "string",
              maxLength: 2_000,
              pattern: "^[A-Za-z0-9_-]+$",
            },
            limit: { type: "integer", minimum: 1, maximum: 200, default: 50 },
          },
        },
      },
    },
    async (request, reply) => {
      const { q = "", kind, language, limit = 50 } = request.query;
      const cursor = request.query.cursor
        ? decodeCursor(request.query.cursor)
        : undefined;
      if (cursor === null || q.includes("\0"))
        return sendApiError(
          reply,
          400,
          cursor === null ? "invalid_cursor" : "invalid_request",
          "The request is not valid.",
        );
      const result = await store.searchSymbols(
        request.params.id.toLowerCase(),
        {
          prefix: q.trim(),
          kind,
          grammar: language,
          limit,
          cursor,
        },
      );
      if (!result.ok) {
        if (result.reason === "not_found") return notFound(reply);
        return result.reason === "not_indexed"
          ? sendApiError(
              reply,
              409,
              "not_indexed",
              "The repository has no finished index yet.",
            )
          : sendApiError(
              reply,
              409,
              "index_changed",
              "The repository was indexed again. Search again.",
            );
      }
      return {
        snapshotId: result.snapshotId,
        outdated: isOutdated(result),
        symbols: result.symbols,
        nextCursor: result.next
          ? encodeCursor({ indexId: result.indexId, ...result.next })
          : null,
      };
    },
  );

  type FileRequest = {
    Params: { id: string; snapshotId: string; ordinal: number };
  };

  /** The file, or the answer that says why there is none. */
  async function findFile(params: FileRequest["Params"], reply: FastifyReply) {
    const found = await store.getSnapshotFile(
      params.id.toLowerCase(),
      params.snapshotId.toLowerCase(),
      params.ordinal,
    );
    if (found.ok) return found;
    if (found.reason === "gone") gone(reply);
    else if (found.reason === "excluded")
      sendApiError(
        reply,
        404,
        "file_excluded",
        "This file was excluded from the import, so it is not shown.",
      );
    else notFound(reply, "file");
    return null;
  }
  const gone = (reply: FastifyReply) =>
    sendApiError(
      reply,
      410,
      "snapshot_gone",
      "This link is to an earlier import that is no longer stored. Open the file in the current one.",
    );
  const describe = (
    found: Extract<
      Awaited<ReturnType<IndexApiStore["getSnapshotFile"]>>,
      { ok: true }
    >,
  ) => {
    // Named one by one: the storage id is internal and never leaves the API.
    const { id, commitSha, refName, treeSha, publishedAt } = found.snapshot;
    return {
      snapshot: { id, commitSha, refName, treeSha, publishedAt },
      current: found.current,
      file: found.file,
    };
  };

  app.get<FileRequest>(
    "/repositories/:id/snapshots/:snapshotId/files/:ordinal",
    { schema: { params: fileParams, querystring: noQuery } },
    async (request, reply) => {
      const found = await findFile(request.params, reply);
      if (!found) return reply;
      const analysis = await store.getFileAnalysis(
        found.snapshot.id,
        found.file.ordinal,
      );
      return {
        ...describe(found),
        analysis: analysis && {
          ...analysis,
          outdated: isOutdated(analysis),
          symbols: withinBudget(analysis.symbols),
          moduleRefs: withinBudget(analysis.moduleRefs),
        },
      };
    },
  );

  app.get<FileRequest & { Querystring: { from?: number; to?: number } }>(
    "/repositories/:id/snapshots/:snapshotId/files/:ordinal/content",
    {
      schema: {
        params: fileParams,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            from: { type: "integer", minimum: 1, maximum: MAX_INTEGER },
            to: { type: "integer", minimum: 1, maximum: MAX_INTEGER },
          },
        },
      },
    },
    async (request, reply) => {
      const from = request.query.from ?? 1;
      const to = Math.min(
        request.query.to ?? from + MAX_SOURCE_LINES - 1,
        from + MAX_SOURCE_LINES - 1,
      );
      if (to < from)
        return sendApiError(
          reply,
          400,
          "invalid_request",
          "The line range is not valid.",
        );
      // The connection closing before the answer was sent: the reader has left.
      const left = new AbortController();
      reply.raw.once("close", () => {
        if (!reply.raw.writableEnded) left.abort(new Error("client left"));
      });
      const found = await findFile(request.params, reply);
      if (!found) return reply;
      let lines: SourceLines | "gone";
      try {
        lines = await options.source.readLines({
          snapshotId: found.snapshot.id,
          storageId: found.snapshot.storageId,
          objectSha: found.file.objectSha,
          from,
          to,
          signal: left.signal,
        });
      } catch (error) {
        // Nobody is there to read an answer, and nothing failed.
        if (left.signal.aborted) return reply.hijack();
        if (error instanceof TooManyReadsError)
          return sendApiError(
            reply,
            503,
            "source_busy",
            "Too many files are being read. Try again in a moment.",
          );
        log({ event: "source_read_failed" });
        return sendApiError(
          reply,
          503,
          "source_unavailable",
          "The file could not be read. Try again.",
        );
      }
      if (lines === "gone") return gone(reply);
      return { ...describe(found), content: lines };
    },
  );
}
