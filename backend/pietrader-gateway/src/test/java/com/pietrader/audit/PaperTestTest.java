package com.pietrader.audit;

import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.util.List;
import java.util.Map;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.test.util.ReflectionTestUtils;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.audit.AuditLog.Severity;
import com.pietrader.audit.PaperTest.Check;
import com.pietrader.audit.PaperTest.Verdict;
import com.pietrader.client.PythonAnalyticsClient;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** On a real PostgreSQL; see PeopleServiceTest for the address. */
@EnabledIfEnvironmentVariable(named = "PIE_TEST_ACCESS_DB", matches = "jdbc:postgresql:.*_test.*")
class PaperTestTest {

    private static final LocalDate MON = LocalDate.of(2026, 12, 21);
    private final DriverManagerDataSource database = new DriverManagerDataSource(System.getenv().getOrDefault("PIE_TEST_ACCESS_DB", ""));
    private final JdbcClient db = JdbcClient.create(database);
    private final ObjectMapper json = new ObjectMapper();
    private final AuditLog audit = new AuditLog(db, json);
    private final PythonAnalyticsClient python = mock(PythonAnalyticsClient.class);
    private final PaperTest test = new PaperTest(db, audit, new Holidays(audit), python);

    @BeforeEach
    void emptyTables() {
        db.sql("DROP SCHEMA IF EXISTS audit CASCADE").update(); // its guards refuse to be emptied
        var flyway = Flyway.configure().dataSource(database).schemas("access", "history", "audit").cleanDisabled(false).load();
        flyway.clean();
        db.sql("DROP SCHEMA IF EXISTS app CASCADE").update();
        flyway.migrate();
        db.sql("DROP TABLE IF EXISTS public.trade_execution, public.trade_journal").update();
        db.sql("CREATE TABLE public.trade_execution (mode TEXT, entry_time BIGINT)").update();
        db.sql("CREATE TABLE public.trade_journal (trade_id TEXT, recorded_at BIGINT, exit_at BIGINT, symbol TEXT, strike TEXT, play INT, lots INT, quantity INT, entry FLOAT8, first_stop FLOAT8, pnl FLOAT8, charges FLOAT8, exit_reason TEXT, strategy TEXT, is_closed BOOLEAN, mode TEXT)").update();
        db.sql("DROP SCHEMA IF EXISTS risk CASCADE").update();
        db.sql("CREATE SCHEMA risk").update();
        db.sql("CREATE TABLE risk.risk_decision_log (trade_id TEXT, allowed BOOLEAN)").update();
        db.sql("CREATE TABLE risk.risk_trade (trade_id TEXT, pnl_inr NUMERIC, charges_inr NUMERIC, closed_at TIMESTAMP)").update();
        now(MON.atTime(18, 0));
    }

    private void now(LocalDateTime at) { ReflectionTestUtils.setField(test, "clock", Clock.fixed(at.atZone(AuditLog.INDIA).toInstant(), AuditLog.INDIA)); }

    private void session(LocalDate day, int minutes) {
        db.sql("INSERT INTO audit.market_day (day, live_minutes) VALUES (:d, :m)").param("d", day).param("m", minutes).update();
    }

    private static long ms(LocalDateTime t) { return t.atZone(AuditLog.INDIA).toInstant().toEpochMilli(); }

    /** The event's time is the database's; for these tests it is moved to the day of the trade. */
    private void event(LocalDateTime at, String kind, Severity severity, String plan, Map<String, ?> data) throws Exception {
        db.sql("INSERT INTO audit.event (at, kind, severity, symbol, plan_id, message, data) VALUES (:at, :kind, :sev, 'NIFTY', :plan, :kind, CAST(:data AS JSONB))")
            .param("at", java.sql.Timestamp.from(at.atZone(AuditLog.INDIA).toInstant())).param("kind", kind).param("sev", severity.name()).param("plan", plan, java.sql.Types.VARCHAR).param("data", json.writeValueAsString(data)).update();
    }

    private void trade(String plan, LocalDateTime in, LocalDateTime out, double pnl, double charges) throws Exception {
        event(in, "PLAN_OPENED", Severity.INFO, plan, Map.of("orderId", "O-" + plan, "option", "25700 CE", "entry", 200.5, "lastPrice", 200.0, "spreadPercent", 0.4,
            "limits", Map.of("dailyLimit", 10_000, "today", 0, "openRisk", 3_900, "weeklyLimit", 10_000, "week", 0, "trades", 1, "maxTrades", 3)));
        event(out, "SOLD", Severity.INFO, plan, Map.of("orderId", "O-" + plan, "price", 179.0, "level", 180.0));
        db.sql("INSERT INTO public.trade_journal VALUES (:o, :in, :out, 'NIFTY', '25700 CE', 3, 3, 195, 200, 180, :pnl, :c, 'STOP_LOSS', 'ORDER_BLOCK_1_TO_3', true, 'PAPER')")
            .param("o", "O-" + plan).param("in", ms(in)).param("out", ms(out)).param("pnl", pnl).param("c", charges).update();
        db.sql("INSERT INTO risk.risk_decision_log VALUES (:p, true)").param("p", plan).update();
        db.sql("INSERT INTO risk.risk_trade VALUES (:p, :pnl, :c, now())").param("p", plan).param("pnl", pnl).param("c", charges).update();
    }

