-- ING-001 review B-2: application-role grants that do not depend on the role's name.
-- POSTGRES_APP_USER is configurable, but the earlier ING-001 migrations granted to the
-- default name "ei_app" only. The database init script grants USAGE on schema "app" to the
-- configured application role, so that role is identified here by that grant: a login
-- role holding USAGE on "app" through a direct grant (not through PUBLIC or role
-- membership) that is neither a superuser, the schema owner (the migration role) nor a
-- member of the owner. It gets data access only (no DDL), read-only access to
-- "app"."installation", and default privileges for tables later migrations create.
-- Idempotent; a no-op for the default role names, which already hold exactly these grants.
DO $$
DECLARE
  app_role TEXT;
  schema_owner OID := (SELECT nspowner FROM pg_namespace WHERE nspname = 'app');
BEGIN
  FOR app_role IN
    SELECT DISTINCT r.rolname FROM pg_namespace n
    CROSS JOIN LATERAL aclexplode(n.nspacl) acl
    JOIN pg_roles r ON r.oid = acl.grantee
    WHERE n.nspname = 'app'
      AND acl.privilege_type = 'USAGE'
      AND r.rolcanlogin
      AND NOT r.rolsuper
      AND r.oid <> schema_owner
      AND NOT pg_has_role(r.oid, schema_owner, 'MEMBER')
      AND r.rolname NOT LIKE 'pg\_%'
  LOOP
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "app" TO %I', app_role);
    EXECUTE format('REVOKE ALL ON "app"."installation" FROM %I', app_role);
    EXECUTE format('GRANT SELECT ON "app"."installation" TO %I', app_role);
    EXECUTE format(
      'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA "app" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
      (SELECT rolname FROM pg_roles WHERE oid = schema_owner), app_role);
  END LOOP;
END
$$;
