package com.pietrader.broker.angel;

import lombok.Data;

@Data
public class AngelInstrument {

    private String token;
    private String symbol;
    private String name;
    private String expiry;
    private java.time.LocalDate expiryDate; // null for an index
    private String strike;
    private String instrumentType;
    private String exchSeg;
    private String optionType;

    private int strikePrice;
    private String tradingSymbol;            // an index's name at Angel One, such as "Nifty Bank"
}
