import { createHash } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { ImportSourceStore, RepositoryStore } from "@local/database";
import {
  containsGitHubCredential,
  CREDENTIAL_IN_TEXT_FIELD,
  ExclusionPatternError,
  IMPORT_ERROR_MESSAGES,
  normalizeExclusionPatterns,
  uploadPath,
  type LocalSourceAccess,
  type SourcePreview,
} from "@local/ingestion";
import { RAW_UPLOAD_TYPES, sendApiError } from "./request-security.ts";
import {
  awaitsContinue,
  permitBody,
  registerUploadContinue,
} from "./upload-continue.ts";
import {
  drainThenClose,
  receiveUpload,
  type UploadFailure,
} from "./upload-receiver.ts";

/**
 * ING-003: uploads, local folders and the imports made from them.
 *
 * Upload bodies are streamed to owner-only storage under the source's server-assigned id
 * (never under a client-supplied name), hashed on the way, and limited by size, free disk
 * and the instance's storage quota. Only one upload is received at a time. Nothing in an
 * upload is parsed here: the worker inspects it.
 */

export type SourceApiStore = Pick<
  ImportSourceStore,
  | "storageUsage"
  | "beginUpload"
  | "finishUpload"
  | "touchUpload"
  | "abortUpload"
  | "abandonSource"
  | "createLocalSource"
  | "getSource"
  | "setSourcePatterns"
>;

export type SourceRouteOptions = {
  sources: SourceApiStore;
  repositories: Pick<
    RepositoryStore,
    | "createSourceRepositoryWithImport"
    | "requestImport"
    | "markEnqueued"
    | "setExclusionPatterns"
    | "getRepository"
  >;
  jobs: {
    sendImport(importId: string): Promise<unknown>;
    sendInspect(sourceId: string): Promise<unknown>;
  };
  storage: { root: string; ensureDirectory(relative: string): Promise<string> };
  local?: LocalSourceAccess;
  limits: {
    maxUploadBytes: number;
    maxStorageBytes: number;
    minFreeBytes: number;
    uploadTtlMs: number;
    /** T3-03: an upload sending nothing for this long is stopped (HTTP 408). */
    uploadIdleMs: number;
    /** T3-03: the longest one upload may take (HTTP 408). */
    uploadTotalMs: number;
    maxAttempts: number;
  };
  freeBytes: (path: string) => Promise<number>;
  log?: (event: Record<string, string | number | boolean>) => void;
  /**
   * T3-04: every body chunk is a new buffer outside the JavaScript heap, and V8 collects
   * such buffers only after about 64 MiB of them have built up. When set, this (a young
   * generation collection) runs after every {@link GC_EVERY_BYTES} received, which keeps
   * the garbage of a large upload small.
   */
  collectGarbage?: () => void;
};

const GC_EVERY_BYTES = 8 * 1024 * 1024;
const RELEASE_ATTEMPTS = 3;

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const BODY_LIMIT = 16 * 1024;
const MAX_NAME_LENGTH = 100;
const UNSAFE_NAME =
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff/\\]/u;

const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", pattern: UUID_PATTERN } },
} as const;

const patternsSchema = {
  type: "array",
  maxItems: 100,
  items: { type: "string", maxLength: 200 },
} as const;

/** A repository or file display name: NFC, trimmed, no controls, separators or bidi marks. */
export function normalizeSourceName(value: string): string | null {
  const name = value.normalize("NFC").trim().replace(/\s+/gu, " ");
  if (
    !name ||
    name.length > MAX_NAME_LENGTH ||
    UNSAFE_NAME.test(name) ||
    name === "." ||
    name === ".."
  )
    return null;
  return name;
}

/** The display name sent with an upload: percent-encoded UTF-8, ".zip" removed. */
export function uploadDisplayName(
  header: string | string[] | undefined,
): string | null {
  if (typeof header !== "string" || header.length > 1024) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(header);
  } catch {
    return null;
  }
  return normalizeSourceName(decoded.replace(/\.zip$/iu, ""));
}

const ZIP_SIGNATURES = [
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
];

/** After a refusal, the rest of a body is read and discarded only this far, then closed. */
const DRAIN_LIMIT = { maxBytes: 8 * 1024 * 1024, maxMs: 5_000 };

