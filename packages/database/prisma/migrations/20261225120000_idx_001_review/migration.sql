-- IDX-001 review: four additive changes to the code index (ADR 0010).
-- A migration of its own, not an edit of the first one: a database that already has that one
-- would never see an edit.

-- A syntax error lies inside the symbol's range, so range, parent, kind and flags may be
-- wrong. NULL in results of indexer versions before 3, which did not record it.
ALTER TABLE "app"."code_symbols" ADD COLUMN "uncertain" BOOLEAN;

-- Stored results never change, because a published index may be using them. A content that is
-- read again (a raised limit, or a retry) gets a new row of the next generation.
ALTER TABLE "app"."code_files"
  ADD COLUMN "generation" INTEGER NOT NULL DEFAULT 0 CHECK ("generation" >= 0);
ALTER TABLE "app"."code_files" DROP CONSTRAINT "code_files_content";
ALTER TABLE "app"."code_files" ADD CONSTRAINT "code_files_content"
  UNIQUE ("repository_id", "object_sha", "grammar", "indexer_version", "generation");

-- How often a failed run was queued again by itself: the delay grows, and it ends.
ALTER TABLE "app"."snapshot_indexes"
  ADD COLUMN "retries" INTEGER NOT NULL DEFAULT 0 CHECK ("retries" >= 0);

-- Search by name within one kind: without it, a rare kind means reading every symbol.
CREATE INDEX "code_symbols_kind_idx" ON "app"."code_symbols"
  ("repository_id", "kind", (lower("name")) COLLATE "C");
