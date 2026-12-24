import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * Request-boundary protection for the loopback API (ING-001).
 *
 * The API is called only by the local Next.js server and local tools, never directly by a
 * browser. These checks stop DNS-rebinding (Host), browser cross-site requests (Origin and
 * Sec-Fetch-Site) and form-encoded CSRF (JSON-only mutations). They complement, and do
 * not replace, the same checks in the Next.js route handlers.
 */

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host || host.length > 255) return false;
  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(
    host,
  );
  if (!match) return false;
  const hostname = (match[1] ?? "").toLowerCase();
  if (match[2] !== undefined) {
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  }
  return LOOPBACK_HOSTNAMES.has(hostname);
}

export function sendApiError(
  reply: FastifyReply,
  status: number,
  code: string,
  message: string,
) {
  return reply
    .code(status)
    .header("cache-control", "no-store")
    .send({ error: { code, message } });
}

function isJsonContentType(value: string | undefined) {
  if (!value) return false;
  const type = value.split(";")[0]?.trim().toLowerCase();
  return type === "application/json";
}

/**
 * Strict request shapes (ING-001 F-01). Every route accepts only the query parameters and
 * body fields its schema declares; anything else is rejected with 400 rather than stripped.
 * Routes without their own schema get an empty one, so unknown fields cannot slip through.
 */
const EMPTY_OBJECT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {},
} as const;

/**
 * ING-003 (Q11): the one route that accepts a non-JSON body. It is marked in its route
 * config, takes only these media types, and streams the body itself under its own limits.
 */
declare module "fastify" {
  interface FastifyContextConfig {
    /** ING-003: the route streams a ZIP body instead of accepting JSON. */
    rawUpload?: boolean;
  }
}

export const RAW_UPLOAD_TYPES = new Set([
  "application/zip",
  "application/x-zip-compressed",
]);

function isRawUploadRoute(request: FastifyRequest) {
  const config = request.routeOptions?.config as
    { rawUpload?: boolean } | undefined;
  return config?.rawUpload === true;
}

function hasRequestBody(request: FastifyRequest) {
  const length = request.headers["content-length"];
  if (request.headers["transfer-encoding"] !== undefined) return true;
  return length !== undefined && length !== "0";
}

export function registerRequestSecurity(app: FastifyInstance) {
  app.addHook("onRoute", (route) => {
    const schema = { ...(route.schema ?? {}) };
    if (schema.querystring === undefined)
      schema.querystring = EMPTY_OBJECT_SCHEMA;
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    const rawUpload =
      (route.config as { rawUpload?: boolean } | undefined)?.rawUpload === true;
    if (methods.includes("POST") && schema.body === undefined && !rawUpload)
      schema.body = EMPTY_OBJECT_SCHEMA;
    route.schema = schema;
  });
  app.addHook(
    "onRequest",
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!isLoopbackHostHeader(request.headers.host))
        return sendApiError(
          reply,
          421,
          "invalid_host",
          "The request host is not allowed.",
        );
      if (request.headers.origin !== undefined)
        return sendApiError(
          reply,
          403,
          "cross_origin_forbidden",
          "Browser requests must go through the web application.",
        );
      const fetchSite = request.headers["sec-fetch-site"];
      if (fetchSite === "cross-site" || fetchSite === "same-site")
        return sendApiError(
          reply,
          403,
          "cross_origin_forbidden",
          "Browser requests must go through the web application.",
        );
      if (isRawUploadRoute(request)) {
        const type = request.headers["content-type"]
          ?.split(";")[0]
          ?.trim()
          .toLowerCase();
        if (request.method !== "POST" || !type || !RAW_UPLOAD_TYPES.has(type))
          return sendApiError(
            reply,
            415,
            "unsupported_media_type",
            "Uploads must be ZIP archives (application/zip).",
          );
        return;
      }
      if (
        (request.method === "POST" ||
          request.method === "PUT" ||
          request.method === "PATCH") &&
        !isJsonContentType(request.headers["content-type"])
      )
        return sendApiError(
          reply,
          415,
          "unsupported_media_type",
          "Requests must use application/json.",
        );
      if (
        request.method !== "POST" &&
        request.method !== "PUT" &&
        request.method !== "PATCH" &&
        hasRequestBody(request)
      )
        return sendApiError(
          reply,
          400,
          "invalid_request",
          "This request does not accept a body.",
        );
    },
  );
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    return payload;
  });
}
