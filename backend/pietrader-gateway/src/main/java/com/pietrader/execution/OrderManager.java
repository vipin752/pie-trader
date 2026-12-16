package com.pietrader.execution;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.dto.OptionAnalyticsDTO;
import com.pietrader.execution.model.Trade;
import com.pietrader.execution.model.TradeMode;
import com.pietrader.service.BrokerOrderService;
import com.pietrader.marketdata.MarketStateBuilder;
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
    private final MarketStateBuilder marketData;
    private final RiskEngineClient   riskEngine;

    @Value("${trading.live.enabled}") private boolean liveEnabled;
    @Value("${trading.sl.percent}")   private double  slPercent;
    @Value("${trading.risk.reward}")  private int     riskReward;

    public Trade execute(TradeRequest req) {
        log.info("📋 OrderManager.execute → {} {} {} mode={}", req.getSymbol(), req.getStrike(), req.getDirection(), req.getMode());
        boolean paper = req.getMode() == TradeMode.PAPER;
        if (!paper && !liveEnabled) return refused(req, "Live orders are locked. Switch to PAPER.");
        if (req.getDirection().startsWith("SELL")) return refused(req, "PIE Trader only buys options.");

        LiveOption option = marketData.liveOption(req.getSymbol(), req.getStrike()).orElse(null);
        if (option == null) return refused(req, "No live price for " + req.getSymbol() + " " + req.getStrike() + ".");

        int lotSize  = sizing.lotSize(req.getSymbol());
        int quantity = sizing.getLots() * lotSize;
        BigDecimal entry  = BigDecimal.valueOf(option.ltp()).setScale(2, RoundingMode.HALF_UP);
        BigDecimal stop   = entry.multiply(BigDecimal.valueOf(1 - slPercent / 100)).setScale(2, RoundingMode.HALF_UP);
        BigDecimal target = entry.add(entry.subtract(stop).multiply(BigDecimal.valueOf(riskReward)));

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
            .lots(sizing.getLots()).quantity(quantity)
            .entryPrice(resp.getPrice() > 0 ? resp.getPrice() : entry.doubleValue())
            .sl(stop.doubleValue()).target(target.doubleValue())
            .entryTime(System.currentTimeMillis())
            .mode(req.getMode()).confidence(req.getConfidence())
            .regime(resolveRegime(req.getDto()))
            .tradeType("INTRADAY")
            .strategy(resolveStrategy(req.getDto()))
            .success(true).build();
    }

    private Trade refused(TradeRequest req, String reason) {
        log.warn("⛔ [{}] No trade: {}", req.getSymbol(), reason);
        return Trade.builder()
            .tradeId(req.getTradeId()).symbol(req.getSymbol()).strike(req.getStrike()).direction(req.getDirection())
            .mode(req.getMode()).confidence(req.getConfidence())
            .success(false).failureReason(reason).build();
    }

    /** HistoricalContextDTO.regime — MarketContextDTO has NO regime field */
    private String resolveRegime(OptionAnalyticsDTO dto) {
        try {
            if (dto != null && dto.getHistoricalContext() != null) {
                String r = dto.getHistoricalContext().getRegime();
                if (r != null) return r;
            }
        } catch (Exception ignored) {}
        return "UNKNOWN";
    }

    /** TradeSignalDTO.strategy — TradeSignalDTO has NO tradeType field */
    private String resolveStrategy(OptionAnalyticsDTO dto) {
        try {
            if (dto != null && dto.getTradeSignal() != null) {
                String s = dto.getTradeSignal().getStrategy();
                if (s != null) return s;
            }
        } catch (Exception ignored) {}
        return "MOMENTUM";
    }

    @Getter @Builder
    public static class TradeRequest {
        private String             tradeId;
        private String             symbol;
        private String             strike;
        private String             direction;
        private int                confidence;
        private TradeMode          mode;
        private OptionAnalyticsDTO dto;
    }
}
