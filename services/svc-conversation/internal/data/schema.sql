CREATE TABLE IF NOT EXISTS project_folders (
    id varchar(36) PRIMARY KEY,
    name varchar(255) NOT NULL,
    user_id varchar(36) NOT NULL,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_project_folders_user_id ON project_folders (user_id);

CREATE TABLE IF NOT EXISTS conversations (
    id varchar(36) PRIMARY KEY,
    user_id varchar(36) NOT NULL,
    project_id varchar(36) REFERENCES project_folders (id) ON DELETE SET NULL,
    title varchar(255),
    sandbox_id varchar(255) UNIQUE,
    metadata_json json,
    next_turn_seq integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_conversations_user_id ON conversations (user_id);
CREATE INDEX IF NOT EXISTS ix_conversations_project_id ON conversations (project_id);

CREATE TABLE IF NOT EXISTS conversation_messages (
    id varchar(36) PRIMARY KEY,
    conversation_id varchar(36) NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    run_id varchar(64),
    turn_seq integer NOT NULL,
    step_seq integer NOT NULL,
    role varchar(255) NOT NULL,
    content text NOT NULL,
    metadata_json json,
    citations json,
    mentioned_document_ids json,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_conversation_messages_conversation_id ON conversation_messages (conversation_id);
CREATE INDEX IF NOT EXISTS ix_conversation_messages_run_id ON conversation_messages (run_id);
CREATE INDEX IF NOT EXISTS ix_messages_order ON conversation_messages (conversation_id, turn_seq, step_seq);

CREATE TABLE IF NOT EXISTS runs (
    run_id varchar(64) PRIMARY KEY,
    conversation_id varchar(36) NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    user_id varchar(36) NOT NULL,
    turn_seq integer NOT NULL,
    agent_id varchar(36),
    created_at timestamptz NOT NULL,
    materialized_at timestamptz,
    failed_at timestamptz
);
CREATE INDEX IF NOT EXISTS ix_runs_conversation_turn ON runs (conversation_id, turn_seq);
CREATE INDEX IF NOT EXISTS ix_runs_unsettled_user ON runs (user_id, created_at)
    WHERE materialized_at IS NULL AND failed_at IS NULL;

CREATE TABLE IF NOT EXISTS blob_metadata (
    id varchar(36) PRIMARY KEY,
    blob_name varchar(500) NOT NULL UNIQUE,
    user_id varchar(36) NOT NULL,
    original_filename varchar(255) NOT NULL,
    content_type varchar(100),
    size integer NOT NULL DEFAULT 0,
    access_level varchar(20) NOT NULL DEFAULT 'private',
    status varchar(20) NOT NULL DEFAULT 'ACTIVE',
    description text,
    tags json,
    shared_with_user_ids json,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_blob_metadata_user_id ON blob_metadata (user_id);

CREATE TABLE IF NOT EXISTS checkpoints (
    id varchar(36) PRIMARY KEY,
    run_id varchar(64) NOT NULL,
    conversation_id varchar(36) NOT NULL,
    user_id varchar(36) NOT NULL,
    seq integer NOT NULL,
    event_type varchar(32) NOT NULL,
    payload json NOT NULL,
    created_at timestamptz NOT NULL,
    CONSTRAINT uq_checkpoint_run_seq UNIQUE (run_id, seq)
);
CREATE INDEX IF NOT EXISTS ix_checkpoints_run_id ON checkpoints (run_id);
CREATE INDEX IF NOT EXISTS ix_checkpoints_conversation_id ON checkpoints (conversation_id);
