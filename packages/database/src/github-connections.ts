import { randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * GitHub connections (ING-002, ADR 0007). Tokens are stored only as AES-256-GCM
 * ciphertext; this module never sees or returns plaintext. Ciphertext is selected only by
 * {@link getConnectionSecret}, used just before a token is decrypted.
 *
 * Race rules (owner requirement: no rotation or disconnect during active imports):
 * - lock order is always repository rows first, then the connection row;
 * - rotation and disconnect lock the connection FOR UPDATE and refuse while any
 *   repository bound to it has a queued, running or cancelling import;
 * - import requests and repository creation take the connection FOR SHARE (or, through
 *   the foreign key, FOR KEY SHARE) in the same transaction that inserts the import, so a
 *   rotation or disconnect either sees that import or runs entirely before it.
 */

export type ConnectionStatus = "active" | "invalid" | "expired";

export type ConnectionSummary = {
  id: string;
  label: string;
  githubLogin: string;
  githubUserId: number;
  status: ConnectionStatus;
  expiresAt: string | null;
  expiresSource: "github" | "owner" | "unknown";
  lastValidatedAt: string | null;
  lastErrorCode: string | null;
  repositoryCount: number;
  activeImportCount: number;
  createdAt: string;
  updatedAt: string;
};

export type ConnectionSecret = {
  id: string;
  ciphertext: Buffer;
  nonce: Buffer;
  keyId: string;
  tokenVersion: number;
  status: "active" | "invalid";
  expiresAt: Date | null;
  githubUserId: number;
};

type ConnectionRow = {
  id: string;
  label: string;
  github_login: string;
  github_user_id: string;
  status: "active" | "invalid";
  expires_at: Date | null;
  expires_source: "github" | "owner" | "unknown";
  last_validated_at: Date | null;
  last_error_code: string | null;
  repository_count: string;
  active_import_count: string;
  created_at: Date;
  updated_at: Date;
};

const CONNECTION_SELECT = `
SELECT c.id, c.label, c.github_login, c.github_user_id, c.status, c.expires_at,
  c.expires_source, c.last_validated_at, c.last_error_code, c.created_at, c.updated_at,
  (SELECT count(*) FROM app.repositories r
     WHERE r.connection_id = c.id AND r.lifecycle = 'active') AS repository_count,
  (SELECT count(*) FROM app.repositories r JOIN app.repository_imports i
     ON i.repository_id = r.id
     WHERE r.connection_id = c.id
       AND i.status IN ('queued', 'running', 'cancel_requested')) AS active_import_count
FROM app.github_connections c`;

function mapConnection(
  row: ConnectionRow,
  now = new Date(),
): ConnectionSummary {
  const expired = row.expires_at !== null && row.expires_at <= now;
  return {
    id: row.id,
    label: row.label,
    githubLogin: row.github_login,
    githubUserId: Number(row.github_user_id),
    status:
      row.status === "invalid" ? "invalid" : expired ? "expired" : "active",
    expiresAt: row.expires_at?.toISOString() ?? null,
    expiresSource: row.expires_source,
    lastValidatedAt: row.last_validated_at?.toISOString() ?? null,
    lastErrorCode: row.last_error_code,
    repositoryCount: Number(row.repository_count),
    activeImportCount: Number(row.active_import_count),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function errorCode(error: unknown) {
  return error && typeof error === "object" && "code" in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

/** Normalises a label for uniqueness: NFC, collapsed spaces, case-insensitive. */
export function connectionLabelKey(label: string) {
  return label.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

const ACTIVE_IMPORTS_FOR_CONNECTION = `
SELECT 1 FROM app.repositories r JOIN app.repository_imports i ON i.repository_id = r.id
WHERE r.connection_id = $1 AND i.status IN ('queued', 'running', 'cancel_requested')
LIMIT 1`;

export function createGitHubConnectionStore(pool: pg.Pool) {
  async function transaction<T>(work: (client: pg.PoolClient) => Promise<T>) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async function listConnections(): Promise<ConnectionSummary[]> {
    const result = await pool.query(
      `${CONNECTION_SELECT} ORDER BY lower(c.label), c.id`,
    );
    return result.rows.map((row) => mapConnection(row));
  }

  async function getConnection(id: string): Promise<ConnectionSummary | null> {
    const result = await pool.query(`${CONNECTION_SELECT} WHERE c.id = $1`, [
      id,
    ]);
    return result.rows[0] ? mapConnection(result.rows[0]) : null;
  }

  /** The number of stored ciphertexts and the key ids they use. */
  async function storedKeyIds(): Promise<string[]> {
    const result = await pool.query(
      "SELECT DISTINCT key_id FROM app.github_connections",
    );
    return result.rows.map((row) => row.key_id as string);
  }

  /** Reserves an id so the caller can bind the ciphertext to it before inserting. */
  function newConnectionId() {
    return randomUUID();
  }

  async function createConnection(input: {
    id: string;
    label: string;
    githubUserId: number;
    githubLogin: string;
    ciphertext: Buffer;
    nonce: Buffer;
    keyId: string;
    expiresAt: string | null;
    expiresSource: "github" | "owner" | "unknown";
  }): Promise<
    | { ok: true; connection: ConnectionSummary }
    | { ok: false; reason: "label_exists" }
  > {
    try {
      await pool.query(
        `INSERT INTO app.github_connections
           (id, label, label_key, github_user_id, github_login, token_kind, ciphertext,
            nonce, key_id, expires_at, expires_source, status, last_validated_at)
         VALUES ($1, $2, $3, $4, $5, 'fine_grained', $6, $7, $8, $9, $10, 'active', now())`,
        [
          input.id,
          input.label,
          connectionLabelKey(input.label),
          input.githubUserId,
          input.githubLogin,
          input.ciphertext,
          input.nonce,
          input.keyId,
          input.expiresAt,
          input.expiresSource,
        ],
      );
    } catch (error) {
      if (errorCode(error) === "23505")
        return { ok: false, reason: "label_exists" };
      throw error;
    }
    const connection = await getConnection(input.id);
    if (!connection) throw new Error("connection vanished after insert");
    return { ok: true, connection };
  }

  /** Ciphertext and binding data for decryption. Never exposed through the API. */
  async function getConnectionSecret(
    id: string,
  ): Promise<ConnectionSecret | null> {
    const result = await pool.query(
      `SELECT id, ciphertext, nonce, key_id, token_version, status, expires_at,
         github_user_id
       FROM app.github_connections WHERE id = $1`,
      [id],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      ciphertext: row.ciphertext,
      nonce: row.nonce,
      keyId: row.key_id,
      tokenVersion: row.token_version,
      status: row.status,
      expiresAt: row.expires_at,
      githubUserId: Number(row.github_user_id),
    };
  }

  /**
   * Replaces the token. Refused while an import of a bound repository is active, or when
   * the token version changed since the caller validated (a concurrent replacement).
   */
  async function replaceToken(input: {
    id: string;
    expectedTokenVersion: number;
    ciphertext: Buffer;
    nonce: Buffer;
    keyId: string;
    expiresAt: string | null;
    expiresSource: "github" | "owner" | "unknown";
  }): Promise<"replaced" | "not_found" | "in_use" | "changed"> {
    return transaction(async (client) => {
      const locked = await client.query(
        "SELECT token_version FROM app.github_connections WHERE id = $1 FOR UPDATE",
        [input.id],
      );
      if (locked.rowCount !== 1) return "not_found";
      if (locked.rows[0].token_version !== input.expectedTokenVersion)
        return "changed";
      const active = await client.query(ACTIVE_IMPORTS_FOR_CONNECTION, [
        input.id,
      ]);
      if (active.rowCount !== 0) return "in_use";
      await client.query(
        `UPDATE app.github_connections SET ciphertext = $2, nonce = $3, key_id = $4,
           token_version = token_version + 1, expires_at = $5, expires_source = $6,
           status = 'active', last_validated_at = now(), last_error_code = NULL,
           updated_at = now()
         WHERE id = $1`,
        [
          input.id,
          input.ciphertext,
          input.nonce,
          input.keyId,
          input.expiresAt,
          input.expiresSource,
        ],
      );
      return "replaced";
    });
  }

  /**
   * Records a validation result (status only; never token material). Review R-21: a
   * success carries `observedUpdatedAt`, the connection's `updatedAt` read before GitHub
   * was asked; it does not revive a connection marked invalid after that moment (a token
   * revoked while the check was in flight stays invalid).
   */
  async function recordValidation(
    id: string,
    tokenVersion: number,
    result:
      | {
          ok: true;
          expiresAt?: string | null;
          expiresSource?: "github";
          observedUpdatedAt?: string;
        }
      | { ok: false; invalid: boolean; code: string },
  ): Promise<boolean> {
    const query = result.ok
      ? pool.query(
          `UPDATE app.github_connections SET status = 'active', last_validated_at = now(),
             last_error_code = NULL,
             expires_at = CASE WHEN $3::boolean THEN $4::timestamptz ELSE expires_at END,
             expires_source = CASE WHEN $3::boolean THEN 'github' ELSE expires_source END,
             updated_at = now()
           WHERE id = $1 AND token_version = $2
             AND NOT ($5::timestamptz IS NOT NULL AND status = 'invalid'
               AND date_trunc('milliseconds', updated_at) > $5::timestamptz)`,
          [
            id,
            tokenVersion,
            result.expiresSource === "github" && result.expiresAt !== undefined,
            result.expiresAt ?? null,
            result.observedUpdatedAt ?? null,
          ],
        )
      : pool.query(
          `UPDATE app.github_connections SET
             status = CASE WHEN $3::boolean THEN 'invalid' ELSE status END,
             last_validated_at = now(), last_error_code = $4, updated_at = now()
           WHERE id = $1 AND token_version = $2`,
          [id, tokenVersion, result.invalid, result.code.slice(0, 40)],
        );
    return ((await query).rowCount ?? 0) === 1;
  }

  /**
   * Marks a connection invalid after GitHub rejected its token during an import. Review
   * R-04: fenced by the token version the import used, so a rejection of a replaced token
   * never marks its replacement invalid. Without a version nothing is recorded.
   */
  async function markInvalid(
    id: string,
    tokenVersion: number | undefined,
  ): Promise<boolean> {
    if (tokenVersion === undefined) return false;
    const result = await pool.query(
      `UPDATE app.github_connections SET status = 'invalid',
         last_error_code = 'credential_invalid', updated_at = now()
       WHERE id = $1 AND token_version = $2`,
      [id, tokenVersion],
    );
    return result.rowCount === 1;
  }

  /**
   * Renames a connection and/or sets the expiry date the owner read from GitHub (owner
   * decision Q9) in one transaction, so a refused expiry never leaves a rename applied
   * (review R-16). An expiry reported by GitHub cannot be overridden.
   */
  async function updateConnection(
    id: string,
    input: { label?: string; expiresAt?: string | null },
  ): Promise<"updated" | "not_found" | "label_exists" | "expiry_from_github"> {
    try {
      return await transaction(async (client) => {
        const locked = await client.query(
          "SELECT expires_source FROM app.github_connections WHERE id = $1 FOR UPDATE",
          [id],
        );
        if (locked.rowCount !== 1) return "not_found";
        if (
          input.expiresAt !== undefined &&
          locked.rows[0].expires_source === "github"
        )
          return "expiry_from_github";
        if (input.label !== undefined)
          await client.query(
            `UPDATE app.github_connections SET label = $2, label_key = $3,
               updated_at = now() WHERE id = $1`,
            [id, input.label, connectionLabelKey(input.label)],
          );
        if (input.expiresAt !== undefined)
          await client.query(
            `UPDATE app.github_connections SET expires_at = $2,
               expires_source = CASE WHEN $2::timestamptz IS NULL THEN 'unknown' ELSE 'owner' END,
               updated_at = now() WHERE id = $1`,
            [id, input.expiresAt],
          );
        return "updated";
      });
    } catch (error) {
      if (errorCode(error) === "23505") return "label_exists";
      throw error;
    }
  }

  /**
   * Disconnects: deletes the ciphertext row. Bound repositories keep their snapshots and
   * become disconnected (connection_id NULL, access_mode stays 'connection'). Refused while
   * any of them has an active import.
   */
  async function deleteConnection(
    id: string,
  ): Promise<"deleted" | "not_found" | "in_use"> {
    return transaction(async (client) => {
      // Repository rows first, then the connection row (the module's lock order).
      await client.query(
        `SELECT id FROM app.repositories WHERE connection_id = $1 ORDER BY id FOR UPDATE`,
        [id],
      );
      const locked = await client.query(
        "SELECT 1 FROM app.github_connections WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (locked.rowCount !== 1) return "not_found";
      const active = await client.query(ACTIVE_IMPORTS_FOR_CONNECTION, [id]);
      if (active.rowCount !== 0) return "in_use";
      await client.query("DELETE FROM app.github_connections WHERE id = $1", [
        id,
      ]);
      return "deleted";
    });
  }

  /** Active repositories bound to a connection, for the disconnect confirmation. */
  async function listBoundRepositories(
    id: string,
  ): Promise<{ id: string; owner: string; name: string }[]> {
    const result = await pool.query(
      `SELECT id, owner, name FROM app.repositories
       WHERE connection_id = $1 AND lifecycle = 'active'
       ORDER BY lower(owner), lower(name)
       LIMIT 200`,
      [id],
    );
    return result.rows.map((row) => ({
      id: row.id,
      owner: row.owner,
      name: row.name,
    }));
  }

  return {
    listConnections,
    getConnection,
    storedKeyIds,
    newConnectionId,
    createConnection,
    getConnectionSecret,
    replaceToken,
    recordValidation,
    markInvalid,
    updateConnection,
    deleteConnection,
    listBoundRepositories,
  };
}

export type GitHubConnectionStore = ReturnType<
  typeof createGitHubConnectionStore
>;
