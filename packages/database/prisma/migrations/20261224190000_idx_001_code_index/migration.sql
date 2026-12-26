-- IDX-001: code index of imported snapshots (ADR 0010).
-- Additive only: new tables, no change to existing ones. Everything here is derived from the
-- snapshots' Git objects, so the tables can be dropped and rebuilt. Source text is not
-- stored: symbols and chunks are ranges into the Git blobs.

-- One indexing run of one snapshot.
CREATE TABLE "app"."snapshot_indexes" (
  "id" UUID PRIMARY KEY,
  "snapshot_id" UUID NOT NULL,
  "repository_id" UUID NOT NULL,
  "indexer_version" INTEGER NOT NULL CHECK ("indexer_version" >= 1),
  "status" TEXT NOT NULL CHECK ("status" IN (
    'queued', 'running', 'cancel_requested', 'ready', 'failed', 'cancelled', 'superseded')),
  "phase" TEXT NOT NULL DEFAULT 'queued' CHECK ("phase" IN (
    'queued', 'preparing', 'indexing', 'publishing', 'done')),
  -- Asked for by the owner: contents the parser gave up on are tried again.
  "retry_fallbacks" BOOLEAN NOT NULL DEFAULT false,
  "files_total" INTEGER NOT NULL DEFAULT 0 CHECK ("files_total" >= 0),
  "files_done" INTEGER NOT NULL DEFAULT 0 CHECK ("files_done" >= 0),
  "files_reused" INTEGER NOT NULL DEFAULT 0 CHECK ("files_reused" >= 0),
  "files_parsed" INTEGER NOT NULL DEFAULT 0 CHECK ("files_parsed" >= 0),
  "files_partial" INTEGER NOT NULL DEFAULT 0 CHECK ("files_partial" >= 0),
  "files_fallback" INTEGER NOT NULL DEFAULT 0 CHECK ("files_fallback" >= 0),
  "symbol_count" INTEGER NOT NULL DEFAULT 0 CHECK ("symbol_count" >= 0),
  "chunk_count" INTEGER NOT NULL DEFAULT 0 CHECK ("chunk_count" >= 0),
  "attempt" INTEGER NOT NULL DEFAULT 0 CHECK ("attempt" >= 0),
  "max_attempts" INTEGER NOT NULL DEFAULT 3 CHECK ("max_attempts" BETWEEN 1 AND 10),
  "error_code" TEXT CHECK (char_length("error_code") <= 40),
  "worker_id" TEXT CHECK (char_length("worker_id") <= 100),
  "requested_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "enqueued_at" TIMESTAMPTZ,
  "started_at" TIMESTAMPTZ,
  "heartbeat_at" TIMESTAMPTZ,
  "cancel_requested_at" TIMESTAMPTZ,
  "finished_at" TIMESTAMPTZ,
  -- The snapshot must belong to the same repository; both go with either.
  CONSTRAINT "snapshot_indexes_snapshot_fk" FOREIGN KEY ("snapshot_id", "repository_id")
    REFERENCES "app"."repository_snapshots" ("id", "repository_id") ON DELETE CASCADE,
  CONSTRAINT "snapshot_indexes_id_repository" UNIQUE ("id", "repository_id"),
  CONSTRAINT "snapshot_indexes_terminal_finished" CHECK (
    ("status" IN ('ready', 'failed', 'cancelled', 'superseded')) = ("finished_at" IS NOT NULL)),
  CONSTRAINT "snapshot_indexes_done_bounded" CHECK ("files_done" <= "files_total")
);
-- At most one run in progress, and one index readers use, per snapshot.
CREATE UNIQUE INDEX "snapshot_indexes_one_active" ON "app"."snapshot_indexes" ("snapshot_id")
  WHERE "status" IN ('queued', 'running', 'cancel_requested');
CREATE UNIQUE INDEX "snapshot_indexes_one_ready" ON "app"."snapshot_indexes" ("snapshot_id")
  WHERE "status" = 'ready';
CREATE INDEX "snapshot_indexes_snapshot_idx" ON "app"."snapshot_indexes" ("snapshot_id", "requested_at" DESC);
CREATE INDEX "snapshot_indexes_repository_idx" ON "app"."snapshot_indexes" ("repository_id");

-- The result for one content. It is reused only for the same blob, grammar and indexer
-- version, and only within its repository.
CREATE TABLE "app"."code_files" (
  "id" BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  "repository_id" UUID NOT NULL REFERENCES "app"."repositories" ("id") ON DELETE CASCADE,
  "object_sha" CHAR(40) NOT NULL CHECK ("object_sha" ~ '^[0-9a-f]{40}$'),
  -- 'none': no supported language was detected.
  "grammar" TEXT NOT NULL CHECK (char_length("grammar") BETWEEN 1 AND 40),
  "indexer_version" INTEGER NOT NULL CHECK ("indexer_version" >= 1),
  "status" TEXT NOT NULL CHECK ("status" IN ('parsed', 'partial', 'fallback')),
  "reason" TEXT CHECK (char_length("reason") <= 40),
  "byte_size" BIGINT NOT NULL CHECK ("byte_size" >= 0),
  "line_count" INTEGER NOT NULL CHECK ("line_count" >= 0),
  "symbol_count" INTEGER NOT NULL CHECK ("symbol_count" >= 0),
  -- Found in the file, also when more than the stored ones.
  "symbol_total" INTEGER NOT NULL,
  "module_ref_count" INTEGER NOT NULL CHECK ("module_ref_count" >= 0),
  "module_ref_total" INTEGER NOT NULL,
  "chunk_count" INTEGER NOT NULL CHECK ("chunk_count" >= 0),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "code_files_content" UNIQUE ("repository_id", "object_sha", "grammar", "indexer_version"),
  CONSTRAINT "code_files_id_repository" UNIQUE ("id", "repository_id"),
  CONSTRAINT "code_files_reason_matches" CHECK (("status" = 'fallback') = ("reason" IS NOT NULL)),
  CONSTRAINT "code_files_totals" CHECK (
    "symbol_total" >= "symbol_count" AND "module_ref_total" >= "module_ref_count"),
  CONSTRAINT "code_files_covered" CHECK (("byte_size" = 0) = ("chunk_count" = 0))
);

