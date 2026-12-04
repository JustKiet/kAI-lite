#!/bin/sh
set -eu

psql --host postgres --username postgres --dbname postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv agent_password AGENT_DB_PASSWORD
SELECT pg_advisory_lock(809331200);
SELECT format('CREATE ROLE agent LOGIN PASSWORD %L', :'agent_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent')\gexec
SELECT format('CREATE DATABASE agent OWNER agent')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'agent')\gexec
REVOKE CONNECT ON DATABASE agent FROM PUBLIC;
SQL
