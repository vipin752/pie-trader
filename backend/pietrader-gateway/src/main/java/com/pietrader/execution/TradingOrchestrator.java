package com.pietrader.execution;

import com.pietrader.broker.model.OrderResponse;
import com.pietrader.dto.OptionAnalyticsDTO;
import com.pietrader.dto.decision.AutoTradeActionDTO;
import com.pietrader.execution.model.Trade;
import com.pietrader.execution.model.TradeMode;
import com.pietrader.stats.StatsService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import com.pietrader.service.SquareOffService;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.UUID;

/**
 * PIE TRADER — TradingOrchestrator
 *
 *
 * Full 10-step flow:
 *   AnalyticsResult → ModeManager → ExecutionGate → RiskManager →
 *   PositionSizingEngine → OrderManager → PositionManager →
 *   ExitEngine → JournalFacade → StatsService
 *
 * STATE MACHINE INTEGRATION:
 *   After Step 7 (order placed):       stateMachine.onTradePlaced()   → MANAGE
 *   In squareOff (position closed):    stateMachine.onPositionClosed() → NO_TRADE
 *
 * WHY:
 *   TradeStateMachine.getPhase("NIFTY") drives the execution_plan.state
 *   in the trade card. Without these hooks, the state stays at EXECUTE
 *   forever even after a trade is placed and closed.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class TradingOrchestrator implements ExecutionService {

    private final ModeManager          modeManager;
    private final ExecutionGate        executionGate;
    private final OrderManager         orderManager;
    private final PositionManager      positionManager;
    private final ExitEngine           exitEngine;
    private final TradeJournalFacade   journalService;
    private final StatsService         statsService;
    private final TradeStateMachine    stateMachine;
    private final SquareOffService     squareOffService;

    @Value("${trading.min.confidence}") private int minConfidence;

    // ── ExecutionService.execute (called by AnalyticsConsumer) ───────────────

    @Override
    public void execute(OptionAnalyticsDTO dto) {
        if (dto == null) { log.warn("⛔ Null DTO — skipping"); return; }

        String symbol     = resolveSymbol(dto);
        int    confidence = resolveConfidence(dto);

        log.info("🔔 Orchestrator → symbol={} confidence={} phase={}",
                symbol, confidence, stateMachine.getPhase(symbol));

        // First, because the returns below must not stop an open trade from being watched.
        exitEngine.onAnalyticsTick(symbol, dto);

        try {
            // Step 1: Mode guard
            if (modeManager.isManualMode()) {
                log.info("⛔ [{}] Manual mode — skipping", symbol);
                return;
            }

            // Step 2: ExecutionGate
            // Gate passes only when BreakoutTriggerEngine set execution_ready=true
            // and action=EXECUTE in the mutated DTO (done in AnalyticsConsumer).
            ExecutionGate.GateResult gate = executionGate.check(dto);
            if (!gate.isAllowed()) {
                log.info("⛔ [{}] Gate BLOCKED: {}", symbol, gate.getReason());
                return;
            }

            // Step 3: Signal quality. Money limits belong to the Risk Engine, which OrderManager asks.
            if (confidence < minConfidence) {
                log.info("⛔ [{}] Confidence {} is below {}", symbol, confidence, minConfidence);
                return;
            }

            // Step 4: Strike / direction (set by BreakoutTriggerEngine in DTO)
            AutoTradeActionDTO action = resolveAction(dto);
            if (action == null || action.getOption() == null || action.getDirection() == null) {
                log.error("❌ [{}] No strike/direction in DTO", symbol);
                return;
            }

            // Steps 5-6: Price, Risk Engine, order
            if (!open(symbol, action.getOption(), action.getDirection(), confidence, dto).isSuccess()) return;

            log.info("🎯 [{}] TRADE COMPLETE → phase={}",
                    symbol, stateMachine.getPhase(symbol));

        } catch (Exception e) {
            log.error("❌ [{}] Orchestrator error: {}", symbol, e.getMessage(), e);
        }
    }

    /** One open position per index; a second would overwrite the first in Redis. */
    private synchronized Trade open(String symbol, String strike, String direction, int confidence, OptionAnalyticsDTO dto) {
        if (positionManager.hasActivePosition(symbol)) {
            return Trade.builder().symbol(symbol).strike(strike).direction(direction)
                    .success(false).failureReason("A position in " + symbol + " is already open.").build();
        }
        Trade trade = orderManager.execute(OrderManager.TradeRequest.builder()
                .tradeId(UUID.randomUUID().toString())
                .symbol(symbol).strike(strike).direction(direction)
                .confidence(confidence).mode(modeManager.currentMode()).dto(dto).build());
        if (!trade.isSuccess()) return trade;

        positionManager.openPosition(trade, dto);
        stateMachine.onTradePlaced(symbol);   // after openPosition, so the position exists
        exitEngine.register(trade, dto);
        journalService.record(trade, dto);
        try {
            statsService.onTradeClosed(symbol, 0.0, "OPENED");
        } catch (Exception e) {
            log.error("❌ StatsService error: {}", e.getMessage());
        }
        return trade;
    }

    // ── ExecutionService.forceExecute (called by ExecutionController) ─────────

    @Override
    public OrderResponse forceExecute(String symbol, String strike, String direction) {
        log.warn("⚡ FORCE EXECUTE → {} {} {}", symbol, strike, direction);

        Trade trade = open(symbol.toUpperCase(), strike.toUpperCase(), direction.toUpperCase(), 0, null);

        return trade.isSuccess()
                ? OrderResponse.builder()
                .status(modeManager.isPaperMode() ? "PAPER" : "SUCCESS")
                .orderId(trade.getOrderId())
                .symbol(trade.getSymbol())
                .strike(trade.getStrike())
                .direction(trade.getDirection())
                .price(trade.getEntryPrice())
                .quantity(trade.getQuantity())
                .timestamp(System.currentTimeMillis())
                .build()
                : OrderResponse.builder()
                .status("FAILED")
                .symbol(trade.getSymbol()).strike(trade.getStrike()).direction(trade.getDirection())
                .errorMessage(trade.getFailureReason())
                .build();
    }

    // ── ExecutionService.squareOff (called by ExecutionController / ExitEngine) ─

    @Override
    public OrderResponse squareOff(String symbol) {
        return squareOffService.squareOff(symbol.toUpperCase(), "MANUAL_SQUAREOFF");
    }

    // ── Helpers ───────────────────────────────────────────────────────────────

    private String resolveSymbol(OptionAnalyticsDTO dto) {
        return dto.getMarketContext() != null && dto.getMarketContext().getSymbol() != null
                ? dto.getMarketContext().getSymbol() : "NIFTY";
    }

    private int resolveConfidence(OptionAnalyticsDTO dto) {
        return dto.getConfidence() != null && dto.getConfidence().getConfidenceScore() != null
                ? dto.getConfidence().getConfidenceScore() : 0;
    }

    private AutoTradeActionDTO resolveAction(OptionAnalyticsDTO dto) {
        return dto.getAutoTradeDecision() != null
                ? dto.getAutoTradeDecision().getAutoTradeAction() : null;
    }
}
