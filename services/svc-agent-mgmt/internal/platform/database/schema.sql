CREATE TABLE IF NOT EXISTS agent_configs (
    id varchar(36) PRIMARY KEY,
    user_id varchar(36) NOT NULL,
    name varchar(255) NOT NULL,
    description text,
    system_prompt text,
    temperature double precision,
    max_tokens integer,
    reasoning_effort varchar(16),
    model_name varchar(255) NOT NULL,
    enabled_builtin_tools json,
    visibility varchar(16) NOT NULL DEFAULT 'PERSONAL',
    organization_id varchar(36),
    group_id varchar(36),
    hidden_from_members boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS skills (
    id varchar(36) PRIMARY KEY,
    user_id varchar(36) NOT NULL,
    name varchar(64) NOT NULL,
    display_name varchar(255) NOT NULL,
    description text NOT NULL,
    blob_prefix varchar(500) NOT NULL,
    allowed_tools json,
    source_type varchar(20) NOT NULL,
    size_bytes integer NOT NULL,
    visibility varchar(16) NOT NULL DEFAULT 'PERSONAL',
    organization_id varchar(36),
    group_id varchar(36),
    hidden_from_members boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS agent_skills (
    agent_config_id varchar(36) NOT NULL REFERENCES agent_configs(id) ON DELETE CASCADE,
    skill_id varchar(36) NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
    enabled_at timestamptz NOT NULL,
    PRIMARY KEY (agent_config_id, skill_id)
);

CREATE TABLE IF NOT EXISTS mcp_connectors (
    id varchar(36) PRIMARY KEY,
    owner_user_id varchar(36) NOT NULL,
    name varchar(255) NOT NULL,
    slug varchar(64) NOT NULL,
    description text,
    url varchar(500) NOT NULL,
    transport varchar(24) NOT NULL,
    auth_type varchar(16) NOT NULL,
    header_name varchar(64),
    header_prefix varchar(32),
    oauth_scopes json,
    is_builtin boolean NOT NULL DEFAULT false,
    builtin_key varchar(64),
    organization_id varchar(36),
    group_id varchar(36),
    visibility varchar(16) NOT NULL DEFAULT 'PERSONAL',
    tools_cache json,
    tools_fetched_at timestamptz,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (owner_user_id, slug)
);

CREATE TABLE IF NOT EXISTS agent_mcp_connectors (
    agent_config_id varchar(36) NOT NULL REFERENCES agent_configs(id) ON DELETE CASCADE,
    mcp_connector_id varchar(36) NOT NULL REFERENCES mcp_connectors(id) ON DELETE CASCADE,
    enabled_tools json,
    created_at timestamptz NOT NULL,
    PRIMARY KEY (agent_config_id, mcp_connector_id)
);

CREATE TABLE IF NOT EXISTS mcp_credentials (
    id varchar(36) PRIMARY KEY,
    mcp_connector_id varchar(36) NOT NULL REFERENCES mcp_connectors(id) ON DELETE CASCADE,
    user_id varchar(36) NOT NULL,
    secret_encrypted bytea,
    access_token_encrypted bytea,
    refresh_token_encrypted bytea,
    token_expires_at timestamptz,
    granted_scopes json,
    is_active boolean NOT NULL DEFAULT true,
    status varchar(20) NOT NULL DEFAULT 'unknown',
    key_id varchar(32) NOT NULL DEFAULT 'v1',
    last_used_at timestamptz,
    last_error text,
    last_checked_at timestamptz,
    secret_hint varchar(8),
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (mcp_connector_id, user_id)
);

CREATE TABLE IF NOT EXISTS agent_oauth_flows (
    state text PRIMARY KEY,
    connector_id varchar(36) NOT NULL REFERENCES mcp_connectors(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    flow jsonb NOT NULL
);

CREATE TABLE IF NOT EXISTS mcp_oauth_clients (
    id varchar(36) PRIMARY KEY,
    mcp_connector_id varchar(36) NOT NULL REFERENCES mcp_connectors(id) ON DELETE CASCADE,
    issuer varchar(500) NOT NULL,
    authorization_endpoint varchar(500) NOT NULL,
    token_endpoint varchar(500) NOT NULL,
    registration_endpoint varchar(500),
    client_id varchar(255) NOT NULL,
    client_secret_encrypted bytea,
    scopes_supported json,
    server_metadata json,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL,
    UNIQUE (mcp_connector_id)
);

CREATE TABLE IF NOT EXISTS agent_blob_deletes (
    object_key text PRIMARY KEY,
    is_prefix boolean NOT NULL,
    delete_after timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS agent_skill_uploads (
    object_key text PRIMARY KEY REFERENCES agent_blob_deletes(object_key) ON DELETE CASCADE,
    confirmed boolean NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS agent_configs_user_idx ON agent_configs (user_id);
CREATE INDEX IF NOT EXISTS agent_configs_shared_idx ON agent_configs (visibility, organization_id, group_id);
CREATE INDEX IF NOT EXISTS skills_shared_idx ON skills (visibility, organization_id, group_id);
CREATE INDEX IF NOT EXISTS agent_skills_skill_idx ON agent_skills (skill_id);
CREATE INDEX IF NOT EXISTS agent_mcp_connectors_connector_idx ON agent_mcp_connectors (mcp_connector_id);
CREATE INDEX IF NOT EXISTS mcp_connectors_shared_idx ON mcp_connectors (visibility, organization_id, group_id);
CREATE INDEX IF NOT EXISTS agent_oauth_flows_expiry_idx ON agent_oauth_flows (expires_at);
CREATE INDEX IF NOT EXISTS agent_blob_deletes_due_idx ON agent_blob_deletes (delete_after);

-- A single pending or confirmed personal Google grant per connector and owner.
CREATE TABLE IF NOT EXISTS sheets_links (
    owner_id varchar(36) NOT NULL,
    connector_id varchar(36) NOT NULL REFERENCES mcp_connectors(id) ON DELETE CASCADE,
    link_id text UNIQUE NOT NULL,
    state_digest text UNIQUE,
    phase text NOT NULL CHECK (phase IN ('pending','confirm','active','expired','revoking')),
    deadline timestamptz NOT NULL,
    key_id text NOT NULL,
    ciphertext bytea NOT NULL,
    PRIMARY KEY (owner_id, connector_id)
);
CREATE TABLE IF NOT EXISTS sheets_requests (
    nonce text PRIMARY KEY,
    expires_at timestamptz NOT NULL
);