-- Which file of the snapshot has which result. A result is in use exactly while a row here
-- refers to it, and cannot be deleted then (no ON DELETE action).
CREATE TABLE "app"."snapshot_index_files" (
  "index_id" UUID NOT NULL,
  "repository_id" UUID NOT NULL,
  "ordinal" INTEGER NOT NULL CHECK ("ordinal" >= 0),
  "file_id" BIGINT NOT NULL,
  PRIMARY KEY ("index_id", "ordinal"),
  FOREIGN KEY ("index_id", "repository_id")
    REFERENCES "app"."snapshot_indexes" ("id", "repository_id") ON DELETE CASCADE,
  -- Deferred, so that deleting a repository can cascade through both sides.
  FOREIGN KEY ("file_id", "repository_id")
    REFERENCES "app"."code_files" ("id", "repository_id") DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX "snapshot_index_files_file_idx" ON "app"."snapshot_index_files" ("file_id", "index_id");

CREATE TABLE "app"."code_symbols" (
  "file_id" BIGINT NOT NULL,
  "repository_id" UUID NOT NULL,
  "ordinal" INTEGER NOT NULL CHECK ("ordinal" >= 0),
  "parent_ordinal" INTEGER CHECK ("parent_ordinal" >= 0 AND "parent_ordinal" < "ordinal"),
  "kind" TEXT NOT NULL CHECK ("kind" IN (
    'function', 'method', 'constructor', 'class', 'interface', 'type', 'enum', 'struct',
    'module', 'constant')),
  "name" TEXT NOT NULL CHECK (char_length("name") BETWEEN 1 AND 200),
  "qualified_name" TEXT NOT NULL CHECK (char_length("qualified_name") BETWEEN 1 AND 500),
  "signature" TEXT NOT NULL CHECK (char_length("signature") <= 300),
  "exported" BOOLEAN,
  "start_byte" INTEGER NOT NULL CHECK ("start_byte" >= 0),
  "end_byte" INTEGER NOT NULL CHECK ("end_byte" > "start_byte"),
  "start_line" INTEGER NOT NULL CHECK ("start_line" >= 1),
  "end_line" INTEGER NOT NULL CHECK ("end_line" >= "start_line"),
  PRIMARY KEY ("file_id", "ordinal"),
  FOREIGN KEY ("file_id", "repository_id")
    REFERENCES "app"."code_files" ("id", "repository_id") ON DELETE CASCADE
);
-- Exact and prefix search by name, and listing in name order. Byte order ("C") serves both.
CREATE INDEX "code_symbols_name_idx" ON "app"."code_symbols"
  ("repository_id", (lower("name")) COLLATE "C");

-- Imports and exports as written in the source.
CREATE TABLE "app"."code_module_refs" (
  "file_id" BIGINT NOT NULL REFERENCES "app"."code_files" ("id") ON DELETE CASCADE,
  "ordinal" INTEGER NOT NULL CHECK ("ordinal" >= 0),
  "kind" TEXT NOT NULL CHECK ("kind" IN ('import', 'export', 'reexport')),
  "module" TEXT CHECK (char_length("module") BETWEEN 1 AND 500),
  -- [{"name": …, "alias"?: …}], at most 100.
  "names" JSONB NOT NULL CHECK (jsonb_typeof("names") = 'array'),
  "is_default" BOOLEAN NOT NULL,
  "is_namespace" BOOLEAN NOT NULL,
  "type_only" BOOLEAN NOT NULL,
  "start_line" INTEGER NOT NULL CHECK ("start_line" >= 1),
  "end_line" INTEGER NOT NULL CHECK ("end_line" >= "start_line"),
  "start_byte" INTEGER NOT NULL CHECK ("start_byte" >= 0),
  "end_byte" INTEGER NOT NULL CHECK ("end_byte" > "start_byte"),
  PRIMARY KEY ("file_id", "ordinal"),
  CONSTRAINT "code_module_refs_module_shape" CHECK (("kind" = 'export') = ("module" IS NULL))
);

-- Consecutive ranges that cover the whole file. The text stays in the Git blob.
CREATE TABLE "app"."code_chunks" (
  "file_id" BIGINT NOT NULL REFERENCES "app"."code_files" ("id") ON DELETE CASCADE,
  "ordinal" INTEGER NOT NULL CHECK ("ordinal" >= 0),
  "symbol_ordinal" INTEGER CHECK ("symbol_ordinal" >= 0),
  "start_byte" INTEGER NOT NULL CHECK ("start_byte" >= 0),
  "end_byte" INTEGER NOT NULL CHECK ("end_byte" > "start_byte"),
  "start_line" INTEGER NOT NULL CHECK ("start_line" >= 1),
  "end_line" INTEGER NOT NULL CHECK ("end_line" >= "start_line"),
  "content_sha256" BYTEA NOT NULL CHECK (octet_length("content_sha256") = 32),
  PRIMARY KEY ("file_id", "ordinal")
);
