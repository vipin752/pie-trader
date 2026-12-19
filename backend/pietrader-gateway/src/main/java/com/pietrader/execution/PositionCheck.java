package com.pietrader.execution;

import java.time.Clock;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.pietrader.audit.AuditLog;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.Holidays;
import com.pietrader.risk.RiskEngineClient;
import com.pietrader.risk.RiskEngineClient.Reserved;
import com.pietrader.state.TradeState;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * Compares every minute what is open here with what the Risk Engine keeps money for. A crash between the engine's yes and the
 * saved position leaves money kept for nothing; a lost position leaves a trade that nobody watches. It never buys or sells.
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class PositionCheck {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    /** A purchase needs seconds from the engine's yes to the saved position. */
    private static final Duration SETTLED = Duration.ofMinutes(2);
    private static final int SILENT_CHECKS = 3;

    private final RiskEngineClient risk;
    private final PositionManager positions;
    private final ModeManager mode;
    private final Holidays holidays;
    private final AuditLog audit;
    private Clock clock = Clock.system(INDIA);

    /** Told already; each problem once. */
    private final Set<String> told = new HashSet<>();
    private int silent;

    @Scheduled(initialDelay = 60_000, fixedDelay = 60_000)
    public synchronized void compare() {
        if (!risk.isConfigured()) return;
        LocalDateTime now = LocalDateTime.now(clock);
        List<Reserved> reserved;
        // Positions before and after: one that closes between the two questions is no difference.
        List<TradeState> before = open();
        try {
            reserved = risk.reserved();
        } catch (RuntimeException e) {
            boolean market = holidays.isTradingDay(now.toLocalDate()) && !now.toLocalTime().isBefore(LocalTime.of(9, 0)) && now.toLocalTime().isBefore(LocalTime.of(15, 45));
            if (++silent == SILENT_CHECKS && market)
                audit.add("RISK_ENGINE_SILENT", Severity.CRITICAL, null, null, "The Risk Engine does not answer. Nothing is bought until it does. Open trades keep their stops.", Map.of());
            return;
        }
        if (silent >= SILENT_CHECKS) audit.add("RISK_ENGINE_BACK", Severity.INFO, null, null, "The Risk Engine answers again.", Map.of());
        silent = 0;

        Set<String> here = before.stream().map(TradeState::getTradeId).collect(Collectors.toSet()), kept = reserved.stream().map(Reserved::tradeId).collect(Collectors.toSet());
        Set<String> still = open().stream().map(TradeState::getTradeId).collect(Collectors.toSet());
        for (Reserved r : reserved)
            if (!here.contains(r.tradeId()) && !still.contains(r.tradeId()) && r.openedAt().plus(SETTLED).isBefore(now) && told.add(r.tradeId())) withoutPosition(r);
        for (TradeState p : before)
            if (still.contains(p.getTradeId()) && !kept.contains(p.getTradeId()) && told.add("open " + p.getTradeId()))
                audit.add("POSITION_NOT_IN_RISK_ENGINE", Severity.CRITICAL, p.getSymbol(), p.getTradeId(), p.getSymbol() + " " + p.getStrike() + " is open, but the Risk Engine does not count it. Close it or find out why.", Map.of());
    }

    private void withoutPosition(Reserved r) {
        Map<String, Object> d = Map.of("cost", r.costInr(), "risk", r.riskInr(), "approvedAt", r.openedAt().toString());
        try {
            // On paper there is no broker who could have it. With real orders only a person may decide that.
            if (mode.isPaperMode() && !audit.wasBought(r.tradeId())) {
                risk.reportClose(r.tradeId(), 0, 0);
                audit.add("RESERVATION_FREED", Severity.WARN, r.underlying(), r.tradeId(), "Money was kept for a purchase that never happened. It is free again; the trade still counts as one of the day.", d);
                return;
            }
        } catch (RuntimeException e) {
            log.warn("⚠️ Reservation {} not checked, will retry: {}", r.tradeId(), e.getMessage());
            told.remove(r.tradeId());
            return;
        }
        audit.add("POSITION_LOST", Severity.CRITICAL, r.underlying(), r.tradeId(), "A bought " + r.underlying() + " option is no longer among the open positions, so nobody watches its stop. Its money stays kept.", d);
    }

    private List<TradeState> open() {
        return positions.getActiveSymbols().stream().map(positions::getPosition).filter(p -> p != null && p.isTradeActive() && p.getTradeId() != null).toList();
    }
}