/**
 * T3-06 / review UI-1: answers a refused upload so that the client sees the error instead of
 * a reset. A client that still waits for permission has sent nothing: the connection simply
 * closes after the answer. Otherwise the connection must stay open while the client reads
 * the answer. Node closes it as soon as the answer is written when either side asked for
 * `connection: close`, and unread body bytes turn that into a reset, so keep-alive is forced
 * and {@link drainThenClose} reads on within {@link DRAIN_LIMIT} and then closes.
 */
function refuse(
  reply: FastifyReply,
  body: IncomingMessage,
  failure: UploadFailure,
) {
  if (awaitsContinue(body)) {
    reply.header("connection", "close");
  } else if (failure.connectionLost) {
    reply.header("connection", "close");
    reply.raw.once("finish", () => body.socket?.destroy());
  } else {
    reply.raw.shouldKeepAlive = true;
    reply.raw.once("finish", () => drainThenClose(body, DRAIN_LIMIT));
  }
  return sendApiError(reply, failure.status, failure.code, failure.message);
}

function patternsOrReply(
  value: unknown,
): { ok: true; patterns: string[] } | { ok: false; message: string } {
  try {
    return {
      ok: true,
      patterns: normalizeExclusionPatterns((value as string[]) ?? []),
    };
  } catch (error) {
    if (error instanceof ExclusionPatternError)
      return {
        ok: false,
        message: `${error.message} (${JSON.stringify(error.pattern.slice(0, 80))})`,
      };
    throw error;
  }
}

/** What the API returns about a source: never its storage path. */
function sourceView(
  source: NonNullable<Awaited<ReturnType<SourceApiStore["getSource"]>>>,
) {
  return {
    id: source.id,
    projectId: source.projectId,
    repositoryId: source.repositoryId,
    kind: source.kind,
    status: source.status,
    byteSize: source.byteSize,
    originalName: source.originalName,
    localPath: source.localPath,
    exclusionPatterns: source.exclusionPatterns,
    preview: source.preview,
    error: source.errorCode
      ? {
          code: source.errorCode,
          message:
            IMPORT_ERROR_MESSAGES[
              source.errorCode as keyof typeof IMPORT_ERROR_MESSAGES
            ] ?? "The source could not be read.",
        }
      : null,
    createdAt: source.createdAt,
    expiresAt: source.expiresAt,
  };
}

