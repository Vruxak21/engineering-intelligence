DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_migrate')
    AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_app') THEN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE ei_migrate IN SCHEMA infra GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ei_app';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_app')
    AND EXISTS (
      SELECT 1
      FROM pg_tables
      WHERE schemaname = 'infra' AND tablename = 'worker_heartbeats'
    ) THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE infra.worker_heartbeats TO ei_app';
  END IF;
END
$$;
