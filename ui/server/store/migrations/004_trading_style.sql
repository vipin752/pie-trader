-- FULL: 1:3, 1:6 and 1:10 trades. SCALP: only 1:3. The Risk Engine enforces it.
ALTER TABLE trader_profile ADD COLUMN trading_style TEXT NOT NULL DEFAULT 'FULL' CHECK (trading_style IN ('FULL', 'SCALP'));
