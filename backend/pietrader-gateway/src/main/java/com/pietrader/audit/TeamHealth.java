package com.pietrader.audit;

import java.lang.management.ManagementFactory;
import java.time.Instant;
import java.time.LocalDate;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.TimeUnit;

import org.apache.kafka.clients.admin.AdminClient;
import org.apache.kafka.clients.admin.AdminClientConfig;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.connection.RedisConnection;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.kafka.core.KafkaAdmin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.marketdata.MarketStatus;
import com.pietrader.risk.RiskEngineClient;

import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * How the system is, for the owner, Developers and QA. What they must not see (money, positions, prices, the words of an
 * event) is not in the answer at all. The website asks with its own permission and decides who reads it.
 */
@RestController
@RequiredArgsConstructor
@Slf4j
@Tag(name = "Record and paper test")
public class TeamHealth {

    private final JdbcClient db;
    private final AuditLog audit;
    private final Holidays holidays;
    private final MarketStatus market;
    private final PythonAnalyticsClient python;
    private final RiskEngineClient risk;
    private final StringRedisTemplate redis;
    private final KafkaAdmin kafka;
    @Value("${trading.live.enabled}") private boolean liveOrders;

    public record Part(boolean up, String note) {}

    public record Warning(String kind, AuditLog.Severity severity, int times, Instant last) {}

    public record Today(int liveMinutes, int gaps, int longestGap) {}

    public record View(Instant since, Map<String, Part> parts, MarketStatus.State market, boolean tradingDay, boolean liveOrders, Today today, List<Warning> warnings) {}

    @GetMapping("/api/team-health")
    public View view() {
        LocalDate now = LocalDate.now(AuditLog.INDIA);
        Map<String, Part> parts = new LinkedHashMap<>();
        parts.put("postgres", check("postgres", () -> db.sql("SELECT 1").query(Integer.class).single() == 1));
        parts.put("redis", check("redis", () -> {
            try (RedisConnection c = redis.getRequiredConnectionFactory().getConnection()) { return "PONG".equalsIgnoreCase(c.ping()); }
        }));
        parts.put("kafka", check("kafka", this::kafkaAnswers));
        parts.put("python", check("python", python::isHealthy));
        parts.put("riskEngine", check("riskEngine", () -> risk.isConfigured() && risk.reserved() != null));
        var state = market.now().state();
        boolean connected = state != MarketStatus.State.DISCONNECTED;
        parts.put("broker", new Part(connected, connected ? null : "The owner connects Angel One each morning"));
        boolean database = parts.get("postgres").up();
        return new View(Instant.ofEpochMilli(ManagementFactory.getRuntimeMXBean().getStartTime()), parts, state, database && holidays.isTradingDay(now), liveOrders,
            !database ? null : audit.marketDays(now).stream().findFirst().map(d -> new Today(d.liveMinutes(), d.gaps(), d.longestGap())).orElse(null), database ? warnings() : List.of());
    }

    private List<Warning> warnings() {
        return db.sql("SELECT kind, min(severity) AS severity, count(*) AS times, max(at) AS last FROM audit.event WHERE severity <> 'INFO' AND at > now() - INTERVAL '7 days' GROUP BY kind ORDER BY last DESC")
            .query((r, n) -> new Warning(r.getString("kind"), AuditLog.Severity.valueOf(r.getString("severity")), r.getInt("times"), r.getTimestamp("last").toInstant())).list();
    }

    private boolean kafkaAnswers() throws Exception {
        Map<String, Object> settings = new HashMap<>(kafka.getConfigurationProperties());
        settings.put(AdminClientConfig.REQUEST_TIMEOUT_MS_CONFIG, 2_000);
        settings.put(AdminClientConfig.DEFAULT_API_TIMEOUT_MS_CONFIG, 2_500);
        try (AdminClient admin = AdminClient.create(settings)) {
            return !admin.describeCluster().nodes().get(3, TimeUnit.SECONDS).isEmpty();
        }
    }

    /** The reason goes to the log file: it can hold addresses. */
    private static Part check(String name, Callable<Boolean> question) {
        try {
            boolean up = question.call();
            return new Part(up, up ? null : "Does not answer");
        } catch (Exception e) {
            log.warn("⚠️ {} is down: {}", name, e.getMessage());
            return new Part(false, "Does not answer");
        }
    }
}
