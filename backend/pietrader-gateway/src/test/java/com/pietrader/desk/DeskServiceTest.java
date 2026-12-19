package com.pietrader.desk;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.execution.ModeManager;
import com.pietrader.execution.PositionManager;
import com.pietrader.journal.repository.TradeJournalRepository;
import com.pietrader.risk.RiskEngineClient;
import com.pietrader.state.TradeState;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class DeskServiceTest {

    private final AngelSessionManager broker = mock(AngelSessionManager.class);
    private final ModeManager mode = mock(ModeManager.class, org.mockito.Mockito.RETURNS_DEEP_STUBS);
    private final PositionManager positions = mock(PositionManager.class);
    private final TradeJournalRepository journal = mock(TradeJournalRepository.class);
    private final RiskEngineClient risk = mock(RiskEngineClient.class);
    private final DeskService desk = new DeskService(broker, mode, positions, journal, risk, mock(com.pietrader.broker.angel.AngelHistoryService.class),
        mock(com.pietrader.marketdata.MarketStatus.class));

    @BeforeEach
    void quietDay() {
        when(mode.currentMode().name()).thenReturn("PAPER");
        when(journal.findClosedSince(any())).thenReturn(List.of());
    }

    private static RiskEngineClient.Today today(double realised, double openRisk) {
        return new RiskEngineClient.Today(200_000, 10_000, realised, openRisk, 1, 2, 6, 300_000, 200_000, Map.of(), "SCALP", 10_000, Math.min(0, realised), 0);
    }

    private TradeState bought(double price) {
        TradeState s = new TradeState();
        s.setSymbol("NIFTY"); s.setStrike("25900 CE"); s.setTradeActive(true); s.setEntryPrice(200.0); s.setCurrentPrice(price);
        s.setQuantity(130); s.setInitialQuantity(390); s.setBookedPnl(10_400); s.setSl(200); s.setTarget(260); s.setPlay(3);
        when(positions.getActiveSymbols()).thenReturn(List.of("NIFTY"));
        when(positions.getPosition("NIFTY")).thenReturn(s);
        return s;
    }

    @Test
    void aProfitDoesNotRaiseWhatMayStillBeLost() {
        when(risk.todayIfApproved()).thenReturn(Optional.of(today(6_000, 2_500)));
        assertThat(desk.today().money().canStillLose()).isEqualTo(7_500);
        when(risk.todayIfApproved()).thenReturn(Optional.of(today(-4_000, 2_500)));
        assertThat(desk.today().money().canStillLose()).isEqualTo(3_500);
        when(risk.todayIfApproved()).thenReturn(Optional.of(today(-11_000, 0)));
        assertThat(desk.today().money().canStillLose()).isZero();
    }

    @Test
    void theWeekCanLeaveLessThanTheDay() {
        when(risk.todayIfApproved()).thenReturn(Optional.of(new RiskEngineClient.Today(200_000, 10_000, 0, 0, 0, 2, 6, 300_000, 200_000, Map.of(), "FULL", 10_000, -8_500, 0)));
        assertThat(desk.today().money().canStillLose()).isEqualTo(1_500);
    }

    @Test
    void bookedLotsAndOpenLotsAreBothInThePositionsResult() {
        when(risk.todayIfApproved()).thenReturn(Optional.of(today(0, 0)));
        bought(250);
        var now = desk.today();
        assertThat(now.positions()).singleElement().satisfies(p -> {
            assertThat(p.pnl()).isEqualTo(10_400 + 50 * 130);
            assertThat(p.option()).isEqualTo("25900 CE");
        });
        assertThat(now.money().open()).isEqualTo(16_900);
        bought(0); // bought a moment ago, no price yet
        assertThat(desk.today().positions().getFirst().pnl()).isEqualTo(10_400);
    }

    @Test
    void limitsThatAreNotConfirmedAreNotShown() {
        when(risk.todayIfApproved()).thenThrow(new IllegalStateException("down"));
        assertThat(desk.today().moneyState()).isEqualTo(DeskService.MoneyState.UNKNOWN);
        assertThat(desk.today().money()).isNull();
        org.mockito.Mockito.reset(risk);
        when(risk.todayIfApproved()).thenReturn(Optional.empty());
        assertThat(desk.today().moneyState()).isEqualTo(DeskService.MoneyState.NOT_APPROVED);
    }

    @Test
    void theBrokerIsConnectedOnlyWithAToken() {
        when(risk.todayIfApproved()).thenReturn(Optional.empty());
        when(broker.getJwtToken()).thenReturn(" ");
        assertThat(desk.today().brokerConnected()).isFalse();
        when(broker.getJwtToken()).thenReturn("token");
        assertThat(desk.today().brokerConnected()).isTrue();
    }
}
