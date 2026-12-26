-- IDX-001 final review: symbols refer to their file alone, as imports and chunks do.
-- With the repository in the key, PostgreSQL can remove a file's symbols through an index that
-- starts with the repository. While it has no statistics for that repository it does so, and
-- reads all its symbols for every file: deleting a large repository then takes minutes.
-- A migration of its own, because databases may have the earlier ones already.
ALTER TABLE "app"."code_symbols"
  DROP CONSTRAINT "code_symbols_file_id_repository_id_fkey",
  ADD CONSTRAINT "code_symbols_file_id_fkey" FOREIGN KEY ("file_id")
    REFERENCES "app"."code_files" ("id") ON DELETE CASCADE;
