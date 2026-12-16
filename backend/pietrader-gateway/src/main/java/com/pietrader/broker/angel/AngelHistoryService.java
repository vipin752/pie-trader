package com.pietrader.broker.angel;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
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
import java.util.stream.Collectors;

/**
 * Sends past one-minute index candles to Python after each login, so the chart
 * engine knows last week's levels and can measure how its setups ended. The
 * volume in them is the near-month future's, because an index has none.
 */
@Service
@RequiredArgsConstructor
@Slf4j
public class AngelHistoryService {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter MINUTE = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final int DAYS_PER_REQUEST = 25;
    private static final int CANDLES_PER_MESSAGE = 2_000;
    /** Monthly contracts end 28 or 35 days apart, so a future is surely the near one this long. */
    private static final int NEAR_MONTH_DAYS = 27;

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
        List<JsonNode> candles = fetch(tokens.getTokenInfo(token).getExchSeg(), token, from, to);
        Map<String, JsonNode> volume = futureVolume(symbol, from, to);
        for (JsonNode c : candles) {
            JsonNode v = volume.get(c.path(0).asText());
            if (v != null) ((ArrayNode) c).set(5, v);
        }
        for (int i = 0; i < candles.size(); i += CANDLES_PER_MESSAGE) {
            publish(symbol, candles.subList(i, Math.min(candles.size(), i + CANDLES_PER_MESSAGE)), false);
        }
        return candles.size();
    }

    /** Minute → contracts traded. Empty where the near-month future is not known: expired contracts have no history. */
    private Map<String, JsonNode> futureVolume(String symbol, LocalDateTime from, LocalDateTime to) throws InterruptedException {
        AngelInstrument future = tokens.getNearFuture(symbol).orElse(null);
        if (future == null) return Map.of();
        LocalDateTime near = future.getExpiryDate().minusDays(NEAR_MONTH_DAYS).atTime(9, 15);
        if (to.isBefore(near)) return Map.of();
        Thread.sleep(pauseMs);
        try {
            return fetch(future.getExchSeg(), future.getToken(), from.isBefore(near) ? near : from, to).stream()
                .collect(Collectors.toMap(c -> c.path(0).asText(), c -> c.path(5), (a, b) -> b));
        } catch (Exception e) {
            log.warn("⚠️ {} volume not loaded from {}: {}", symbol, future.getSymbol(), e.getMessage());
            return Map.of();
        }
    }

    /** Each candle is [time, open, high, low, close, volume]. */
    private List<JsonNode> fetch(String exchange, String token, LocalDateTime from, LocalDateTime to) throws Exception {
        JsonNode answer = angel.post("/rest/secure/angelbroking/historical/v1/getCandleData", json.writeValueAsString(Map.of(
            "exchange", exchange, "symboltoken", token, "interval", "ONE_MINUTE",
            "fromdate", MINUTE.format(from), "todate", MINUTE.format(to))));
        if (answer == null || !answer.path("status").asBoolean()) {
            throw new IllegalStateException(answer == null ? "no answer" : answer.path("message").asText("refused"));
        }
        List<JsonNode> candles = new ArrayList<>();
        answer.path("data").forEach(candles::add);
        return candles;
    }

    private void publish(String symbol, List<JsonNode> candles, boolean last) {
        try {
            kafka.send("pie.market.candles", symbol, json.writeValueAsString(Map.of("symbol", symbol, "candles", candles, "last", last)));
        } catch (Exception e) {
            throw new IllegalStateException("could not send candles: " + e.getMessage(), e);
        }
    }
}
