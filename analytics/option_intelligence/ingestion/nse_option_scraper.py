import requests
import time

BASE = "https://www.nseindia.com"
OPTION_PAGE = "https://www.nseindia.com/option-chain"

API = "https://www.nseindia.com/api/option-chain-v3?type=Indices&symbol={symbol}&expiry={expiry}"

HEADERS = {
    "User-Agent": "Mozilla/5.0",
    "Accept": "application/json",
    "Referer": OPTION_PAGE
}

class NSEOptionScraper:

    def __init__(self):

        self.session = requests.Session()
        self.session.headers.update(HEADERS)

        self._ready = False

    def _warmup(self):

        self.session.get(BASE, timeout=10)
        time.sleep(1)

        self.session.get(OPTION_PAGE, timeout=10)
        time.sleep(1)

    def fetch(self, symbol):

        symbol = symbol.upper()

        if not self._ready:
            self._warmup()
            self._ready = True
        contracts = self.session.get(f"{BASE}/api/option-chain-contract-info?symbol={symbol}", timeout=10).json()
        expiry = contracts["expiryDates"][0]

        url = API.format(symbol=symbol, expiry=expiry)

        r = self.session.get(url, timeout=10)

        if r.status_code != 200:
            raise Exception("NSE request failed")

        raw = r.json()

        records = raw.get("records", {})

        spot = float(records.get("underlyingValue", 0))

        expiry_dates = records.get("expiryDates", [])

        strikes = []

        for row in records.get("data", []):

            ce = row.get("CE", {})
            pe = row.get("PE", {})

            strikes.append({

                "strike": row.get("strikePrice", 0),

                "call_oi": ce.get("openInterest", 0),
                "put_oi": pe.get("openInterest", 0),

                "call_volume": ce.get("totalTradedVolume", 0),
                "put_volume": pe.get("totalTradedVolume", 0),

                "call_iv": ce.get("impliedVolatility", 0),
                "put_iv": pe.get("impliedVolatility", 0),

                "call_ltp": ce.get("lastPrice", 0),
                "put_ltp": pe.get("lastPrice", 0)
            })

        return {
            "symbol": symbol,
            "spot": spot,
            "expiry_dates": expiry_dates,
            "strikes": strikes
        }