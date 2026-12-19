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
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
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
    private static final int OPTION_STRIKES_EACH_SIDE = 12;
    private static final int KAFKA_TRIES = 12, KAFKA_PAUSE_MS = 5_000; // a minute for a Kafka that is still starting

    /** {@code state}: LOADING, SENT or FAILED, and then {@code problem} says why. */
    public record Progress(String state, int candles, String problem) {}

    private final Map<String, Progress> progress = new ConcurrentHashMap<>();

    private final AngelRestClient               angel;
    private final AngelTokenService             tokens;
    private final KafkaTemplate<String, String> kafka;
    private final ObjectMapper                  json = new ObjectMapper();

    @Value("${angel.history.days}")     private int  days;
    @Value("${angel.history.options:}") private String optionsOf; // the index whose chart engine runs
    @Value("${angel.history.pause-ms}") private long pauseMs; // Angel One limits requests per second

    public void send(String symbol) {
        String token = tokens.getIndexToken(symbol);
        if (token == null) {
            log.error("❌ No index token for {}; history not loaded", symbol);
            progress.put(symbol, new Progress("FAILED", 0, "Angel One's contract list does not name " + symbol + "."));
            return;
        }
        LocalDateTime now = LocalDateTime.now(INDIA);
        int total = 0;
        JsonNode newest = null;
        String problem = null;
        progress.put(symbol, new Progress("LOADING", 0, null));
        try {
            for (LocalDate from = now.toLocalDate().minusDays(days); !from.isAfter(now.toLocalDate()); from = from.plusDays(DAYS_PER_REQUEST)) {
                LocalDateTime to = from.plusDays(DAYS_PER_REQUEST - 1).atTime(15, 30);
                List<JsonNode> sent = sendRange(symbol, token, from.atTime(9, 15), to.isAfter(now) ? now : to);
                total += sent.size();
                if (!sent.isEmpty()) newest = sent.getLast();
                progress.put(symbol, new Progress("LOADING", total, null));
                Thread.sleep(pauseMs);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return;
        } catch (Exception e) {
            log.error("❌ {} history stopped after {} candles: {}", symbol, total, e.getMessage());
            problem = e.getMessage();
        }
        sendCloses(symbol); // before the end mark, because Python then reads all days
        try {
            // Sent even after a failure: Python then works with what it has.
            publish(symbol, List.of(), true);
        } catch (Exception e) {
            log.error("❌ {} history not finished: {}", symbol, e.getMessage());
            if (problem == null) problem = e.getMessage();
        }
        progress.put(symbol, new Progress(problem == null ? "SENT" : "FAILED", total, problem));
        log.info("📚 {} history: {} candles sent", symbol, total);
        if (problem == null && newest != null && symbol.equals(optionsOf)) sendOptions(symbol, newest);
    }

    /** Option prices of the last trading day, so that setups missed while PIE Trader was off can be shown with their option. */
    private void sendOptions(String symbol, JsonNode newest) {
        LocalDateTime end = OffsetDateTime.parse(newest.path(0).asText()).toLocalDateTime();
        int sent = 0;
        for (String token : tokens.optionsAround(symbol, newest.path(4).asDouble(), OPTION_STRIKES_EACH_SIDE)) {
            AngelInstrument o = tokens.getTokenInfo(token);
            try {
                Thread.sleep(pauseMs);
                List<JsonNode> candles = fetch(o.getExchSeg(), token, end.toLocalDate().atTime(9, 15), end.toLocalDate().atTime(15, 30));
                if (candles.isEmpty()) continue;
                publish(symbol, Map.of("symbol", symbol, "candles", candles, "last", false, "option",
                    Map.of("expiry", o.getExpiryDate().toString(), "strike", o.getStrikePrice(), "type", o.getOptionType())));
                sent++;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (Exception e) {
                log.warn("⚠️ No past prices of {}: {}", o.getSymbol(), e.getMessage());
            }
        }
        log.info("📚 {}: past prices of {} options sent", symbol, sent);
    }

    /**
     * The exchange's own closing prices. They differ from the last one-minute candle: since 7 December 2026 the closing auction
     * after 15:30 makes them. Python takes today's only after 16:00.
     */
    public void sendCloses(String symbol) {
        String token = tokens.getIndexToken(symbol);
        if (token == null) return;
        LocalDateTime now = LocalDateTime.now(INDIA);
        try {
            Thread.sleep(pauseMs);
            List<JsonNode> days = fetch(tokens.getTokenInfo(token).getExchSeg(), token, "ONE_DAY", now.toLocalDate().minusDays(this.days).atTime(9, 15), now);
            if (!days.isEmpty()) publish(symbol, Map.of("symbol", symbol, "last", false, "closes", days.stream().map(d -> List.of(d.path(0).asText(), d.path(4).asDouble())).toList()));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            log.warn("⚠️ {}: closing prices not loaded, the last candle stands in: {}", symbol, e.getMessage());
        }
    }

    /** Today's minutes again, after the live prices had stopped. @return false if the broker gave none. */
    public boolean mend(String symbol) {
        String token = tokens.getIndexToken(symbol);
        if (token == null) return false;
        LocalDateTime now = LocalDateTime.now(INDIA);
        try {
            List<JsonNode> candles = fetch(tokens.getTokenInfo(token).getExchSeg(), token, now.toLocalDate().atTime(9, 15), now);
            if (candles.isEmpty()) return false;
            publish(symbol, Map.of("symbol", symbol, "candles", candles, "last", false, "mend", true));
            return true;
        } catch (Exception e) {
            log.error("❌ {}: the missed minutes could not be loaded: {}", symbol, e.getMessage());
            return false;
        }
    }

    /** How far the past prices of an index are; null before the first login. */
    public Progress progress(String symbol) { return progress.get(symbol); }

    private List<JsonNode> sendRange(String symbol, String token, LocalDateTime from, LocalDateTime to) throws Exception {
        List<JsonNode> candles = fetch(tokens.getTokenInfo(token).getExchSeg(), token, from, to);
        Map<String, JsonNode> volume = futureVolume(symbol, from, to);
        for (JsonNode c : candles) {
            JsonNode v = volume.get(c.path(0).asText());
            if (v != null) ((ArrayNode) c).set(5, v);
        }
        for (int i = 0; i < candles.size(); i += CANDLES_PER_MESSAGE) {
            publish(symbol, candles.subList(i, Math.min(candles.size(), i + CANDLES_PER_MESSAGE)), false);
        }
        return candles;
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
        return fetch(exchange, token, "ONE_MINUTE", from, to);
    }

    private List<JsonNode> fetch(String exchange, String token, String interval, LocalDateTime from, LocalDateTime to) throws Exception {
        JsonNode answer = angel.post("/rest/secure/angelbroking/historical/v1/getCandleData", json.writeValueAsString(Map.of(
            "exchange", exchange, "symboltoken", token, "interval", interval,
            "fromdate", MINUTE.format(from), "todate", MINUTE.format(to))));
        if (answer == null || !answer.path("status").asBoolean()) {
            throw new IllegalStateException(answer == null ? "no answer" : answer.path("message").asText("refused"));
        }
        List<JsonNode> candles = new ArrayList<>();
        answer.path("data").forEach(candles::add);
        return candles;
    }

    /** Waits until Kafka has it: a lost batch would leave the chart engine without candles and nobody would know. */
    private void publish(String symbol, List<JsonNode> candles, boolean last) {
        publish(symbol, Map.of("symbol", symbol, "candles", candles, "last", last));
    }

    private void publish(String symbol, Map<String, Object> message) {
        for (int attempt = 1; ; attempt++) {
            try {
                kafka.send("pie.market.candles", symbol, json.writeValueAsString(message))
                    .get(30, TimeUnit.SECONDS);
                return;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("stopped");
            } catch (Exception e) {
                log.warn("⚠️ {} candles not accepted by Kafka, try {}: {}", symbol, attempt, e.getMessage());
                if (attempt >= KAFKA_TRIES) throw new IllegalStateException("Kafka does not accept the past prices. Check the pietrader-kafka container in Docker.", e);
                try {
                    Thread.sleep(pauseMs == 0 ? 0 : KAFKA_PAUSE_MS);
                } catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                    throw new IllegalStateException("stopped");
                }
            }
        }
    }
}