    private void python(String setups) throws Exception {
        when(python.validation(eq("NIFTY"), any(), any())).thenReturn(json.readTree("{\"ready\":true,\"setups\":[" + setups.replace('\'', '"') + "]}"));
    }

    private Boolean check(String name) { return test.view().checks().stream().filter(c -> c.name().startsWith(name)).map(Check::ok).findFirst().orElse(null); }

    @Test
    void the_record_only_grows() {
        audit.add("X", Severity.CRITICAL, null, null, null, Map.of("a", 1));
        assertThatThrownBy(() -> db.sql("UPDATE audit.event SET message = 'better'").update()).hasMessageContaining("can only grow");
        assertThatThrownBy(() -> db.sql("DELETE FROM audit.event").update()).hasMessageContaining("can only grow");
        assertThatThrownBy(() -> db.sql("TRUNCATE audit.event CASCADE").update()).hasMessageContaining("can only grow");
        assertThat(audit.toEmail()).hasSize(1);
        audit.emailed(audit.toEmail().stream().map(AuditLog.Event::id).toList());
        audit.emailed(List.of(999_999L));
        assertThat(audit.toEmail()).isEmpty();
    }

    @Test
    void a_record_that_cannot_be_written_stops_nothing() {
        db.sql("ALTER TABLE audit.event RENAME TO gone").update();
        audit.add("SOLD", Severity.INFO, "NIFTY", "p", "sold", Map.of());
    }

    @Test
    void a_minute_counts_once_also_after_a_restart() {
        for (int i = 0; i < 2; i++) audit.liveMinute(MON, LocalTime.of(10, 0));
        audit.liveMinute(MON, LocalTime.of(10, 1));
        audit.gap(MON, 90);
        audit.gap(MON, 60);
        assertThat(audit.marketDays(MON)).containsExactly(new AuditLog.MarketDay(MON, 2, 2, 90));
    }

    @Test
    void it_starts_with_the_first_live_day_and_a_day_with_holes_does_not_count() throws Exception {
        assertThat(test.view().verdict()).isEqualTo(Verdict.NOT_STARTED);
        python("");
        session(MON, 375); session(MON.plusDays(1), 355); session(MON.plusDays(2), 356); session(LocalDate.of(2026, 12, 25), 375);
        now(LocalDate.of(2026, 12, 27).atTime(10, 0));
        assertThat(test.view()).satisfies(v -> {
            assertThat(v.from()).isEqualTo(MON);
            assertThat(v.sessionsCounted()).as("95% of the minutes, and not on a holiday").isEqualTo(2);
            assertThat(v.verdict()).isEqualTo(Verdict.RUNNING);
            assertThat(v.checks().stream().filter(c -> c.ok() == null)).as("nothing traded, so nothing is called good").hasSizeGreaterThan(4);
        });
        now(MON.atTime(15, 0));
        assertThat(test.view().sessionsCounted()).as("a day counts when it is over").isZero();
        now(MON.plusDays(2).atTime(16, 0));
        test.startToday();
        assertThat(test.view().sessionsCounted()).isEqualTo(1);
    }

    private void tenSessions() {
        LocalDate d = MON;
        for (int n = 0; n < 10; d = d.plusDays(1)) if (new Holidays(audit).isTradingDay(d)) { session(d, 375); n++; }
        now(d.atTime(18, 0));
    }

    @Test
    void ten_clean_sessions_are_ready_for_review_and_never_for_live_orders() throws Exception {
        tenSessions();
        trade("p1", MON.atTime(10, 0), MON.atTime(10, 20), -3_900, 170);
        python("{'id':'p1','at':'2026-12-21T10:00:00','live':true,'replayed':true,'sent':true,'plan':3,'expectedR':-1.02,'expectedEnd':'STOP'},"
            + "{'id':'p2','at':'2026-12-21T11:40:00','live':true,'replayed':false,'sent':false,'reason':'Option writers are not moving our way.'},{'id':'p3','at':'2026-12-22T11:40:00','live':false,'replayed':true}");
        var v = test.view();
        assertThat(v.checks()).allSatisfy(c -> assertThat(c.ok()).as(c.name() + ": " + c.detail()).isTrue());
        assertThat(v.verdict()).isEqualTo(Verdict.READY_FOR_REVIEW);
        assertThat(v.says()).contains("Live orders stay locked");
        assertThat(v.signals()).extracting(PaperTest.Signals::found, PaperTest.Signals::sent, PaperTest.Signals::refusedByRules, PaperTest.Signals::bought, PaperTest.Signals::missed, PaperTest.Signals::notConfirmed).containsExactly(2, 1, 1, 1, 1, 1);
        assertThat(v.result().net()).isEqualTo(-4_070);
        assertThat(v.trades().getFirst()).satisfies(t -> {
            assertThat(t.r()).isEqualTo(-1.04);
            assertThat(t.entrySlip()).isEqualTo(.5);
            assertThat(t.exitSlip()).as("sold 1 rupee under the stop").isEqualTo(1);
        });
    }

