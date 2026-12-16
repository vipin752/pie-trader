-- Limits are per client and come from the amount that client approved. A day's
-- result is now read from its trades, so day_ledger and close_event_log from V1
-- are no longer used. They are left in place because they may hold history.
CREATE TABLE client_approval (
    client_id     VARCHAR(320)  PRIMARY KEY,
    approved_inr  NUMERIC(14,2) NOT NULL CHECK (approved_inr > 0),
    updated_at    TIMESTAMP     NOT NULL
);

CREATE TABLE risk_trade (
    trade_id    VARCHAR(100)  PRIMARY KEY,
    client_id   VARCHAR(320)  NOT NULL REFERENCES client_approval (client_id),
    underlying  VARCHAR(32)   NOT NULL,
    cost_inr    NUMERIC(14,2) NOT NULL,
    risk_inr    NUMERIC(14,2) NOT NULL,
    opened_at   TIMESTAMP     NOT NULL,
    closed_at   TIMESTAMP,
    pnl_inr     NUMERIC(14,2),
    CHECK ((closed_at IS NULL) = (pnl_inr IS NULL))
);
CREATE INDEX idx_risk_trade_open ON risk_trade (client_id) WHERE closed_at IS NULL;
CREATE INDEX idx_risk_trade_closed ON risk_trade (client_id, closed_at);

ALTER TABLE risk_decision_log ADD COLUMN client_id VARCHAR(320), ADD COLUMN trade_id VARCHAR(100);
