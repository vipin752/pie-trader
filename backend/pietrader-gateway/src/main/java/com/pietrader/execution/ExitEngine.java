package com.pietrader.execution;

import com.pietrader.kafka.AlertProducer;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import com.pietrader.service.SquareOffService;
import com.pietrader.state.TradeState;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Watches every open position each second, on the option's own live price:
 * stop, the steps of its play ({@link PlayBook}), target, and the end of the day.
 * Everything it needs is in the saved position, so a restart changes nothing.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class ExitEngine {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");

    private final PositionManager    positions;
    private final SquareOffService   squareOff;
    private final LiveStrikes        strikes;
    private final AlertProducer      alerts;

    /** Open positions without a price → since when. */
    private final Map<String, Long>  blind = new ConcurrentHashMap<>();
    private static final long        BLIND_MS = 60_000;
    private LocalTime marketOpen = LocalTime.of(9, 15);

    @Value("${trading.time.exit}") private String timeExit;

    @Scheduled(fixedDelay = 1000)
    public void runExitChecks() {
        for (String symbol : positions.getActiveSymbols()) {
            try {
                check(symbol);
            } catch (Exception e) {
                log.error("❌ ExitEngine error {}: {}", symbol, e.getMessage(), e);
            }
        }
    }

    /** Python saw a three-minute index candle close beyond the last higher low (CE) or lower high (PE). */
    public void onStructureBreak(String symbol, String side) {
        TradeState p = positions.getPosition(symbol);
        if (p == null || !p.isTradeActive() || !p.getStrike().endsWith(side) || !PlayBook.followsChart(p.getPlay(), p.getStepsDone())) return;
        squareOff.squareOff(symbol, "CE".equals(side) ? "HIGHER_LOW_BROKEN" : "LOWER_HIGH_BROKEN");
    }

    private void check(String symbol) {
        TradeState p = positions.getPosition(symbol);
        if (p == null || !p.isTradeActive()) return;
        boolean dayOver = !LocalTime.now(INDIA).isBefore(LocalTime.parse(timeExit));
        double price = strikes.price(symbol, p.getStrike(), p.getExpiry()).map(LiveOption::ltp).orElse(0.0);
        if (price <= 0) {
            // No price is no reason to stay in past the end of the day; the last known one is used.
            if (dayOver) squareOff.squareOff(symbol, "DAY_END");
            else warnIfBlind(symbol, p.getStrike());
            return;
        }
        blind.remove(symbol);
        if (!squareOff.updatePrice(symbol, price)) return; // closed by someone else just now
        p = positions.getPosition(symbol);
        if (p == null || !p.isTradeActive()) return;

        // The gateway was off at the end of that day. Nothing is held overnight.
        if (LocalDate.ofInstant(Instant.ofEpochMilli(p.getEntryTime()), INDIA).isBefore(LocalDate.now(INDIA))) {
            squareOff.squareOff(symbol, "LEFT_FROM_EARLIER_DAY");
            return;
        }

        if (price <= p.getSl()) {
            squareOff.squareOff(symbol, p.getSl() < p.getEntryPrice() ? "STOP_LOSS" : p.getSl() > p.getEntryPrice() ? "STOP_IN_PROFIT" : "STOP_AT_ENTRY");
            return;
        }
        if (price >= p.getTarget()) {
            squareOff.squareOff(symbol, "TARGET_1_TO_" + p.getPlay());
            return;
        }
        var steps = squareOff.stepsOf(p);
        while (p.getStepsDone() < steps.size()) {
            PlayBook.Step step = steps.get(p.getStepsDone());
            if (price < p.getEntryPrice() + step.atR() * p.getRiskPerUnit()) break;
            if (!squareOff.takeStep(symbol, step)) return; // tried again on the next pass
            p = positions.getPosition(symbol);
            if (p == null || !p.isTradeActive()) return;
        }
        if (dayOver) squareOff.squareOff(symbol, "DAY_END");
    }

    /** Without a price no stop can work, so somebody has to know. */
    private void warnIfBlind(String symbol, String strike) {
        long now = System.currentTimeMillis(), since = blind.computeIfAbsent(symbol, k -> now);
        if (now - since < BLIND_MS || LocalTime.now(INDIA).isBefore(marketOpen)) return;
        blind.put(symbol, now);
        alerts.critical("NO_PRICE", symbol + " " + strike + " is open but has had no price for a minute. Its stop cannot work.");
    }
}
