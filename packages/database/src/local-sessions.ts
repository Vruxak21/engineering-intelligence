import { createHash, randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * Local sessions (ING-002, owner decision Q13). A session secret is 64 random bytes in two
 * halves: the cookie half (an HttpOnly cookie) and the binding half (origin-scoped browser
 * storage), so a cookie read by another local port is useless alone (review R-01). Only
 * the SHA-256 hash of the whole secret is stored; secrets of the earlier single-half
 * format no longer match, so their owners simply unlock again. A session is
 * valid while it is younger than its absolute expiry, has been used within the idle limit,
 * and was created with the current access key (replacing the key file ends all sessions).
 */

export const SESSION_IDLE_MS = 12 * 60 * 60 * 1000;
export const SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
/** last_seen_at is refreshed at most this often, to avoid a write per request. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const SESSION_SECRET_PATTERN = /^[0-9a-f]{128}$/;

export function hashSessionSecret(secret: string): Buffer {
  return createHash("sha256").update(secret, "utf8").digest();
}

export function isWellFormedSessionSecret(value: unknown): value is string {
  return typeof value === "string" && SESSION_SECRET_PATTERN.test(value);
}

export function createLocalSessionStore(pool: pg.Pool) {
  async function createSession(accessKeyId: string): Promise<{
    secret: string;
    expiresAt: string;
  }> {
    const secret = randomBytes(64).toString("hex");
    const result = await pool.query(
      `INSERT INTO app.local_sessions (id, token_hash, access_key_id, expires_at)
       VALUES ($1, $2, $3, now() + ($4::integer * interval '1 millisecond'))
       RETURNING expires_at`,
      [
        randomUUID(),
        hashSessionSecret(secret),
        accessKeyId,
        SESSION_ABSOLUTE_MS,
      ],
    );
    // Expired sessions are removed opportunistically; nothing depends on it.
    await pool
      .query("DELETE FROM app.local_sessions WHERE expires_at < now()")
      .catch(() => undefined);
    return { secret, expiresAt: result.rows[0].expires_at.toISOString() };
  }

  /** True when the secret names a live session for this access key. */
  async function verifySession(
    secret: string,
    accessKeyId: string,
  ): Promise<boolean> {
    if (!isWellFormedSessionSecret(secret)) return false;
    const result = await pool.query(
      `UPDATE app.local_sessions SET last_seen_at = now()
       WHERE token_hash = $1 AND access_key_id = $2 AND expires_at > now()
         AND last_seen_at > now() - ($3::integer * interval '1 millisecond')
         AND last_seen_at < now() - ($4::integer * interval '1 millisecond')
       RETURNING id`,
      [
        hashSessionSecret(secret),
        accessKeyId,
        SESSION_IDLE_MS,
        TOUCH_INTERVAL_MS,
      ],
    );
    if (result.rowCount === 1) return true;
    // Recently touched sessions are checked without a write.
    const fresh = await pool.query(
      `SELECT 1 FROM app.local_sessions
       WHERE token_hash = $1 AND access_key_id = $2 AND expires_at > now()
         AND last_seen_at > now() - ($3::integer * interval '1 millisecond')`,
      [hashSessionSecret(secret), accessKeyId, SESSION_IDLE_MS],
    );
    return fresh.rowCount === 1;
  }

  async function deleteSession(secret: string): Promise<void> {
    if (!isWellFormedSessionSecret(secret)) return;
    await pool.query("DELETE FROM app.local_sessions WHERE token_hash = $1", [
      hashSessionSecret(secret),
    ]);
  }

  /** "Sign out everywhere". */
  async function deleteAllSessions(): Promise<number> {
    const result = await pool.query("DELETE FROM app.local_sessions");
    return result.rowCount ?? 0;
  }

  return { createSession, verifySession, deleteSession, deleteAllSessions };
}

export type LocalSessionStore = ReturnType<typeof createLocalSessionStore>;
