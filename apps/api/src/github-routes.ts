import type { FastifyInstance, FastifyReply } from "fastify";
import type {
  ConnectionSummary,
  GitHubConnectionStore,
  RepositoryStore,
} from "@local/database";
import {
  checkTokenFormat,
  CredentialKeyUnavailableError,
  ImportError,
  IMPORT_ERROR_MESSAGES,
  parseGitHubRepositoryUrl,
  TOKEN_FORMAT_MESSAGES,
  type CredentialVault,
  type GitHubClient,
  type GitHubFailure,
} from "@local/ingestion";
import { sendApiError } from "./request-security.ts";

/**
 * GitHub connections, private repository discovery, batch import and rebinding (ING-002).
 *
 * The token is accepted only in two request bodies (create and replace), checked, used for
 * one GitHub call, encrypted and dropped. No response, log event or error contains it:
 * every response is built from an explicit allowlist of fields.
 */

export type GitHubRouteOptions = {
  connections: Pick<
    GitHubConnectionStore,
    | "listConnections"
    | "getConnection"
    | "newConnectionId"
    | "createConnection"
    | "getConnectionSecret"
    | "replaceToken"
    | "recordValidation"
    | "updateConnection"
    | "deleteConnection"
    | "listBoundRepositories"
  >;
  repositories: Pick<
    RepositoryStore,
    | "createRepositoryWithImport"
    | "listRepositories"
    | "getRebindTarget"
    | "rebindRepository"
    | "getRepository"
  >;
  vault: Pick<CredentialVault, "encrypt" | "decrypt">;
  github: GitHubClient;
  enqueueImport(importId: string): Promise<void>;
  maxAttempts: number;
  log?: (event: Record<string, string | number | boolean>) => void;
};

const UUID_PATTERN =
  "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$";
const idParams = {
  type: "object",
  required: ["id"],
  additionalProperties: false,
  properties: { id: { type: "string", pattern: UUID_PATTERN } },
} as const;
const MAX_BATCH = 20;
const DATE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}$";

function normalizeLabel(value: string) {
  const label = value.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!label || label.length > 80 || /[\u0000-\u001f\u007f]/.test(label))
    return null;
  return label;
}

/** An owner-entered expiry date (YYYY-MM-DD) as the start of that day in UTC. */
function ownerExpiry(
  value: string | null | undefined,
): string | null | "invalid" {
  if (value === undefined || value === null) return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    return "invalid";
  return date.toISOString();
}

/** The fields a connection exposes; nothing else ever leaves the API. */
function publicConnection(connection: ConnectionSummary) {
  return {
    id: connection.id,
    label: connection.label,
    githubLogin: connection.githubLogin,
    status: connection.status,
    expiresAt: connection.expiresAt,
    expiresSource: connection.expiresSource,
    lastValidatedAt: connection.lastValidatedAt,
    lastErrorCode: connection.lastErrorCode,
    repositoryCount: connection.repositoryCount,
    activeImportCount: connection.activeImportCount,
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  };
}

const GITHUB_FAILURE_RESPONSES: Record<
  GitHubFailure["code"],
  { status: number; code: string; message: string }
> = {
  credential_invalid: {
    status: 409,
    code: "credential_invalid",
    message: IMPORT_ERROR_MESSAGES.credential_invalid,
  },
  github_rate_limited: {
    status: 429,
    code: "github_rate_limited",
    // R-09: the page adds the time from `retryAt` when GitHub gave one.
    message: "GitHub rate-limited the request. Try again later.",
  },
  not_found_or_no_access: {
    status: 403,
    code: "access_denied",
    message: IMPORT_ERROR_MESSAGES.access_denied,
  },
  github_unavailable: {
    status: 502,
    code: "github_unavailable",
    message: "GitHub could not be reached. Try again later.",
  },
  github_unexpected: {
    status: 502,
    code: "github_unexpected",
    message: "GitHub returned an unexpected response. Try again later.",
  },
};

function sendGitHubFailure(reply: FastifyReply, failure: GitHubFailure) {
  const mapped = GITHUB_FAILURE_RESPONSES[failure.code];
  return reply
    .code(mapped.status)
    .header("cache-control", "no-store")
    .send({
      error: { code: mapped.code, message: mapped.message },
      ...(failure.retryAt ? { retryAt: failure.retryAt } : {}),
    });
}

