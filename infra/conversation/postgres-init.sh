#!/bin/sh
set -eu

psql --host postgres --username postgres --dbname postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv conversation_password CONVERSATION_DB_PASSWORD
SELECT pg_advisory_lock(809331200);
SELECT format('CREATE ROLE conversation LOGIN PASSWORD %L', :'conversation_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'conversation')\gexec
SELECT format('CREATE DATABASE conversation OWNER conversation')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'conversation')\gexec
REVOKE CONNECT ON DATABASE conversation FROM PUBLIC;
SQL
