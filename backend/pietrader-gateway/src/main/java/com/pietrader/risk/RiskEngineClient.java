package com.pietrader.risk;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.execution.PositionSizingEngine;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.Map;

/**
 * Asks java/pie-risk-engine before every order, paper or live. The gateway has
 * no risk limits of its own. If the engine cannot be asked, there is no trade.
 */
@Component
@Slf4j
public class RiskEngineClient {

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    /** tradeId → result the engine has not confirmed yet. No expiry: a lost result would hide a loss. */
    private static final String WAITING = "risk:unreported-closes";

    private final RestClient http;
    private final String clientId;
    private final boolean configured;
    private final StringRedisTemplate redis;
    private final ObjectMapper json;
    private Clock clock = Clock.system(INDIA);

    public RiskEngineClient(@Value("${pie.risk.url}") String url, @Value("${pie.risk.key}") String key,
                            @Value("${pie.trading.client-id}") String clientId, StringRedisTemplate redis, ObjectMapper json) {
        var timeouts = new SimpleClientHttpRequestFactory();
        timeouts.setConnectTimeout(1_000);
        timeouts.setReadTimeout(3_000);
        this.http = RestClient.builder().baseUrl(url).requestFactory(timeouts).defaultHeader("X-Risk-Key", key).build();
        this.clientId = clientId.trim().toLowerCase();
        this.configured = !key.isBlank() && !this.clientId.isEmpty();
        this.redis = redis;
        this.json = json;
    }

    public record Order(String tradeId, String underlying, String strike, int quantity, int lotSize,
                        BigDecimal entry, BigDecimal stop, BigDecimal target, LocalDate expiry) {}

    private record Decision(boolean allowed, List<String> reasons) {}

    /** @return why the order is refused, or null if it may go ahead. */
    public String refusal(Order o) {
        if (!configured) {
            return "The Risk Engine is not set up: PIE_RISK_KEY and PIE_TRADING_CLIENT are needed.";
        }
        try {
            if (!sendWaitingCloses()) {
                return "An earlier trade's result has not reached the Risk Engine yet.";
            }
        } catch (Exception e) {
            log.error("❌ Cannot read unreported trade results: {}", e.getMessage());
            return "Cannot check for unreported trade results.";
        }
        try {
            Decision d = http.post().uri("/api/risk/decision").body(Map.ofEntries(
                Map.entry("tradeId", o.tradeId()), Map.entry("clientId", clientId),
                Map.entry("underlying", o.underlying()), Map.entry("symbol", o.strike()),
                Map.entry("qty", o.quantity()), Map.entry("lotSize", o.lotSize()),
                Map.entry("entryPremium", o.entry()), Map.entry("stopPremium", o.stop()), Map.entry("targetPremium", o.target()),
                Map.entry("expiry", o.expiry().toString()), Map.entry("now", LocalDateTime.now(clock).toString())
            )).retrieve().body(Decision.class);
            if (d != null && d.allowed()) return null;
            return d == null ? "The Risk Engine gave no answer." : String.join(" ", d.reasons());
        } catch (Exception e) {
            log.error("❌ Risk Engine did not answer: {}", e.getMessage());
            // It may have approved before the answer was lost. No order follows, so free what it reserved.
            reportClose(o.tradeId(), 0);
            return "The Risk Engine could not be reached, so no trade.";
        }
    }

    /** Never throws: the position is already closed, and the result is retried until the engine has it. */
    public void reportClose(String tradeId, double pnl) {
        try {
            redis.opsForHash().put(WAITING, tradeId, json.writeValueAsString(Map.of(
                "pnlInr", BigDecimal.valueOf(Math.round(pnl * 100), 2), "closedAt", LocalDateTime.now(clock).toString())));
            sendWaitingCloses();
        } catch (Exception e) {
            log.error("❌ Could not store the result of trade {} (₹{}): {}", tradeId, pnl, e.getMessage());
        }
    }

    @Scheduled(fixedDelay = 10_000)
    void retryWaitingCloses() {
        try {
            if (configured) sendWaitingCloses();
        } catch (Exception e) {
            log.warn("⚠️ Unreported trade results not checked: {}", e.getMessage());
        }
    }

    private boolean sendWaitingCloses() {
        boolean allSent = true;
        for (var waiting : redis.opsForHash().entries(WAITING).entrySet()) {
            try {
                http.post().uri("/api/risk/trades/{id}/close", waiting.getKey())
                    .header("Content-Type", "application/json").body(waiting.getValue().toString()).retrieve().toBodilessEntity();
            } catch (HttpClientErrorException.NotFound e) {
                log.warn("⚠️ The Risk Engine never approved trade {}; nothing to close there", waiting.getKey());
            } catch (Exception e) {
                log.error("❌ Result of trade {} not accepted yet: {}", waiting.getKey(), e.getMessage());
                allSent = false;
                continue;
            }
            redis.opsForHash().delete(WAITING, waiting.getKey());
        }
        return allSent;
    }

    /** Lots per trade for the amount this client approved. If that is not known, the fewest: {@link #refusal} then says what is wrong. */
    public int lots() {
        try {
            Today t = configured ? today() : null;
            return t == null ? PositionSizingEngine.FEWEST_LOTS : Math.max(PositionSizingEngine.FEWEST_LOTS, t.lots());
        } catch (Exception e) {
            log.warn("⚠️ Lots per trade not known: {}", e.getMessage());
            return PositionSizingEngine.FEWEST_LOTS;
        }
    }

    public record Today(double approvedInr, double dailyLossLimitInr, double realisedInr, double openRiskInr,
                        int trades, int maxTrades, int lots, Map<String, Long> coolingDownMinutes) {}

    /** @throws RuntimeException if the engine cannot be asked or the client has approved nothing. */
    public Today today() {
        return http.get().uri("/api/risk/clients/{id}/today", clientId).retrieve().body(Today.class);
    }
}
