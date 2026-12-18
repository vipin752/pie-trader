-- Who may use PIE Trader. Written only by com.pietrader.access.
-- Names, emails and passwords stay in Keycloak; this is what the owner decided.
CREATE TABLE member (
    email          TEXT PRIMARY KEY CHECK (email = lower(email)),
    role           TEXT NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'DEVELOPER', 'QA')),
    broker_allowed BOOLEAN NOT NULL DEFAULT false, -- counts while site_setting.broker_for_everyone is false
    added_by       TEXT NOT NULL,
    added_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    removed_at     TIMESTAMPTZ                     -- set: may not register or sign in
);

-- Always exactly one row.
CREATE TABLE site_setting (
    only_row            BOOLEAN PRIMARY KEY DEFAULT true CHECK (only_row),
    open_registration   BOOLEAN NOT NULL DEFAULT true,  -- false: only people the owner added
    broker_for_everyone BOOLEAN NOT NULL DEFAULT false, -- false: testing, only people with broker_allowed
    changed_by          TEXT,
    changed_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO site_setting DEFAULT VALUES;

-- Every decision, so that it can be checked later who let whom in.
CREATE TABLE access_log (
    id      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor   TEXT NOT NULL,
    subject TEXT NOT NULL,
    action  TEXT NOT NULL
);

-- For some hours on 18 December 2026 the website kept these tables itself.
DO $$
BEGIN
    IF to_regclass('app.member') IS NOT NULL THEN
        EXECUTE 'INSERT INTO member SELECT email, upper(role), broker_allowed, added_by, added_at, removed_at FROM app.member';
        EXECUTE 'UPDATE site_setting s SET open_registration = o.open_registration, broker_for_everyone = o.broker_for_everyone FROM app.site_setting o';
    END IF;
END $$;
