CREATE TABLE identity_issuer (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    issuer text NOT NULL
);

CREATE TABLE organizations (
    id text PRIMARY KEY,
    singleton boolean NOT NULL UNIQUE DEFAULT true CHECK (singleton),
    name text NOT NULL,
    slug text NOT NULL UNIQUE
);

CREATE TABLE users (
    id text PRIMARY KEY,
    subject text NOT NULL UNIQUE,
    username text NOT NULL,
    email text,
    full_name text,
    date_of_birth date,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX users_email_ci ON users (lower(email));

CREATE TABLE org_memberships (
    user_id text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    organization_id text NOT NULL REFERENCES organizations (id),
    role text NOT NULL CHECK (role IN ('MEMBER', 'ORG_ADMIN')),
    source text NOT NULL CHECK (source IN ('IDP', 'MANUAL')),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
    deactivated_at timestamptz,
    deactivated_by text REFERENCES users (id)
);

CREATE INDEX org_active_admins ON org_memberships (organization_id)
    WHERE status = 'active' AND role = 'ORG_ADMIN';

CREATE TABLE groups (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations (id),
    parent_group_id text REFERENCES groups (id) ON DELETE SET NULL,
    name text NOT NULL,
    description text,
    created_by text REFERENCES users (id)
);

CREATE UNIQUE INDEX groups_name_ci ON groups (organization_id, lower(name));

CREATE TABLE group_memberships (
    user_id text NOT NULL REFERENCES org_memberships (user_id) ON DELETE CASCADE,
    group_id text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('MEMBER', 'GROUP_ADMIN')),
    source text NOT NULL CHECK (source IN ('IDP', 'MANUAL')),
    PRIMARY KEY (user_id, group_id)
);

CREATE INDEX group_memberships_by_group ON group_memberships (group_id);

CREATE TABLE group_exclusions (
    user_id text NOT NULL REFERENCES org_memberships (user_id) ON DELETE CASCADE,
    group_id text NOT NULL REFERENCES groups (id) ON DELETE CASCADE,
    excluded_by text REFERENCES users (id),
    PRIMARY KEY (user_id, group_id)
);

CREATE TABLE invitations (
    id text PRIMARY KEY,
    organization_id text NOT NULL REFERENCES organizations (id),
    email text NOT NULL,
    role text NOT NULL CHECK (role IN ('MEMBER', 'ORG_ADMIN')),
    group_ids text[] NOT NULL DEFAULT '{}',
    invited_by text REFERENCES users (id),
    account_subject text,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked')),
    created_at timestamptz NOT NULL DEFAULT now(),
    accepted_at timestamptz,
    accepted_user_id text REFERENCES users (id),
    revoked_at timestamptz
);

CREATE UNIQUE INDEX pending_invitation_email ON invitations (organization_id, email) WHERE status = 'pending';
CREATE UNIQUE INDEX pending_invitation_subject ON invitations (account_subject) WHERE status = 'pending';

CREATE TABLE preferences (
    user_id text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    timezone text,
    country text,
    region text,
    city text,
    consent_version text NOT NULL,
    consent_granted_at timestamptz NOT NULL DEFAULT now(),
    consent_categories jsonb NOT NULL,
    data_source text NOT NULL CHECK (data_source IN ('manual', 'browser'))
);

CREATE TABLE consent_log (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id text NOT NULL REFERENCES users (id),
    action text NOT NULL CHECK (action IN ('grant', 'revoke')),
    version text NOT NULL,
    categories jsonb NOT NULL,
    ip_hash text,
    user_agent text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX consent_log_user ON consent_log (user_id, id);

CREATE TABLE user_settings (
    user_id text PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
    locale text,
    week_start integer CHECK (week_start BETWEEN 1 AND 7),
    hour_cycle text CHECK (hour_cycle IN ('h12', 'h23'))
);
