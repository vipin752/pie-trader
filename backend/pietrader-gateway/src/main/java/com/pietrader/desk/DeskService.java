package com.pietrader.desk;

import java.time.Clock;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import com.pietrader.broker.angel.AngelHistoryService;
import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.execution.ModeManager;
import com.pietrader.execution.PositionManager;
import com.pietrader.journal.repository.TradeJournalRepository;
import com.pietrader.marketdata.MarketStatus;
import com.pietrader.risk.RiskEngineClient;
import com.pietrader.state.TradeState;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/** Everything about the owner's own trading day, for one screen. It decides nothing. */
@Service
@RequiredArgsConstructor
@Slf4j
public class DeskService {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");

    private final AngelSessionManager broker;
    private final ModeManager mode;
    private final PositionManager positions;
    private final TradeJournalRepository journal;
    private final RiskEngineClient risk;
    private final AngelHistoryService history;
    private final MarketStatus market;
    /** Real orders. Being connected to a broker is not a permission to trade there. */
    @Value("${trading.live.enabled}") private boolean liveOrders;
    private Clock clock = Clock.system(INDIA);

    /** NOT_APPROVED: no amount yet, so no trade is possible. UNKNOWN: the Risk Engine does not answer, so none either. */
    public enum MoneyState { READY, NOT_APPROVED, UNKNOWN }

    /** {@code canStillLose}: what is left of today's loss limit after losses and open risk. A profit does not raise it. */
    public record Money(double approved, double booked, double open, double lossLimit, double canStillLose,
                        int trades, int maxTrades, int lots, boolean scalping, Map<String, Long> coolingDownMinutes,
                        double weekLossLimit, double week, double inUse) {}

    public record Position(String symbol, String option, int quantity, int bought, double entry, double price, double stop,
                           double target, int play, double pnl, long since, Long priceAt) {}

    public record Closed(String symbol, String option, Double entry, Double exit, Double pnl, String reason, Long at) {}

    public record Desk(boolean brokerConnected, String mode, MoneyState moneyState, Money money,
                       List<Position> positions, List<Closed> closedToday, AngelHistoryService.Progress pastPrices,
                       MarketStatus.Now market, boolean liveOrders) {}

    public Desk today() {
        List<Position> open = positions.getActiveSymbols().stream().map(positions::getPosition).filter(p -> p != null && p.isTradeActive())
            .map(DeskService::toPosition).toList();
        MoneyState state;
        Money money = null;
        try {
            var today = risk.todayIfApproved();
            state = today.isPresent() ? MoneyState.READY : MoneyState.NOT_APPROVED;
            money = today.map(t -> toMoney(t, open)).orElse(null);
        } catch (Exception e) {
            log.warn("⚠️ Desk without money figures: {}", e.getMessage());
            state = MoneyState.UNKNOWN; // never show limits that are not confirmed
        }
        long midnight = LocalDate.now(clock).atStartOfDay(INDIA).toInstant().toEpochMilli();
        var closed = journal.findClosedSince(midnight).stream()
            .map(j -> new Closed(j.getSymbol(), j.getStrike(), j.getEntry(), j.getExitPrice(), j.getPnl(), j.getExitReason(), j.getExitAt())).toList();
        String token = broker.getJwtToken();
        return new Desk(token != null && !token.isBlank(), mode.currentMode().name(), state, money, open, closed, history.progress("NIFTY"),
            market.now(), liveOrders);
    }

    private static Money toMoney(RiskEngineClient.Today t, List<Position> open) {
        double left = t.dailyLossLimitInr() + Math.min(0, t.realisedInr()) - t.openRiskInr();
        left = Math.min(left, t.weeklyLossLimitInr() + Math.min(0, t.realisedInWeekInr()) - t.openRiskInr());
        return new Money(t.approvedInr(), t.realisedInr(), open.stream().mapToDouble(Position::pnl).sum(), t.dailyLossLimitInr(),
            Math.max(0, left), t.trades(), t.maxTrades(), t.lots(), t.scalping(), t.coolingDownMinutes(),
            t.weeklyLossLimitInr(), t.realisedInWeekInr(), t.inUseInr());
    }

    private static Position toPosition(TradeState s) {
        // Until the first price after buying, there is no profit or loss to show.
        double entry = s.getEntryPrice() == null ? 0 : s.getEntryPrice(), price = s.getCurrentPrice() > 0 ? s.getCurrentPrice() : entry;
        double pnl = s.getBookedPnl() + (price - entry) * s.getQuantity();
        return new Position(s.getSymbol(), s.getStrike(), s.getQuantity(), s.getInitialQuantity(), entry, price, s.getSl(), s.getTarget(),
            s.getPlay(), Math.round(pnl * 100) / 100.0, s.getEntryTime(), s.getCurrentPrice() > 0 && s.getLastUpdateTime() > 0 ? s.getLastUpdateTime() : null);
    }
}
