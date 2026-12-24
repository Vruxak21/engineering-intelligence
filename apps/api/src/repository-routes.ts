import type { FastifyInstance } from "fastify";
import type { RepositoryStore } from "@local/database";
import {
  IMPORT_ERROR_MESSAGES,
  parseGitHubRepositoryUrl,
} from "@local/ingestion";
import { sendApiError } from "./request-security.ts";

/** The store methods the HTTP layer uses (structural, so tests can supply a fake). */
export type RepositoryApiStore = Pick<
  RepositoryStore,
  | "listProjects"
  | "createProject"
  | "deleteProject"
  | "listRepositories"
  | "getRepository"
  | "createRepositoryWithImport"
  | "requestImport"
  | "markEnqueued"
  | "getImport"
  | "listImports"
  | "requestCancel"
  | "listFiles"
  | "requestDelete"
>;

export type RepositoryApiJobs = {
  sendImport(importId: string): Promise<unknown>;
  sendDelete(repositoryId: string): Promise<unknown>;
};

export type RepositoryRouteOptions = {
  store: RepositoryApiStore;
  jobs: RepositoryApiJobs;
  maxAttempts: number;
  log?: (event: Record<string, string | number | boolean>) => void;
  /** ING-003 (T3-02): true when the storage quota is used up; imports are refused (507). */
  quotaExhausted?: (sourceId?: string) => Promise<boolean>;
};

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const BODY_LIMIT = 16 * 1024;
const MAX_PROJECT_NAME_LENGTH = 80;

const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", pattern: UUID_PATTERN } },
} as const;

function normalizeProjectName(value: string) {
  const name = value.normalize("NFC").trim().replace(/\s+/g, " ");
  if (
    !name ||
    name.length > MAX_PROJECT_NAME_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(name)
  )
    return null;
  return name;
}

