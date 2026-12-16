import os

class Settings:
    # ── ANGEL ONE ──────────────────────────────────────────────────────────────
    ANGEL_API_KEY       = os.environ.get("ANGEL_API_KEY", "")
    ANGEL_CLIENT_ID     = os.environ.get("ANGEL_CLIENT_ID", "")
    ANGEL_PASSWORD      = os.environ.get("ANGEL_PASSWORD", "")
    ANGEL_TOTP_SECRET   = os.environ.get("ANGEL_TOTP_SECRET", "")
    ANGEL_BASE_URL      = "https://apiconnect.angelbroking.com"
    ANGEL_WS_URL        = "wss://smartapisocket.angelone.in/smart-stream"

    # ── KAFKA ──────────────────────────────────────────────────────────────────
    KAFKA_BOOTSTRAP_SERVERS = os.getenv("KAFKA_BOOTSTRAP_SERVERS", "localhost:9092")
    KAFKA_TICK_TOPIC        = "pie.market.ticks"
    KAFKA_DECISION_TOPIC    = "pie.analytics.results"
    KAFKA_TRADE_EVENT_TOPIC = "pie.trade.events"
    KAFKA_POSITION_TOPIC    = "pie.position.events"
    KAFKA_CONSUMER_GROUP    = "pie-analytics-group"

    # ── POSTGRES ───────────────────────────────────────────────────────────────
    # No default: a made-up password would only hide that this is not set.
    POSTGRES_URL = os.getenv("POSTGRES_URL", "")

    # ── DATA MODE ──────────────────────────────────────────────────────────────
    # LIVE = prices from the Java gateway (pie.market.ticks), and nothing else
    # NSE  = also read nseindia.com when there are no live prices. For testing only.
    DATA_MODE = os.getenv("DATA_MODE", "LIVE")


# Backward compat
KAFKA_BOOTSTRAP_SERVERS = Settings.KAFKA_BOOTSTRAP_SERVERS
