package com.pietrader.marketdata;

import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelTokenService;
import com.pietrader.broker.angel.AngelWebSocketClient;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.LocalDate;
import java.util.List;
import java.util.Optional;

/**
 * Live prices for any listed strike of any followed index. The strikes around
 * the index are followed all day and move with it; every other one is added to
 * the price stream when somebody asks for it.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class LiveStrikes {

    /** Enough for the option chain and for a large move between two checks. */
    public static final int EACH_SIDE = 20;
    private static final long FIRST_PRICE_MS = 3_000;

    private final AngelTokenService    tokens;
    private final AngelWebSocketClient feed;
    private final MarketStateBuilder   prices;
    private final WatchedIndices       indices;

    /** As the index moves, the strikes around it change. */
    @Scheduled(fixedDelay = 10_000)
    public void follow() {
        for (String symbol : indices.symbols()) {
            double spot = prices.spot(symbol);
            if (spot > 0) feed.add(tokens.optionsAround(symbol, spot, EACH_SIDE));
        }
    }

    /** {@code strike} looks like "26000 CE" or "26000CE"; with no expiry, the nearest after today. */
    public Optional<AngelInstrument> contract(String symbol, String strike, LocalDate expiry) {
        String[] parts = MarketStateBuilder.strikeAndType(strike);
        if (parts.length != 2 || !parts[0].matches("\\d{1,7}")) return Optional.empty();
        return tokens.findOption(symbol, Integer.parseInt(parts[0]), parts[1], expiry);
    }

    /** The price now. Empty while there is none; a strike nobody followed yet is added. */
    public Optional<LiveOption> price(String symbol, String strike, LocalDate expiry) {
        AngelInstrument c = contract(symbol, strike, expiry).orElse(null);
        if (c == null) return Optional.empty();
        Optional<LiveOption> price = prices.liveOption(symbol, strike, c.getExpiryDate());
        if (price.isEmpty()) feed.add(List.of(c.getToken()));
        return price;
    }

    /** As {@link #price}, but gives a newly added strike a moment for its first price. */
    public Optional<LiveOption> waitForPrice(String symbol, String strike, LocalDate expiry) {
        long end = System.currentTimeMillis() + FIRST_PRICE_MS;
        while (true) {
            Optional<LiveOption> price = price(symbol, strike, expiry);
            if (price.isPresent() || !feed.isConnected() || System.currentTimeMillis() >= end) return price;
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return price;
            }
        }
    }

    /** In words, for when there is no price. */
    public String whyNoPrice(String symbol, String strike, LocalDate expiry) {
        if (!indices.contains(symbol)) return symbol + " is not one of the followed indices " + indices.symbols() + ".";
        if (contract(symbol, strike, expiry).isEmpty()) return symbol + " " + strike + " is not a listed option.";
        return "No live price for " + symbol + " " + strike + ".";
    }

    /** Indices whose options are in the price stream. */
    public List<String> watching() {
        return indices.symbols().stream().filter(s -> tokens.getOptions(s).stream().anyMatch(o -> feed.follows(o.getToken()))).toList();
    }
}
