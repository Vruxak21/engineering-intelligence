import type { FastifyInstance } from "fastify";
import {
  containsGitHubCredential,
  CREDENTIAL_IN_TEXT_FIELD,
} from "@local/ingestion";
import { sendApiError } from "./request-security.ts";

/**
 * T2-05: refuses a recognizable GitHub credential in any request field that is not a
 * credential field: a connection label, a project name, a repository URL, owner or name,
 * or a query parameter. The value is never stored, echoed or logged: the hook runs after
 * authentication and before schema validation and every handler, and the reply carries only a fixed code and message.
 *
 * Only `token` (adding or replacing a connection) and `accessKey` (unlocking) may hold a
 * credential; their own handlers check their format.
 */
const CREDENTIAL_FIELDS = new Set(["token", "accessKey"]);

function holdsCredential(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (typeof value === "string") return containsGitHubCredential(value);
  if (Array.isArray(value))
    return value.some((item) => holdsCredential(item, depth + 1));
  if (value && typeof value === "object")
    return Object.entries(value).some(
      ([key, item]) =>
        // A key could itself be the pasted token.
        containsGitHubCredential(key) ||
        (!CREDENTIAL_FIELDS.has(key) && holdsCredential(item, depth + 1)),
    );
  return false;
}

export function registerCredentialGuard(app: FastifyInstance) {
  app.addHook("preValidation", async (request, reply) => {
    if (holdsCredential(request.body) || holdsCredential(request.query))
      return sendApiError(
        reply,
        400,
        CREDENTIAL_IN_TEXT_FIELD.code,
        CREDENTIAL_IN_TEXT_FIELD.message,
      );
  });
}
