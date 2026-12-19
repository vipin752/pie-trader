package com.pietrader.history;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.security.oauth2.jwt.Jwt;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.pietrader.access.AccessException;
import com.pietrader.client.PythonAnalyticsClient;

import static com.pietrader.history.TripsTest.ORDER;
import static com.pietrader.history.TripsTest.TRADE;
import static com.pietrader.history.TripsTest.fill;
import static com.pietrader.history.TripsTest.json;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** Import, privacy, matching and the public page on a real PostgreSQL; see PeopleServiceTest for the address. */
@EnabledIfEnvironmentVariable(named = "PIE_TEST_ACCESS_DB", matches = "jdbc:postgresql:.*_test.*")
class BrokerHistoryTest {

    private static final String ASHA = "asha@example.com", RAVI = "ravi@example.com", OWNER = "owner@example.com";
    private static final LocalDate MON = LocalDate.of(2026, 12, 14), FRI = LocalDate.of(2026, 12, 18);

    private final DriverManagerDataSource database = new DriverManagerDataSource(System.getenv().getOrDefault("PIE_TEST_ACCESS_DB", ""));
    private final JdbcClient db = JdbcClient.create(database);
    private final HistoryRepository stored = new HistoryRepository(db);
    private final HistoryImport intake = new HistoryImport(stored);
    private final Reconciliation reconciliation = new Reconciliation(db, OWNER);
    private final MyPerformance mine = new MyPerformance(stored, reconciliation, new com.pietrader.audit.Holidays(new com.pietrader.audit.AuditLog(db, new ObjectMapper())));
    private final PythonAnalyticsClient python = mock(PythonAnalyticsClient.class);
    private final PublicPerformance everybody = new PublicPerformance(db, stored, reconciliation, python, OWNER);
    private final HistoryController web = new HistoryController(intake, mine, everybody, null, stored);

    @BeforeEach
    void emptyTables() {
        var flyway = Flyway.configure().dataSource(database).schemas("access", "history", "audit").cleanDisabled(false).load();
        flyway.clean();
        db.sql("DROP SCHEMA IF EXISTS app CASCADE").update();
        flyway.migrate();
        db.sql("DROP TABLE IF EXISTS public.trade_execution, public.trade_journal").update();
        db.sql("CREATE TABLE public.trade_execution (order_id TEXT, symbol TEXT, strike TEXT, quantity INT, entry_price FLOAT8, entry_time BIGINT, mode TEXT, status TEXT)").update();
        db.sql("CREATE TABLE public.trade_journal (trade_id TEXT, exit_at BIGINT, symbol TEXT, regime TEXT, strategy TEXT, play INT, entry FLOAT8, first_stop FLOAT8, quantity INT, pnl FLOAT8, charges FLOAT8, is_closed BOOLEAN, mode TEXT)").update();
        now(FRI.atTime(16, 0));
    }

    private void now(LocalDateTime at) {
        var clock = Clock.fixed(at.atZone(HistoryImport.INDIA).toInstant(), HistoryImport.INDIA);
        intake.clock = clock; mine.clock = clock; everybody.clock = clock;
    }

    private static Jwt login(String email) { return Jwt.withTokenValue("t").header("alg", "none").claim("email", email).build(); }
    private static HistoryImport.Owner of(String email) { return new HistoryImport.Owner(email, "angel", "V1234567"); }
    private static HistoryImport.Page page(UUID id, boolean last, Fill... rows) { return new HistoryImport.Page(id, MON, FRI, List.of(rows), 0, last); }
    private MyPerformance.View see(String email) { return web.mine(login(email), null, null, null, null, null, 1); }

    private static final Fill BUY = fill(MON, null, "BUY", 65, 100, "100", "A", 25.0), SELL = fill(MON, null, "SELL", 65, 110, "200", "B", 35.0);

