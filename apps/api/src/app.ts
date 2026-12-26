import Fastify from "fastify";
import { registerRequestSecurity } from "./request-security.ts";
import {
  registerRepositoryRoutes,
  type RepositoryRouteOptions,
} from "./repository-routes.ts";
import { registerLocalAuth, type LocalAuth } from "./local-auth.ts";
import {
  registerSourceRoutes,
  type SourceRouteOptions,
} from "./source-routes.ts";
import { registerIndexRoutes, type IndexRouteOptions } from "./index-routes.ts";
import { registerCredentialGuard } from "./credential-guard.ts";
import {
  registerGitHubRoutes,
  type GitHubRouteOptions,
} from "./github-routes.ts";

export type ReadinessResponse = {
  status: "ready" | "degraded";
  checks: {
    database: "ready" | "unavailable";
    pgvector: "ready" | "unavailable";
    queue: "ready" | "unavailable";
    storage: "ready" | "unavailable";
    worker: "ready" | "unavailable";
    ollama: "available" | "unavailable";
    chatModel: "available" | "unavailable" | "unknown";
    embeddingModel: "available" | "unavailable" | "unknown";
  };
};

export function createApp(
  options: {
    readiness?: () => Promise<ReadinessResponse>;
    repositories?: RepositoryRouteOptions;
    /**
     * ING-002 local authentication. Without it every route except liveness, readiness and
     * the session routes answers 401 (fail-closed).
     */
    auth?: LocalAuth;
    github?: GitHubRouteOptions;
    /** ING-003: archive uploads, local folders and imports from them. */
    sources?: SourceRouteOptions;
    /** IDX-001: index status, symbol search and source of indexed files. */
    index?: IndexRouteOptions;
  } = {},
) {
  const app = Fastify({
    bodyLimit: 16 * 1024,
    // F-01: reject undeclared properties (HTTP 400) instead of silently removing them.
    ajv: { customOptions: { removeAdditional: false } },
  });
  registerRequestSecurity(app);
  registerLocalAuth(app, options.auth);
  registerCredentialGuard(app);
  if (options.repositories) registerRepositoryRoutes(app, options.repositories);
  if (options.github) registerGitHubRoutes(app, options.github);
  if (options.sources) registerSourceRoutes(app, options.sources);
  if (options.index) registerIndexRoutes(app, options.index);
  app.addSchema({
    $id: "liveness",
    type: "object",
    required: ["status"],
    additionalProperties: false,
    properties: { status: { type: "string", enum: ["ok"] } },
  });
  app.get(
    "/health",
    {
      config: { public: true },
      schema: { response: { 200: { $ref: "liveness#" } } },
    },
    async () => ({ status: "ok" }),
  );
  app.addSchema({
    $id: "readiness",
    type: "object",
    required: ["status", "checks"],
    additionalProperties: false,
    properties: {
      status: { type: "string", enum: ["ready", "degraded"] },
      checks: {
        type: "object",
        required: [
          "database",
          "pgvector",
          "queue",
          "storage",
          "worker",
          "ollama",
          "chatModel",
          "embeddingModel",
        ],
        additionalProperties: false,
        properties: {
          database: { type: "string", enum: ["ready", "unavailable"] },
          pgvector: { type: "string", enum: ["ready", "unavailable"] },
          queue: { type: "string", enum: ["ready", "unavailable"] },
          storage: { type: "string", enum: ["ready", "unavailable"] },
          worker: { type: "string", enum: ["ready", "unavailable"] },
          ollama: { type: "string", enum: ["available", "unavailable"] },
          chatModel: {
            type: "string",
            enum: ["available", "unavailable", "unknown"],
          },
          embeddingModel: {
            type: "string",
            enum: ["available", "unavailable", "unknown"],
          },
        },
      },
    },
  });
  app.get(
    "/ready",
    {
      config: { public: true },
      schema: {
        response: { 200: { $ref: "readiness#" }, 503: { $ref: "readiness#" } },
      },
    },
    async (_request, reply) => {
      if (!options.readiness) {
        const degraded: ReadinessResponse = {
          status: "degraded",
          checks: {
            database: "unavailable",
            pgvector: "unavailable",
            queue: "unavailable",
            storage: "unavailable",
            worker: "unavailable",
            ollama: "unavailable",
            chatModel: "unknown",
            embeddingModel: "unknown",
          },
        };
        return reply.code(503).send(degraded);
      }
      const readiness = await options.readiness();
      const code = readiness.status === "ready" ? 200 : 503;
      return reply.code(code).send(readiness);
    },
  );
  return app;
}
