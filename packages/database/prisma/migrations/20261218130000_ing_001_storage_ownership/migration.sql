-- ING-001 F-03: database-bound storage ownership.
-- One random identity per database. The worker writes it into an ownership marker in
-- EI_DATA_DIR/repositories and performs destructive storage cleanup only when the marker
-- matches, so a worker connected to a different or empty database never deletes another
-- installation's clones. The identity is created here and never changed by the application.
CREATE TABLE "app"."installation" (
  "singleton" BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK ("singleton"),
  "id" UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO "app"."installation" ("singleton") VALUES (TRUE);

-- The application role may read the identity but never change it (the default privileges
-- from the previous migration would otherwise grant full DML).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_app') THEN
    EXECUTE 'REVOKE ALL ON "app"."installation" FROM "ei_app"';
    EXECUTE 'GRANT SELECT ON "app"."installation" TO "ei_app"';
  END IF;
END
$$;
