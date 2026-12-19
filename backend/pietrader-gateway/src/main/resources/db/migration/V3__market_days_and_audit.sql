-- What happened, in the order it happened, and the market days it happened on. Written only by com.pietrader.audit.
CREATE SCHEMA IF NOT EXISTS audit;

CREATE TABLE audit.event (
    id       BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    kind     TEXT NOT NULL,                    -- PLAN_OPENED, PLAN_REFUSED, SOLD, FEED_LOST ...
    severity TEXT NOT NULL CHECK (severity IN ('INFO', 'WARN', 'CRITICAL')),
    symbol   TEXT,
    plan_id  TEXT,                             -- the setup's id in Python; empty for anything else
    message  TEXT NOT NULL,
    data     JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX event_by_time ON audit.event (at DESC);
CREATE INDEX event_by_plan ON audit.event (plan_id) WHERE plan_id IS NOT NULL;

-- A record that can be changed afterwards proves nothing.
CREATE FUNCTION audit.no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit.event can only grow';
END $$;
CREATE TRIGGER only_grows BEFORE UPDATE OR DELETE ON audit.event FOR EACH ROW EXECUTE FUNCTION audit.no_change();
CREATE TRIGGER never_emptied BEFORE TRUNCATE ON audit.event FOR EACH STATEMENT EXECUTE FUNCTION audit.no_change();

-- Which critical events were emailed to the owner.
CREATE TABLE audit.emailed (event_id BIGINT PRIMARY KEY REFERENCES audit.event, at TIMESTAMPTZ NOT NULL DEFAULT now());

-- How much of a market day had live NIFTY prices.
CREATE TABLE audit.market_day (
    day          DATE PRIMARY KEY,
    live_minutes INTEGER NOT NULL DEFAULT 0,   -- of 375, from 9:15 to 15:30
    last_minute  TIME,
    gaps         INTEGER NOT NULL DEFAULT 0,
    longest_gap  INTEGER NOT NULL DEFAULT 0    -- seconds
);

-- Weekdays without trading on NSE. The ones from April 2026 were compared with the days that have no NIFTY prices.
-- NSE had not published its list for 2027 when this was written; 26 January is a holiday every year.
CREATE TABLE audit.holiday (day DATE PRIMARY KEY, name TEXT NOT NULL);
INSERT INTO audit.holiday VALUES
    ('2026-01-15', 'Holiday added by NSE'), ('2026-01-26', 'Republic Day'), ('2026-03-03', 'Holi'), ('2026-03-26', 'Ram Navami'), ('2026-03-31', 'Mahavir Jayanti'),
    ('2026-04-03', 'Good Friday'), ('2026-04-14', 'Ambedkar Jayanti'), ('2026-05-01', 'Maharashtra Day'), ('2026-05-28', 'Bakri Id'), ('2026-06-26', 'Muharram'),
    ('2026-09-14', 'Ganesh Chaturthi'), ('2026-10-02', 'Gandhi Jayanti'), ('2026-10-20', 'Dussehra'), ('2026-11-10', 'Diwali Balipratipada'),
    ('2026-11-24', 'Guru Nanak Jayanti'), ('2026-12-25', 'Christmas'), ('2027-01-26', 'Republic Day');

-- Always exactly one row. Empty: the test begins with the first market day that had live prices.
CREATE TABLE audit.paper_test (
    only_row   BOOLEAN PRIMARY KEY DEFAULT true CHECK (only_row),
    started_on DATE,
    changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO audit.paper_test DEFAULT VALUES;
