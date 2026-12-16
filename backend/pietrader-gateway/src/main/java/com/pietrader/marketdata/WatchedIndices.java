package com.pietrader.marketdata;

import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

import java.util.Arrays;
import java.util.List;

/** The indices the gateway follows: {@code angel.watch.symbols} in application.properties. */
@Component
public class WatchedIndices {

    private final List<String> symbols;

    public WatchedIndices(Environment env) {
        symbols = Arrays.stream(env.getRequiredProperty("angel.watch.symbols").split(","))
            .map(s -> s.trim().toUpperCase()).filter(s -> !s.isEmpty()).distinct().toList();
        if (symbols.isEmpty()) throw new IllegalStateException("angel.watch.symbols names no index");
        for (String s : symbols) {
            String lot = env.getProperty("trading.lot-size." + s, "").trim();
            if (!lot.matches("[1-9]\\d{0,5}"))
                throw new IllegalStateException("angel.watch.symbols has " + s + ", so trading.lot-size." + s + " must be a whole number above 0");
        }
    }

    public List<String> symbols() { return symbols; }

    public boolean contains(String symbol) { return symbols.contains(symbol); }
}