const VAULT_FAILURES: Partial<
  Record<string, { status: number; code: string }>
> = {
  connection_missing: { status: 404, code: "not_found" },
  credential_invalid: { status: 409, code: "credential_invalid" },
  credential_expired: { status: 409, code: "credential_expired" },
  credential_unavailable: { status: 503, code: "credential_unavailable" },
};

function sendVaultFailure(reply: FastifyReply, error: unknown) {
  if (error instanceof CredentialKeyUnavailableError)
    return sendApiError(
      reply,
      503,
      "credential_unavailable",
      IMPORT_ERROR_MESSAGES.credential_unavailable,
    );
  if (error instanceof ImportError) {
    const mapped = VAULT_FAILURES[error.code];
    if (mapped)
      return sendApiError(
        reply,
        mapped.status,
        mapped.code,
        mapped.code === "not_found"
          ? "The connection was not found."
          : IMPORT_ERROR_MESSAGES[error.code],
      );
  }
  throw error;
}

function tokenFormatError(reply: FastifyReply, value: unknown) {
  const format = checkTokenFormat(value);
  if (format.ok) return format.token;
  sendApiError(reply, 400, format.code, TOKEN_FORMAT_MESSAGES[format.code]);
  return null;
}

export function registerGitHubRoutes(
  app: FastifyInstance,
  options: GitHubRouteOptions,
) {
  const { connections, repositories, vault, github } = options;
  const log = options.log ?? (() => undefined);

  async function decryptOrReply(
    reply: FastifyReply,
    connectionId: string,
    allowInvalid = false,
  ) {
    try {
      return await vault.decrypt(connectionId, { allowInvalid });
    } catch (error) {
      sendVaultFailure(reply, error);
      return null;
    }
  }

  /** Records that GitHub rejected a token, so imports stop using it. */
  async function noteFailure(
    connectionId: string,
    tokenVersion: number,
    failure: GitHubFailure,
  ) {
    if (failure.code !== "credential_invalid") return;
    await connections
      .recordValidation(connectionId, tokenVersion, {
        ok: false,
        invalid: true,
        code: "credential_invalid",
      })
      .catch(() => undefined);
    log({ event: "github_connection_invalid" });
  }

  type ImportOutcome = {
    owner: string;
    name: string;
    status: string;
    repositoryId?: string;
    importId?: string;
    retryAt?: string;
  };

  /**
   * Imports one private repository through a connection: the server re-checks access
   * against GitHub first (P15), then creates the rows bound to the connection.
   */
  async function importPrivate(
    projectId: string,
    connectionId: string,
    secret: { token: string; tokenVersion: number },
    owner: string,
    name: string,
  ): Promise<ImportOutcome | "project_not_found"> {
    const parsed = parseGitHubRepositoryUrl(
      `https://github.com/${owner}/${name}`,
    );
    if (!parsed.ok) return { owner, name, status: "invalid" };
    const access = await github.getRepository(
      secret.token,
      parsed.value.owner,
      parsed.value.repo,
    );
    if (!access.ok) {
      await noteFailure(connectionId, secret.tokenVersion, access);
      return {
        owner,
        name,
        status:
          access.code === "not_found_or_no_access"
            ? "access_denied"
            : access.code,
        ...(access.retryAt ? { retryAt: access.retryAt } : {}),
      };
    }
    const created = await repositories.createRepositoryWithImport({
      projectId,
      owner: access.repository.owner,
      name: access.repository.name,
      ownerKey: access.repository.ownerKey,
      nameKey: access.repository.nameKey,
      canonicalUrl: access.repository.canonicalUrl,
      maxAttempts: options.maxAttempts,
      connectionId,
      // R-05: bind only if the token whose access was just verified is still current.
      expectedTokenVersion: secret.tokenVersion,
    });
    const display = {
      owner: access.repository.owner,
      name: access.repository.name,
    };
    if (!created.ok && created.reason === "project_not_found")
      return "project_not_found";
    if (!created.ok && created.reason === "duplicate")
      return {
        ...display,
        status: created.deleting ? "deleting" : "exists",
        repositoryId: created.deleting ? undefined : created.repositoryId,
      };
    if (!created.ok && created.reason === "connection_changed")
      return { ...display, status: "connection_changed" };
    if (!created.ok) return { ...display, status: "connection_unusable" };
    await options.enqueueImport(created.importId);
    return {
      ...display,
      status: "created",
      repositoryId: created.repositoryId,
      importId: created.importId,
    };
  }

  // ------------------------------------------------------------ connections

  app.get("/github/connections", async () => ({
    connections: (await connections.listConnections()).map(publicConnection),
  }));

  app.post<{
    Body: { label: string; token: string; expiresOn?: string | null };
  }>(
    "/github/connections",
    {
      bodyLimit: 4096,
      schema: {
        body: {
          type: "object",
          required: ["label", "token"],
          additionalProperties: false,
          properties: {
            label: { type: "string", minLength: 1, maxLength: 200 },
            token: { type: "string", minLength: 1, maxLength: 400 },
            expiresOn: {
              anyOf: [
                { type: "string", pattern: DATE_PATTERN },
                { type: "null" },
              ],
            },
          },
        },
      },
    },
    async (request, reply) => {
      const label = normalizeLabel(request.body.label);
      if (!label)
        return sendApiError(
          reply,
          400,
          "invalid_label",
          "Labels must be 1–80 characters without control characters.",
        );
      const expiry = ownerExpiry(request.body.expiresOn);
      if (expiry === "invalid")
        return sendApiError(
          reply,
          400,
          "invalid_expiry",
          "The expiry date is not a valid date.",
        );
      const token = tokenFormatError(reply, request.body.token);
      if (token === null) return reply;
      const identity = await github.getAuthenticatedUser(token);
      if (!identity.ok) return sendGitHubFailure(reply, identity);
      const id = connections.newConnectionId();
      let encrypted;
      try {
        encrypted = await vault.encrypt(id, token);
      } catch (error) {
        return sendVaultFailure(reply, error);
      }
      const created = await connections.createConnection({
        id,
        label,
        githubUserId: identity.user.id,
        githubLogin: identity.user.login,
        ciphertext: encrypted.ciphertext,
        nonce: encrypted.nonce,
        keyId: encrypted.keyId,
        expiresAt: identity.expiresAt ?? expiry,
        expiresSource: identity.expiresAt
          ? "github"
          : expiry
            ? "owner"
            : "unknown",
      });
      if (!created.ok)
        return sendApiError(
          reply,
          409,
          "connection_label_exists",
          "A connection with this label already exists.",
        );
      log({ event: "github_connection_added" });
      return reply
        .code(201)
        .send({ connection: publicConnection(created.connection) });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/github/connections/:id/validate",
    { bodyLimit: 1024, schema: { params: idParams } },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      // R-21: what the connection looked like before GitHub is asked.
      const observed = await connections.getConnection(id);
      const secret = await decryptOrReply(reply, id, true);
      if (!secret) return reply;
      const identity = await github.getAuthenticatedUser(secret.token);
      if (!identity.ok) {
        if (identity.code === "credential_invalid")
          await noteFailure(id, secret.tokenVersion, identity);
        else
          await connections
            .recordValidation(id, secret.tokenVersion, {
              ok: false,
              invalid: false,
              code: identity.code,
            })
            .catch(() => undefined);
        return sendGitHubFailure(reply, identity);
      }
      if (identity.user.id !== secret.githubUserId)
        return sendApiError(
          reply,
          409,
          "credential_user_mismatch",
          "The token now belongs to a different GitHub account. Add it as a new connection.",
        );
      const recorded = await connections.recordValidation(
        id,
        secret.tokenVersion,
        {
          ok: true,
          ...(identity.expiresAt
            ? {
                expiresAt: identity.expiresAt,
                expiresSource: "github" as const,
              }
            : {}),
          ...(observed ? { observedUpdatedAt: observed.updatedAt } : {}),
        },
      );
      // R-21: the token was replaced, or an import marked it rejected, while GitHub was
      // being asked; the stored state stands, so do not report success.
      if (!recorded)
        return sendApiError(
          reply,
          409,
          "connection_changed",
          "The connection changed while it was being checked. Check it again.",
        );
      log({ event: "github_connection_validated" });
      const connection = await connections.getConnection(id);
      if (!connection)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The connection was not found.",
        );
      return { connection: publicConnection(connection) };
    },
  );

  app.put<{
    Params: { id: string };
    Body: { token: string; expiresOn?: string | null };
  }>(
    "/github/connections/:id/token",
    {
      bodyLimit: 4096,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["token"],
          additionalProperties: false,
          properties: {
            token: { type: "string", minLength: 1, maxLength: 400 },
            expiresOn: {
              anyOf: [
                { type: "string", pattern: DATE_PATTERN },
                { type: "null" },
              ],
            },
          },
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      const expiry = ownerExpiry(request.body.expiresOn);
      if (expiry === "invalid")
        return sendApiError(
          reply,
          400,
          "invalid_expiry",
          "The expiry date is not a valid date.",
        );
      const token = tokenFormatError(reply, request.body.token);
      if (token === null) return reply;
      const existing = await connections.getConnectionSecret(id);
      if (!existing)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The connection was not found.",
        );
      const identity = await github.getAuthenticatedUser(token);
      if (!identity.ok) return sendGitHubFailure(reply, identity);
      // Repositories are never silently fetched as a different GitHub identity.
      if (identity.user.id !== existing.githubUserId)
        return sendApiError(
          reply,
          409,
          "credential_user_mismatch",
          "The new token belongs to a different GitHub account. Add it as a new connection.",
        );
      let encrypted;
      try {
        encrypted = await vault.encrypt(id, token);
      } catch (error) {
        return sendVaultFailure(reply, error);
      }
      const result = await connections.replaceToken({
        id,
        expectedTokenVersion: existing.tokenVersion,
        ciphertext: encrypted.ciphertext,
        nonce: encrypted.nonce,
        keyId: encrypted.keyId,
        expiresAt: identity.expiresAt ?? expiry,
        expiresSource: identity.expiresAt
          ? "github"
          : expiry
            ? "owner"
            : "unknown",
      });
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The connection was not found.",
        );
      if (result === "in_use")
        return sendApiError(
          reply,
          409,
          "connection_in_use",
          "Imports using this connection are in progress. Wait for them to finish or cancel them, then try again.",
        );
      if (result === "changed")
        return sendApiError(
          reply,
          409,
          "connection_changed",
          "The token was changed by another request. Reload and try again.",
        );
      log({ event: "github_connection_replaced" });
      const connection = await connections.getConnection(id);
      return { connection: connection ? publicConnection(connection) : null };
    },
  );

  app.put<{
    Params: { id: string };
    Body: { label?: string; expiresOn?: string | null };
  }>(
    "/github/connections/:id",
    {
      bodyLimit: 1024,
      schema: {
        params: idParams,
        body: {
          type: "object",
          additionalProperties: false,
          minProperties: 1,
          properties: {
            label: { type: "string", minLength: 1, maxLength: 200 },
            expiresOn: {
              anyOf: [
                { type: "string", pattern: DATE_PATTERN },
                { type: "null" },
              ],
            },
          },
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      // R-16: validate both fields first, then apply them in one transaction.
      let label: string | undefined;
      if (request.body.label !== undefined) {
        label = normalizeLabel(request.body.label) ?? undefined;
        if (!label)
          return sendApiError(
            reply,
            400,
            "invalid_label",
            "Labels must be 1–80 characters without control characters.",
          );
      }
      let expiresAt: string | null | undefined;
      if (request.body.expiresOn !== undefined) {
        const expiry = ownerExpiry(request.body.expiresOn);
        if (expiry === "invalid")
          return sendApiError(
            reply,
            400,
            "invalid_expiry",
            "The expiry date is not a valid date.",
          );
        expiresAt = expiry;
      }
      if (label !== undefined || expiresAt !== undefined) {
        const updated = await connections.updateConnection(id, {
          ...(label !== undefined ? { label } : {}),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        });
        if (updated === "not_found")
          return sendApiError(
            reply,
            404,
            "not_found",
            "The connection was not found.",
          );
        if (updated === "label_exists")
          return sendApiError(
            reply,
            409,
            "connection_label_exists",
            "A connection with this label already exists.",
          );
        if (updated === "expiry_from_github")
          return sendApiError(
            reply,
            409,
            "expiry_from_github",
            "GitHub reports this token's expiry date, so it cannot be changed here.",
          );
      }
      const connection = await connections.getConnection(id);
      if (!connection)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The connection was not found.",
        );
      return { connection: publicConnection(connection) };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/github/connections/:id/repositories-bound",
    { schema: { params: idParams } },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      if (!(await connections.getConnection(id)))
        return sendApiError(
          reply,
          404,
          "not_found",
          "The connection was not found.",
        );
      return { repositories: await connections.listBoundRepositories(id) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/github/connections/:id",
    { schema: { params: idParams } },
    async (request, reply) => {
      const result = await connections.deleteConnection(
        request.params.id.toLowerCase(),
      );
      if (result === "not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The connection was not found.",
        );
      if (result === "in_use")
        return sendApiError(
          reply,
          409,
          "connection_in_use",
          "Imports using this connection are in progress. Wait for them to finish or cancel them, then try again.",
        );
      log({ event: "github_connection_removed" });
      return reply.code(204).send();
    },
  );

  // -------------------------------------------------------------- discovery

  app.get<{
    Params: { id: string };
    Querystring: {
      page?: number;
      visibility?: "private" | "all";
      projectId?: string;
    };
  }>(
    "/github/connections/:id/repositories",
    {
      schema: {
        params: idParams,
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            page: { type: "integer", minimum: 1, maximum: 50, default: 1 },
            visibility: {
              type: "string",
              enum: ["private", "all"],
              default: "private",
            },
            projectId: { type: "string", pattern: UUID_PATTERN },
          },
        },
      },
    },
    async (request, reply) => {
      const id = request.params.id.toLowerCase();
      const secret = await decryptOrReply(reply, id);
      if (!secret) return reply;
      const page = await github.listRepositories(secret.token, {
        page: request.query.page ?? 1,
        visibility: request.query.visibility ?? "private",
      });
      if (!page.ok) {
        await noteFailure(id, secret.tokenVersion, page);
        return sendGitHubFailure(reply, page);
      }
      let existing = new Set<string>();
      if (request.query.projectId) {
        const inProject = await repositories.listRepositories(
          request.query.projectId.toLowerCase(),
        );
        // ING-003: archive and local repositories have no owner and never match.
        existing = new Set(
          (inProject ?? []).flatMap((repository) =>
            repository.provider === "github" && repository.owner
              ? [
                  `${repository.owner.toLowerCase()}/${repository.name.toLowerCase()}`,
                ]
              : [],
          ),
        );
      }
      return {
        repositories: page.repositories.map((repository) => ({
          owner: repository.owner,
          name: repository.name,
          private: repository.private,
          archived: repository.archived,
          defaultBranch: repository.defaultBranch,
          description: repository.description,
          sizeKb: repository.sizeKb,
          inProject: existing.has(
            `${repository.ownerKey}/${repository.nameKey}`,
          ),
        })),
        nextPage: page.nextPage,
      };
    },
  );

  // ----------------------------------------------------------- batch import

  app.post<{
    Params: { id: string };
    Body: {
      connectionId: string;
      repositories: { owner: string; name: string }[];
    };
  }>(
    "/projects/:id/repositories/batch",
    {
      bodyLimit: 16 * 1024,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["connectionId", "repositories"],
          additionalProperties: false,
          properties: {
            connectionId: { type: "string", pattern: UUID_PATTERN },
            repositories: {
              type: "array",
              minItems: 1,
              maxItems: MAX_BATCH,
              items: {
                type: "object",
                required: ["owner", "name"],
                additionalProperties: false,
                properties: {
                  owner: { type: "string", minLength: 1, maxLength: 39 },
                  name: { type: "string", minLength: 1, maxLength: 100 },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const projectId = request.params.id.toLowerCase();
      const connectionId = request.body.connectionId.toLowerCase();
      const secret = await decryptOrReply(reply, connectionId);
      if (!secret) return reply;
      const results: ImportOutcome[] = [];
      let stop: string | null = null;
      for (const item of request.body.repositories) {
        if (stop) {
          results.push({ owner: item.owner, name: item.name, status: stop });
          continue;
        }
        const outcome = await importPrivate(
          projectId,
          connectionId,
          secret,
          item.owner,
          item.name,
        );
        if (outcome === "project_not_found")
          return sendApiError(
            reply,
            404,
            "not_found",
            "The project was not found.",
          );
        if (
          outcome.status === "credential_invalid" ||
          outcome.status === "github_rate_limited" ||
          outcome.status === "connection_unusable" ||
          outcome.status === "connection_changed"
        )
          stop = outcome.status;
        results.push(outcome);
      }
      return reply.code(200).send({ results });
    },
  );

  app.post<{
    Params: { id: string };
    Body: { url: string; connectionId: string };
  }>(
    "/projects/:id/repositories/private",
    {
      bodyLimit: 16 * 1024,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["url", "connectionId"],
          additionalProperties: false,
          properties: {
            url: { type: "string", maxLength: 4096 },
            connectionId: { type: "string", pattern: UUID_PATTERN },
          },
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
      const connectionId = request.body.connectionId.toLowerCase();
      const secret = await decryptOrReply(reply, connectionId);
      if (!secret) return reply;
      const outcome = await importPrivate(
        request.params.id.toLowerCase(),
        connectionId,
        secret,
        parsed.value.owner,
        parsed.value.repo,
      );
      if (outcome === "project_not_found")
        return sendApiError(
          reply,
          404,
          "not_found",
          "The project was not found.",
        );
      if (outcome.status === "created")
        return reply.code(201).send({
          repositoryId: outcome.repositoryId,
          importId: outcome.importId,
        });
      if (outcome.status === "exists")
        return reply.code(409).send({
          error: {
            code: "repository_exists",
            message: "This repository is already in the project.",
          },
          repositoryId: outcome.repositoryId,
        });
      if (outcome.status === "deleting")
        return sendApiError(
          reply,
          409,
          "repository_deleting",
          "This repository is being deleted. Try again when deletion finishes.",
        );
      if (outcome.status === "connection_unusable")
        return sendApiError(
          reply,
          409,
          "connection_unusable",
          "This connection cannot be used: its token is invalid or expired. Replace it in Settings.",
        );
      if (outcome.status === "connection_changed")
        return sendApiError(
          reply,
          409,
          "connection_changed",
          "The connection's token changed during the check. Try again.",
        );
      const failure = (
        {
          access_denied: "not_found_or_no_access",
          credential_invalid: "credential_invalid",
          github_rate_limited: "github_rate_limited",
          github_unavailable: "github_unavailable",
          github_unexpected: "github_unexpected",
        } as const
      )[outcome.status as "access_denied"];
      return sendGitHubFailure(reply, {
        ok: false,
        code: failure ?? "github_unexpected",
        ...(outcome.retryAt ? { retryAt: outcome.retryAt } : {}),
      });
    },
  );

  // --------------------------------------------------------------- rebinding

  app.post<{ Params: { id: string }; Body: { connectionId: string } }>(
    "/repositories/:id/connection",
    {
      bodyLimit: 1024,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["connectionId"],
          additionalProperties: false,
          properties: {
            connectionId: { type: "string", pattern: UUID_PATTERN },
          },
        },
      },
    },
    async (request, reply) => {
      const repositoryId = request.params.id.toLowerCase();
      const connectionId = request.body.connectionId.toLowerCase();
      const target = await repositories.getRebindTarget(repositoryId);
      if (!target)
        return sendApiError(
          reply,
          404,
          "not_found",
          "The repository was not found.",
        );
      if (target.accessMode !== "connection")
        return sendApiError(
          reply,
          409,
          "repository_not_private",
          "Public repositories are imported without a connection.",
        );
      const secret = await decryptOrReply(reply, connectionId);
      if (!secret) return reply;
      // Owner requirement (Q4): verify access before rebinding.
      const access = await github.getRepository(
        secret.token,
        target.owner,
        target.name,
      );
      if (!access.ok) {
        await noteFailure(connectionId, secret.tokenVersion, access);
        return sendGitHubFailure(reply, access);
      }
      const result = await repositories.rebindRepository({
        repositoryId,
        connectionId,
        tokenVersion: secret.tokenVersion,
      });
      const failures: Record<string, [number, string, string]> = {
        not_found: [404, "not_found", "The repository was not found."],
        not_private: [
          409,
          "repository_not_private",
          "Public repositories are imported without a connection.",
        ],
        import_active: [
          409,
          "import_active",
          "Wait for the current import to finish, then try again.",
        ],
        connection_not_found: [
          404,
          "not_found",
          "The connection was not found.",
        ],
        connection_changed: [
          409,
          "connection_changed",
          "The connection's token changed during the check. Try again.",
        ],
      };
      if (result !== "rebound") {
        const [status, code, message] = failures[result]!;
        return sendApiError(reply, status, code, message);
      }
      log({ event: "repository_rebound" });
      return { repository: await repositories.getRepository(repositoryId) };
    },
  );

  return { decryptOrReply, noteFailure };
}
