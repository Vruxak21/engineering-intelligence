#!/bin/sh
set -eu

validate_identifier() {
  name=$1
  value=$2
  case "$value" in
    ''|*[!A-Za-z0-9_]*) echo "Invalid $name identifier" >&2; exit 1 ;;
  esac
  case "$value" in
    [A-Za-z]*) ;;
    *) echo "Invalid $name identifier" >&2; exit 1 ;;
  esac
  if [ "${#value}" -gt 63 ]; then
    echo "Invalid $name identifier" >&2
    exit 1
  fi
}

validate_identifier POSTGRES_DB "${POSTGRES_DB:-engineering_intelligence}"
validate_identifier POSTGRES_USER "${POSTGRES_USER:-ei_init}"
validate_identifier POSTGRES_APP_USER "${POSTGRES_APP_USER:-ei_app}"
validate_identifier POSTGRES_MIGRATION_USER "${POSTGRES_MIGRATION_USER:-ei_migrate}"
validate_identifier POSTGRES_QUEUE_USER "${POSTGRES_QUEUE_USER:-ei_queue}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=app_password="$POSTGRES_APP_PASSWORD" \
  --set=migration_password="$POSTGRES_MIGRATION_PASSWORD" \
  --set=queue_password="$POSTGRES_QUEUE_PASSWORD" \
  --set=app_user="$POSTGRES_APP_USER" \
  --set=migration_user="$POSTGRES_MIGRATION_USER" \
  --set=queue_user="$POSTGRES_QUEUE_USER" \
  --set=db_name="$POSTGRES_DB" \
  <<'SQL'
\echo 'Initializing Engineering Intelligence infrastructure roles'

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE',
  :'app_user',
  :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user')
\gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE',
  :'migration_user',
  :'migration_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'migration_user')
\gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE',
  :'queue_user',
  :'queue_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'queue_user')
\gexec

SELECT format('ALTER ROLE %I PASSWORD %L', :'app_user', :'app_password') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'migration_user', :'migration_password') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'queue_user', :'queue_password') \gexec

CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION :"migration_user";
CREATE SCHEMA IF NOT EXISTS infra AUTHORIZATION :"migration_user";
CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION :"queue_user";

REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA app FROM PUBLIC;
REVOKE ALL ON SCHEMA infra FROM PUBLIC;
REVOKE ALL ON SCHEMA pgboss FROM PUBLIC;

GRANT USAGE ON SCHEMA app TO :"app_user";
GRANT USAGE ON SCHEMA infra TO :"app_user";
GRANT USAGE ON SCHEMA pgboss TO :"queue_user";
GRANT USAGE, CREATE ON SCHEMA public TO :"migration_user";
SELECT format('GRANT CONNECT, TEMP, CREATE ON DATABASE %I TO %I', :'db_name', :'migration_user') \gexec
SELECT format('GRANT CONNECT, TEMP ON DATABASE %I TO %I', :'db_name', :'app_user') \gexec
SELECT format('GRANT CONNECT, TEMP ON DATABASE %I TO %I', :'db_name', :'queue_user') \gexec
SELECT format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE infra.worker_heartbeats TO %I', :'app_user') WHERE EXISTS (
  SELECT 1 FROM pg_tables WHERE schemaname = 'infra' AND tablename = 'worker_heartbeats'
) \gexec
SELECT format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA infra GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I', :'migration_user', :'app_user') \gexec

CREATE EXTENSION IF NOT EXISTS vector;

GRANT USAGE ON SCHEMA public TO :"app_user";
SQL

if [ -n "${POSTGRES_SHADOW_DB:-}" ]; then
  validate_identifier POSTGRES_SHADOW_DB "$POSTGRES_SHADOW_DB"
  if ! psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    --tuples-only --no-align --command \
    "SELECT 1 FROM pg_database WHERE datname = '$POSTGRES_SHADOW_DB'" | grep -q '^1$'; then
    createdb --username "$POSTGRES_USER" --owner "$POSTGRES_MIGRATION_USER" "$POSTGRES_SHADOW_DB"
  fi
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_SHADOW_DB" \
    --set=migration_user="$POSTGRES_MIGRATION_USER" \
    --set=app_user="$POSTGRES_APP_USER" \
    <<'SQL'
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION :"migration_user";
CREATE SCHEMA IF NOT EXISTS infra AUTHORIZATION :"migration_user";
CREATE EXTENSION IF NOT EXISTS vector;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app_user";
SQL
fi
