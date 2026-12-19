package com.pietrader.history;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalTime;

/**
 * One execution at the exchange, as the broker reports it. An order that was filled in parts has several.
 * {@code time} and {@code charges} are null when the broker does not say them; they are never made up.
 */
public record Fill(LocalDate day, LocalTime time, String exchange, String side, String contract, int qty, BigDecimal price,
                   String tradeId, String orderId, BigDecimal charges) {

    public boolean buy() { return "BUY".equals(side); }

    /** The exchange's number is the same in the broker's API and in its files, so it says whether a trade is already known. */
    record Key(LocalDate day, String exchange, String tradeId, String side, String contract) {}

    Key key() { return new Key(day, exchange, tradeId, side, contract); }
}
