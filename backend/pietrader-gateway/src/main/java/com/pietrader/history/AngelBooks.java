package com.pietrader.history;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

import com.fasterxml.jackson.databind.JsonNode;

/**
 * Reads Angel One's trade book, order book and positions. These three answers hold the current day only; Angel One has
 * no call for older trades. A trade there has a clock time but no date: the date comes from its order.
 */
final class AngelBooks {

    static final String TRADES = "/rest/secure/angelbroking/order/v1/getTradeBook";
    static final String ORDERS = "/rest/secure/angelbroking/order/v1/getOrderBook";
    static final String POSITIONS = "/rest/secure/angelbroking/order/v1/getPosition";

    private static final DateTimeFormatter STAMP = form("dd-MMM-yyyy HH:mm:ss"), EXPIRY = form("ddMMMyyyy"), PLAIN = form("dd MMM yyyy");
    private static final Pattern NAME = Pattern.compile("^(.+?)\\d{2}[A-Z]{3}\\d{2}");

    record Order(String orderId, LocalDateTime placedAt, String side, String contract, int qty, int filled, String status) {}
    record Position(String contract, String product, int qty, BigDecimal average, BigDecimal lastPrice, BigDecimal unrealised) {}
    /** {@code skipped}: rows without a usable date, number or size. They are counted, never guessed. */
    record Books(List<Fill> fills, List<Order> orders, List<Position> positions, int skipped) {}

    private AngelBooks() {}

    static Books read(JsonNode trades, JsonNode orders, JsonNode positions) {
        int skipped = 0;
        Map<String, Order> byId = new HashMap<>();
        for (JsonNode o : rows(orders)) {
            try {
                String stamp = text(o, "updatetime").isEmpty() ? text(o, "exchorderupdatetime") : text(o, "updatetime");
                byId.put(text(o, "orderid"), new Order(text(o, "orderid"), LocalDateTime.parse(stamp, STAMP), text(o, "transactiontype").toUpperCase(), contract(o),
                    whole(o, "quantity"), whole(o, "filledshares"), text(o, "status").toLowerCase()));
            } catch (RuntimeException e) {
                skipped++;
            }
        }
        List<Fill> fills = new ArrayList<>();
        for (JsonNode t : rows(trades)) {
            Order order = byId.get(text(t, "orderid"));
            try {
                if (order == null || text(t, "fillid").isEmpty() || whole(t, "fillsize") <= 0) throw new IllegalArgumentException("incomplete");
                fills.add(new Fill(order.placedAt().toLocalDate(), LocalTime.parse(text(t, "filltime")), exchange(text(t, "exchange")), text(t, "transactiontype").toUpperCase(),
                    contract(t), whole(t, "fillsize"), new BigDecimal(text(t, "fillprice")), text(t, "fillid"), text(t, "orderid"), null));
            } catch (RuntimeException e) {
                skipped++;
            }
        }
        List<Position> open = new ArrayList<>();
        for (JsonNode p : rows(positions)) {
            try {
                if (whole(p, "netqty") != 0)
                    open.add(new Position(contract(p), text(p, "producttype"), whole(p, "netqty"), number(p, "avgnetprice", BigDecimal.ZERO), number(p, "ltp", null), number(p, "unrealised", null)));
            } catch (RuntimeException e) {
                skipped++;
            }
        }
        return new Books(fills, List.copyOf(byId.values()), open, skipped);
    }

    /** The same name as in the broker's files: NIFTY 22 DEC 2026 25700 CE. Anything but an option keeps its own name. */
    static String contract(JsonNode row) {
        String symbol = text(row, "tradingsymbol"), side = text(row, "optiontype"), expiry = text(row, "expirydate");
        var name = NAME.matcher(symbol);
        if (!side.matches("CE|PE") || expiry.isEmpty() || !name.find()) return symbol.replaceFirst("-EQ$", "");
        String strike = new BigDecimal(text(row, "strikeprice")).stripTrailingZeros().toPlainString();
        return name.group(1) + " " + PLAIN.format(EXPIRY.parse(expiry)).toUpperCase() + " " + strike + " " + side;
    }

    static String exchange(String name) {
        return switch (name.toUpperCase()) { case "NFO" -> "NSE"; case "BFO" -> "BSE"; default -> name.toUpperCase(); };
    }

    private static Iterable<JsonNode> rows(JsonNode data) { return data != null && data.isArray() ? data : List.of(); }
    private static String text(JsonNode n, String field) { return n.path(field).asText("").trim(); }
    private static int whole(JsonNode n, String field) { return new BigDecimal(text(n, field)).intValueExact(); }
    private static BigDecimal number(JsonNode n, String field, BigDecimal missing) { return text(n, field).isEmpty() ? missing : new BigDecimal(text(n, field)); }
    private static DateTimeFormatter form(String pattern) { return new DateTimeFormatterBuilder().parseCaseInsensitive().appendPattern(pattern).toFormatter(Locale.ENGLISH); }
}
