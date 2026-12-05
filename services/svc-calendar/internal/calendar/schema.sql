-- Matches revision 0001_initial of the Python calendar service.

CREATE TABLE IF NOT EXISTS provider_accounts (
    id VARCHAR(36) PRIMARY KEY NOT NULL,
    user_id VARCHAR(36) NOT NULL,
    provider VARCHAR(20) NOT NULL,
    provider_account_id VARCHAR(255) NOT NULL,
    account_email VARCHAR(255) NOT NULL,
    access_token_encrypted BYTEA NOT NULL,
    refresh_token_encrypted BYTEA,
    token_expires_at TIMESTAMPTZ,
    scopes JSON,
    is_active BOOLEAN NOT NULL DEFAULT true,
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_provider_account UNIQUE (provider, provider_account_id)
);

CREATE INDEX IF NOT EXISTS ix_provider_accounts_user_id ON provider_accounts(user_id);

CREATE TABLE IF NOT EXISTS calendars (
    id VARCHAR(36) PRIMARY KEY NOT NULL,
    account_id VARCHAR(36) NOT NULL REFERENCES provider_accounts(id) ON DELETE CASCADE,
    external_id VARCHAR(500),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    color VARCHAR(10),
    timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
    access_role VARCHAR(20) NOT NULL DEFAULT 'owner',
    is_primary BOOLEAN NOT NULL DEFAULT false,
    is_visible BOOLEAN NOT NULL DEFAULT true,
    sync_token TEXT,
    webhook_subscription_id VARCHAR(500),
    webhook_expires_at TIMESTAMPTZ,
    last_synced_at TIMESTAMPTZ,
    sync_status VARCHAR(20) NOT NULL DEFAULT 'idle',
    sync_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_calendar_external UNIQUE (account_id, external_id)
);

CREATE INDEX IF NOT EXISTS ix_calendars_account_id ON calendars(account_id);

CREATE TABLE IF NOT EXISTS calendar_events (
    id VARCHAR(36) PRIMARY KEY NOT NULL,
    calendar_id VARCHAR(36) NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    external_id VARCHAR(500),
    title VARCHAR(500) NOT NULL,
    description TEXT,
    location TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'confirmed',
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    start_timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
    end_timezone VARCHAR(50) NOT NULL DEFAULT 'UTC',
    is_all_day BOOLEAN NOT NULL DEFAULT false,
    organizer_email VARCHAR(255),
    organizer_name VARCHAR(255),
    conference_provider VARCHAR(50),
    conference_join_url TEXT,
    conference_id VARCHAR(255),
    conference_passcode VARCHAR(100),
    recurrence_rule TEXT,
    recurrence_master_id VARCHAR(36) REFERENCES calendar_events(id) ON DELETE CASCADE,
    recurrence_original_start TIMESTAMPTZ,
    source_etag VARCHAR(255),
    source_updated_at TIMESTAMPTZ,
    last_synced_at TIMESTAMPTZ,
    color VARCHAR(20),
    is_deleted BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_event_external UNIQUE (calendar_id, external_id),
    CONSTRAINT chk_time_order CHECK (end_time >= start_time),
    CONSTRAINT chk_recurrence_exception CHECK (
        (recurrence_master_id IS NULL AND recurrence_original_start IS NULL) OR
        (recurrence_master_id IS NOT NULL AND recurrence_original_start IS NOT NULL)
    )
);

CREATE INDEX IF NOT EXISTS idx_events_calendar_time ON calendar_events(calendar_id, start_time, end_time) WHERE NOT is_deleted;

CREATE INDEX IF NOT EXISTS idx_events_master ON calendar_events(recurrence_master_id) WHERE recurrence_master_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS event_attendees (
    id VARCHAR(36) PRIMARY KEY NOT NULL,
    event_id VARCHAR(36) NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    display_name VARCHAR(255),
    response_status VARCHAR(20) NOT NULL DEFAULT 'needs_action',
    is_organizer BOOLEAN NOT NULL DEFAULT false,
    is_optional BOOLEAN NOT NULL DEFAULT false,
    user_id VARCHAR(36),
    CONSTRAINT uq_attendee_event_email UNIQUE (event_id, email)
);

CREATE INDEX IF NOT EXISTS ix_event_attendees_event_id ON event_attendees(event_id);

CREATE INDEX IF NOT EXISTS idx_attendees_email ON event_attendees(email);

CREATE TABLE IF NOT EXISTS recurrence_exceptions (
    id VARCHAR(36) PRIMARY KEY NOT NULL,
    master_event_id VARCHAR(36) NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
    original_start TIMESTAMPTZ NOT NULL,
    CONSTRAINT uq_exception_start UNIQUE (master_event_id, original_start)
);

CREATE INDEX IF NOT EXISTS ix_recurrence_exceptions_master_event_id ON recurrence_exceptions(master_event_id);
