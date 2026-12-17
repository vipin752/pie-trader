package com.pietrader.execution;

import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

import java.util.Map;

/** Units per lot. How many lots a client trades comes from the Risk Engine, with their approved amount. */
@Component
public class PositionSizingEngine {

    /** The smallest trade for any client; same as min-lots in the Risk Engine. */
    public static final int FEWEST_LOTS = 3;

    private final Map<String, Integer> lotSizes;

    public PositionSizingEngine(Environment env) {
        this.lotSizes = Binder.get(env)
            .bind("trading.lot-size", org.springframework.boot.context.properties.bind.Bindable.mapOf(String.class, Integer.class)).get();
    }

    /** @throws IllegalArgumentException for an index we have no lot size for. */
    public int lotSize(String symbol) {
        Integer size = lotSizes.get(symbol);
        if (size == null) throw new IllegalArgumentException("No lot size for " + symbol);
        return size;
    }
}
