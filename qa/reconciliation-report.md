# Reconciliation Report

Against the owner's two real uploaded broker files:
`test-data/statements/trade_history.xlsx` (Mirae trade-by-trade export) and
`test-data/statements/profit_loss_statement.xlsx` (a P&L summary statement).
Neither is committed to git (personal financial data — `.gitignore` excludes
all `*.xlsx`); both are read directly by `tests/test_reconciliation.py`,
which skips cleanly if they're absent (e.g. in CI).

## 1. Parser fidelity — PASSED

Our own row-by-row parse of `profit_loss_statement.xlsx` was summed and compared
against the numbers the broker itself printed on the statement's own
summary page:

| Segment | Metric | Broker's printed total | Our parsed sum | Match |
|---|---|---|---|---|
| F&O | Gross P&L | not shown (private) | same, within ₹5 | ✅ |
| F&O | Net P&L | not shown (private) | same, within ₹5 | ✅ |
| Equity (intraday) | Net P&L | not shown (private) | same, within ₹5 | ✅ |
| Equity (delivery + intraday) | Net P&L | not shown (private) | same, within ₹5 | ✅ |

This is a real correctness check on `pie_trader/parsers/pnl_statement.py`:
a column-misalignment, a double-counted charge column, or a dropped row
would have broken one of these sums. It did not.

## 2. Cross-file reconciliation — NOT APPLICABLE (finding, not a defect)

The two files belong to **different accounts** (different client ids, not
shown here). Joining them on `(underlying, expiry, strike, option type)`
found only a couple of coincidental matches, and on those the net P&L
figures clearly disagree.

This is exactly what you'd expect from **two unrelated accounts** that
happened to both trade the same strike on the same day by chance — not the
same trade recorded twice, and not a reconciliation break in either file.
Per the master prompt's own instruction ("do not silently adjust internal
values to force a match"), this is recorded as **FINDING-001** in the
defect register, not glossed over or forced into agreement.

**If these are in fact meant to be the same trading relationship** (e.g.
one client id is an older UCC code and the other a newer unified login),
the owner should confirm that with the broker — at that point a real
transaction-level reconciliation becomes possible and this report should
be re-run.
