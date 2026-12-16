-- Everything the PIE Trader website stores. Keycloak keeps logins and password
-- hashes in its own database; no password or code is ever stored here.

CREATE TABLE account (
    email           TEXT PRIMARY KEY CHECK (email = lower(email)),
    kc_user_id      TEXT,
    name            TEXT NOT NULL DEFAULT '',
    mobile          TEXT,
    status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended')),
    consent_version TEXT,                  -- wording of the terms that was accepted
    registered_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    verified_at     TIMESTAMPTZ,
    suspended_at    TIMESTAMPTZ,
    broker_step_done BOOLEAN NOT NULL DEFAULT false
);
COMMENT ON COLUMN account.status IS 'pending: email not verified yet. suspended: not verified within 24 hours.';

CREATE TABLE email_code (
    id          UUID PRIMARY KEY,
    email       TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    kc_user_id  TEXT,                      -- empty: the address already has an account, so no code can work
    token_hash  TEXT NOT NULL,             -- the browser that asked for it
    code_hash   TEXT NOT NULL,
    sent_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    wrong_tries INTEGER NOT NULL DEFAULT 0,
    closed_at   TIMESTAMPTZ                -- used, replaced, or cancelled after wrong tries
);
CREATE INDEX email_code_by_email ON email_code (email, sent_at DESC);
CREATE INDEX email_code_by_token ON email_code (token_hash);

CREATE TABLE trader_profile (
    email                TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    version              INTEGER NOT NULL,
    approved_capital_inr BIGINT,
    experience           TEXT NOT NULL,
    instruments          TEXT[] NOT NULL,
    timeframe            TEXT NOT NULL,
    risk_preference      TEXT NOT NULL,
    max_trades_per_day   INTEGER NOT NULL,
    avoid_expiry_day     BOOLEAN NOT NULL,
    avoid_overnight      BOOLEAN NOT NULL,
    ai_style             TEXT NOT NULL,
    saved_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (email, version)
);

CREATE TABLE subscription (
    email      TEXT PRIMARY KEY REFERENCES account ON DELETE CASCADE,
    kc_user_id TEXT NOT NULL,
    plan_id    TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked    BOOLEAN NOT NULL DEFAULT false
);

CREATE TABLE payment_order (
    order_id     TEXT PRIMARY KEY,
    email        TEXT NOT NULL REFERENCES account,   -- payments outlive everything else
    kc_user_id   TEXT NOT NULL,
    plan_id      TEXT NOT NULL,
    amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
    status       TEXT NOT NULL CHECK (status IN ('created', 'paid')),
    payment_id   TEXT,
    created_at   TIMESTAMPTZ NOT NULL
);

CREATE TABLE broker_connection (
    id           TEXT PRIMARY KEY,
    email        TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    provider     TEXT NOT NULL,
    account_id   TEXT NOT NULL,
    exchanges    TEXT[] NOT NULL,
    sealed_token TEXT NOT NULL,            -- encrypted with PIE_VAULT_KEY
    connected_at TIMESTAMPTZ NOT NULL,
    expires_at   TIMESTAMPTZ NOT NULL,
    health       TEXT NOT NULL CHECK (health IN ('ok', 'problem', 'ended'))
);
CREATE INDEX broker_connection_by_email ON broker_connection (email);

CREATE TABLE data_source (
    email         TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    index_symbol  TEXT NOT NULL,
    connection_id TEXT NOT NULL REFERENCES broker_connection ON DELETE CASCADE,
    PRIMARY KEY (email, index_symbol)
);

CREATE TABLE user_desk (
    email      TEXT PRIMARY KEY REFERENCES account ON DELETE CASCADE,
    state      JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE success_story (
    seq   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id    TEXT NOT NULL UNIQUE,
    story JSONB NOT NULL
);

CREATE TABLE product_feedback (
    seq  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    id   TEXT NOT NULL UNIQUE,
    item JSONB NOT NULL
);

CREATE TABLE conversation_turn (
    seq            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email          TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    domain         TEXT NOT NULL,
    role           TEXT NOT NULL,
    text           TEXT NOT NULL,
    model_used     TEXT,
    tools_executed TEXT[],
    created_at     TIMESTAMPTZ NOT NULL
);
CREATE INDEX conversation_turn_by_email ON conversation_turn (email, seq DESC);

CREATE TABLE agent_task (
    seq        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    task       JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE tool_execution (
    seq        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    execution  JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE llm_benchmark (
    model TEXT PRIMARY KEY,
    stats JSONB NOT NULL
);
