package com.pietrader.marketdata;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalTime;
import java.time.ZoneId;

import org.springframework.stereotype.Component;

import com.pietrader.audit.Holidays;
import com.pietrader.broker.angel.AngelSessionManager;

/** Whether the prices on the screen are the market's prices of this moment. Every page shows this, and none decides it. */
@Component
public class MarketStatus {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    public static final LocalTime OPEN = LocalTime.of(9, 15), CLOSE = LocalTime.of(15, 30);
    /** Since 7 December 2026. Contracts on their last day stop at 15:30 with the index. */
    private static final LocalTime OPTIONS_CLOSE = LocalTime.of(15, 45);
    /** An index trades every second, so a minute without a price means something is wrong. */
    private static final long FRESH_MS = 60_000;

    /**
     * LIVE is the only state in which a setup may be called a trade. OPTIONS_ONLY: the index has closed and options still trade;
     * PIE Trader buys nothing then, because every decision needs the index.
     */
    public enum State { LIVE, STALE, OPTIONS_ONLY, CLOSED, DISCONNECTED }

    /** {@code lastPriceAt}: the exchange's own time of the newest NIFTY price, null when there is none since the gateway started. */
    public record Now(State state, Long lastPriceAt, String note) {}

    private final AngelSessionManager broker;
    private final MarketStateBuilder  prices;
    private final Holidays            holidays;
    private Clock clock = Clock.system(INDIA);

    public MarketStatus(AngelSessionManager broker, MarketStateBuilder prices, Holidays holidays) {
        this.holidays = holidays;
        this.broker = broker;
        this.prices = prices;
    }

    public Now now() {
        Long last = prices.lastPriceAt("NIFTY");
        String token = broker.getJwtToken();
        if (token == null || token.isBlank()) return new Now(State.DISCONNECTED, last,
            broker.getEndedAt() == null ? "The broker is not connected." : "Angel One has ended your login. Connect again with a new code.");
        var here = clock.instant().atZone(INDIA);
        if (!holidays.isTradingDay(here.toLocalDate())) return new Now(State.CLOSED, last, holidays.isHoliday(here.toLocalDate()) ? "The market is closed: trading holiday." : "The market is closed.");
        LocalTime time = here.toLocalTime();
        if (!time.isBefore(CLOSE) && time.isBefore(OPTIONS_CLOSE))
            return new Now(State.OPTIONS_ONLY, last, "The index has closed. Options trade until 3:45 pm, those that end today until 3:30 pm. PIE Trader has sold everything at 3:10 pm.");
        if (time.isBefore(OPEN) || !time.isBefore(CLOSE)) return new Now(State.CLOSED, last, "The market is closed.");
        if (last != null && clock.millis() - last <= FRESH_MS) return new Now(State.LIVE, last, null);
        boolean today = last != null && Instant.ofEpochMilli(last).atZone(INDIA).toLocalDate().equals(here.toLocalDate());
        return new Now(State.STALE, last, today ? "No new price for more than a minute." : "No price from the exchange today. It may be a holiday.");
    }
}
