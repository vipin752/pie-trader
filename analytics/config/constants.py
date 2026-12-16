from option_intelligence.config.contract_config import CONTRACT_CONFIG

# One place for every index: option_intelligence/config/contract_config.py
SUPPORTED_SYMBOLS = list(CONTRACT_CONFIG)
STRIKE_GAPS = {symbol: contract["strike_gap"] for symbol, contract in CONTRACT_CONFIG.items()}

SNAPSHOT_INTERVAL_MINUTES = 15

# Number of strikes around ATM to subscribe
ATM_STRIKE_RANGE = 10

# Angel exchange types
EXCHANGE_NFO = 2
EXCHANGE_NSE = 1
