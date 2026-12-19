package com.pietrader.marketdata;

import java.time.Clock;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.Executor;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;
import org.springframework.test.util.ReflectionTestUtils;

import com.pietrader.audit.AuditLog;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.Holidays;
import com.pietrader.broker.angel.AngelHistoryService;
import com.pietrader.broker.angel.AngelWebSocketClient;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.marketdata.MarketStatus.Now;
import com.pietrader.marketdata.MarketStatus.State;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

class FeedWatchTest {

    private final MarketStatus market = mock(MarketStatus.class);
    private final AuditLog audit = mock(AuditLog.class);
    private final AngelWebSocketClient feed = mock(AngelWebSocketClient.class);
    private final AngelHistoryService history = mock(AngelHistoryService.class);
    private final WatchedIndices indices = mock(WatchedIndices.class);
    private final PythonAnalyticsClient python = mock(PythonAnalyticsClient.class);
    private final FeedWatch watch = new FeedWatch(market, new Holidays(audit), audit, feed, history, indices, python);
    private LocalDateTime now;

    @BeforeEach
    void ready() {
        when(audit.holidays()).thenReturn(Set.of(java.time.LocalDate.of(2026, 12, 25)));
        when(indices.symbols()).thenReturn(List.of("NIFTY", "BANKNIFTY"));
        when(history.mend(anyString())).thenReturn(true);
        ReflectionTestUtils.setField(watch, "background", (Executor) Runnable::run);
    }

    private void at(String time, State state) {
        now = LocalDateTime.parse("2026-12-" + time);
        ReflectionTestUtils.setField(watch, "clock", Clock.fixed(now.atZone(AuditLog.INDIA).toInstant(), AuditLog.INDIA));
        when(market.now()).thenReturn(new Now(state, null, null));
        watch.look();
    }

    @Test
    void a_dead_feed_is_told_once_opened_again_every_minute_and_its_gap_is_filled() {
        at("21T10:00:00", State.LIVE);
        at("21T10:02:00", State.STALE);
        at("21T10:02:05", State.STALE);
        at("21T10:03:10", State.STALE);
        verify(audit, times(1)).add(eq("FEED_LOST"), eq(Severity.CRITICAL), any(), any(), contains("Nothing is bought"), any());
        verify(feed, times(2)).renew();
        verify(history, never()).mend(any());
        at("21T10:04:00", State.LIVE);
        InOrder order = inOrder(audit, history);
        order.verify(audit).gap(now.toLocalDate(), 180); // noticed a minute after the last price
        order.verify(history).mend("NIFTY");
        order.verify(history).mend("BANKNIFTY");
        order.verify(audit).add(eq("FEED_BACK"), eq(Severity.INFO), any(), any(), contains("2 of 2"), any());
    }

    @Test
    void minutes_that_could_not_be_filled_are_a_warning() {
        when(history.mend("BANKNIFTY")).thenReturn(false);
        at("21T10:02:00", State.STALE);
        at("21T10:04:00", State.LIVE);
        verify(audit).add(eq("FEED_BACK"), eq(Severity.WARN), any(), any(), contains("1 of 2"), any());
    }

    @Test
    void a_minute_counts_once_and_only_with_live_prices() {
        at("21T10:00:00", State.LIVE);
        at("21T10:00:05", State.LIVE);
        at("21T10:01:00", State.LIVE);
        at("21T10:02:00", State.STALE);
        at("21T15:30:00", State.OPTIONS_ONLY);
        verify(audit, times(2)).liveMinute(any(), any());
    }

    @Test
    void before_the_market_it_reminds_once_and_on_a_holiday_it_is_quiet() {
        at("21T09:04:00", State.DISCONNECTED);
        verify(audit, never()).add(any(), any(), any(), any(), any(), any());
        at("21T09:05:00", State.DISCONNECTED);
        at("21T09:10:00", State.DISCONNECTED);
        verify(audit, times(1)).add(eq("BROKER_NOT_CONNECTED"), eq(Severity.CRITICAL), any(), any(), any(), any());
        at("21T09:16:00", State.DISCONNECTED); // the first prices need a moment
        at("25T09:05:00", State.DISCONNECTED);
        at("25T11:00:00", State.DISCONNECTED);
        at("26T11:00:00", State.DISCONNECTED);
        verify(audit, times(1)).add(any(), any(), any(), any(), any(), any());
        at("28T11:00:00", State.DISCONNECTED);
        verify(audit).add(eq("FEED_LOST"), eq(Severity.CRITICAL), any(), any(), contains("not connected"), any());
        verify(feed, never()).renew(); // without a login there is nothing to open again
    }

    @Test
    void charts_that_stand_still_under_live_prices_are_told_once() {
        at("21T10:30:00", State.LIVE);
        when(python.lastCandle("NIFTY")).thenReturn(Optional.of(LocalDateTime.parse("2026-12-21T10:28")));
        watch.lookAtCharts();
        verify(audit, never()).add(any(), any(), any(), any(), any(), any());
        when(python.lastCandle("NIFTY")).thenReturn(Optional.empty());
        watch.lookAtCharts();
        watch.lookAtCharts();
        verify(audit, times(1)).add(eq("CHARTS_BEHIND"), eq(Severity.CRITICAL), any(), any(), contains("does not answer"), any());
        when(python.lastCandle("NIFTY")).thenReturn(Optional.of(LocalDateTime.parse("2026-12-21T10:28")));
        watch.lookAtCharts();
        verify(audit).add(eq("CHARTS_BACK"), any(), any(), any(), any(), any());
    }

    @Test
    void closing_prices_are_asked_once_after_the_auction() {
        at("21T16:05:00", State.DISCONNECTED);
        watch.closingPrices();
        verify(history, never()).sendCloses(any());
        at("21T16:35:00", State.CLOSED);
        watch.closingPrices();
        watch.closingPrices();
        verify(history, times(1)).sendCloses("NIFTY");
        verify(audit, never()).gap(any(), anyInt());
    }
}