    @Test
    void a_statement_comes_in_pages_and_its_days_count_only_after_the_last_page() {
        UUID id = UUID.randomUUID();
        assertThat(intake.statement(of(ASHA), page(id, false, BUY)).finished()).isFalse();
        assertThat(see(ASHA).accounts().getFirst().coverage().from()).as("a broken transfer covers nothing").isNull();
        intake.statement(of(ASHA), page(id, true, SELL));
        var v = see(ASHA);
        assertThat(v.accounts().getFirst().coverage()).satisfies(c -> {
            assertThat(c.from()).isEqualTo(MON);
            assertThat(c.to()).isEqualTo(FRI);
            assertThat(c.missingWeekdays()).isZero();
        });
        assertThat(v.parts().getFirst().figures().net()).isEqualTo(590);
        assertThatThrownBy(() -> intake.statement(of(ASHA), page(id, true, SELL))).hasMessageContaining("already read");
        assertThatThrownBy(() -> intake.statement(of(RAVI), page(id, true, SELL))).as("nobody can add to another person's statement").isInstanceOf(AccessException.class);
        assertThatThrownBy(() -> intake.statement(of(ASHA), page(UUID.randomUUID(), true, fill(FRI.plusDays(3), null, "BUY", 65, 1, "9", "A", 1.0)))).hasMessageContaining("not complete");
    }

    @Test
    void the_same_trade_from_the_api_and_from_a_file_is_one_trade() {
        var orders = json("[" + ORDER.formatted("A", "18-Dec-2026 10:00:05", "BUY", 65, 65, "complete") + "," + ORDER.formatted("B", "18-Dec-2026 11:00:05", "SELL", 65, 65, "complete") + "]");
        var trades = json("[" + TRADE.formatted("BUY", "100", 65, "A", "100", "10:00:05") + "," + TRADE.formatted("SELL", "110", 65, "B", "200", "11:00:05") + "]");
        assertThat(intake.today(of(ASHA), trades, orders, json("[]")).added()).isEqualTo(2);
        var again = intake.today(of(ASHA), trades, orders, json("[]"));
        assertThat(again).extracting(HistoryImport.Result::added, HistoryImport.Result::known).containsExactly(0, 2);
        assertThat(see(ASHA).list().getFirst().chargesFrom()).isEqualTo("ESTIMATE");

        var buy = fill(FRI, null, "BUY", 65, 100, "100", "A", 25.0);
        var sell = fill(FRI, null, "SELL", 65, 111, "200", "B", 35.0); // the file corrects the price
        var file = intake.statement(of(ASHA), page(UUID.randomUUID(), true, buy, sell, sell));
        assertThat(file).extracting(HistoryImport.Result::added, HistoryImport.Result::known, HistoryImport.Result::changed).containsExactly(0, 2, 1);
        var v = see(ASHA);
        assertThat(v.list()).hasSize(1);
        assertThat(v.list().getFirst().net()).isEqualTo(715 - 60);
        assertThat(v.charges()).isNotNull().satisfies(c -> assertThat(c.broker()).isEqualTo(60));
        // A later look at the API does not undo the broker's file.
        intake.today(of(ASHA), trades, orders, json("[]"));
        assertThat(see(ASHA).list().getFirst().net()).isEqualTo(655);
        assertThat(see(ASHA).accounts()).hasSize(1);
    }

