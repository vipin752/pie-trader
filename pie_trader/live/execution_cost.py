"""What a broker and the state take from one option trade, in rupees: the same estimate as Charges.java."""
PER_ORDER, STT_ON_SALE, EXCHANGE, SEBI, STAMP_ON_PURCHASE, GST = 20, 0.0015, 0.0003553, 0.000001, 0.00003, 0.18


def charges(bought: float, sold: float, orders: int) -> float:
    sold = max(0.0, sold)
    taxed = orders * PER_ORDER + (bought + sold) * (EXCHANGE + SEBI)
    return round(taxed * (1 + GST) + sold * STT_ON_SALE + bought * STAMP_ON_PURCHASE, 2)