export function registerRepositoryRoutes(
  app: FastifyInstance,
  options: RepositoryRouteOptions,
) {
  const { store, jobs } = options;
  const log = options.log ?? (() => undefined);

  /** Best effort: a failed send leaves the import queued for the maintenance re-send. */
  async function enqueueImport(importId: string) {
    try {
      await jobs.sendImport(importId);
      await store.markEnqueued(importId);
    } catch {
      log({ event: "enqueue_deferred" });
    }
  }

  app.setErrorHandler((error, _request, reply) => {
    const candidate = error as {
      validation?: unknown;
      statusCode?: number;
      code?: string;
    };
    if (candidate.validation)
      return sendApiError(
        reply,
        400,
        "invalid_request",
        "The request is not valid.",
      );
    if (candidate.code === "FST_ERR_CTP_BODY_TOO_LARGE")
      return sendApiError(
        reply,
        413,
        "payload_too_large",
        "The request body is too large.",
      );
    if (
      candidate.statusCode &&
      candidate.statusCode >= 400 &&
      candidate.statusCode < 500
    )
      return sendApiError(
        reply,
        candidate.statusCode,
        "invalid_request",
        "The request is not valid.",
      );
    log({ event: "request_failed" });
    return sendApiError(
      reply,
      500,
      "internal",
      "The request could not be completed.",
    );
  });
  app.setNotFoundHandler((_request, reply) =>
    sendApiError(
      reply,
      404,
      "not_found",
      "The requested resource was not found.",
    ),
  );

  // ---------------------------------------------------------------- projects

  app.get("/projects", async () => ({ projects: await store.listProjects() }));

  app.post<{ Body: { name: string } }>(
    "/projects",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        body: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", minLength: 1, maxLength: 200 },
          },
        },
      },
    },
    async (request, reply) => {
      const name = normalizeProjectName(request.body.name);
      if (!name)
        return sendApiError(
          reply,
          400,
          "invalid_project_name",
          `Project names must be 1–${MAX_PROJECT_NAME_LENGTH} characters without control characters.`,
        );
      const created = await store.createProject(name);
      if (!created.ok)
        return sendApiError(
          reply,
          409,
          "project_exists",
          "A project with this name already exists.",
        );
      return reply.code(201).send({ project: created.project });
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/projects/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const result = await store.deleteProject(request.params.id.toLowerCase());
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The project was not found.",
        );
      if (result === "not_empty")
        return sendApiError(
          reply,
          409,
          "project_not_empty",
          "Delete the project's repositories before deleting the project.",
        );
      if (result === "repositories_deleting")
        return sendApiError(
          reply,
          409,
          "project_repositories_deleting",
          "Repositories in this project are still being deleted. Try again once they are gone.",
        );
      return reply.code(204).send();
    },
  );

  // ------------------------------------------------------------ repositories

  app.get<{ Params: { id: string } }>(
    "/projects/:id/repositories",
    { schema: { params: idParams } },
    async (request, reply) => {
      const repositories = await store.listRepositories(
        request.params.id.toLowerCase(),
      );
      if (!repositories)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The project was not found.",
        );
      return { repositories };
    },
  );

  app.post<{ Params: { id: string }; Body: { url: string } }>(
    "/projects/:id/repositories",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["url"],
          additionalProperties: false,
          properties: { url: { type: "string", maxLength: 4096 } },
        },
      },
    },
    async (request, reply) => {
      const parsed = parseGitHubRepositoryUrl(request.body.url);
      if (!parsed.ok)
        return sendApiError(
          reply,
          400,
          `invalid_url.${parsed.code}`,
          parsed.message,
        );
      if (await options.quotaExhausted?.())
        return sendApiError(
          reply,
          507,
          "storage_quota",
          IMPORT_ERROR_MESSAGES.storage_quota,
        );
      const created = await store.createRepositoryWithImport({
        projectId: request.params.id.toLowerCase(),
        owner: parsed.value.owner,
        name: parsed.value.repo,
        ownerKey: parsed.value.ownerKey,
        nameKey: parsed.value.repoKey,
        canonicalUrl: parsed.value.canonicalUrl,
        maxAttempts: options.maxAttempts,
      });
      if (!created.ok && created.reason === "project_not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The project was not found.",
        );
      if (!created.ok && created.reason === "duplicate")
        return reply.code(409).send({
          error: {
            code: created.deleting
              ? "repository_deleting"
              : "repository_exists",
            message: created.deleting
              ? "This repository is being deleted. Try again when deletion finishes."
              : "This repository is already in the project.",
          },
          repositoryId: created.deleting ? undefined : created.repositoryId,
        });
      if (!created.ok) throw new Error("unreachable");
      await enqueueImport(created.importId);
      return reply.code(201).send({
        repositoryId: created.repositoryId,
        importId: created.importId,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/repositories/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const repository = await store.getRepository(
        request.params.id.toLowerCase(),
      );
      if (!repository)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      return { repository };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/repositories/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const repositoryId = request.params.id.toLowerCase();
      const result = await store.requestDelete(repositoryId);
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      try {
        await jobs.sendDelete(repositoryId);
      } catch {
        log({ event: "delete_enqueue_deferred" });
      }
      return reply.code(202).send({ status: "deleting" });
    },
  );

  // ----------------------------------------------------------------- imports

  app.post<{ Params: { id: string }; Body: { sourceId?: string } }>(
    "/repositories/:id/imports",
    {
      bodyLimit: BODY_LIMIT,
      schema: {
        params: idParams,
        // ING-003: an archive re-import names its new upload; a folder may name a preview.
        body: {
          type: "object",
          additionalProperties: false,
          properties: { sourceId: { type: "string", pattern: UUID_PATTERN } },
        },
      },
    },
    async (request, reply) => {
      const sourceId = request.body?.sourceId?.toLowerCase();
      if (await options.quotaExhausted?.(sourceId))
        return sendApiError(
          reply,
          507,
          "storage_quota",
          IMPORT_ERROR_MESSAGES.storage_quota,
        );
      const result = await store.requestImport(
        request.params.id.toLowerCase(),
        options.maxAttempts,
        sourceId ? { sourceId } : {},
      );
      if (!result.ok && result.reason === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      if (!result.ok && result.reason === "deleting")
        return sendApiError(
          reply,
          409,
          "repository_deleting",
          "This repository is being deleted.",
        );
      if (
        !result.ok &&
        (result.reason === "connection_missing" ||
          result.reason === "credential_invalid" ||
          result.reason === "credential_expired")
      )
        return sendApiError(
          reply,
          409,
          result.reason,
          IMPORT_ERROR_MESSAGES[result.reason],
        );
      if (!result.ok && result.reason === "source_required")
        return sendApiError(
          reply,
          409,
          "source_required",
          "Upload the new ZIP archive to re-import this repository.",
        );
      if (
        !result.ok &&
        (result.reason === "source_not_ready" ||
          result.reason === "source_mismatch")
      )
        return sendApiError(
          reply,
          409,
          result.reason,
          result.reason === "source_not_ready"
            ? "Preview the source again before importing it."
            : "This source cannot be used for that import.",
        );
      if (!result.ok && result.reason === "too_many_patterns")
        return sendApiError(
          reply,
          409,
          "too_many_patterns",
          "Together with this repository's exclusion patterns, the upload's patterns exceed 100. Remove some patterns first.",
        );
      if (!result.ok && result.reason === "active_exists")
        return reply.code(409).send({
          error: {
            code: "import_active",
            message: "An import is already in progress.",
          },
          importId: result.importId || undefined,
        });
      if (!result.ok) throw new Error("unreachable");
      await enqueueImport(result.importId);
      return reply.code(202).send({ importId: result.importId });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/repositories/:id/imports",
    { schema: { params: idParams } },
    async (request, reply) => {
      const repositoryId = request.params.id.toLowerCase();
      if (!(await store.getRepository(repositoryId)))
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      return { imports: await store.listImports(repositoryId, 10) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/imports/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const found = await store.getImport(request.params.id.toLowerCase());
      if (!found)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The import was not found.",
        );
      return { import: found };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/imports/:id/cancel",
    { bodyLimit: BODY_LIMIT, schema: { params: idParams } },
    async (request, reply) => {
      const result = await store.requestCancel(request.params.id.toLowerCase());
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The import was not found.",
        );
      if (result === "not_active")
        return sendApiError(
          reply,
          409,
          "import_not_active",
          "The import has already finished.",
        );
      return reply.code(202).send({ status: result });
    },
  );

  // ------------------------------------------------------------------- files

  app.get<{
    Params: { id: string };
    Querystring: {
      cursor?: string;
      limit?: number;
      filter?: "all" | "included" | "excluded";
    };
  }>(
    "/repositories/:id/files",
    {
      schema: {
        params: idParams,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            cursor: {
              type: "string",
              maxLength: 200,
              pattern: "^[A-Za-z0-9_-]+$",
            },
            limit: { type: "integer", minimum: 1, maximum: 500, default: 100 },
            filter: {
              type: "string",
              enum: ["all", "included", "excluded"],
              default: "all",
            },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await store.listFiles(request.params.id.toLowerCase(), {
        cursor: request.query.cursor,
        limit: request.query.limit ?? 100,
        filter: request.query.filter ?? "all",
      });
      if (result.ok)
        return {
          snapshot: result.snapshot,
          files: result.files,
          nextCursor: result.nextCursor,
        };
      if (result.reason === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      if (result.reason === "no_snapshot")
        return sendApiError(
          reply,
          409,
          "no_snapshot",
          "The repository has not been imported yet.",
        );
      if (result.reason === "snapshot_changed")
        return sendApiError(
          reply,
          409,
          "snapshot_changed",
          "The repository was re-imported. Reload the file list.",
        );
      return sendApiError(
        reply,
        400,
        "invalid_cursor",
        "The page cursor is not valid.",
      );
    },
  );
}
