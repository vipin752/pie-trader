package com.pietrader.execution.model;

import lombok.Builder;
import lombok.Data;

@Data
@Builder
public class Trade {
    private String    tradeId;
    private String    orderId;
    private String    symbol;
    private String    strike;
    private String    direction;
    private int       lots;
    private int       quantity;
    private double    entryPrice;
    private double    sl;
    private double    target;
    private int       play;
    private java.time.LocalDate expiry;
    private long      entryTime;
    private TradeMode mode;
    private int       confidence;
    private String    regime;
    private String    tradeType;
    private boolean   success;
    private String    failureReason;
    private String    strategy;
    /** For the record: the last price and the spread in percent when it was bought, and the Risk Engine's figures right after. */
    private Double    lastPrice;
    private Double    spreadPercent;
    private java.util.Map<String, Object> limits;
}
