#!/bin/sh
set -eu

psql --host postgres --username postgres --dbname postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv chat_password CHAT_DB_PASSWORD
SELECT pg_advisory_lock(809331300);
SELECT format('CREATE ROLE chat LOGIN PASSWORD %L', :'chat_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chat')\gexec
SELECT format('CREATE DATABASE chat OWNER chat')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'chat')\gexec
REVOKE CONNECT ON DATABASE chat FROM PUBLIC;
SQL
