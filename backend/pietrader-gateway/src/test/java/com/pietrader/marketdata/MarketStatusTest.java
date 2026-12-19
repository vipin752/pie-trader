package com.pietrader.marketdata;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneId;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.marketdata.MarketStatus.State;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class MarketStatusTest {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private final AngelSessionManager broker = mock(AngelSessionManager.class);
    private final MarketStateBuilder prices = mock(MarketStateBuilder.class);
    private final com.pietrader.audit.AuditLog days = mock(com.pietrader.audit.AuditLog.class);
    private final MarketStatus market = new MarketStatus(broker, prices, new com.pietrader.audit.Holidays(days));

    @BeforeEach
    void connected() {
        when(broker.getJwtToken()).thenReturn("token");
        when(days.holidays()).thenReturn(java.util.Set.of(java.time.LocalDate.of(2026, 12, 25)));
    }

    private static long at(String time) { return LocalDateTime.parse(time).atZone(INDIA).toInstant().toEpochMilli(); }

    private State state(String now, String lastPrice) {
        ReflectionTestUtils.setField(market, "clock", Clock.fixed(java.time.Instant.ofEpochMilli(at(now)), INDIA));
        when(prices.lastPriceAt("NIFTY")).thenReturn(lastPrice == null ? null : at(lastPrice));
        return market.now().state();
    }

    @Test
    void only_a_fresh_exchange_price_in_market_hours_is_live() {
        assertThat(state("2026-12-18T10:00:00", "2026-12-18T09:59:30")).isEqualTo(State.LIVE);
        assertThat(state("2026-12-18T10:00:00", "2026-12-18T09:58:30")).isEqualTo(State.STALE);
        assertThat(state("2026-12-18T15:30:00", "2026-12-18T15:29:59")).isEqualTo(State.OPTIONS_ONLY);
        assertThat(state("2026-12-18T15:44:59", "2026-12-18T15:44:58")).as("options trade, but nothing is bought without the index").isEqualTo(State.OPTIONS_ONLY);
        assertThat(state("2026-12-18T15:45:00", "2026-12-18T15:29:59")).isEqualTo(State.CLOSED);
        assertThat(state("2026-12-18T09:14:59", "2026-12-18T09:14:50")).isEqualTo(State.CLOSED);
        assertThat(state("2026-12-19T11:00:00", "2026-12-18T15:29:59")).isEqualTo(State.CLOSED);
    }

    @Test
    void a_holiday_or_a_missing_feed_is_never_live() {
        assertThat(state("2026-12-25T10:00:00", "2026-12-25T09:59:59")).isEqualTo(State.CLOSED);
        assertThat(market.now().note()).contains("trading holiday");
        assertThat(state("2026-12-24T10:00:00", "2026-12-23T15:29:59")).as("a holiday that is not in the list").isEqualTo(State.STALE);
        assertThat(market.now().note()).contains("holiday");
        assertThat(state("2026-12-18T10:00:00", null)).isEqualTo(State.STALE);
        when(broker.getJwtToken()).thenReturn(null);
        assertThat(market.now().state()).isEqualTo(State.DISCONNECTED);
        when(broker.getEndedAt()).thenReturn(1L);
        assertThat(market.now().note()).contains("ended your login");
    }
}
