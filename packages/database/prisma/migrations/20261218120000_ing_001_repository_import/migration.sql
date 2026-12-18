-- ING-001: public GitHub repository import.
-- Additive only. The "app" schema is managed by hand-written SQL (row locks, partial
-- unique indexes and byte-exact path keys cannot be expressed in the Prisma schema) and is
-- intentionally not listed in schema.prisma, so Prisma never diffs or drops it.

CREATE SCHEMA IF NOT EXISTS "app";

CREATE TABLE "app"."projects" (
  "id" UUID PRIMARY KEY,
  "name" TEXT NOT NULL CHECK (char_length("name") BETWEEN 1 AND 80),
  "name_key" TEXT NOT NULL UNIQUE,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE "app"."repositories" (
  "id" UUID PRIMARY KEY,
  "project_id" UUID NOT NULL REFERENCES "app"."projects" ("id") ON DELETE RESTRICT,
  "provider" TEXT NOT NULL CHECK ("provider" = 'github'),
  "owner" TEXT NOT NULL CHECK (char_length("owner") BETWEEN 1 AND 39),
  "name" TEXT NOT NULL CHECK (char_length("name") BETWEEN 1 AND 100),
  "owner_key" TEXT NOT NULL,
  "name_key" TEXT NOT NULL,
  "canonical_url" TEXT NOT NULL CHECK ("canonical_url" LIKE 'https://github.com/%.git'),
  "default_branch" TEXT CHECK (char_length("default_branch") <= 255),
  "description" TEXT CHECK (char_length("description") <= 500),
  "archived" BOOLEAN,
  "remote_size_kb" BIGINT CHECK ("remote_size_kb" >= 0),
  "lifecycle" TEXT NOT NULL DEFAULT 'active' CHECK ("lifecycle" IN ('active', 'deleting')),
  "current_snapshot_id" UUID,
  "storage_id" UUID NOT NULL UNIQUE,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "delete_requested_at" TIMESTAMPTZ,
  CONSTRAINT "repositories_unique_remote" UNIQUE ("project_id", "provider", "owner_key", "name_key")
);
CREATE INDEX "repositories_project_idx" ON "app"."repositories" ("project_id", "created_at");

CREATE TABLE "app"."repository_snapshots" (
  "id" UUID PRIMARY KEY,
  "repository_id" UUID NOT NULL REFERENCES "app"."repositories" ("id") ON DELETE CASCADE,
  "import_id" UUID NOT NULL,
  "commit_sha" CHAR(40) NOT NULL CHECK ("commit_sha" ~ '^[0-9a-f]{40}$'),
  "ref_name" TEXT NOT NULL CHECK (char_length("ref_name") BETWEEN 1 AND 255),
  "rules_version" INTEGER NOT NULL CHECK ("rules_version" >= 1),
  "state" TEXT NOT NULL CHECK ("state" IN ('staging', 'published', 'superseded', 'pruning')),
  "file_count" INTEGER NOT NULL DEFAULT 0 CHECK ("file_count" >= 0),
  "included_count" INTEGER NOT NULL DEFAULT 0 CHECK ("included_count" >= 0),
  "excluded_count" INTEGER NOT NULL DEFAULT 0 CHECK ("excluded_count" >= 0),
  "included_bytes" BIGINT NOT NULL DEFAULT 0 CHECK ("included_bytes" >= 0),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "published_at" TIMESTAMPTZ,
  "superseded_at" TIMESTAMPTZ,
  CONSTRAINT "repository_snapshots_id_repository" UNIQUE ("id", "repository_id")
);
CREATE INDEX "repository_snapshots_repository_idx" ON "app"."repository_snapshots" ("repository_id", "state");
-- At most one published snapshot per repository.
CREATE UNIQUE INDEX "repository_snapshots_one_published" ON "app"."repository_snapshots" ("repository_id") WHERE "state" = 'published';

-- The current snapshot must belong to the same repository.
ALTER TABLE "app"."repositories"
  ADD CONSTRAINT "repositories_current_snapshot_fk"
  FOREIGN KEY ("current_snapshot_id", "id")
  REFERENCES "app"."repository_snapshots" ("id", "repository_id")
  DEFERRABLE INITIALLY IMMEDIATE;

-- Paths are stored as raw bytes (Git paths need not be UTF-8). Uniqueness uses a SHA-256 of
-- the bytes, so long paths never exceed B-tree entry limits and distinct non-UTF-8 paths
-- never collide through lossy decoding.
CREATE TABLE "app"."snapshot_files" (
  "snapshot_id" UUID NOT NULL REFERENCES "app"."repository_snapshots" ("id") ON DELETE CASCADE,
  "ordinal" INTEGER NOT NULL CHECK ("ordinal" >= 0),
  "path_bytes" BYTEA NOT NULL CHECK (octet_length("path_bytes") BETWEEN 1 AND 32768),
  "path_sha256" BYTEA NOT NULL CHECK (octet_length("path_sha256") = 32),
  "display_path" TEXT NOT NULL CHECK (char_length("display_path") BETWEEN 1 AND 1024),
  "path_utf8" BOOLEAN NOT NULL,
  "object_type" TEXT NOT NULL CHECK ("object_type" IN ('blob', 'commit')),
  "object_sha" CHAR(40) NOT NULL CHECK ("object_sha" ~ '^[0-9a-f]{40}$'),
  "mode" TEXT NOT NULL CHECK ("mode" IN ('100644', '100755', '120000', '160000')),
  "size_bytes" BIGINT CHECK ("size_bytes" >= 0),
  "included" BOOLEAN NOT NULL,
  "exclusion_reason" TEXT CHECK ("exclusion_reason" IN (
    'invalid_path', 'submodule', 'symlink', 'sensitive', 'vendored_or_generated',
    'lockfile_or_minified', 'binary_extension', 'too_large', 'lfs_pointer', 'binary_content')),
  "language" TEXT CHECK (char_length("language") <= 40),
  PRIMARY KEY ("snapshot_id", "ordinal"),
  CONSTRAINT "snapshot_files_unique_path" UNIQUE ("snapshot_id", "path_sha256"),
  CONSTRAINT "snapshot_files_reason_matches" CHECK (("included" AND "exclusion_reason" IS NULL) OR (NOT "included" AND "exclusion_reason" IS NOT NULL)),
  -- Gitlinks (submodules) reference a commit in another repository: no blob, no size, never included.
  CONSTRAINT "snapshot_files_gitlink_shape" CHECK (("mode" = '160000') = ("object_type" = 'commit')),
  CONSTRAINT "snapshot_files_gitlink_size" CHECK (("object_type" = 'commit') = ("size_bytes" IS NULL)),
  CONSTRAINT "snapshot_files_gitlink_excluded" CHECK ("object_type" = 'blob' OR NOT "included"),
  CONSTRAINT "snapshot_files_non_utf8_excluded" CHECK ("path_utf8" OR NOT "included")
);
CREATE INDEX "snapshot_files_included_idx" ON "app"."snapshot_files" ("snapshot_id", "included", "ordinal");

CREATE TABLE "app"."repository_imports" (
  "id" UUID PRIMARY KEY,
  "repository_id" UUID NOT NULL REFERENCES "app"."repositories" ("id") ON DELETE CASCADE,
  "status" TEXT NOT NULL CHECK ("status" IN ('queued', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled')),
  "phase" TEXT NOT NULL DEFAULT 'queued' CHECK ("phase" IN ('queued', 'resolving', 'cloning', 'discovering', 'publishing', 'done')),
  "progress_percent" SMALLINT NOT NULL DEFAULT 0 CHECK ("progress_percent" BETWEEN 0 AND 100),
  "received_bytes" BIGINT NOT NULL DEFAULT 0 CHECK ("received_bytes" >= 0),
  "files_discovered" INTEGER NOT NULL DEFAULT 0 CHECK ("files_discovered" >= 0),
  "attempt" INTEGER NOT NULL DEFAULT 0 CHECK ("attempt" >= 0),
  "max_attempts" INTEGER NOT NULL DEFAULT 3 CHECK ("max_attempts" BETWEEN 1 AND 10),
  "error_code" TEXT CHECK (char_length("error_code") <= 40),
  "error_message" TEXT CHECK (char_length("error_message") <= 500),
  "commit_sha" CHAR(40) CHECK ("commit_sha" ~ '^[0-9a-f]{40}$'),
  "snapshot_id" UUID,
  "unchanged" BOOLEAN NOT NULL DEFAULT false,
  "worker_id" TEXT CHECK (char_length("worker_id") <= 100),
  "requested_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "enqueued_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ,
  "heartbeat_at" TIMESTAMPTZ,
  "cancel_requested_at" TIMESTAMPTZ,
  "finished_at" TIMESTAMPTZ,
  CONSTRAINT "repository_imports_terminal_finished" CHECK (("status" IN ('succeeded', 'failed', 'cancelled')) = ("finished_at" IS NOT NULL))
);
-- At most one active import per repository: concurrent requests cannot both create one.
CREATE UNIQUE INDEX "repository_imports_one_active" ON "app"."repository_imports" ("repository_id")
  WHERE "status" IN ('queued', 'running', 'cancel_requested');
CREATE INDEX "repository_imports_history_idx" ON "app"."repository_imports" ("repository_id", "requested_at" DESC);
CREATE INDEX "repository_imports_active_idx" ON "app"."repository_imports" ("status", "heartbeat_at")
  WHERE "status" IN ('queued', 'running', 'cancel_requested');

-- Readers that use a snapshot's stored Git objects hold a lease; superseded snapshots are
-- pruned only when no unexpired lease remains.
CREATE TABLE "app"."snapshot_leases" (
  "id" UUID PRIMARY KEY,
  "snapshot_id" UUID NOT NULL REFERENCES "app"."repository_snapshots" ("id") ON DELETE CASCADE,
  "holder" TEXT NOT NULL CHECK (char_length("holder") BETWEEN 1 AND 100),
  "expires_at" TIMESTAMPTZ NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX "snapshot_leases_snapshot_idx" ON "app"."snapshot_leases" ("snapshot_id", "expires_at");

-- The application role gets data access only (no DDL), mirroring the infra schema.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_app') THEN
    EXECUTE 'GRANT USAGE ON SCHEMA "app" TO "ei_app"';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "app" TO "ei_app"';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_migrate')
    AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_app') THEN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE "ei_migrate" IN SCHEMA "app" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "ei_app"';
  END IF;
END
$$;
