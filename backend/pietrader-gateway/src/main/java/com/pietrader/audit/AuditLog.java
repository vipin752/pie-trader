package com.pietrader.audit;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.extern.slf4j.Slf4j;

/** The schema "audit". Events are only ever added; the database refuses to change or remove one. */
@Repository
@Slf4j
public class AuditLog {

    public static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");

    public enum Severity { INFO, WARN, CRITICAL }

    public record Event(long id, Instant at, String kind, Severity severity, String symbol, String planId, String message, JsonNode data) {}

    public record MarketDay(LocalDate day, int liveMinutes, int gaps, int longestGap) {}

    private final JdbcClient db;
    private final ObjectMapper json;

    public AuditLog(JdbcClient db, ObjectMapper json) {
        this.db = db;
        this.json = json;
    }

    /** Never throws: a full disk must not keep a stop from being sold. What could not be kept is in the log file. */
    public void add(String kind, Severity severity, String symbol, String planId, String message, Map<String, ?> data) {
        try {
            Map<String, Object> known = new LinkedHashMap<>();
            data.forEach((k, v) -> { if (v != null) known.put(k, v); });
            db.sql("INSERT INTO audit.event (kind, severity, symbol, plan_id, message, data) VALUES (:kind, :severity, :symbol, :plan, :message, CAST(:data AS JSONB))")
                .param("kind", kind).param("severity", severity.name()).param("symbol", symbol, java.sql.Types.VARCHAR).param("plan", planId, java.sql.Types.VARCHAR)
                .param("message", message == null ? "No reason was given." : message).param("data", json.writeValueAsString(known)).update();
        } catch (Exception e) {
            log.error("❌ AUDIT NOT STORED: {} {} {} {} {}: {}", kind, severity, symbol, planId, message, e.getMessage());
        }
    }

    public List<Event> between(LocalDate first, LocalDate last) {
        return read("at >= :from AND at < :until ORDER BY id", Map.of("from", start(first), "until", start(last.plusDays(1))));
    }

    /** Whether this plan or order by hand was bought. @throws RuntimeException when it cannot be read */
    public boolean wasBought(String planId) {
        return db.sql("SELECT EXISTS (SELECT 1 FROM audit.event WHERE kind = 'PLAN_OPENED' AND plan_id = :id)").param("id", planId).query(Boolean.class).single();
    }

    /** Newest first. */
    public List<Event> newest(int limit) { return read("true ORDER BY id DESC LIMIT " + Math.clamp(limit, 1, 500), Map.of()); }

    /** Critical ones of the last day that nobody was told about yet. An older one would only confuse. */
    public List<Event> toEmail() {
        return read("severity = 'CRITICAL' AND at > now() - INTERVAL '1 day' AND NOT EXISTS (SELECT 1 FROM audit.emailed m WHERE m.event_id = event.id) ORDER BY id LIMIT 50", Map.of());
    }

    public void emailed(List<Long> ids) {
        for (Long id : ids) db.sql("INSERT INTO audit.emailed (event_id) SELECT id FROM audit.event WHERE id = :id ON CONFLICT DO NOTHING").param("id", id).update();
    }

    private List<Event> read(String where, Map<String, Object> params) {
        return db.sql("SELECT id, at, kind, severity, symbol, plan_id, message, data::text AS data FROM audit.event WHERE " + where).params(params).query((r, n) -> {
            try {
                return new Event(r.getLong("id"), r.getTimestamp("at").toInstant(), r.getString("kind"), Severity.valueOf(r.getString("severity")), r.getString("symbol"), r.getString("plan_id"),
                    r.getString("message"), json.readTree(r.getString("data")));
            } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
                throw new IllegalStateException(e);
            }
        }).list();
    }

    private static java.sql.Timestamp start(LocalDate day) { return java.sql.Timestamp.from(day.atStartOfDay(INDIA).toInstant()); }

    // ---------- Market days ----------

    /** Counts a minute once, also when the gateway is restarted within it. */
    public void liveMinute(LocalDate day, LocalTime minute) {
        db.sql("""
                INSERT INTO audit.market_day (day, live_minutes, last_minute) VALUES (:day, 1, :minute)
                ON CONFLICT (day) DO UPDATE SET live_minutes = market_day.live_minutes + 1, last_minute = excluded.last_minute
                WHERE market_day.last_minute IS NULL OR market_day.last_minute < excluded.last_minute""").param("day", day).param("minute", minute).update();
    }

    public void gap(LocalDate day, int seconds) {
        db.sql("""
                INSERT INTO audit.market_day (day, gaps, longest_gap) VALUES (:day, 1, :seconds)
                ON CONFLICT (day) DO UPDATE SET gaps = market_day.gaps + 1, longest_gap = GREATEST(market_day.longest_gap, excluded.longest_gap)""").param("day", day).param("seconds", seconds).update();
    }

    public List<MarketDay> marketDays(LocalDate from) {
        return db.sql("SELECT day, live_minutes, gaps, longest_gap FROM audit.market_day WHERE day >= :from AND live_minutes > 0 ORDER BY day").param("from", from).query(MarketDay.class).list();
    }

    public Set<LocalDate> holidays() {
        return new HashSet<>(db.sql("SELECT day FROM audit.holiday").query(LocalDate.class).list());
    }

    /** Null when no day had live prices yet. */
    public LocalDate paperTestStart() {
        var chosen = db.sql("SELECT started_on FROM audit.paper_test").query((r, n) -> java.util.Optional.ofNullable(r.getObject(1, LocalDate.class))).single();
        if (chosen.isPresent()) return chosen.get();
        return new ArrayList<>(marketDays(LocalDate.of(2000, 1, 1))).stream().map(MarketDay::day).findFirst().orElse(null);
    }

    public void startPaperTest(LocalDate day) {
        db.sql("UPDATE audit.paper_test SET started_on = :day, changed_at = now()").param("day", day).update();
    }
}
