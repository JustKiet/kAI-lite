CREATE TABLE google_identities (
    subject text PRIMARY KEY,
    user_id text UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    linked_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refresh_sessions (
    digest bytea PRIMARY KEY,
    user_id text NOT NULL REFERENCES google_identities(user_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE INDEX refresh_expiry ON refresh_sessions(expires_at);
INSERT INTO identity_schema VALUES (2);