    @Test
    void a_day_read_before_the_close_or_with_an_unreadable_row_is_not_covered_and_gaps_are_named() {
        now(MON.atTime(11, 0));
        intake.today(of(ASHA), json("null"), json("null"), json("null"));
        assertThat(see(ASHA).accounts().getFirst().coverage().from()).isNull();
        now(MON.atTime(15, 45));
        intake.today(of(ASHA), json("null"), json("null"), json("null"));
        now(FRI.atTime(15, 50));
        intake.today(of(ASHA), json("[{'orderid':'GONE','fillid':'1'}]"), json("[]"), json("[]"));
        var c = see(ASHA).accounts().getFirst().coverage();
        assertThat(c.from()).isEqualTo(MON);
        assertThat(c.missing()).containsExactly(new MyPerformance.Gap(MON.plusDays(1), FRI, 4));
        assertThat(c.unreadableRows()).isEqualTo(1);
        now(MON.plusDays(7).atTime(9, 0)); // the weekend is not a gap
        assertThat(see(ASHA).accounts().getFirst().coverage().missingWeekdays()).isEqualTo(4);
        now(LocalDate.of(2026, 12, 28).atTime(9, 0));
        assertThat(see(ASHA).accounts().getFirst().coverage().missingWeekdays()).as("four more market days; Christmas is none").isEqualTo(8);
    }

    @Test
    void the_day_is_the_day_in_india() {
        now(LocalDateTime.of(2027, 1, 1, 0, 10)); // still 31 December in UTC
        intake.statement(of(ASHA), new HistoryImport.Page(UUID.randomUUID(), LocalDate.of(2026, 12, 31), LocalDate.of(2027, 1, 1), List.of(), 0, true));
        assertThat(see(ASHA).accounts().getFirst().coverage().to()).as("1 January has only begun").isEqualTo(LocalDate.of(2026, 12, 31));
    }

    @Test
    void nobody_sees_changes_or_deletes_anybody_elses_history() {
        intake.statement(of(ASHA), page(UUID.randomUUID(), true, BUY, SELL));
        String id = see(ASHA).account();
        assertThat(see(RAVI).accounts()).isEmpty();
        assertThatThrownBy(() -> {
            intake.statement(of(RAVI), page(UUID.randomUUID(), true, BUY));
            web.mine(login(RAVI), id, null, null, null, null, 1);
        }).hasMessageContaining("not yours");
        assertThat(see(RAVI).account()).as("the same broker account at two people stays apart").isNotEqualTo(id);
        assertThatThrownBy(() -> web.delete(login(RAVI), id)).hasMessageContaining("not yours");
        assertThat(see(ASHA).trades()).isEqualTo(1);
        web.delete(login("ASHA@example.com"), id);
        assertThat(see(ASHA).accounts()).isEmpty();
        assertThat(db.sql("SELECT count(*) FROM history.fill f JOIN history.account a ON a.id = f.account_id WHERE a.email = :e").param("e", ASHA).query(Integer.class).single()).isZero();
        assertThat(db.sql("SELECT string_agg(a::text, ' ') FROM history.account a").query(String.class).single()).as("no client code is stored").contains("V1****67").doesNotContain("V1234567");
    }

    @Test
    void the_account_id_is_the_same_as_on_the_website() {
        // crypto.createHash('sha256').update(JSON.stringify(['a@b.in','angel','A100'])).digest('hex').slice(0, 24)
        assertThat(HistoryImport.accountId("a@b.in", "angel", "A100")).isEqualTo("b934e8d1354a3b8b8dd7209b");
    }

    private void liveOrder(String id, String mode, double price) {
        db.sql("INSERT INTO public.trade_execution VALUES (:id, 'NIFTY', '25700 CE', 65, :price, :at, :mode, 'OPEN')").param("id", id).param("price", price).param("mode", mode)
            .param("at", MON.atTime(10, 0).atZone(HistoryImport.INDIA).toInstant().toEpochMilli()).update();
        db.sql("INSERT INTO public.trade_journal (trade_id, first_stop, is_closed, mode) VALUES (:id, 90, false, :mode)").param("id", id).param("mode", mode).update();
    }

