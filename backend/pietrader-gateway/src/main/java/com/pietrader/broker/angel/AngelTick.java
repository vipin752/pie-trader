package com.pietrader.broker.angel;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;

/**
 * One "snap quote" packet from Angel One's price feed. Little-endian, prices in
 * paise. Layout as in Angel One's own smartWebSocketV2.py:
 * 0 mode · 1 exchange · 2 token (25) · 27 sequence · 35 exchange time (ms) · 43 last price ·
 * 67 volume · 91 open · 99 high · 107 low · 115 close · 131 open interest ·
 * 147 ten depth rows of 20 bytes: side (2), quantity (8), price (8), orders (2).
 */
public record AngelTick(String token, long exchangeTimeMs, double ltp, long volume, double open, double high, double low,
                        double close, long oi, double bid, double ask) {

    static final int SNAP_QUOTE = 3;
    private static final int DEPTH = 147, ROW = 20, ROWS = 10;

    /** @return null for anything that is not a full snap quote */
    public static AngelTick parse(ByteBuffer packet) {
        ByteBuffer b = packet.slice().order(ByteOrder.LITTLE_ENDIAN);
        if (b.remaining() < DEPTH + ROW * ROWS || b.get(0) != SNAP_QUOTE) return null;
        byte[] token = new byte[25];
        b.get(2, token);
        String name = new String(token, StandardCharsets.US_ASCII);
        int end = name.indexOf('\0');

        double first = 0, second = 0; // best price on each side
        for (int i = 0; i < ROWS; i++) {
            int row = DEPTH + i * ROW;
            double price = b.getLong(row + 10) / 100.0;
            if (price <= 0) continue;
            if (b.getShort(row) == 0) { if (first == 0) first = price; }
            else if (second == 0) second = price;
        }
        // The higher of the two best prices is always the seller's.
        boolean both = first > 0 && second > 0;
        return new AngelTick(end < 0 ? name : name.substring(0, end), b.getLong(35), b.getLong(43) / 100.0, b.getLong(67),
            b.getLong(91) / 100.0, b.getLong(99) / 100.0, b.getLong(107) / 100.0, b.getLong(115) / 100.0, b.getLong(131),
            both ? Math.min(first, second) : 0, both ? Math.max(first, second) : 0);
    }
}
