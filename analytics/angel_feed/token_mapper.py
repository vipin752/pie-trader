"""Which contract each price belongs to.

Java names the contract in every price message, so nothing has to be downloaded
or kept up to date here.
"""
import datetime as dt
import threading


class TokenMapper:
    def __init__(self):
        self._contracts: dict[str, dict] = {}
        self._lock = threading.Lock()

    def learn(self, tick: dict) -> None:
        if tick.get("optionType") in ("CE", "PE") and tick.get("expiry"):
            with self._lock:
                self._contracts[tick["token"]] = {
                    "symbol": tick["symbol"].upper(), "strike": tick["strike"],
                    "type": tick["optionType"], "expiry": tick["expiry"],
                }

    def get_info(self, token: str) -> dict | None:
        with self._lock:
            return self._contracts.get(str(token))

    def get_nearest_expiry(self, symbol: str) -> str | None:
        today = dt.date.today().isoformat()
        with self._lock:
            return min((c["expiry"] for c in self._contracts.values()
                        if c["symbol"] == symbol.upper() and c["expiry"] >= today), default=None)
