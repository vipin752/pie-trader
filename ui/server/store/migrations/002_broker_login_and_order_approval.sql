-- The owner's own broker login. Everything secret is in `sealed`, encrypted with
-- PIE_VAULT_KEY, which is not in this database. The 6-digit code is never stored.
CREATE TABLE broker_login (
    email       TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    provider    TEXT NOT NULL,
    client_mask TEXT NOT NULL,             -- A1****56, for the screen
    has_api_key BOOLEAN NOT NULL,
    sealed      TEXT NOT NULL,
    saved_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (email, provider)
);

-- Every manual order above the usual lots: what was shown, and what became of it.
CREATE TABLE order_approval (
    id          UUID PRIMARY KEY,
    email       TEXT NOT NULL REFERENCES account ON DELETE CASCADE,
    quote       JSONB NOT NULL,            -- strike, lots, price, stop, cost and risk as shown
    status      TEXT NOT NULL CHECK (status IN ('waiting', 'approved', 'placed', 'refused', 'cancelled')),
    code_hash   TEXT NOT NULL,
    wrong_tries INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    decided_at  TIMESTAMPTZ,
    result      TEXT NOT NULL DEFAULT ''   -- the order id, or why it was refused
);
CREATE INDEX order_approval_by_email ON order_approval (email, created_at DESC);
