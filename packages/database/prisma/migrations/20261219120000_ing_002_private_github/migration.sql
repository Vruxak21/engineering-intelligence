-- ING-002: private GitHub repositories, encrypted GitHub connections and local sessions.
-- Raw SQL in the "app" schema, following ADR 0006. Tables created here receive data-only
-- privileges for the application role through the default privileges of the earlier
-- ING-001 migrations.

-- GitHub connections. The fine-grained token is stored only as AES-256-GCM ciphertext; the
-- key lives in a separate owner-only key file, never in the database (ADR 0007). "key_id"
-- is a fingerprint of that key, so a wrong key file is detected without trial decryption.
CREATE TABLE "app"."github_connections" (
  "id" UUID PRIMARY KEY,
  "label" TEXT NOT NULL CHECK (char_length("label") BETWEEN 1 AND 80),
  "label_key" TEXT NOT NULL UNIQUE,
  "github_user_id" BIGINT NOT NULL CHECK ("github_user_id" > 0),
  "github_login" TEXT NOT NULL CHECK (char_length("github_login") BETWEEN 1 AND 39),
  "token_kind" TEXT NOT NULL CHECK ("token_kind" = 'fine_grained'),
  "ciphertext" BYTEA NOT NULL CHECK (octet_length("ciphertext") BETWEEN 17 AND 1024),
  "nonce" BYTEA NOT NULL CHECK (octet_length("nonce") = 12),
  "key_id" TEXT NOT NULL CHECK ("key_id" ~ '^[0-9a-f]{32}$'),
  -- Bumped on every token change, so a worker can tell that a rotation happened.
  "token_version" INTEGER NOT NULL DEFAULT 1 CHECK ("token_version" >= 1),
  "expires_at" TIMESTAMPTZ,
  "expires_source" TEXT NOT NULL DEFAULT 'unknown'
    CHECK ("expires_source" IN ('github', 'owner', 'unknown')),
  "status" TEXT NOT NULL DEFAULT 'active' CHECK ("status" IN ('active', 'invalid')),
  "last_validated_at" TIMESTAMPTZ,
  "last_error_code" TEXT CHECK (char_length("last_error_code") <= 40),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- How a repository is fetched. "anonymous" repositories are public imports (ING-001) and
-- never use a token. "connection" repositories are fetched with a GitHub connection; when
-- that connection is removed, connection_id becomes NULL and the repository is shown as
-- disconnected (never as anonymous) until it is rebound after a verified access check.
ALTER TABLE "app"."repositories"
  ADD COLUMN "access_mode" TEXT NOT NULL DEFAULT 'anonymous'
    CHECK ("access_mode" IN ('anonymous', 'connection')),
  ADD COLUMN "connection_id" UUID
    REFERENCES "app"."github_connections" ("id") ON DELETE SET NULL,
  ADD COLUMN "visibility" TEXT CHECK ("visibility" IN ('public', 'private')),
  ADD CONSTRAINT "repositories_anonymous_has_no_connection"
    CHECK ("access_mode" = 'connection' OR "connection_id" IS NULL);
CREATE INDEX "repositories_connection_idx" ON "app"."repositories" ("connection_id")
  WHERE "connection_id" IS NOT NULL;

-- Local sessions (ING-002 Q13). Only the SHA-256 hash of the session secret is stored.
-- "access_key_id" ties a session to the access key it was created with, so replacing the
-- key file ends every session.
CREATE TABLE "app"."local_sessions" (
  "id" UUID PRIMARY KEY,
  "token_hash" BYTEA NOT NULL UNIQUE CHECK (octet_length("token_hash") = 32),
  "access_key_id" TEXT NOT NULL CHECK ("access_key_id" ~ '^[0-9a-f]{32}$'),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "local_sessions_expiry_after_creation" CHECK ("expires_at" > "created_at")
);
CREATE INDEX "local_sessions_expiry_idx" ON "app"."local_sessions" ("expires_at");
