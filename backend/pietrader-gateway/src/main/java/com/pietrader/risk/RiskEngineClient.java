package com.pietrader.risk;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.execution.PlayBook;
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
import java.util.Optional;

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
                        BigDecimal entry, BigDecimal stop, BigDecimal target, LocalDate expiry, boolean manual, String approvalId) {}

    public record Decision(boolean allowed, List<String> reasons) {}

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
            Decision d = http.post().uri("/api/risk/decision").body(body(o)).retrieve().body(Decision.class);
            if (d != null && d.allowed()) return null;
            return d == null ? "The Risk Engine gave no answer." : String.join(" ", d.reasons());
        } catch (Exception e) {
            log.error("❌ Risk Engine did not answer: {}", e.getMessage());
            // It may have approved before the answer was lost. No order follows, so free what it reserved.
            reportClose(o.tradeId(), 0, 0);
            return "The Risk Engine could not be reached, so no trade.";
        }
    }

    private Map<String, Object> body(Order o) {
        return Map.ofEntries(
            Map.entry("tradeId", o.tradeId()), Map.entry("clientId", clientId),
            Map.entry("underlying", o.underlying()), Map.entry("symbol", o.strike()),
            Map.entry("qty", o.quantity()), Map.entry("lotSize", o.lotSize()),
            Map.entry("entryPremium", o.entry()), Map.entry("stopPremium", o.stop()), Map.entry("targetPremium", o.target()),
            Map.entry("expiry", o.expiry().toString()), Map.entry("now", LocalDateTime.now(clock).toString()),
            Map.entry("manual", o.manual()), Map.entry("approvalId", o.approvalId() == null ? "" : o.approvalId()));
    }

    /** What the engine would say to this order now. Nothing is reserved; the order itself asks again. Never throws. */
    public Decision preview(Order o) {
        if (!configured) return new Decision(false, List.of("The Risk Engine is not set up."));
        try {
            Decision d = http.post().uri("/api/risk/preview").body(body(o)).retrieve().body(Decision.class);
            return d == null ? new Decision(false, List.of("The Risk Engine gave no answer.")) : d;
        } catch (Exception e) {
            log.warn("⚠️ No preview from the Risk Engine: {}", e.getMessage());
            return new Decision(false, List.of("The Risk Engine could not be reached, so no trade is possible."));
        }
    }

    /** Never throws: the position is already closed, and the result is retried until the engine has it. */
    public void reportClose(String tradeId, double pnl, double charges) {
        try {
            redis.opsForHash().put(WAITING, tradeId, json.writeValueAsString(Map.of(
                "pnlInr", BigDecimal.valueOf(Math.round(pnl * 100), 2), "chargesInr", BigDecimal.valueOf(Math.round(charges * 100), 2), "closedAt", LocalDateTime.now(clock).toString())));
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

    /** Lots and play for one trade; {@code refusal} says what is missing, or is null. */
    public record Size(int lots, int play, String refusal) {}

    /**
     * Sized by the amount this client approved. A 1:10 trade needs more money than others, less on
     * expiry day, when options are cheap. Without it, a normal day's trade becomes 1:6 or 1:3, and an
     * expiry-day trade is refused. If the amount is not known, the fewest: {@link #refusal} then says what is wrong.
     */
    public Size size(int play, boolean expiryDay) {
        Today t = null;
        try {
            if (configured) t = today();
        } catch (Exception e) {
            log.warn("⚠️ Lots per trade not known: {}", e.getMessage());
        }
        if (t == null) return new Size(PositionSizingEngine.FEWEST_LOTS, 3, null);
        if (t.scalping()) {
            if (expiryDay) return new Size(0, play, "You chose scalping, and on expiry day only a 1:10 trade is allowed.");
            return new Size(Math.max(PositionSizingEngine.FEWEST_LOTS, t.lots()), 3, null);
        }
        if (play == 10) {
            double needed = expiryDay ? t.tenLotsFromOnExpiryInr() : t.tenLotsFromInr();
            if (needed > 0 && t.approvedInr() >= needed) return new Size(10, 10, null);
            String missing = String.format("A 1:10 trade today needs ₹%,.0f approved; you approved ₹%,.0f.", needed, t.approvedInr());
            if (expiryDay) return new Size(0, play, missing);
            log.info("{} Trading it smaller.", missing);
        }
        int lots = Math.max(PositionSizingEngine.FEWEST_LOTS, t.lots());
        return new Size(lots, PlayBook.playFor(play, lots), null);
    }

    public record Today(double approvedInr, double dailyLossLimitInr, double realisedInr, double openRiskInr,
                        int trades, int maxTrades, int lots,
                        double tenLotsFromInr, double tenLotsFromOnExpiryInr, Map<String, Long> coolingDownMinutes, String style,
                        double weeklyLossLimitInr, double realisedInWeekInr, double inUseInr) {
        public boolean scalping() { return "SCALP".equals(style); }
    }

    /** Money and risk the engine keeps for a trade it has not been told the end of. */
    public record Reserved(String tradeId, String underlying, LocalDateTime openedAt, double costInr, double riskInr) {}

    public boolean isConfigured() { return configured; }

    /** Without the trades whose result is still on its way. @throws RuntimeException if the engine or Redis cannot be asked. */
    public List<Reserved> reserved() {
        var onTheWay = redis.opsForHash().keys(WAITING);
        Reserved[] all = http.get().uri("/api/risk/clients/{id}/reserved", clientId).retrieve().body(Reserved[].class);
        return all == null ? List.of() : java.util.Arrays.stream(all).filter(r -> !onTheWay.contains(r.tradeId())).toList();
    }

    /** Empty: the client has not approved an amount yet. @throws RuntimeException if the engine cannot be asked. */
    public Optional<Today> todayIfApproved() {
        try {
            return configured ? Optional.of(today()) : Optional.empty();
        } catch (HttpClientErrorException.NotFound e) {
            return Optional.empty();
        }
    }

    /** @throws RuntimeException if the engine cannot be asked or the client has approved nothing. */
    public Today today() {
        return http.get().uri("/api/risk/clients/{id}/today", clientId).retrieve().body(Today.class);
    }
}
