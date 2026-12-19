package com.pietrader.execution;

import java.time.Clock;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import com.pietrader.audit.AuditLog;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.Holidays;
import com.pietrader.risk.RiskEngineClient;
import com.pietrader.risk.RiskEngineClient.Reserved;
import com.pietrader.state.TradeState;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

class PositionCheckTest {

    private final RiskEngineClient risk = mock(RiskEngineClient.class);
    private final PositionManager positions = mock(PositionManager.class);
    private final ModeManager mode = mock(ModeManager.class);
    private final AuditLog audit = mock(AuditLog.class);
    private final PositionCheck check = new PositionCheck(risk, positions, mode, new Holidays(audit), audit);

    @BeforeEach
    void ready() {
        when(risk.isConfigured()).thenReturn(true);
        when(mode.isPaperMode()).thenReturn(true);
        when(audit.holidays()).thenReturn(Set.of());
        now("2026-12-21T10:10");
    }

    private void now(String at) { ReflectionTestUtils.setField(check, "clock", Clock.fixed(LocalDateTime.parse(at).atZone(AuditLog.INDIA).toInstant(), AuditLog.INDIA)); }

    private void reserved(String id, String at) { when(risk.reserved()).thenReturn(List.of(new Reserved(id, "NIFTY", LocalDateTime.parse(at), 39_000, 3_900))); }

    private void position(String id) {
        TradeState p = new TradeState();
        p.setSymbol("NIFTY"); p.setStrike("25700 CE"); p.setTradeId(id); p.setTradeActive(true);
        when(positions.getActiveSymbols()).thenReturn(List.of("NIFTY"));
        when(positions.getPosition("NIFTY")).thenReturn(p);
    }

    @Test
    void the_same_on_both_sides_is_silent() {
        position("a");
        reserved("a", "2026-12-21T10:00");
        check.compare();
        verify(audit, never()).add(any(), any(), any(), any(), any(), any());
        verify(risk, never()).reportClose(any(), anyDouble(), anyDouble());
    }

    @Test
    void money_kept_for_a_purchase_that_never_happened_is_freed_once_but_not_while_it_is_being_bought() {
        reserved("a", "2026-12-21T10:09");
        check.compare();
        verify(risk, never()).reportClose(any(), anyDouble(), anyDouble());
        now("2026-12-21T10:12");
        check.compare();
        check.compare();
        verify(risk, times(1)).reportClose("a", 0, 0);
        verify(audit, times(1)).add(eq("RESERVATION_FREED"), eq(Severity.WARN), any(), eq("a"), any(), any());
    }

    @Test
    void a_bought_trade_that_is_gone_is_told_and_its_money_stays_kept() {
        reserved("a", "2026-12-21T10:00");
        when(audit.wasBought("a")).thenReturn(true);
        check.compare();
        verify(audit).add(eq("POSITION_LOST"), eq(Severity.CRITICAL), any(), eq("a"), any(), any());
        verify(risk, never()).reportClose(any(), anyDouble(), anyDouble());
    }

    @Test
    void with_real_orders_nothing_is_freed_without_a_person() {
        when(mode.isPaperMode()).thenReturn(false);
        reserved("a", "2026-12-21T10:00");
        check.compare();
        verify(audit).add(eq("POSITION_LOST"), any(), any(), any(), any(), any());
        verify(risk, never()).reportClose(any(), anyDouble(), anyDouble());
    }

    @Test
    void a_record_that_cannot_be_read_frees_nothing_and_is_tried_again() {
        reserved("a", "2026-12-21T10:00");
        when(audit.wasBought("a")).thenThrow(new IllegalStateException("database down")).thenReturn(false);
        check.compare();
        verify(risk, never()).reportClose(any(), anyDouble(), anyDouble());
        check.compare();
        verify(risk).reportClose("a", 0, 0);
    }

    @Test
    void a_position_the_engine_does_not_count_is_told_once() {
        position("b");
        when(risk.reserved()).thenReturn(List.of());
        check.compare();
        check.compare();
        verify(audit, times(1)).add(eq("POSITION_NOT_IN_RISK_ENGINE"), eq(Severity.CRITICAL), any(), any(), any(), any());
    }

    @Test
    void a_silent_engine_is_told_after_three_checks_and_only_in_market_hours() {
        when(risk.reserved()).thenThrow(new IllegalStateException("down"));
        for (int i = 0; i < 5; i++) check.compare();
        verify(audit, times(1)).add(eq("RISK_ENGINE_SILENT"), eq(Severity.CRITICAL), any(), any(), any(), any());
        reset(risk);
        when(risk.isConfigured()).thenReturn(true);
        when(risk.reserved()).thenReturn(List.of());
        check.compare();
        verify(audit).add(eq("RISK_ENGINE_BACK"), any(), any(), any(), any(), any());
        now("2026-12-21T20:00");
        when(risk.reserved()).thenThrow(new IllegalStateException("down"));
        for (int i = 0; i < 5; i++) check.compare();
        verify(audit, times(1)).add(eq("RISK_ENGINE_SILENT"), any(), any(), any(), any(), any());
    }
}
