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
import java.util.Map;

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
        if (spreadRefusal(option) != null) return refused(req, spreadRefusal(option));

        int lotSize  = sizing.lotSize(req.getSymbol());
        var size     = riskEngine.size(play, !option.expiry().isAfter(LocalDate.now(INDIA)));
        if (size.refusal() != null) return refused(req, size.refusal());
        int lots     = plan == null && req.getLots() > 0 ? req.getLots() : size.lots();
        int quantity = lots * lotSize;
        play = size.play();
        BigDecimal entry  = BigDecimal.valueOf(option.ltp()).setScale(2, RoundingMode.HALF_UP);
        BigDecimal stop   = plan == null
            ? entry.multiply(BigDecimal.valueOf(1 - maxRiskPercent / 100)).setScale(2, RoundingMode.HALF_UP)
            : BigDecimal.valueOf(plan.stop()).setScale(2, RoundingMode.HALF_UP);
        BigDecimal risk   = entry.subtract(stop);
        if (plan != null && movedAway(entry.doubleValue(), plan.entry(), plan.stop())) return refused(req, MOVED);
        if (risk.doubleValue() > entry.doubleValue() * maxRiskPercent / 100 + 0.005) {
            return refused(req, "The stop risks more than " + Math.round(maxRiskPercent) + "% of the option price.");
        }
        BigDecimal target = entry.add(risk.multiply(BigDecimal.valueOf(play)));

        String refusal = riskEngine.refusal(new RiskEngineClient.Order(
            req.getTradeId(), req.getSymbol(), req.getStrike(), quantity, lotSize, entry, stop, target, option.expiry(), plan == null, req.getApprovalId()));
        if (refusal != null) return refused(req, refusal);

        OrderResponse resp = paper
            ? paperTradeService.placeOrder(req.getSymbol(), req.getStrike(), req.getDirection(), quantity, PaperTradeService.buyingPrice(option))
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
            .lastPrice(option.ltp()).spreadPercent(option.bid() > 0 && option.ask() > 0 ? Math.round((option.ask() - option.bid()) / option.ltp() * 10_000) / 100.0 : null).limits(limitsNow())
            .strategy(plan == null ? "MANUAL" : "ORDER_BLOCK_1_TO_" + play)
            .success(true).build();
    }

    /** What the Risk Engine says right after a purchase, for the record. The trade stands whatever happens here. */
    private Map<String, Object> limitsNow() {
        try {
            var t = riskEngine.today();
            return Map.of("approved", t.approvedInr(), "dailyLimit", t.dailyLossLimitInr(), "today", t.realisedInr(), "openRisk", t.openRiskInr(), "weeklyLimit", t.weeklyLossLimitInr(),
                "week", t.realisedInWeekInr(), "trades", t.trades(), "maxTrades", t.maxTrades());
        } catch (RuntimeException e) {
            log.warn("⚠️ The limits after the purchase are not recorded: {}", e.getMessage());
            return Map.of();
        }
    }

    /** What a manual order would cost and could lose at the price now. */
    public record Quote(String symbol, String strike, LocalDate expiry, double price, double stop, double target, int lots, int lotSize,
                        double cost, double risk, int usualLots, double approvedInr, double dailyLossLimitInr, double lostTodayInr) {}

    /** @throws IllegalStateException in words for the user, when there is no price or no approved amount. */
    public Quote quote(String symbol, String strike, int lots) {
        LiveOption option = strikes.waitForPrice(symbol, strike, null)
            .orElseThrow(() -> new IllegalStateException(strikes.whyNoPrice(symbol, strike, null)));
        RiskEngineClient.Today today;
        try {
            today = riskEngine.today();
        } catch (RuntimeException e) {
            today = null;
        }
        if (today == null) throw new IllegalStateException("The Risk Engine did not answer, or no amount is approved for PIE Trader yet.");
        int usual = today.lots(), chosen = lots > 0 ? lots : usual, lotSize = sizing.lotSize(symbol);
        double stop = round(option.ltp() * (1 - maxRiskPercent / 100)), risk = option.ltp() - stop, units = chosen * (double) lotSize;
        return new Quote(symbol, strike, option.expiry(), option.ltp(), stop, round(option.ltp() + 3 * risk), chosen, lotSize,
            round(option.ltp() * units), round(risk * units), usual, today.approvedInr(), today.dailyLossLimitInr(), Math.max(0, -today.realisedInr()));
    }

    public static final String MOVED = "The price has already moved away from the plan.";

    public static boolean movedAway(double price, double planned, double stop) {
        return Math.abs(price - planned) > DRIFT * (planned - stop);
    }

    /** In words, or null when the gap is fine or not known. */
    public static String spreadRefusal(LiveOption option) {
        return option.spreadPercent() > MAX_SPREAD_PERCENT
            ? "The gap between buy and sell price is too wide: " + Math.round(option.spreadPercent() * 10) / 10.0 + "%." : null;
    }

    private static double round(double v) { return Math.round(v * 100) / 100.0; }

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
        /** By hand only; 0: the client's usual number. */
        private int                lots;
        private String             approvalId;
    }
}
