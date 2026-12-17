-- A client's own yes to one manual order above their usual lots. The website adds
-- it after the client entered the emailed code; one order can use it, once.
CREATE TABLE order_approval (
    approval_id   VARCHAR(100)  PRIMARY KEY,
    client_id     VARCHAR(320)  NOT NULL REFERENCES client_approval (client_id),
    underlying    VARCHAR(32)   NOT NULL,
    symbol        VARCHAR(80)   NOT NULL,
    lots          INT           NOT NULL CHECK (lots > 0),
    max_cost_inr  NUMERIC(14,2) NOT NULL CHECK (max_cost_inr > 0),
    expires_at    TIMESTAMP     NOT NULL,
    used_by       VARCHAR(100)             -- trade_id
);
