-- ING-003: ZIP archive and local project imports.
-- Forward-only. Existing GitHub rows keep their meaning: every new column has a default or
-- is nullable, and every relaxed constraint is replaced by a stricter, provider-aware one.

-- Repositories: three providers. GitHub keeps owner, keys and canonical URL; archive and
-- local repositories have none of them and are never fetched over the network.
ALTER TABLE "app"."repositories" DROP CONSTRAINT "repositories_provider_check";
ALTER TABLE "app"."repositories" DROP CONSTRAINT "repositories_canonical_url_check";
ALTER TABLE "app"."repositories" DROP CONSTRAINT "repositories_owner_check";
ALTER TABLE "app"."repositories"
  ALTER COLUMN "owner" DROP NOT NULL,
  ALTER COLUMN "owner_key" DROP NOT NULL,
  ALTER COLUMN "canonical_url" DROP NOT NULL,
  ADD COLUMN "local_path" TEXT CHECK (char_length("local_path") BETWEEN 1 AND 4096),
  ADD COLUMN "local_path_key" TEXT CHECK (char_length("local_path_key") BETWEEN 1 AND 4096),
  ADD COLUMN "local_mode" TEXT CHECK ("local_mode" IN ('git', 'files')),
  ADD COLUMN "local_branch" TEXT CHECK (char_length("local_branch") BETWEEN 1 AND 255),
  ADD COLUMN "exclusion_patterns" TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality("exclusion_patterns") <= 100),
  ADD CONSTRAINT "repositories_provider_check"
    CHECK ("provider" IN ('github', 'archive', 'local')),
  ADD CONSTRAINT "repositories_owner_check"
    CHECK ("owner" IS NULL OR char_length("owner") BETWEEN 1 AND 39),
  ADD CONSTRAINT "repositories_github_shape" CHECK (
    "provider" <> 'github' OR (
      "owner" IS NOT NULL AND "owner_key" IS NOT NULL AND "canonical_url" IS NOT NULL
      AND "canonical_url" LIKE 'https://github.com/%.git'
      AND "local_path" IS NULL AND "local_mode" IS NULL AND "local_branch" IS NULL)),
  ADD CONSTRAINT "repositories_source_shape" CHECK (
    "provider" = 'github' OR (
      "owner" IS NULL AND "owner_key" IS NULL AND "canonical_url" IS NULL
      AND "access_mode" = 'anonymous' AND "connection_id" IS NULL
      AND "visibility" IS NULL AND "remote_size_kb" IS NULL)),
  ADD CONSTRAINT "repositories_local_shape" CHECK (
    ("provider" = 'local') = ("local_path" IS NOT NULL)
    AND ("local_path" IS NULL) = ("local_path_key" IS NULL)
    AND ("local_path" IS NULL) = ("local_mode" IS NULL)
    AND ("local_branch" IS NULL OR "local_mode" = 'git'));

-- One archive repository per name and one local repository per real path, per project.
CREATE UNIQUE INDEX "repositories_unique_archive_name" ON "app"."repositories" ("project_id", "name_key")
  WHERE "provider" = 'archive';
CREATE UNIQUE INDEX "repositories_unique_local_path" ON "app"."repositories" ("project_id", "local_path_key")
  WHERE "provider" = 'local';

-- Snapshots: Git-backed snapshots keep a real commit and ref; source-only snapshots have
-- neither (no commit is ever fabricated) and are identified by their tree and content digest.
ALTER TABLE "app"."repository_snapshots"
  ALTER COLUMN "commit_sha" DROP NOT NULL,
  ALTER COLUMN "ref_name" DROP NOT NULL,
  ADD COLUMN "history" TEXT NOT NULL DEFAULT 'git' CHECK ("history" IN ('git', 'none')),
  ADD COLUMN "tree_sha" CHAR(40) CHECK ("tree_sha" ~ '^[0-9a-f]{40}$'),
  ADD COLUMN "content_digest" BYTEA CHECK (octet_length("content_digest") = 32),
  ADD COLUMN "source_sha256" BYTEA CHECK (octet_length("source_sha256") = 32),
  ADD COLUMN "exclusions_digest" BYTEA CHECK (octet_length("exclusions_digest") = 32),
  ADD COLUMN "stored_bytes" BIGINT CHECK ("stored_bytes" >= 0),
  ADD CONSTRAINT "repository_snapshots_history_shape" CHECK (
    ("history" = 'git' AND "commit_sha" IS NOT NULL AND "ref_name" IS NOT NULL)
    OR ("history" = 'none' AND "commit_sha" IS NULL AND "ref_name" IS NULL
        AND "tree_sha" IS NOT NULL AND "content_digest" IS NOT NULL));

