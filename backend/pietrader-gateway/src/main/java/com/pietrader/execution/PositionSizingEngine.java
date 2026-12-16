package com.pietrader.execution;

import lombok.Getter;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * Every trade uses the minimum position. The Risk Engine allows up to 10 lots,
 * but how confidence should raise the size is not decided yet.
 */
@Component
public class PositionSizingEngine {

    @Getter
    private final int lots;
    private final Map<String, Integer> lotSizes;

    public PositionSizingEngine(@Value("${trading.lots}") int lots, Environment env) {
        this.lots = lots;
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
