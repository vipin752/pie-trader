-- What a closed trade cost in charges. The loss limits count it since 19 December 2026; for older trades it is not known.
ALTER TABLE risk_trade ADD COLUMN charges_inr NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (charges_inr >= 0);
