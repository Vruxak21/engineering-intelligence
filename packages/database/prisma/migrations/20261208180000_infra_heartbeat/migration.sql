CREATE SCHEMA IF NOT EXISTS "infra";

CREATE TABLE IF NOT EXISTS "infra"."worker_heartbeats" (
  "instance_id" TEXT PRIMARY KEY,
  "last_heartbeat_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ei_app') THEN
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "infra"."worker_heartbeats" TO "ei_app"';
  END IF;
END
$$;