export function registerSourceRoutes(
  app: FastifyInstance,
  options: SourceRouteOptions,
) {
  const { sources, repositories, jobs, limits } = options;
  const log = options.log ?? (() => undefined);

  async function enqueueInspect(sourceId: string) {
    try {
      await jobs.sendInspect(sourceId);
    } catch {
      // The worker's maintenance pass re-sends received sources.
      log({ event: "inspect_enqueue_deferred" });
    }
  }

  /**
   * T3-02: an import is refused at once when the quota is already used up. The archive being
   * imported is not counted: its import releases it (and publishing re-checks under lock).
   */
  async function quotaExhausted(sourceId?: string): Promise<boolean> {
    let usage = await sources.storageUsage();
    if (sourceId) {
      const source = await sources.getSource(sourceId);
      if (source?.kind === "archive") usage -= source.byteSize ?? 0;
    }
    return usage >= limits.maxStorageBytes;
  }

  async function enqueueImport(importId: string) {
    try {
      await jobs.sendImport(importId);
      await repositories.markEnqueued(importId);
    } catch {
      log({ event: "enqueue_deferred" });
    }
  }

  /**
   * Receives one upload's body into its private file and records it. Returns the failure to
   * answer with, or the bytes received. The caller releases the slot and files on failure.
   */
  async function receiveInto(
    sourceId: string,
    body: IncomingMessage,
    declaredBytes: number,
    cap: number,
  ): Promise<{ received: number } | UploadFailure> {
    const finalPath = await uploadPath(options.storage, sourceId);
    const partPath = `${finalPath}.part`;
    const hash = createHash("sha256");
    let received = 0;
    let failure: UploadFailure | undefined;
    const heartbeat = setInterval(
      () => void sources.touchUpload(sourceId).catch(() => undefined),
      30_000,
    );
    try {
      const file = await open(partPath, "wx", 0o600);
      try {
        // T3-03/T3-04: paused per chunk (bounded memory), idle and total timeouts.
        const result = await receiveUpload({
          body,
          file,
          hash,
          cap,
          overCap: () =>
            received > limits.maxUploadBytes
              ? {
                  status: 413,
                  code: "payload_too_large",
                  message: IMPORT_ERROR_MESSAGES.too_large,
                }
              : {
                  status: 507,
                  code: "storage_quota",
                  message: IMPORT_ERROR_MESSAGES.storage_quota,
                },
          signatures: ZIP_SIGNATURES,
          badSignature: {
            status: 415,
            code: "archive_invalid",
            message: IMPORT_ERROR_MESSAGES.archive_invalid,
          },
          idleMs: limits.uploadIdleMs,
          totalMs: limits.uploadTotalMs,
          onProgress: (bytes) => {
            received = bytes;
          },
          // T3-04: see SourceRouteOptions.collectGarbage.
          ...(options.collectGarbage
            ? {
                gcEveryBytes: GC_EVERY_BYTES,
                onBytes: options.collectGarbage,
              }
            : {}),
        });
        received = result.received;
        failure = result.failure;
        if (!failure && received < 22)
          failure = {
            status: 400,
            code: "archive_invalid",
            message: IMPORT_ERROR_MESSAGES.archive_invalid,
          };
        if (!failure && received !== declaredBytes)
          failure = {
            status: 400,
            code: "invalid_request",
            message: "The upload was incomplete.",
          };
        if (!failure) await file.sync();
      } finally {
        await file.close();
      }
    } catch {
      failure ??= {
        status: 507,
        code: "disk_space",
        message: "The upload could not be written to disk.",
      };
    } finally {
      clearInterval(heartbeat);
    }
    if (failure) return failure;
    await rename(partPath, finalPath);
    // T3-02: re-checked under the quota lock against what was committed meanwhile.
    const finished = await sources.finishUpload(sourceId, {
      byteSize: received,
      sha256: hash.digest(),
      maxStorageBytes: limits.maxStorageBytes,
    });
    if (finished === "quota_exceeded")
      return {
        status: 507,
        code: "storage_quota",
        message: IMPORT_ERROR_MESSAGES.storage_quota,
      };
    // Reaped as abandoned meanwhile: nothing refers to the file.
    if (finished === "gone")
      return {
        status: 409,
        code: "upload_expired",
        message: "The upload took too long. Try again.",
      };
    return { received };
  }

  /**
   * Gives back what a failed upload holds: its files, then its row (the upload slot). Never
   * throws. The row is tried a few times because it blocks every other upload; if the
   * database stays unreachable, the worker reaps the row and sweeps the files later.
   */
  async function releaseUpload(sourceId: string) {
    try {
      const path = await uploadPath(options.storage, sourceId);
      await rm(`${path}.part`, { force: true });
      await rm(path, { force: true });
    } catch {
      log({ event: "upload_file_release_deferred" });
    }
    for (let attempt = 1; ; attempt += 1) {
      try {
        await sources.abortUpload(sourceId);
        // Only if the upload had been recorded and just the reply was lost.
        await sources.abandonSource(sourceId);
        return;
      } catch {
        if (attempt === RELEASE_ATTEMPTS) {
          log({ event: "upload_slot_release_deferred" });
          return;
        }
        await new Promise((done) => setTimeout(done, attempt * 200));
      }
    }
  }

  registerUploadContinue(app);

  // Encapsulated: the ZIP parser exists only inside this plugin, for the upload route.
  void app.register(async (scope) => {
    for (const type of RAW_UPLOAD_TYPES)
      scope.addContentTypeParser(type, (_request, payload, done) =>
        done(null, payload),
      );

    scope.post<{ Params: { id: string } }>(
      "/projects/:id/uploads",
      {
        config: { rawUpload: true },
        schema: { params: idParams },
      },
      async (request, reply) => {
        const projectId = request.params.id.toLowerCase();
        const name = uploadDisplayName(request.headers["x-revfolio-filename"]);
        if (!name)
          return refuse(reply, request.raw, {
            status: 400,
            code: "invalid_request",
            message: "The file name is not valid.",
          });
        // Review API-1: the credential guard searches parsed bodies and queries only; this
        // header is the upload's one free-text field.
        if (containsGitHubCredential(name))
          return refuse(reply, request.raw, {
            status: 400,
            ...CREDENTIAL_IN_TEXT_FIELD,
          });
        // T3-08: the size must be declared up front; chunked bodies are refused.
        const declared = request.headers["content-length"];
        if (
          request.headers["transfer-encoding"] !== undefined ||
          declared === undefined
        )
          return refuse(reply, request.raw, {
            status: 411,
            code: "length_required",
            message: "The upload must declare its size.",
          });
        const declaredBytes = Number(declared);
        if (!Number.isSafeInteger(declaredBytes) || declaredBytes < 0)
          return refuse(reply, request.raw, {
            status: 400,
            code: "invalid_request",
            message: "The upload size is not valid.",
          });
        if (declaredBytes > limits.maxUploadBytes)
          return refuse(reply, request.raw, {
            status: 413,
            code: "payload_too_large",
            message: IMPORT_ERROR_MESSAGES.too_large,
          });
        // Aggregate limits: the instance quota and the free-space floor.
        const quotaLeft =
          limits.maxStorageBytes - (await sources.storageUsage());
        const diskLeft =
          (await options.freeBytes(options.storage.root)) - limits.minFreeBytes;
        if (quotaLeft <= 0 || declaredBytes > quotaLeft)
          return refuse(reply, request.raw, {
            status: 507,
            code: "storage_quota",
            message: IMPORT_ERROR_MESSAGES.storage_quota,
          });
        if (diskLeft <= 0 || declaredBytes > diskLeft)
          return refuse(reply, request.raw, {
            status: 507,
            code: "disk_space",
            message: IMPORT_ERROR_MESSAGES.disk_space,
          });
        const cap = Math.min(limits.maxUploadBytes, quotaLeft, diskLeft);

        const begun = await sources.beginUpload({
          projectId,
          originalName: `${name}.zip`.slice(0, 255),
          exclusionPatterns: [],
          ttlMs: limits.uploadTtlMs,
        });
        if (!begun.ok && begun.reason === "project_not_found")
          return refuse(reply, request.raw, {
            status: 404,
            code: "not_found",
            message: "The project was not found.",
          });
        if (!begun.ok)
          return refuse(reply, request.raw, {
            status: 409,
            code: "upload_busy",
            message:
              "Another upload is in progress. Try again when it finishes.",
          });
        const sourceId = begun.id;
        permitBody(request.raw, reply.raw);
        // Review API-4: from here the upload holds the only slot and may hold files. Every
        // failure, expected or not, gives both back before the client is answered.
        const outcome = await receiveInto(
          sourceId,
          request.raw,
          declaredBytes,
          cap,
        ).catch((): UploadFailure => ({
          status: 500,
          code: "internal",
          message: "The upload could not be saved. Try again.",
        }));
        // The client cancelled after its last byte: it will never learn the source's id, so
        // nobody could import or abandon the archive.
        if (!("status" in outcome) && request.raw.socket?.destroyed) {
          await releaseUpload(sourceId);
          log({ event: "upload_refused", code: "upload_interrupted" });
          return reply.hijack();
        }
        if ("status" in outcome) {
          await releaseUpload(sourceId);
          log({ event: "upload_refused", code: outcome.code });
          return refuse(reply, request.raw, outcome);
        }
        await enqueueInspect(sourceId);
        log({ event: "upload_received", bytes: outcome.received });
        return reply.code(201).send({ sourceId });
      },
    );
  });

  // ----------------------------------------------------------------- sources

  app.get<{ Params: { id: string } }>(
    "/sources/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const source = await sources.getSource(request.params.id.toLowerCase());
      if (!source)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The source was not found.",
        );
      return { source: sourceView(source) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/sources/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const result = await sources.abandonSource(
        request.params.id.toLowerCase(),
      );
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The source was not found.",
        );
      if (result === "in_use")
        return sendApiError(
          reply,
          409,
          "source_in_use",
          "This source is being imported.",
        );
      // T3-01: an abandoned archive is deleted now (an inspection still reading it stops at
      // its next heartbeat); maintenance only records the release.
      const file = await uploadPath(
        options.storage,
        request.params.id.toLowerCase(),
      );
      await rm(file, { force: true });
      await rm(`${file}.part`, { force: true });
      log({ event: "source_abandoned" });
      return reply.code(204).send();
    },
  );

  app.put<{ Params: { id: string }; Body: { patterns: string[] } }>(
    "/sources/:id/exclusions",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["patterns"],
          additionalProperties: false,
          properties: { patterns: patternsSchema },
        },
      },
    },
    async (request, reply) => {
      const parsed = patternsOrReply(request.body.patterns);
      if (!parsed.ok)
        return sendApiError(reply, 400, "invalid_pattern", parsed.message);
      const id = request.params.id.toLowerCase();
      const result = await sources.setSourcePatterns(id, parsed.patterns);
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The source was not found.",
        );
      if (result === "not_editable")
        return sendApiError(
          reply,
          409,
          "source_not_editable",
          "This source can no longer be changed.",
        );
      // Owner correction: changed patterns always mean a new preview before import.
      await enqueueInspect(id);
      return reply.code(202).send({ sourceId: id, status: "received" });
    },
  );

  // ------------------------------------------------------------------- local

  app.get("/local/roots", async () => {
    const local = options.local;
    return {
      enabled: Boolean(
        local && local.support.supported && local.roots.length > 0,
      ),
      supported: local ? local.support.supported : null,
      roots: local?.support.supported
        ? local.roots.map((root) => root.path)
        : [],
    };
  });

  app.get<{ Querystring: { path: string } }>(
    "/local/browse",
    {
      schema: {
        querystring: {
          type: "object",
          required: ["path"],
          additionalProperties: false,
          properties: {
            path: { type: "string", minLength: 1, maxLength: 4096 },
          },
        },
      },
    },
    async (request, reply) => {
      const local = options.local;
      if (!local)
        return sendApiError(
          reply,
          409,
          "local_disabled",
          IMPORT_ERROR_MESSAGES.source_unavailable,
        );
      const selection = await local.resolveSelection(request.query.path);
      if (!selection)
        return sendApiError(
          reply,
          404,
          "not_found",
          "That folder is not available under the configured roots.",
        );
      const listing = await local
        .listDirectories(selection.realPath, 500)
        .catch(() => null);
      if (!listing)
        return sendApiError(
          reply,
          404,
          "not_found",
          "That folder is not available under the configured roots.",
        );
      const atRoot = selection.realPath === selection.root.path;
      return {
        path: selection.realPath,
        root: selection.root.path,
        parent: atRoot
          ? null
          : selection.realPath.slice(0, selection.realPath.lastIndexOf("/")) ||
            null,
        directories: listing.directories,
        truncated: listing.truncated,
        hasGit: listing.hasGit,
      };
    },
  );

  app.post<{
    Params: { id: string };
    Body: { path: string; exclusionPatterns?: string[] };
  }>(
    "/projects/:id/local-sources",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["path"],
          additionalProperties: false,
          properties: {
            path: { type: "string", minLength: 1, maxLength: 4096 },
            exclusionPatterns: patternsSchema,
          },
        },
      },
    },
    async (request, reply) => {
      const local = options.local;
      if (!local)
        return sendApiError(
          reply,
          409,
          "local_disabled",
          IMPORT_ERROR_MESSAGES.source_unavailable,
        );
      const parsed = patternsOrReply(request.body.exclusionPatterns ?? []);
      if (!parsed.ok)
        return sendApiError(reply, 400, "invalid_pattern", parsed.message);
      const selection = await local.resolveSelection(request.body.path);
      if (!selection)
        return sendApiError(
          reply,
          404,
          "not_found",
          "That folder is not available under the configured roots.",
        );
      const created = await sources.createLocalSource({
        projectId: request.params.id.toLowerCase(),
        localPath: selection.realPath,
        exclusionPatterns: parsed.patterns,
        ttlMs: limits.uploadTtlMs,
      });
      if (!created.ok)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The project was not found.",
        );
      await enqueueInspect(created.id);
      return reply.code(201).send({ sourceId: created.id });
    },
  );

  // ----------------------------------------------------------------- imports

  function sourceRefusal(
    reply: Parameters<typeof sendApiError>[0],
    reason: string,
  ) {
    if (reason === "project_not_found")
      return sendApiError(
        reply,
        404,
        "not_found",
        "The project was not found.",
      );
    if (reason === "source_not_ready")
      return sendApiError(
        reply,
        409,
        "source_not_ready",
        "Preview the source again before importing it.",
      );
    return sendApiError(
      reply,
      409,
      "source_mismatch",
      "This source cannot be used for that import.",
    );
  }

  app.post<{
    Params: { id: string };
    Body: { sourceId: string; name: string };
  }>(
    "/projects/:id/repositories/archive",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["sourceId", "name"],
          additionalProperties: false,
          properties: {
            sourceId: { type: "string", pattern: UUID_PATTERN },
            name: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
      },
    },
    async (request, reply) => {
      const name = normalizeSourceName(request.body.name);
      if (!name)
        return sendApiError(
          reply,
          400,
          "invalid_name",
          "The repository name is not valid.",
        );
      if (await quotaExhausted(request.body.sourceId.toLowerCase()))
        return sendApiError(
          reply,
          507,
          "storage_quota",
          IMPORT_ERROR_MESSAGES.storage_quota,
        );
      const result = await repositories.createSourceRepositoryWithImport({
        projectId: request.params.id.toLowerCase(),
        provider: "archive",
        name,
        nameKey: name.toLocaleLowerCase("en-US"),
        sourceId: request.body.sourceId.toLowerCase(),
        maxAttempts: limits.maxAttempts,
      });
      if (!result.ok && result.reason === "duplicate")
        return reply.code(409).send({
          error: {
            code: "repository_exists",
            message:
              "A ZIP repository with this name already exists in the project. Re-import it from its page.",
          },
          repositoryId: result.repositoryId,
        });
      if (!result.ok) return sourceRefusal(reply, result.reason);
      await enqueueImport(result.importId);
      return reply
        .code(202)
        .send({ repositoryId: result.repositoryId, importId: result.importId });
    },
  );

  app.post<{
    Params: { id: string };
    Body: {
      sourceId: string;
      name: string;
      mode: "git" | "files";
      branch?: string;
    };
  }>(
    "/projects/:id/repositories/local",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["sourceId", "name", "mode"],
          additionalProperties: false,
          properties: {
            sourceId: { type: "string", pattern: UUID_PATTERN },
            name: { type: "string", minLength: 1, maxLength: 200 },
            mode: { type: "string", enum: ["git", "files"] },
            branch: { type: "string", minLength: 1, maxLength: 255 },
          },
        },
      },
    },
    async (request, reply) => {
      const name = normalizeSourceName(request.body.name);
      if (!name)
        return sendApiError(
          reply,
          400,
          "invalid_name",
          "The repository name is not valid.",
        );
      const sourceId = request.body.sourceId.toLowerCase();
      const source = await sources.getSource(sourceId);
      if (!source || source.kind !== "local" || !source.localPath)
        return sourceRefusal(reply, "source_mismatch");
      let branch: string | null = null;
      if (request.body.mode === "git") {
        const git = (source.preview as SourcePreview | null)?.git;
        if (!git?.usable)
          return sendApiError(
            reply,
            409,
            "local_git_unsafe",
            IMPORT_ERROR_MESSAGES.local_git_unsafe,
          );
        branch = request.body.branch ?? git.head;
        if (!branch || !git.branches.includes(branch))
          return sendApiError(
            reply,
            400,
            "invalid_branch",
            "Choose one of the folder's branches.",
          );
      } else if (request.body.branch !== undefined)
        return sendApiError(
          reply,
          400,
          "invalid_request",
          "A branch applies only to Git-backed imports.",
        );
      if (await quotaExhausted())
        return sendApiError(
          reply,
          507,
          "storage_quota",
          IMPORT_ERROR_MESSAGES.storage_quota,
        );
      const result = await repositories.createSourceRepositoryWithImport({
        projectId: request.params.id.toLowerCase(),
        provider: "local",
        name,
        nameKey: name.toLocaleLowerCase("en-US"),
        sourceId,
        local: {
          path: source.localPath,
          pathKey: source.localPath,
          mode: request.body.mode,
          branch,
        },
        maxAttempts: limits.maxAttempts,
      });
      if (!result.ok && result.reason === "duplicate")
        return reply.code(409).send({
          error: {
            code: "repository_exists",
            message:
              "This folder is already a repository in the project. Re-import it from its page.",
          },
          repositoryId: result.repositoryId,
        });
      if (!result.ok) return sourceRefusal(reply, result.reason);
      await enqueueImport(result.importId);
      return reply
        .code(202)
        .send({ repositoryId: result.repositoryId, importId: result.importId });
    },
  );

  app.put<{ Params: { id: string }; Body: { patterns: string[] } }>(
    "/repositories/:id/exclusions",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["patterns"],
          additionalProperties: false,
          properties: { patterns: patternsSchema },
        },
      },
    },
    async (request, reply) => {
      const parsed = patternsOrReply(request.body.patterns);
      if (!parsed.ok)
        return sendApiError(reply, 400, "invalid_pattern", parsed.message);
      const result = await repositories.setExclusionPatterns(
        request.params.id.toLowerCase(),
        parsed.patterns,
      );
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      return { exclusionPatterns: parsed.patterns, appliesFrom: "next_import" };
    },
  );
}
