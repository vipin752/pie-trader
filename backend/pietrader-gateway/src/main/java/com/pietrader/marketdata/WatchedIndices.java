package com.pietrader.marketdata;

import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The indices the gateway follows: {@code angel.watch.symbols} in
 * application.properties. Each one needs its own settings there. A missing
 * one stops the start, because guessing a strike gap picks the wrong options.
 */
@Component
public class WatchedIndices {

    /** @param brokerName the index's name at Angel One, such as "Nifty Bank" */
    public record Index(String symbol, String brokerName, int strikeGap, int strikeRange) {

        /** The strike nearest to a price. */
        public int atm(double price) {
            return (int) (Math.round(price / strikeGap) * strikeGap);
        }
    }

    private final Map<String, Index> indices = new LinkedHashMap<>();

    public WatchedIndices(Environment env) {
        Arrays.stream(env.getRequiredProperty("angel.watch.symbols").split(","))
            .map(s -> s.trim().toUpperCase()).filter(s -> !s.isEmpty())
            .forEach(s -> indices.put(s, new Index(s, setting(env, "angel.index.symbol.", s),
                positive(env, "angel.strike.gap.", s), positive(env, "angel.atm.range.", s))));
        if (indices.isEmpty()) throw new IllegalStateException("angel.watch.symbols names no index");
        indices.keySet().forEach(s -> positive(env, "trading.lot-size.", s));
    }

    public List<String> symbols() {
        return List.copyOf(indices.keySet());
    }

    public boolean contains(String symbol) {
        return indices.containsKey(symbol);
    }

    public Index get(String symbol) {
        Index index = indices.get(symbol);
        if (index == null) throw new IllegalArgumentException(symbol + " is not in angel.watch.symbols");
        return index;
    }

    private static String setting(Environment env, String key, String symbol) {
        String value = env.getProperty(key + symbol, "").trim();
        if (value.isEmpty()) throw new IllegalStateException("angel.watch.symbols has " + symbol + ", but " + key + symbol + " is not set");
        return value;
    }

    private static int positive(Environment env, String key, String symbol) {
        String value = setting(env, key, symbol);
        if (!value.matches("[1-9]\\d{0,6}")) throw new IllegalStateException(key + symbol + " must be a whole number above 0, not " + value);
        return Integer.parseInt(value);
    }
}
