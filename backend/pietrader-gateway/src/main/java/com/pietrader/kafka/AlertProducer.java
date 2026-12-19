package com.pietrader.kafka;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.audit.AuditLog;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Service;
import java.util.Map;

/** Every alert is kept in the audit log; the critical ones are emailed to the owner from there. The Kafka topic is for other programs. */
@Service
@RequiredArgsConstructor
@Slf4j
public class AlertProducer {
    private final KafkaTemplate<String, String> kafkaTemplate;
    private final ObjectMapper                  objectMapper;
    private final AuditLog                      audit;

    public void info(String type, String message)     { send(type, message, "INFO"); }
    public void warn(String type, String message)     { send(type, message, "WARN"); }
    public void critical(String type, String message) {
        send(type, message, "CRITICAL");
        log.error("🚨 CRITICAL ALERT — type={} msg={}", type, message);
    }

    private void send(String type, String message, String severity) {
        audit.add(type, AuditLog.Severity.valueOf(severity), null, null, message, Map.of());
        try {
            String json = objectMapper.writeValueAsString(Map.of(
                "type", type, "message", message, "severity", severity,
                "timestamp", System.currentTimeMillis()));
            kafkaTemplate.send("pie.alerts", type, json);
        } catch (Exception e) { log.error("❌ Alert publish failed: {}", e.getMessage()); }
    }
}
