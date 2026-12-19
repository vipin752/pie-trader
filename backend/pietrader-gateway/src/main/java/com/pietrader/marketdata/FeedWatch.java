package com.pietrader.marketdata;

import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import java.util.concurrent.Executor;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.pietrader.audit.AuditLog;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.Holidays;
import com.pietrader.broker.angel.AngelHistoryService;
import com.pietrader.broker.angel.AngelWebSocketClient;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.marketdata.MarketStatus.State;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Watches that prices keep coming while the market is open. When they stop: says so once, opens the connection again every
 * minute, and fills the missed minutes from the broker once prices are back. Buys and sells nothing.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class FeedWatch {

    private static final LocalTime REMIND = LocalTime.of(9, 5), FIRST_CHECK = LocalTime.of(9, 17), CHARTS_FROM = LocalTime.of(9, 20);
    private static final int TRY_AGAIN_S = 60, CHARTS_LATE_MIN = 4;

    private final MarketStatus market;
    private final Holidays holidays;
    private final AuditLog audit;
    private final AngelWebSocketClient feed;
    private final AngelHistoryService history;
    private final WatchedIndices indices;
    private final PythonAnalyticsClient python;
    private Clock clock = Clock.system(AuditLog.INDIA);
    /** Calls to the broker take seconds, and this watch has to go on. */
    private Executor background = work -> Thread.ofVirtual().start(work);

    private LocalDateTime lostAt, triedAt;
    private LocalDate reminded, closesSent;
    private LocalTime minute;
    private boolean chartsLate;

    @Scheduled(fixedDelay = 5_000, initialDelay = 20_000)
    public void look() {
        LocalDateTime now = LocalDateTime.now(clock);
        LocalDate day = now.toLocalDate();
        LocalTime time = now.toLocalTime();
        if (!holidays.isTradingDay(day)) return;
        MarketStatus.Now seen = market.now();

        if (!time.isBefore(REMIND) && time.isBefore(MarketStatus.OPEN) && seen.state() == State.DISCONNECTED && !day.equals(reminded)) {
            reminded = day;
            audit.add("BROKER_NOT_CONNECTED", Severity.CRITICAL, null, null, "Angel One is not connected and the market opens at 9:15. Connect it on the trading desk, or this day has no trades and does not count for the paper test.", Map.of());
        }
        if (time.isBefore(MarketStatus.OPEN)) return;
        if (!time.isBefore(MarketStatus.CLOSE)) {
            if (lostAt != null) back(day, now, false);
            return;
        }
        if (seen.state() == State.LIVE) {
            if (lostAt != null) back(day, now, true);
            LocalTime m = time.truncatedTo(ChronoUnit.MINUTES);
            if (!m.equals(minute)) {
                minute = m;
                audit.liveMinute(day, m);
            }
            return;
        }
        if (time.isBefore(FIRST_CHECK)) return; // the first prices of a day need a moment
        if (lostAt == null) {
            lostAt = now;
            triedAt = null;
            audit.add("FEED_LOST", Severity.CRITICAL, "NIFTY", null, seen.state() == State.DISCONNECTED ? "Angel One is not connected while the market is open. Connect it on the trading desk."
                : "No NIFTY price for more than a minute while the market is open. Nothing is bought until prices are back.", Map.of("state", seen.state().name()));
        }
        if (seen.state() == State.STALE && (triedAt == null || triedAt.plusSeconds(TRY_AGAIN_S).isBefore(now))) {
            triedAt = now;
            log.warn("⚠️ No fresh prices; opening the Angel One connection again");
            background.execute(feed::renew);
        }
    }

    private void back(LocalDate day, LocalDateTime now, boolean mend) {
        // The loss is noticed a minute after the last price.
        int seconds = (int) ChronoUnit.SECONDS.between(lostAt, now) + 60;
        lostAt = null;
        audit.gap(day, seconds);
        background.execute(() -> tell(seconds, mend));
    }

    private void tell(int seconds, boolean mend) {
        int mended = 0;
        if (mend) for (String symbol : indices.symbols()) if (history.mend(symbol)) mended++;
        audit.add(mend ? "FEED_BACK" : "FEED_NOT_BACK", mend && mended == indices.symbols().size() ? Severity.INFO : Severity.WARN, "NIFTY", null,
            mend ? "Prices are back after about %d s. The missed minutes of %d of %d indices were loaded from the broker.".formatted(seconds, mended, indices.symbols().size())
                : "Prices did not come back before the market closed.", Map.of("seconds", seconds, "mended", mended));
    }

    /** Prices can arrive here and still not reach the charts: then no setup is ever found, and it looks like a quiet day. */
    @Scheduled(fixedDelay = 60_000, initialDelay = 60_000)
    public void lookAtCharts() {
        LocalDateTime now = LocalDateTime.now(clock);
        if (!holidays.isTradingDay(now.toLocalDate()) || now.toLocalTime().isBefore(CHARTS_FROM) || !now.toLocalTime().isBefore(MarketStatus.CLOSE) || market.now().state() != State.LIVE) return;
        var last = python.lastCandle("NIFTY");
        boolean late = last.isEmpty() || last.get().plusMinutes(1 + CHARTS_LATE_MIN).isBefore(now);
        if (late && !chartsLate)
            audit.add("CHARTS_BEHIND", Severity.CRITICAL, "NIFTY", null, last.isEmpty() ? "The Python engine does not answer, so no setup can be found. Look at its window." : "Prices arrive, but the charts stand still since " + last.get().toLocalTime() + ". No setup can be found.", Map.of());
        if (!late && chartsLate) audit.add("CHARTS_BACK", Severity.INFO, "NIFTY", null, "The charts are up to date again.", Map.of());
        chartsLate = late;
    }

    /** After the closing auction; tried again every half hour until the broker is connected. */
    @Scheduled(cron = "0 5/30 16-22 * * MON-FRI", zone = "Asia/Kolkata")
    public void closingPrices() {
        LocalDate day = LocalDate.now(clock);
        if (day.equals(closesSent) || !holidays.isTradingDay(day) || market.now().state() == State.DISCONNECTED) return;
        indices.symbols().forEach(history::sendCloses);
        closesSent = day;
    }
}
