package com.pietrader.execution;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.execution.model.Trade;
import com.pietrader.execution.model.TradeMode;
import com.pietrader.service.BrokerOrderService;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import com.pietrader.risk.RiskEngineClient;
import com.pietrader.service.PaperTradeService;
import lombok.Builder;
import lombok.Getter;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;

/**
 * The only way to open a position. Automatic, manual and forced orders all end
 * here, and each one is priced from the option itself and passed by the Risk
 * Engine before anything is placed.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class OrderManager {

    private final BrokerOrderService brokerOrderService;
    private final PaperTradeService  paperTradeService;
    private final PositionSizingEngine sizing;
    private final LiveStrikes        strikes;
    private final RiskEngineClient   riskEngine;

    @Value("${trading.live.enabled}") private boolean liveEnabled;
    @Value("${trading.max-risk-percent}") private double maxRiskPercent;

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    /**
     * A plan may be entered up to this share of its risk away from its own price.
     * Above, the reward is gone. Below, the price is close to the stop: the risk
     * looks tiny, and so does the target that is worked out from it.
     */
    private static final double DRIFT = 0.25;
    /** Same as MAX_SPREAD_PCT in pie_trader/live/options.py. */
    private static final double MAX_SPREAD_PERCENT = 3;

    public Trade execute(TradeRequest req) {
        log.info("📋 OrderManager.execute → {} {} {} mode={}", req.getSymbol(), req.getStrike(), req.getDirection(), req.getMode());
        boolean paper = req.getMode() == TradeMode.PAPER;
        if (!paper && !liveEnabled) return refused(req, "Live orders are locked. Switch to PAPER.");
        if (req.getDirection().startsWith("SELL")) return refused(req, "PIE Trader only buys options.");

        TradePlan plan = req.getPlan();
        if (plan != null && !plan.isComplete()) return refused(req, "The plan is incomplete or its prices make no sense.");
        int play = plan == null ? 3 : plan.play();
        if (!PlayBook.has(play)) return refused(req, "Unknown play 1:" + play + ".");
        if (plan != null && LocalDateTime.now(INDIA).isAfter(plan.validUntil())) return refused(req, "The plan is too old.");

        LocalDate expiry = plan == null ? null : plan.expiry();
        LiveOption option = strikes.waitForPrice(req.getSymbol(), req.getStrike(), expiry).orElse(null);
        if (option == null) return refused(req, strikes.whyNoPrice(req.getSymbol(), req.getStrike(), expiry));
        if (option.spreadPercent() > MAX_SPREAD_PERCENT) {
            return refused(req, "The gap between buy and sell price is too wide: " + Math.round(option.spreadPercent() * 10) / 10.0 + "%.");
        }

        int lotSize  = sizing.lotSize(req.getSymbol());
        var size     = riskEngine.size(play, !option.expiry().isAfter(LocalDate.now(INDIA)));
        if (size.refusal() != null) return refused(req, size.refusal());
        int lots     = size.lots();
        int quantity = lots * lotSize;
        play = size.play();
        BigDecimal entry  = BigDecimal.valueOf(option.ltp()).setScale(2, RoundingMode.HALF_UP);
        BigDecimal stop   = plan == null
            ? entry.multiply(BigDecimal.valueOf(1 - maxRiskPercent / 100)).setScale(2, RoundingMode.HALF_UP)
            : BigDecimal.valueOf(plan.stop()).setScale(2, RoundingMode.HALF_UP);
        BigDecimal risk   = entry.subtract(stop);
        if (plan != null && Math.abs(entry.doubleValue() - plan.entry()) > DRIFT * (plan.entry() - plan.stop())) {
            return refused(req, "The price has already moved away from the plan.");
        }
        if (risk.doubleValue() > entry.doubleValue() * maxRiskPercent / 100 + 0.005) {
            return refused(req, "The stop risks more than " + Math.round(maxRiskPercent) + "% of the option price.");
        }
        BigDecimal target = entry.add(risk.multiply(BigDecimal.valueOf(play)));

        String refusal = riskEngine.refusal(new RiskEngineClient.Order(
            req.getTradeId(), req.getSymbol(), req.getStrike(), quantity, lotSize, entry, stop, target, option.expiry()));
        if (refusal != null) return refused(req, refusal);

        OrderResponse resp = paper
            ? paperTradeService.placeOrder(req.getSymbol(), req.getStrike(), req.getDirection(), quantity, entry.doubleValue())
            : brokerOrderService.placeOrder(req.getSymbol(), req.getStrike(), req.getDirection(), quantity);
        if (!"SUCCESS".equals(resp.getStatus()) && !"PAPER".equals(resp.getStatus())) {
            // The engine keeps the reservation: a failed answer does not prove the broker has no order.
            return refused(req, resp.getErrorMessage());
        }

        log.info("✅ Order placed → orderId={} entry={} sl={} target={}", resp.getOrderId(), entry, stop, target);
        return Trade.builder()
            .tradeId(req.getTradeId()).orderId(resp.getOrderId())
            .symbol(req.getSymbol()).strike(req.getStrike()).direction(req.getDirection())
            .lots(lots).quantity(quantity)
            .entryPrice(resp.getPrice() > 0 ? resp.getPrice() : entry.doubleValue())
            .sl(stop.doubleValue()).target(target.doubleValue())
            .play(play).expiry(option.expiry())
            .entryTime(System.currentTimeMillis())
            .mode(req.getMode()).confidence(req.getConfidence())
            .tradeType("INTRADAY")
            .strategy(plan == null ? "MANUAL" : "ORDER_BLOCK_1_TO_" + play)
            .success(true).build();
    }

    private Trade refused(TradeRequest req, String reason) {
        log.warn("⛔ [{}] No trade: {}", req.getSymbol(), reason);
        return Trade.builder()
            .tradeId(req.getTradeId()).symbol(req.getSymbol()).strike(req.getStrike()).direction(req.getDirection())
            .mode(req.getMode()).confidence(req.getConfidence())
            .success(false).failureReason(reason).build();
    }

    @Getter @Builder
    public static class TradeRequest {
        private String             tradeId;
        private String             symbol;
        private String             strike;
        private String             direction;
        private int                confidence;
        private TradeMode          mode;
        private TradePlan          plan;
    }
}
