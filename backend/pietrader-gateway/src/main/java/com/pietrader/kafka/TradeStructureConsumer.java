package com.pietrader.kafka;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.execution.ExitEngine;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Component;

import java.time.LocalDateTime;
import java.time.ZoneId;

/** "The three-minute structure broke", from the Python chart engine: {"symbol", "side", "at"}. */
@Component
@RequiredArgsConstructor
@Slf4j
public class TradeStructureConsumer {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private static final ObjectMapper JSON = new ObjectMapper();

    private final ExitEngine exits;

    @KafkaListener(topics = "pie.trade.structure", groupId = "pietrader-structure", properties = "auto.offset.reset=latest")
    public void consume(String message) {
        try {
            JsonNode m = JSON.readTree(message);
            // One sent while the gateway was down says nothing about the chart now.
            if (LocalDateTime.parse(m.path("at").asText()).isBefore(LocalDateTime.now(INDIA).minusMinutes(1))) return;
            String side = m.path("side").asText();
            if (!"CE".equals(side) && !"PE".equals(side)) throw new IllegalArgumentException("side " + side);
            exits.onStructureBreak(m.path("symbol").asText(), side);
        } catch (Exception e) {
            log.error("❌ Structure message not used: {}", e.getMessage());
        }
    }
}