-- Files: source-only snapshots never store excluded content, so excluded rows may have no
-- object. Pruned directories (for example node_modules in a folder) are one `tree` row.
ALTER TABLE "app"."snapshot_files" DROP CONSTRAINT "snapshot_files_object_type_check";
ALTER TABLE "app"."snapshot_files" DROP CONSTRAINT "snapshot_files_mode_check";
ALTER TABLE "app"."snapshot_files" DROP CONSTRAINT "snapshot_files_exclusion_reason_check";
ALTER TABLE "app"."snapshot_files" DROP CONSTRAINT "snapshot_files_gitlink_size";
ALTER TABLE "app"."snapshot_files"
  ALTER COLUMN "object_sha" DROP NOT NULL,
  ADD COLUMN "content_sha256" BYTEA CHECK (octet_length("content_sha256") = 32),
  ADD CONSTRAINT "snapshot_files_object_type_check"
    CHECK ("object_type" IN ('blob', 'commit', 'tree')),
  ADD CONSTRAINT "snapshot_files_mode_check"
    CHECK ("mode" IN ('100644', '100755', '120000', '160000', '040000')),
  ADD CONSTRAINT "snapshot_files_exclusion_reason_check" CHECK ("exclusion_reason" IN (
    'invalid_path', 'submodule', 'symlink', 'sensitive', 'vendored_or_generated',
    'lockfile_or_minified', 'binary_extension', 'too_large', 'lfs_pointer', 'binary_content',
    'user_excluded', 'vcs_metadata', 'special_file', 'encrypted', 'unsupported_compression',
    'unreadable', 'outside_root')),
  ADD CONSTRAINT "snapshot_files_gitlink_size"
    CHECK (("object_type" IN ('commit', 'tree')) = ("size_bytes" IS NULL)),
  ADD CONSTRAINT "snapshot_files_tree_shape" CHECK (("mode" = '040000') = ("object_type" = 'tree')),
  ADD CONSTRAINT "snapshot_files_tree_excluded" CHECK ("object_type" <> 'tree' OR NOT "included"),
  ADD CONSTRAINT "snapshot_files_included_has_object"
    CHECK (NOT "included" OR "object_sha" IS NOT NULL);

-- Uploaded archives and selected folders awaiting (or used by) an import.
CREATE TABLE "app"."import_sources" (
  "id" UUID PRIMARY KEY,
  "project_id" UUID NOT NULL REFERENCES "app"."projects" ("id") ON DELETE CASCADE,
  "repository_id" UUID REFERENCES "app"."repositories" ("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL CHECK ("kind" IN ('archive', 'local')),
  "status" TEXT NOT NULL CHECK ("status" IN (
    'receiving', 'received', 'inspecting', 'ready', 'rejected', 'consumed', 'expired')),
  "byte_size" BIGINT CHECK ("byte_size" >= 0),
  "sha256" BYTEA CHECK (octet_length("sha256") = 32),
  "original_name" TEXT CHECK (char_length("original_name") BETWEEN 1 AND 255),
  "local_path" TEXT CHECK (char_length("local_path") BETWEEN 1 AND 4096),
  "exclusion_patterns" TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality("exclusion_patterns") <= 100),
  "preview" JSONB CHECK (pg_column_size("preview") <= 65536),
  "preview_digest" BYTEA CHECK (octet_length("preview_digest") = 32),
  "error_code" TEXT CHECK (char_length("error_code") <= 40),
  "attempt" INTEGER NOT NULL DEFAULT 0 CHECK ("attempt" >= 0),
  "worker_id" TEXT CHECK (char_length("worker_id") <= 100),
  "heartbeat_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "expires_at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "import_sources_kind_shape" CHECK (
    ("kind" = 'local') = ("local_path" IS NOT NULL)
    AND ("kind" = 'archive' OR "byte_size" IS NULL AND "sha256" IS NULL AND "original_name" IS NULL))
);
CREATE INDEX "import_sources_project_idx" ON "app"."import_sources" ("project_id", "created_at");
CREATE INDEX "import_sources_expiry_idx" ON "app"."import_sources" ("status", "expires_at");
-- At most one upload in flight per installation (aggregate concurrency limit).
CREATE UNIQUE INDEX "import_sources_one_receiving" ON "app"."import_sources" (("status"))
  WHERE "status" = 'receiving';

-- Imports: a source-reading phase, the source they consume, and the exact exclusion
-- patterns captured when the import was requested (publication never uses later edits).
ALTER TABLE "app"."repository_imports" DROP CONSTRAINT "repository_imports_phase_check";
ALTER TABLE "app"."repository_imports"
  ADD CONSTRAINT "repository_imports_phase_check" CHECK ("phase" IN (
    'queued', 'resolving', 'cloning', 'reading', 'discovering', 'publishing', 'done')),
  ADD COLUMN "source_id" UUID REFERENCES "app"."import_sources" ("id") ON DELETE SET NULL,
  ADD COLUMN "exclusion_patterns" TEXT[] NOT NULL DEFAULT '{}'
    CHECK (cardinality("exclusion_patterns") <= 100),
  ADD COLUMN "preview_digest" BYTEA CHECK (octet_length("preview_digest") = 32),
  ADD COLUMN "preview_changed" BOOLEAN;