    @Test
    void every_thing_that_must_not_happen_is_seen() throws Exception {
        tenSessions();
        trade("p1", MON.atTime(10, 0), MON.atTime(15, 12), -3_900, 170);
        trade("p2", MON.atTime(11, 0), MON.atTime(11, 20), 7_800, 170);          // while p1 was open
        python("{'id':'p1','at':'2026-12-21T10:00:00','live':true,'sent':true,'plan':3,'expectedR':2.5,'expectedEnd':'TARGET'},{'id':'p9','at':'2026-12-21T13:40:00','live':true,'sent':true,'plan':3}");
        assertThat(check("No trade was opened twice")).isFalse();
        assertThat(check("Everything was sold")).isFalse();
        assertThat(check("Every plan of Python")).isFalse();
        assertThat(check("Paper results are near")).isFalse();
        db.sql("UPDATE risk.risk_trade SET charges_inr = 0 WHERE trade_id = 'p2'").update();
        db.sql("DELETE FROM risk.risk_decision_log WHERE trade_id = 'p2'").update();
        db.sql("INSERT INTO public.trade_execution VALUES ('LIVE', :t)").param("t", ms(MON.atTime(12, 0))).update();
        assertThat(check("Journal and Risk Engine")).isFalse();
        assertThat(check("The Risk Engine allowed")).isFalse();
        assertThat(check("No live order")).isFalse();
        assertThat(check("Daily limit")).isTrue();
        event(MON.atTime(13, 0), "PLAN_OPENED", Severity.INFO, "p4", Map.of("orderId", "O-4", "option", "X", "limits", Map.of("dailyLimit", 10_000, "today", -7_000, "openRisk", 3_900, "weeklyLimit", 10_000, "week", -7_000, "trades", 2, "maxTrades", 3)));
        assertThat(check("Daily limit")).as("7,000 lost and 3,900 at risk, of 10,000").isFalse();
        assertThat(test.view().verdict()).isEqualTo(Verdict.EXTEND);
    }

    @Test
    void the_team_sees_kinds_and_counts_and_never_the_words_or_the_money() throws Exception {
        audit.add("FEED_LOST", Severity.CRITICAL, "NIFTY", null, "No price at 25,700.", Map.of("approved", 200_000));
        audit.add("FEED_LOST", Severity.CRITICAL, "NIFTY", null, "No price at 25,701.", Map.of());
        audit.add("SOLD", Severity.INFO, "NIFTY", "p", "Sold 195 at 200.", Map.of());
        var market = mock(com.pietrader.marketdata.MarketStatus.class);
        when(market.now()).thenReturn(new com.pietrader.marketdata.MarketStatus.Now(com.pietrader.marketdata.MarketStatus.State.STALE, 1L, "25,700"));
        var redis = mock(org.springframework.data.redis.core.StringRedisTemplate.class);
        when(redis.getRequiredConnectionFactory()).thenThrow(new IllegalStateException("redis at 10.0.0.1 refused"));
        var view = new TeamHealth(db, audit, new Holidays(audit), market, python, mock(com.pietrader.risk.RiskEngineClient.class), redis, new org.springframework.kafka.core.KafkaAdmin(Map.of("bootstrap.servers", "localhost:1"))).view();
        assertThat(view.warnings()).singleElement().satisfies(w -> {
            assertThat(w.times()).isEqualTo(2);
            assertThat(w.severity()).isEqualTo(Severity.CRITICAL);
        });
        assertThat(view.parts().get("postgres").up()).isTrue();
        assertThat(view.parts().get("redis")).isEqualTo(new TeamHealth.Part(false, "Does not answer"));
        assertThat(view.parts().get("kafka").up()).isFalse();
        assertThat(new ObjectMapper().findAndRegisterModules().writeValueAsString(view)).doesNotContain("25,70").doesNotContain("200000").doesNotContain("Sold").doesNotContain("10.0.0.1");
    }

    @Test
    void without_python_the_rest_is_still_shown() {
        tenSessions();
        var v = test.view();
        assertThat(v.signals().ready()).isFalse();
        assertThat(v.sessionsCounted()).isEqualTo(10);
    }
}
