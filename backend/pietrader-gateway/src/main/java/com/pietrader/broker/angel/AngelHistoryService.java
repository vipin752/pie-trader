package com.pietrader.broker.angel;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.stereotype.Service;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Sends past one-minute index candles to Python after each login, so the chart
 * engine knows last week's levels and can measure how its setups ended.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class AngelHistoryService {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter MINUTE = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final int DAYS_PER_REQUEST = 25;
    private static final int CANDLES_PER_MESSAGE = 2_000;

    private final AngelRestClient               angel;
    private final AngelTokenService             tokens;
    private final KafkaTemplate<String, String> kafka;
    private final ObjectMapper                  json = new ObjectMapper();

    @Value("${angel.history.days}")     private int  days;
    @Value("${angel.history.pause-ms}") private long pauseMs; // Angel One limits requests per second

    public void send(String symbol) {
        String token = tokens.getIndexToken(symbol);
        if (token == null) {
            log.error("❌ No index token for {}; history not loaded", symbol);
            return;
        }
        LocalDateTime now = LocalDateTime.now(INDIA);
        int total = 0;
        try {
            for (LocalDate from = now.toLocalDate().minusDays(days); !from.isAfter(now.toLocalDate()); from = from.plusDays(DAYS_PER_REQUEST)) {
                LocalDateTime to = from.plusDays(DAYS_PER_REQUEST - 1).atTime(15, 30);
                total += sendRange(symbol, token, from.atTime(9, 15), to.isAfter(now) ? now : to);
                Thread.sleep(pauseMs);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return;
        } catch (Exception e) {
            log.error("❌ {} history stopped after {} candles: {}", symbol, total, e.getMessage());
        }
        // Sent even after a failure: Python then works with what it has.
        publish(symbol, List.of(), true);
        log.info("📚 {} history: {} candles sent", symbol, total);
    }

    private int sendRange(String symbol, String token, LocalDateTime from, LocalDateTime to) throws Exception {
        JsonNode answer = angel.post("/rest/secure/angelbroking/historical/v1/getCandleData", json.writeValueAsString(Map.of(
            "exchange", "NSE", "symboltoken", token, "interval", "ONE_MINUTE",
            "fromdate", MINUTE.format(from), "todate", MINUTE.format(to))));
        if (answer == null || !answer.path("status").asBoolean()) {
            throw new IllegalStateException(answer == null ? "no answer" : answer.path("message").asText("refused"));
        }
        List<JsonNode> candles = new ArrayList<>();
        answer.path("data").forEach(candles::add); // [time, open, high, low, close, volume]
        for (int i = 0; i < candles.size(); i += CANDLES_PER_MESSAGE) {
            publish(symbol, candles.subList(i, Math.min(candles.size(), i + CANDLES_PER_MESSAGE)), false);
        }
        return candles.size();
    }

    private void publish(String symbol, List<JsonNode> candles, boolean last) {
        try {
            kafka.send("pie.market.candles", symbol, json.writeValueAsString(Map.of("symbol", symbol, "candles", candles, "last", last)));
        } catch (Exception e) {
            throw new IllegalStateException("could not send candles: " + e.getMessage(), e);
        }
    }
}
