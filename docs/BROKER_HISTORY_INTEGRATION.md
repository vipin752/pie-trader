# Broker history: each person's own results

19 December 2026. Page **Performance**, tab **My broker account**. Read only: nothing here can place, change or close an order.

## What a broker gives

| Broker | Through its API | Through a file |
|---|---|---|
| Angel One | **Only today's** trades, orders and positions. Angel One has no call for older trades | Excel file "Trades and charges", with exact charges |
| Mirae Asset | Not connected to this yet | Excel file "Trade history", without charges |

So the past comes from a file, and each new day from the API. A day that is not read on that day can come only from a file.

## The way of the data

```mermaid
flowchart LR
  A[Angel One API] -->|after 15:45, or by button| W[Website server: opens the sealed session]
  F[Excel file] --> W
  W -->|file without a name| P[Python: file to rows, keeps nothing]
  P --> W
  W -->|parts of 1,000 rows| J[Java: com.pietrader.history]
  O[Owner's own Angel login in Java] --> J
  J --> D[(schema history)]
  J --> R[Pairing, figures, matching] --> S[Performance page, only this person]
```

## Rules

| Subject | Rule |
|---|---|
| Same trade twice | Day, exchange, exchange's trade number, side and contract decide. From API and file it is one trade |
| API and file disagree | The file is the broker's last word. A later look at the API never changes it |
| Long files | Come in parts under one number. Days count as covered only after the last part |
| Covered day | Read after 15:45, with no unreadable row. Weekdays without that are shown as missing; market holidays are among them, because no holiday list is kept |
| Partial fills | Every execution is kept. Charges count orders, not executions |
| Order inside a day | By the clock; without one, by the exchange's rising trade number |
| A trade | One contract, from nothing held to nothing held. Selling more than is held ends one trade and begins the next |
| Sale without a purchase, or begun with a sale on an earlier day | Shown, not counted: the purchase may be missing |
| Bought and never sold before expiry | Shown with the money paid, not counted: the files do not say what it paid out |
| Charges | The broker's own when every execution has them, otherwise an estimate and named so. Shares without charges: not known, and not counted. Both sums stand side by side |
| Contract names | Kept as they were on that day. If an exchange renames a contract, its two halves do not pair, and both are shown as not closed |
| Lot sizes | Not used. Everything is in units, so a changed lot size changes nothing |
| Time | Days are days in India, also at midnight and for the financial year from 1 April |
| R | Only for PIE Trader's own trades. A broker does not know the first stop |

## PIE Trader's trades and others

A trade is PIE Trader's only when the **broker's order number** of every opening order is a live order that PIE Trader recorded, in the owner's account. The same
option, time or size is never enough. Everything else is **external**. Live orders are locked, so today every broker trade is external.

`Reconciliation` compares each live order: matched, different (size or price), not at the broker, or that day was not read.

**Before live orders are ever opened:** PIE Trader also has to keep the order numbers of its sales. Today it keeps those of its purchases.

## API of the gateway

| Call | Who | What |
|---|---|---|
| `GET /api/history/mine?account&from&to&underlying&by&page` | Signed-in person | Own results, 50 trades a page |
| `DELETE /api/history/mine/{account}` | Signed-in person | Deletes that history here |
| `POST /api/history/mine/consent` `{given}` | Signed-in person | Study: yes or no |
| `POST /api/history/intake/today` | Website only | Trade book, order book, positions as Angel One sent them |
| `POST /api/history/intake/statement` | Website only | `{email, provider, clientCode, page: {importId, from, to, rows, skipped, last}}` |
| `POST /api/history/read` | Owner | Reads today's trades of the owner's login |

Python: `POST /statement/read` (xlsx, at most 5 MB) and `GET /performance/{symbol}`.

## Privacy

- The email comes from the login. No request can name another person, and a foreign account answers "not yours".
- Client codes are not in this schema: only a hash and a mask such as `V1****67`. The screen shows the mask everywhere.
- Broker sessions stay encrypted in the website's own schema (AES-256-GCM). Java and Python never get them.
- The trades themselves are stored in plain form in PostgreSQL. The disk of the future server has to be encrypted.
- Disconnecting the broker stops all reading at once. The history stays until the person deletes it.
- The uploaded file is not kept.

## Not done

- Other brokers. FYERS documents a call for older trades and would be the best next one.
- Angel One's real answers on a live day: so far only its documented form, through a stand-in.
- Mirae's charges: its file has none, so they are estimated with Angel One's rates.
