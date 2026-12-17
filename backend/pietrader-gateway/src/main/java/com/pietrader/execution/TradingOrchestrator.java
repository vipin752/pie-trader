package com.pietrader.execution;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.execution.model.Trade;
import com.pietrader.service.SquareOffService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.UUID;

/**
 * Opens positions, from a trade plan or by hand. Python decides what to trade,
 * the Risk Engine whether it may happen, and {@link ExitEngine} manages it.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class TradingOrchestrator {

    private final ModeManager        modeManager;
    private final OrderManager       orderManager;
    private final PositionManager    positionManager;
    private final TradeJournalFacade journalService;
    private final TradeStateMachine  stateMachine;
    private final SquareOffService   squareOffService;

    /** Called for every plan from pie.trade.plans. */
    public void execute(TradePlan plan) {
        if (modeManager.isManualMode()) {
            log.info("⛔ [{}] Manual mode: the plan is only shown", plan.symbol());
            return;
        }
        open(OrderManager.TradeRequest.builder()
            .tradeId(plan.planId()).symbol(plan.symbol()).strike(plan.option())
            .direction(plan.option().endsWith("CE") ? "BUY_CE" : "BUY_PE")
            .confidence(plan.score()).mode(modeManager.currentMode()).plan(plan).build());
    }

    /** A trade chosen by hand. It passes the same price and risk checks. */
    public OrderResponse forceExecute(String symbol, String strike, String direction) {
        return forceExecute(symbol, strike, direction, 0, null);
    }

    /** @param lots 0 for the client's usual number; more than that needs an approval the Risk Engine knows. */
    public OrderResponse forceExecute(String symbol, String strike, String direction, int lots, String approvalId) {
        log.warn("⚡ MANUAL TRADE → {} {} {}", symbol, strike, direction);
        Trade trade = open(OrderManager.TradeRequest.builder()
            .tradeId(UUID.randomUUID().toString())
            .symbol(symbol.toUpperCase()).strike(strike.toUpperCase()).direction(direction.toUpperCase())
            .mode(modeManager.currentMode()).lots(lots).approvalId(approvalId).build());
        var response = OrderResponse.builder().symbol(trade.getSymbol()).strike(trade.getStrike()).direction(trade.getDirection());
        return trade.isSuccess()
            ? response.status(modeManager.isPaperMode() ? "PAPER" : "SUCCESS").orderId(trade.getOrderId())
                .price(trade.getEntryPrice()).quantity(trade.getQuantity()).timestamp(System.currentTimeMillis()).build()
            : response.status("FAILED").errorMessage(trade.getFailureReason()).build();
    }

    public OrderResponse squareOff(String symbol) {
        return squareOffService.squareOff(symbol.toUpperCase(), "MANUAL_SQUAREOFF");
    }

    /** One open position per index; a second would overwrite the first in Redis. */
    private synchronized Trade open(OrderManager.TradeRequest request) {
        String symbol = request.getSymbol();
        if (positionManager.hasActivePosition(symbol)) {
            log.info("⛔ [{}] A position is already open", symbol);
            return Trade.builder().symbol(symbol).strike(request.getStrike()).direction(request.getDirection())
                .success(false).failureReason("A position in " + symbol + " is already open.").build();
        }
        Trade trade = orderManager.execute(request);
        if (trade.isSuccess()) {
            positionManager.openPosition(trade);
            stateMachine.onTradePlaced(symbol);   // after openPosition, so the position exists
            journalService.record(trade, null);
        }
        return trade;
    }
}
