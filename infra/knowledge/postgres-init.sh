#!/bin/sh
set -eu

psql --username "${POSTGRES_USER}" --dbname "${POSTGRES_DB}" -v ON_ERROR_STOP=1 <<'SQL'
\getenv knowledge_password KNOWLEDGE_DB_PASSWORD
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
SELECT format('CREATE ROLE knowledge LOGIN PASSWORD %L', :'knowledge_password')\gexec
ALTER DATABASE knowledge OWNER TO knowledge;
REVOKE CONNECT ON DATABASE knowledge FROM PUBLIC;
SQL
