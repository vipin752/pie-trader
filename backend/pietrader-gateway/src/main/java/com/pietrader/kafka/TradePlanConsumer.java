package com.pietrader.kafka;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.pietrader.execution.TradePlan;
import com.pietrader.execution.TradingOrchestrator;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.kafka.annotation.KafkaListener;
import org.springframework.stereotype.Component;

/** Trade plans from the Python intelligence system. The only automatic source of trades. */
@Component
@RequiredArgsConstructor
@Slf4j
public class TradePlanConsumer {

    private static final ObjectMapper JSON = new ObjectMapper().registerModule(new JavaTimeModule())
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
        .configure(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES, true);

    private final TradingOrchestrator orchestrator;

    // Plans live for minutes, so one sent while the gateway was down must not be picked up later.
    @KafkaListener(topics = "pie.trade.plans", groupId = "pietrader-plans", properties = "auto.offset.reset=latest")
    public void consume(String message) {
        try {
            TradePlan plan = JSON.readValue(message, TradePlan.class);
            log.info("📥 Plan {} {} 1:{} score {}", plan.symbol(), plan.option(), plan.play(), plan.score());
            orchestrator.execute(plan);
        } catch (Exception e) {
            log.error("❌ Trade plan not used: {}", e.getMessage());
        }
    }
}
