#!/bin/sh
# #136 first-initialisation script for the Compose `postgres` service (mounted into /docker-entrypoint-initdb.d).
# Creates the vetscribe schema, owned by the migrator (POSTGRES_USER), and the unprivileged vetscribe_app login
# role the app connects as. migratePostgres (#135) then grants vetscribe_app only what it needs.
# The password is read from the environment by psql itself (\getenv), so it never appears in argv, SQL text
# or logs, and it is quoted by psql (:'app_password'). Idempotent: safe to run again.
set -eu

if [ -z "${VET_PG_APP_PASSWORD:-}" ]; then
  echo "postgres-init: VET_PG_APP_PASSWORD must be set" >&2
  exit 1
fi

psql --no-psqlrc -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_password VET_PG_APP_PASSWORD
SELECT 'CREATE ROLE vetscribe_app LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'vetscribe_app')\gexec
ALTER ROLE vetscribe_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD :'app_password';
\unset app_password
CREATE SCHEMA IF NOT EXISTS vetscribe AUTHORIZATION CURRENT_USER;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA vetscribe FROM PUBLIC;
SQL
