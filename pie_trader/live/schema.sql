-- Everything the intelligence system remembers. Safe to run on every start.
CREATE SCHEMA IF NOT EXISTS intelligence;
SET search_path = intelligence;

-- One-minute candles, IST. `symbol` is an index; every other timeframe is built from these.
-- `volume` is that of its near-month future (an index has none); 0 means not known.
CREATE TABLE IF NOT EXISTS candles (
    symbol  TEXT NOT NULL,
    ts      TIMESTAMP NOT NULL,
    open    DOUBLE PRECISION NOT NULL,
    high    DOUBLE PRECISION NOT NULL,
    low     DOUBLE PRECISION NOT NULL,
    close   DOUBLE PRECISION NOT NULL,
    volume  DOUBLE PRECISION NOT NULL DEFAULT 0,
    PRIMARY KEY (symbol, ts)
);

-- The option chart: one-minute candles of every strike we receive, kept because
-- brokers give no history for expired contracts.
CREATE TABLE IF NOT EXISTS option_candles (
    symbol TEXT NOT NULL, expiry DATE NOT NULL, strike DOUBLE PRECISION NOT NULL, opt TEXT NOT NULL CHECK (opt IN ('CE', 'PE')),
    ts TIMESTAMP NOT NULL,
    open DOUBLE PRECISION NOT NULL, high DOUBLE PRECISION NOT NULL, low DOUBLE PRECISION NOT NULL, close DOUBLE PRECISION NOT NULL,
    PRIMARY KEY (symbol, expiry, strike, opt, ts)
);

-- Open interest at the minute's end; 0 means not known.
ALTER TABLE option_candles ADD COLUMN IF NOT EXISTS oi DOUBLE PRECISION NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS option_candles_by_day ON option_candles (symbol, ts);

-- Every setup found, live or by replaying history, and how it ended.
-- Probabilities come only from rows with an outcome.
CREATE TABLE IF NOT EXISTS setups (
    id        UUID NOT NULL,    -- the same setup has one id, live and in a replay
    source    TEXT NOT NULL CHECK (source IN ('live', 'history')),
    symbol    TEXT NOT NULL,
    side      TEXT NOT NULL CHECK (side IN ('CE', 'PE')),
    found_at  TIMESTAMP NOT NULL,
    score     INT NOT NULL,
    detail    JSONB NOT NULL,   -- entry, stop, levels, evidence
    card      JSONB,            -- live only: the option, the plays, or why it was not traded
    outcome   JSONB,            -- per play: result in R and whether the target was reached
    PRIMARY KEY (source, id)
);

-- The exchange's own closing price. Since 7 December 2026 it comes from the closing auction after 15:30, so it is not the
-- last candle of the day.
CREATE TABLE IF NOT EXISTS official_close (
    symbol TEXT NOT NULL, day DATE NOT NULL, close DOUBLE PRECISION NOT NULL CHECK (close > 0),
    PRIMARY KEY (symbol, day)
);

-- Net cash-market buying in ₹ crore, as published after each session.
CREATE TABLE IF NOT EXISTS fii_dii (
    day     DATE PRIMARY KEY,
    fii_cr  DOUBLE PRECISION NOT NULL,
    dii_cr  DOUBLE PRECISION NOT NULL
);

-- Share of FII index-future contracts that are bought, in percent, after each session.
CREATE TABLE IF NOT EXISTS fii_positions (
    day      DATE PRIMARY KEY,
    long_pct DOUBLE PRECISION NOT NULL
);

-- Headlines only, with a link to the publisher. Kept so that their effect can be measured later.
CREATE TABLE IF NOT EXISTS news (
    url          TEXT PRIMARY KEY,
    source       TEXT NOT NULL,
    title        TEXT NOT NULL,
    published_at TIMESTAMP NOT NULL,   -- IST
    about        TEXT[] NOT NULL       -- RELIANCE, RBI, FII …; empty: general
);
CREATE INDEX IF NOT EXISTS news_by_time ON news (published_at DESC);

-- Written by analytics/storage/postgres_client.py.
CREATE TABLE IF NOT EXISTS option_chain_snapshots (
    token TEXT NOT NULL, ltp DOUBLE PRECISION, bid DOUBLE PRECISION, ask DOUBLE PRECISION,
    bid_qty BIGINT, ask_qty BIGINT, volume BIGINT, oi BIGINT, timestamp TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (token, timestamp)
);
CREATE TABLE IF NOT EXISTS analytics_result (
    id BIGSERIAL PRIMARY KEY, symbol TEXT NOT NULL, action TEXT, confidence DOUBLE PRECISION,
    regime TEXT, spot DOUBLE PRECISION, recorded_at BIGINT NOT NULL, raw_json JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS analytics_result_when ON analytics_result (symbol, recorded_at);
CREATE TABLE IF NOT EXISTS regime_log (
    id BIGSERIAL PRIMARY KEY, symbol TEXT NOT NULL, regime TEXT, iv_regime TEXT, pcr DOUBLE PRECISION,
    spot DOUBLE PRECISION, gamma_flip DOUBLE PRECISION, fear_index DOUBLE PRECISION, session_phase TEXT,
    recorded_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS probability_log (
    id BIGSERIAL PRIMARY KEY, symbol TEXT NOT NULL, win_probability DOUBLE PRECISION,
    confidence DOUBLE PRECISION, direction TEXT, recorded_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS market_state (
    id BIGSERIAL PRIMARY KEY, symbol TEXT NOT NULL, spot DOUBLE PRECISION, atm DOUBLE PRECISION,
    iv DOUBLE PRECISION, pcr DOUBLE PRECISION, regime TEXT, recorded_at BIGINT NOT NULL, raw_json JSONB NOT NULL
);

-- What each bought option did under the three plans, on its own candles (option_outcomes.record). The evidence of the
-- plan selector. Worked out again from the stored prices at every start, so a correction of the rules reaches all of it.
CREATE TABLE IF NOT EXISTS option_outcomes (
    setup_id   UUID PRIMARY KEY,
    symbol     TEXT NOT NULL,
    expiry     DATE NOT NULL,
    strike     DOUBLE PRECISION NOT NULL CHECK (strike > 0),
    opt        TEXT NOT NULL CHECK (opt IN ('CE', 'PE')),
    lot        INT NOT NULL CHECK (lot > 0),
    bought_at  TIMESTAMP NOT NULL,
    data       JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS option_outcomes_symbol ON option_outcomes (symbol, bought_at);

-- zones.py: every zone of the larger charts with its life, as last seen. Nothing trades on it.
CREATE TABLE IF NOT EXISTS zones (
    symbol TEXT NOT NULL, frame TEXT NOT NULL, kind TEXT NOT NULL, up BOOLEAN NOT NULL, created TIMESTAMP NOT NULL,
    top DOUBLE PRECISION NOT NULL, bottom DOUBLE PRECISION NOT NULL, known TIMESTAMP NOT NULL,
    state TEXT NOT NULL, touches INTEGER NOT NULL, first_touch TIMESTAMP, ended TIMESTAMP,
    version INTEGER NOT NULL, data JSONB NOT NULL, seen TIMESTAMP NOT NULL,
    PRIMARY KEY (symbol, frame, kind, up, created)
);
