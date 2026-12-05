#!/bin/sh
set -eu

psql --host postgres --username postgres --dbname postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv calendar_password CALENDAR_DB_PASSWORD
SELECT pg_advisory_lock(809331205);
SELECT format('CREATE ROLE calendar LOGIN PASSWORD %L', :'calendar_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'calendar')\gexec
SELECT format('CREATE DATABASE calendar OWNER calendar')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'calendar')\gexec
REVOKE CONNECT ON DATABASE calendar FROM PUBLIC;
SQL
