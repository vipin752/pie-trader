-- Every user's own broker history, and what they allowed. Written only by com.pietrader.history.
-- No client code, name or token is kept here: an account is a hash and a mask.
CREATE SCHEMA IF NOT EXISTS history;

CREATE TABLE history.account (
    id         TEXT PRIMARY KEY,               -- the same id as the website's broker_connection
    email      TEXT NOT NULL CHECK (email = lower(email)),
    provider   TEXT NOT NULL,
    mask       TEXT NOT NULL,                  -- V1****67
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX account_by_email ON history.account (email);

-- One reading of the broker, or one statement file. It covers its days only once finished_at is set.
CREATE TABLE history.import (
    id          UUID PRIMARY KEY,
    account_id  TEXT NOT NULL REFERENCES history.account ON DELETE CASCADE,
    source      TEXT NOT NULL CHECK (source IN ('BROKER_API', 'STATEMENT')),
    from_day    DATE NOT NULL,
    to_day      DATE NOT NULL CHECK (to_day >= from_day),
    whole       BOOLEAN NOT NULL,              -- false: read before the market had closed
    added       INTEGER NOT NULL DEFAULT 0,
    known       INTEGER NOT NULL DEFAULT 0,
    changed     INTEGER NOT NULL DEFAULT 0,
    skipped     INTEGER NOT NULL DEFAULT 0,
    started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    finished_at TIMESTAMPTZ
);
CREATE INDEX import_by_account ON history.import (account_id, finished_at DESC);

CREATE TABLE history.fill (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES history.account ON DELETE CASCADE,
    source     TEXT NOT NULL CHECK (source IN ('BROKER_API', 'STATEMENT')),
    day        DATE NOT NULL,                  -- the trading day in India
    at         TIME,                           -- statements do not say it
    exchange   TEXT NOT NULL,
    side       TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
    contract   TEXT NOT NULL,                  -- NIFTY 22 DEC 2026 25700 CE, as it was named on that day
    qty        INTEGER NOT NULL CHECK (qty > 0),
    price      NUMERIC(14,4) NOT NULL CHECK (price >= 0),
    trade_id   TEXT NOT NULL CHECK (trade_id <> ''),
    order_id   TEXT,
    charges    NUMERIC(14,4),                  -- the broker's own figure; empty: not known
    UNIQUE (account_id, day, exchange, trade_id, side, contract)
);

CREATE TABLE history.broker_order (
    account_id TEXT NOT NULL REFERENCES history.account ON DELETE CASCADE,
    order_id   TEXT NOT NULL,
    placed_at  TIMESTAMP NOT NULL,
    side       TEXT NOT NULL,
    contract   TEXT NOT NULL,
    qty        INTEGER NOT NULL,
    filled     INTEGER NOT NULL,
    status     TEXT NOT NULL,
    PRIMARY KEY (account_id, order_id)
);

-- What was open at the last reading; replaced each time.
CREATE TABLE history.position (
    account_id TEXT NOT NULL REFERENCES history.account ON DELETE CASCADE,
    contract   TEXT NOT NULL,
    product    TEXT NOT NULL,
    qty        INTEGER NOT NULL,
    average    NUMERIC(14,4) NOT NULL,
    last_price NUMERIC(14,4),
    unrealised NUMERIC(14,2),
    read_at    TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (account_id, contract, product)
);

-- No row, or revoked_at set: this person's results are in no study.
CREATE TABLE history.consent (
    email      TEXT PRIMARY KEY CHECK (email = lower(email)),
    wording    TEXT NOT NULL,
    given_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);

-- Always exactly one row. Closed until the owner opens it.
CREATE TABLE history.publication (
    only_row   BOOLEAN PRIMARY KEY DEFAULT true CHECK (only_row),
    open       BOOLEAN NOT NULL DEFAULT false,
    changed_by TEXT,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO history.publication DEFAULT VALUES;
