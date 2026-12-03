#!/bin/sh
set -eu

psql --username "$POSTGRES_USER" --dbname postgres -v ON_ERROR_STOP=1 <<'SQL'
\getenv authentik_password AUTHENTIK_DB_PASSWORD
\getenv identity_password IDENTITY_DB_PASSWORD
CREATE ROLE authentik LOGIN PASSWORD :'authentik_password';
CREATE DATABASE authentik OWNER authentik;
CREATE ROLE identity LOGIN PASSWORD :'identity_password';
CREATE DATABASE identity OWNER identity;
REVOKE CONNECT ON DATABASE identity FROM PUBLIC;
REVOKE CONNECT ON DATABASE authentik FROM PUBLIC;
SQL
