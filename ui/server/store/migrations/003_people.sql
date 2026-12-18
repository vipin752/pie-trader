-- People the owner added, tagged, allowed or removed on the dashboard. Somebody
-- who registered without any of that has no row.
CREATE TABLE member (
    email          TEXT PRIMARY KEY CHECK (email = lower(email)),
    role           TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'developer', 'qa')),
    broker_allowed BOOLEAN NOT NULL DEFAULT false, -- counts while site_setting.broker_for_everyone is false
    added_by       TEXT NOT NULL,
    added_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    removed_at     TIMESTAMPTZ                     -- set: may not register or sign in
);

-- The owner's choices for the whole site: always exactly one row.
CREATE TABLE site_setting (
    only_row            BOOLEAN PRIMARY KEY DEFAULT true CHECK (only_row),
    open_registration   BOOLEAN NOT NULL DEFAULT true,  -- false: only people the owner added
    broker_for_everyone BOOLEAN NOT NULL DEFAULT false, -- false: testing, only people with broker_allowed
    changed_by          TEXT,
    changed_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO site_setting DEFAULT VALUES;
