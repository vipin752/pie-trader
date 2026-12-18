-- What the client chose for themselves. It can only make the platform's rules tighter.
ALTER TABLE client_approval
    ADD COLUMN style VARCHAR(10) NOT NULL DEFAULT 'FULL' CHECK (style IN ('FULL', 'SCALP')), -- SCALP: only 1:3 trades
    ADD COLUMN max_trades_per_day INTEGER CHECK (max_trades_per_day > 0);                     -- empty: the platform's number
