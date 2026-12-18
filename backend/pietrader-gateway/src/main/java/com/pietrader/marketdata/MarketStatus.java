package com.pietrader.marketdata;

import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;

import org.springframework.stereotype.Component;

import com.pietrader.broker.angel.AngelSessionManager;

/** Whether the prices on the screen are the market's prices of this moment. Every page shows this, and none decides it. */
@Component
public class MarketStatus {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private static final LocalTime OPEN = LocalTime.of(9, 15), CLOSE = LocalTime.of(15, 30);
    /** An index trades every second, so a minute without a price means something is wrong. */
    private static final long FRESH_MS = 60_000;

    /** LIVE is the only state in which a setup may be called a trade. */
    public enum State { LIVE, STALE, CLOSED, DISCONNECTED }

    /** {@code lastPriceAt}: the exchange's own time of the newest NIFTY price, null when there is none since the gateway started. */
    public record Now(State state, Long lastPriceAt, String note) {}

    private final AngelSessionManager broker;
    private final MarketStateBuilder  prices;
    private Clock clock = Clock.system(INDIA);

    public MarketStatus(AngelSessionManager broker, MarketStateBuilder prices) {
        this.broker = broker;
        this.prices = prices;
    }

    public Now now() {
        Long last = prices.lastPriceAt("NIFTY");
        String token = broker.getJwtToken();
        if (token == null || token.isBlank()) return new Now(State.DISCONNECTED, last, "The broker is not connected.");
        var here = clock.instant().atZone(INDIA);
        boolean weekend = here.getDayOfWeek() == DayOfWeek.SATURDAY || here.getDayOfWeek() == DayOfWeek.SUNDAY;
        if (weekend || here.toLocalTime().isBefore(OPEN) || !here.toLocalTime().isBefore(CLOSE)) return new Now(State.CLOSED, last, "The market is closed.");
        if (last != null && clock.millis() - last <= FRESH_MS) return new Now(State.LIVE, last, null);
        boolean today = last != null && Instant.ofEpochMilli(last).atZone(INDIA).toLocalDate().equals(here.toLocalDate());
        return new Now(State.STALE, last, today ? "No new price for more than a minute." : "No price from the exchange today. It may be a holiday.");
    }
}