    @Test
    void external_trades_stay_external_and_only_the_owners_matched_live_orders_are_pie_traders() {
        intake.statement(of(OWNER), page(UUID.randomUUID(), true, BUY, SELL, fill(MON, null, "BUY", 65, 100, "300", "C", 25.0), fill(MON, null, "SELL", 65, 90, "400", "D", 35.0)));
        intake.statement(of(ASHA), page(UUID.randomUUID(), true, BUY, SELL));
        liveOrder("A", "PAPER", 100);
        assertThat(see(OWNER).parts()).extracting(MyPerformance.Part::by).as("a paper order with the same number proves nothing").containsExactly(MyPerformance.By.EXTERNAL);
        liveOrder("A", "LIVE", 100);
        assertThat(see(ASHA).parts()).extracting(MyPerformance.Part::by).as("an order number of the owner means nothing in another account").containsExactly(MyPerformance.By.EXTERNAL);
        db.sql("DELETE FROM public.trade_execution WHERE mode = 'PAPER'").update();
        db.sql("DELETE FROM public.trade_journal WHERE mode = 'PAPER'").update();
        var v = see(OWNER);
        assertThat(v.parts()).extracting(p -> p.by() + " " + p.figures().net() + " " + p.averageR()).containsExactly("PIE_TRADER 590.0 0.91", "EXTERNAL -710.0 null");
        assertThat(v.liveOrders()).extracting(Reconciliation.Check::state).containsExactly(Reconciliation.State.MATCHED);
        var live = everybody.view().sections().get(2);
        assertThat(live.level()).isEqualTo(PublicPerformance.Level.BROKER_RECONCILED);
        assertThat(live.figures().trades()).isEqualTo(1);
        assertThat(live.enough()).isFalse();
        db.sql("UPDATE public.trade_execution SET entry_price = 99").update();
        assertThat(everybody.view().sections().get(2).state()).as("the price disagrees, so it is not a confirmed result").isEqualTo(PublicPerformance.State.NONE);
    }

    private void paper(double pnl, String strategy, Double charges) {
        db.sql("INSERT INTO public.trade_journal VALUES (NULL, :at, 'NIFTY', NULL, :strategy, 3, 200, 180, 195, :pnl, :charges, true, 'PAPER')")
            .param("at", FRI.atTime(0, 30).atZone(HistoryImport.INDIA).toInstant().toEpochMilli()).param("strategy", strategy).param("pnl", pnl).param("charges", charges, java.sql.Types.DOUBLE).update();
    }

    @Test
    void the_public_page_is_closed_until_opened_keeps_the_kinds_apart_and_names_nobody() throws Exception {
        when(python.performance("NIFTY")).thenReturn(json("{'symbol':'NIFTY','from':'2021-07-13','to':'2026-12-17','daysWithSetups':540,'daysWithPrices':501,'trades':[{'day':'2026-11-02','strategy':'pullback','plan':3,'grossR':2.1,'netR':2.0},{'day':'2026-11-03','strategy':'order_block','plan':10,'grossR':-1,'netR':-1.04}]}"));
        intake.statement(of(ASHA), page(UUID.randomUUID(), true, BUY, SELL));
        intake.statement(of(OWNER), page(UUID.randomUUID(), true, BUY, SELL));
        paper(7_800, "ORDER_BLOCK_1_TO_3", 178.0); paper(-3_900, "MANUAL", 100.0); paper(500, "ORDER_BLOCK_1_TO_3", null);
        assertThat(web.everybody().getStatusCode().value()).isEqualTo(204);
        assertThat(web.everybody().getBody()).isNull();
        web.open(login(OWNER), new HistoryController.Open(true));
        var view = web.everybody().getBody();
        assertThat(view.sections()).extracting(PublicPerformance.Section::level).containsExactly(PublicPerformance.Level.values());
        var past = view.sections().get(0); var paper = view.sections().get(1); var live = view.sections().get(2);
        assertThat(past.figures()).extracting(Figures::trades, Figures::net, Figures::costs).containsExactly(2, .96, .14);
        assertThat(past.strategies()).extracting(PublicPerformance.Group::name).containsExactly("Order block", "Pullback");
        assertThat(past.enough()).isFalse();
        assertThat(paper.figures()).extracting(Figures::trades, Figures::net).as("by hand and without charges are out").containsExactly(1, 1.95);
        assertThat(paper.leftOut()).isEqualTo(1);
        assertThat(paper.to()).as("half past midnight in India is the 18th").isEqualTo(FRI);
        assertThat(live.state()).isEqualTo(PublicPerformance.State.NONE);
        assertThat(live.figures()).isNull();
        String text = new ObjectMapper().registerModule(new JavaTimeModule()).writeValueAsString(view);
        assertThat(text).doesNotContainIgnoringCase("asha").doesNotContainIgnoringCase("owner@").doesNotContain("V1****67", "@", "₹", "7800", "590", "25700");
        web.open(login(OWNER), new HistoryController.Open(false));
        assertThat(web.everybody().getBody()).isNull();
        assertThat(db.sql("SELECT count(*) FROM access.access_log WHERE subject = 'performance page'").query(Integer.class).single()).isEqualTo(2);
    }

