"""Made-up one-minute candles that move about as much as NIFTY. For tests only."""
import datetime as dt
import random

from pie_trader.auto.candles import Candle


def minutes(days, seed, start=dt.date(2026, 1, 5), price=25000.0):
    rnd, out, d = random.Random(seed), [], start
    while days:
        if d.weekday() < 5:
            days -= 1
            price *= 1 + rnd.gauss(0, 0.003)
            drift = rnd.gauss(0, 0.00002)
            t = dt.datetime.combine(d, dt.time(9, 15))
            for k in range(375):
                if k % 45 == 0:
                    drift = rnd.gauss(0, 0.00003)
                o, c = price, price * (1 + drift + rnd.gauss(0, 0.0003))
                wick = lambda: abs(rnd.gauss(0, 0.00012)) * price
                out.append(Candle(t, round(o, 2), round(max(o, c) + wick(), 2), round(min(o, c) - wick(), 2), round(c, 2)))
                price, t = c, t + dt.timedelta(minutes=1)
        d += dt.timedelta(days=1)
    return out
