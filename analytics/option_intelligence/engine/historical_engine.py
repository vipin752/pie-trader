from __future__ import annotations

from collections import defaultdict, deque


class HistoricalEngine:

    def __init__(self):
        self.pcr_history = defaultdict(lambda: deque(maxlen=20))  # by index

    def calculate(self, pcr, spot, symbol):

        history = self.pcr_history[symbol]
        history.append(pcr.get("pcr", 1.0))
        avg_pcr = sum(history) / len(history)

        if avg_pcr > 1.2:
            regime = "BULLISH_POSITIONING"

        elif avg_pcr < 0.8:
            regime = "BEARISH_POSITIONING"

        else:
            regime = "BALANCED"

        return {
            "symbol": symbol,
            "avg_pcr": round(avg_pcr, 3),
            "regime": regime,
            "samples": len(history)
        }