    @Test
    void a_study_needs_consent_enough_people_and_shows_no_single_person() {
        for (int p = 0; p < 11; p++) {
            List<Fill> rows = new ArrayList<>();
            for (int n = 0; n < 10; n++) {
                rows.add(fill(MON, null, "BUY", 65, 100, "" + (1000 + 2 * n), "A" + n, 1.0));
                rows.add(fill(MON, null, "SELL", 65, n < 4 ? 110 : 95, "" + (1001 + 2 * n), "B" + n, 1.0));
            }
            String who = "p" + p + "@example.com";
            intake.statement(of(who), page(UUID.randomUUID(), true, rows.toArray(Fill[]::new)));
            assertThat(see(who).consent()).as("nobody agrees by default").isFalse();
            if (p < 9) web.consent(login(who), new HistoryController.Consent(true));
        }
        assertThat(everybody.study()).isEqualTo(new PublicPerformance.Study(10, false, null, null, null));
        web.consent(login("p9@example.com"), new HistoryController.Consent(true));
        assertThat(everybody.study()).satisfies(s -> {
            assertThat(s.ready()).isTrue();
            assertThat(s.people()).isEqualTo(10);
            assertThat(s.medianWinRate()).isEqualTo(40);
        });
        web.consent(login("p9@example.com"), new HistoryController.Consent(false));
        assertThat(see("p9@example.com").consent()).isFalse();
        assertThat(everybody.study().ready()).as("taken back: out at once").isFalse();
        web.consent(login("p9@example.com"), new HistoryController.Consent(true));
        db.sql("INSERT INTO access.member (email, added_by, removed_at) VALUES ('p9@example.com', 'owner', now())").update();
        assertThat(everybody.study().ready()).as("a removed person is out").isFalse();
    }

    @Test
    void long_lists_come_in_pages_and_bad_input_takes_nothing() {
        List<Fill> rows = new ArrayList<>();
        for (int n = 0; n < 120; n++) rows.add(fill(MON, null, n % 2 == 0 ? "BUY" : "SELL", 65, 100, "" + (1000 + n), "O" + n, 1.0));
        intake.statement(of(ASHA), page(UUID.randomUUID(), true, rows.toArray(Fill[]::new)));
        var last = web.mine(login(ASHA), null, null, null, null, null, 2);
        assertThat(last).extracting(MyPerformance.View::trades, MyPerformance.View::pages).containsExactly(60, 2);
        assertThat(last.list()).hasSize(10);
        assertThat(web.mine(login(ASHA), null, FRI, null, null, null, 1).trades()).isZero();
        assertThatThrownBy(() -> intake.today(new HistoryImport.Owner(ASHA, "zerodha", "X1"), null, null, null)).hasMessageContaining("Only Angel One");
        assertThatThrownBy(() -> intake.statement(of(ASHA), page(UUID.randomUUID(), true, new Fill(MON, null, "NSE", "BUY", "X", 0, BigDecimal.ONE, "1", null, null)))).hasMessageContaining("not complete");
    }
}
