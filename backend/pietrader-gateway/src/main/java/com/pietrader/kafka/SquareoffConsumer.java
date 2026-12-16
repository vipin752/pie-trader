package com.pietrader.kafka;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.execution.PositionManager;
import com.pietrader.service.SquareOffService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Service;

import java.util.Map;

/**
 * PIE TRADER — SquareoffConsumer
 *
 * Consumes: pie.squareoff.signals
 * Published by: Python SquareoffPublisher (emergency/risk exit)
 *
 * Contract message format:
 * {
 *   "symbol":    String  — NIFTY / BANKNIFTY / ALL
 *   "action":    String  — SQUAREOFF
 *   "reason":    String  — RISK_BREACH / MAX_LOSS / MANUAL / GAMMA_FLIP
 *   "timestamp": Long    — epoch millis
 * }
 *
 * Closes through SquareOffService, so a live position is also closed at the broker.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class SquareoffConsumer {

    private final PositionManager positionManager;
    private final SquareOffService squareOffService;
    private final AlertProducer   alertProducer;
    private final ObjectMapper    objectMapper;

    @KafkaListener(topics = "pie.squareoff.signals", groupId = "pietrader-squareoff")
    public void consume(String message) {
        log.warn("⚡ SQUAREOFF SIGNAL received: {}", message);

        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> payload = objectMapper.readValue(message, Map.class);

            String symbol = String.valueOf(payload.getOrDefault("symbol", "")).toUpperCase();
            String action = String.valueOf(payload.getOrDefault("action", "")).toUpperCase();
            String reason = String.valueOf(payload.getOrDefault("reason", "SQUAREOFF_SIGNAL"));

            if (!"SQUAREOFF".equals(action)) {
                log.warn("⚠️ Squareoff signal with unknown action={} — ignored", action);
                return;
            }

            if ("ALL".equals(symbol)) {
                log.warn("🚨 SQUAREOFF ALL — closing all open positions");
                for (String s : positionManager.getActiveSymbols()) {
                    closeSymbol(s, reason);
                }
                alertProducer.critical("SQUAREOFF_ALL", "Emergency squareoff: " + reason);
            } else {
                closeSymbol(symbol, reason);
                alertProducer.warn("SQUAREOFF_SIGNAL", symbol + " force-closed: " + reason);
            }

        } catch (Exception e) {
            log.error("❌ SquareoffConsumer error: {}", e.getMessage(), e);
        }
    }

    private void closeSymbol(String symbol, String reason) {
        try {
            squareOffService.squareOff(symbol, "SQUAREOFF_" + reason);
        } catch (Exception e) {
            log.error("❌ Failed to squareoff {}: {}", symbol, e.getMessage(), e);
        }
    }
}
