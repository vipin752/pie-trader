package com.pietrader.risk;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.Executors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.postgresql.PostgreSQLContainer;

/**
 * Runs on a real Postgres with the rules from application.yml. It starts its own
 * in Docker, or uses PIE_TEST_DB_URL (with PIE_TEST_DB_USER / _PASSWORD) if set.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = "PIE_RISK_KEY=" + RiskEngineIT.KEY)
class RiskEngineIT {
    static final String KEY = "test-key-test-key-test-key-test-key";
    private static final LocalDateTime TEN = LocalDateTime.of(2026, 12, 16, 10, 0);
    private static final int LOT = 65;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry r) {
        String url = System.getenv("PIE_TEST_DB_URL");
        if (url != null) {
            r.add("spring.datasource.url", () -> url);
            r.add("spring.datasource.username", () -> System.getenv("PIE_TEST_DB_USER"));
            r.add("spring.datasource.password", () -> System.getenv("PIE_TEST_DB_PASSWORD"));
            return;
        }
        var postgres = new PostgreSQLContainer("postgres:16-alpine");
        postgres.start();
        r.add("spring.datasource.url", postgres::getJdbcUrl);
        r.add("spring.datasource.username", postgres::getUsername);
        r.add("spring.datasource.password", postgres::getPassword);
    }

    @Autowired RiskEngineService engine;
    @Autowired RiskDecisionLogRepository decisions;
    @LocalServerPort int port;

    private static BigDecimal inr(double v) { return BigDecimal.valueOf(v); }

    private String client(double approved) {
        String id = UUID.randomUUID() + "@example.com";
        engine.setApproval(id, inr(approved), null, null, TEN);
        return id;
    }

    /** Entry 50, stop and target in points from it; 6 lots unless said otherwise. */
    private static TradeCandidate trade(String client, int lots, double stop, double target, LocalDateTime at) {
        return new TradeCandidate(UUID.randomUUID().toString(), client, "NIFTY", "26000 CE", lots * LOT, LOT,
            inr(50), inr(50 - stop), inr(50 + target), at.toLocalDate().plusDays(5), at);
    }

    private static TradeCandidate on(String index, String client, LocalDateTime at) {
        var c = good(client, at);
        return new TradeCandidate(c.tradeId(), client, index, c.symbol(), c.qty(), c.lotSize(), c.entryPremium(), c.stopPremium(), c.targetPremium(), c.expiry(), at);
    }

    private static TradeCandidate good(String client, LocalDateTime at) { return trade(client, 6, 5, 15, at); } // loses ₹1,950

    private void refused(TradeCandidate c, String reason) {
        RiskDecision d = engine.approve(c);
        assertThat(d.allowed()).isFalse();
        assertThat(d.reasons()).anyMatch(r -> r.contains(reason));
    }

    @Test
    void the_clients_own_choices_only_make_the_rules_tighter() {
        String id = client(300_000);
        assertThat(engine.today(id, TEN).orElseThrow().style()).isEqualTo(TradingStyle.FULL);
        engine.setApproval(id, inr(300_000), TradingStyle.SCALP, 1, TEN);
        refused(trade(id, 6, 5, 30, TEN), "scalping");
        assertThat(engine.approve(good(id, TEN)).allowed()).isTrue();
        refused(good(id, TEN.plusMinutes(5)), "1 trades already");

        engine.setApproval(id, inr(400_000), null, null, TEN); // only the amount
        var today = engine.today(id, TEN).orElseThrow();
        assertThat(today.style()).isEqualTo(TradingStyle.SCALP);
        assertThat(today.maxTrades()).isEqualTo(1);
        engine.setApproval(id, inr(400_000), TradingStyle.FULL, 20, TEN);
        assertThat(engine.today(id, TEN).orElseThrow().maxTrades()).as("never more than the platform allows").isEqualTo(3);
    }

    @Test
    void a_client_who_approved_nothing_cannot_trade() {
        refused(good("nobody@example.com", TEN), "has not approved");
    }

    @Test
    void a_good_trade_passes_once_and_every_decision_is_logged() {
        long before = decisions.count();
        var c = good(client(200_000), TEN);
        assertThat(engine.approve(c)).isEqualTo(new RiskDecision(true, java.util.List.of()));
        refused(c, "already sent");
        assertThat(decisions.count()).isEqualTo(before + 2);
    }

    @Test
    void a_preview_gives_the_same_answer_and_reserves_nothing() {
        String id = client(200_000);
        long before = decisions.count();
        var c = good(id, TEN);
        assertThat(engine.preview(c).allowed()).isTrue();
        assertThat(engine.preview(c).allowed()).isTrue();
        assertThat(decisions.count()).isEqualTo(before);
        assertThat(engine.today(id, TEN).orElseThrow().trades()).isZero();
        assertThat(engine.approve(c).allowed()).isTrue();
        assertThat(engine.preview(good(id, TEN.plusMinutes(5))).reasons()).anyMatch(r -> r.contains("This session already had"));
        assertThat(engine.preview(good("nobody@example.com", TEN)).reasons()).anyMatch(r -> r.contains("has not approved"));
    }

    @Test
    void an_open_trade_keeps_its_money_until_its_result_is_known() {
        String id = client(200_000);
        var c = good(id, TEN);
        engine.approve(c);
        assertThat(engine.reserved(id)).singleElement().satisfies(r -> {
            assertThat(r.tradeId()).isEqualTo(c.tradeId());
            assertThat(r.costInr()).isEqualByComparingTo(c.cost());
            assertThat(r.openedAt()).isEqualTo(TEN);
        });
        assertThat(engine.today(id, TEN).orElseThrow().inUseInr()).isEqualByComparingTo(c.cost());
        assertThat(engine.reserved(client(200_000))).as("another client").isEmpty();
        engine.close(c.tradeId(), BigDecimal.ZERO, BigDecimal.ZERO, TEN.plusMinutes(3));
        assertThat(engine.reserved(id)).isEmpty();
        assertThat(engine.today(id, TEN).orElseThrow().inUseInr()).isEqualByComparingTo("0");
    }

    @Test
    void below_one_to_three_there_is_no_trade() {
        refused(trade(client(200_000), 6, 5, 14.95, TEN), "below 1:3");
        assertThat(engine.approve(trade(client(200_000), 6, 5, 15, TEN)).allowed()).isTrue();
    }

    @Test
    void the_fewest_lots_depend_on_the_approved_amount() {
        String small = client(199_999);
        refused(trade(small, 2, 1, 3, TEN), "below the minimum of 3");
        assertThat(engine.approve(trade(small, 3, 1, 3, TEN)).allowed()).isTrue();
        assertThat(engine.today(small, TEN).orElseThrow().lots()).isEqualTo(3);
        assertThat(engine.today(client(200_000), TEN).orElseThrow().lots()).isEqualTo(6);
        refused(trade(client(200_000), 5, 1, 3, TEN), "below the minimum of 6");
        refused(trade(client(200_000), 11, 1, 3, TEN), "above the maximum of 10");
        var c = trade(client(200_000), 6, 1, 3, TEN);
        refused(new TradeCandidate("odd" + UUID.randomUUID(), c.clientId(), "NIFTY", "26000 CE", 400, LOT, c.entryPremium(),
            c.stopPremium(), c.targetPremium(), c.expiry(), TEN), "whole multiple");
    }

    private static TradeCandidate byHand(String client, int lots, String approval) {
        return new TradeCandidate(UUID.randomUUID().toString(), client, "NIFTY", "26000 CE", lots * LOT, LOT,
            inr(50), inr(48), inr(56), TEN.toLocalDate().plusDays(5), TEN, true, approval);
    }

    @Test
    void more_lots_than_usual_by_hand_need_the_clients_own_approval_for_exactly_that_order() {
        String id = client(200_000);
        refused(byHand(id, 7, null), "more than your usual 6, so this order needs your approval");
        refused(byHand(id, 17, null), "above the maximum of 10");
        refused(byHand(id, 17, "made-up"), "needs your approval");
        assertThat(engine.approveOrder("a-" + id, id, "NIFTY", "26000 CE", 17, inr(56_000), TEN.plusMinutes(2))).isTrue();
        refused(byHand(id, 16, "a-" + id), "needs your approval");            // another size
        refused(byHand(client(200_000), 17, "a-" + id), "needs your approval"); // another client
        assertThat(engine.approve(byHand(id, 17, "a-" + id)).allowed()).isTrue(); // costs 55,250, risks 2,210
        refused(byHand(id, 17, "a-" + id), "needs your approval");            // once only

        engine.approveOrder("cheap-" + id, id, "NIFTY", "26000 CE", 17, inr(55_000), TEN.plusMinutes(2));
        refused(byHand(id, 17, "cheap-" + id), "needs your approval");        // the price went up since
        engine.approveOrder("late-" + id, id, "NIFTY", "26000 CE", 17, inr(56_000), TEN);
        refused(byHand(id, 17, "late-" + id), "needs your approval");
        engine.approveOrder("huge-" + id, id, "NIFTY", "26000 CE", 26, inr(90_000), TEN.plusMinutes(2));
        refused(byHand(id, 26, "huge-" + id), "above the maximum of 25");
        assertThat(engine.approveOrder("x", "nobody", "NIFTY", "26000 CE", 17, inr(1), TEN)).isFalse();
    }

    @Test
    void an_approval_never_lifts_the_money_limits() {
        String id = client(50_000); // 5,000 a day
        engine.approveOrder("m-" + id, id, "NIFTY", "26000 CE", 20, inr(70_000), TEN.plusMinutes(2));
        refused(byHand(id, 20, "m-" + id), "only ₹50000 of the approved amount");
        String other = client(60_000);
        engine.approveOrder("d-" + other, other, "NIFTY", "26000 CE", 18, inr(60_000), TEN.plusMinutes(2));
        engine.approve(byHand(other, 3, null));
        refused(byHand(other, 18, "d-" + other), "of the approved amount is free");
    }

    @Test
    void no_entry_on_expiry_day_and_the_stop_must_be_below_entry() {
        var c = good(client(200_000), TEN);
        refused(new TradeCandidate("exp" + UUID.randomUUID(), c.clientId(), "NIFTY", "26000 CE", c.qty(), LOT, c.entryPremium(),
            c.stopPremium(), c.targetPremium(), TEN.toLocalDate(), TEN), "only a 1:10 trade is allowed");
        refused(trade(c.clientId(), 6, 0, 15, TEN), "stop must be below");
        refused(trade(c.clientId(), 6, -5, 15, TEN), "stop must be below");
    }

    @Test
    void a_one_to_ten_trade_needs_ten_lots_and_more_money_but_less_on_expiry_day() {
        var day = TEN.toLocalDate();
        refused(tenth(299_999, 10, day.plusDays(5)), "needs ₹300000 approved");
        refused(tenth(199_999, 10, day), "needs ₹200000 approved");
        refused(tenth(500_000, 9, day), "needs 10 lots");
        assertThat(engine.approve(tenth(300_000, 10, day.plusDays(5))).allowed()).isTrue();
        assertThat(engine.approve(tenth(200_000, 10, day)).allowed()).as("the only trade allowed on expiry day").isTrue();
        var today = engine.today(client(200_000), TEN).orElseThrow();
        assertThat(today.tenLotsFromInr()).isEqualByComparingTo("300000");
        assertThat(today.tenLotsFromOnExpiryInr()).isEqualByComparingTo("200000");
    }

    private TradeCandidate tenth(double approved, int lots, LocalDate expiry) {
        return new TradeCandidate(UUID.randomUUID().toString(), client(approved), "NIFTY", "26000 CE", lots * LOT, LOT,
            inr(50), inr(46), inr(90), expiry, TEN);
    }

    @Test
    void the_stop_may_risk_ten_percent_and_no_more() {
        String id = client(500_000);
        refused(trade(id, 6, 5.01, 15.03, TEN), "more than 10% of the option price");
        assertThat(engine.approve(trade(id, 6, 5, 15, TEN)).allowed()).isTrue();
    }

    @Test
    void entries_only_while_the_sessions_run() {
        var day = TEN.toLocalDate(); // a Wednesday
        for (LocalDateTime at : new LocalDateTime[]{day.atTime(9, 19, 59), day.atTime(10, 30), day.atTime(11, 29), day.atTime(13, 0), day.atTime(13, 29),
            day.atTime(15, 0), day.atTime(15, 9), day.atTime(2, 0), day.plusDays(3).atTime(10, 0), day.plusDays(4).atTime(10, 0)})
            refused(good(client(200_000), at), "in the sessions 09:20 to 10:30, 11:30 to 13:00, 13:30 to 15:00");
        for (LocalDateTime at : new LocalDateTime[]{day.atTime(9, 20), day.atTime(10, 29, 59), day.atTime(11, 30), day.atTime(13, 30), day.atTime(14, 59, 59), day.plusDays(5).atTime(10, 0)})
            assertThat(engine.approve(good(client(200_000), at)).allowed()).as(at.toString()).isTrue();
    }

    @Test
    void one_trade_per_index_in_a_session_even_after_it_closed() {
        String id = client(1_000_000);
        var first = good(id, TEN);
        assertThat(engine.approve(first).allowed()).isTrue();
        engine.close(first.tradeId(), inr(500), BigDecimal.ZERO, TEN.plusMinutes(5));
        refused(good(id, TEN.plusMinutes(10)), "This session already had its NIFTY trade");
        assertThat(engine.approve(on("BANKNIFTY", id, TEN.plusMinutes(10))).allowed()).isTrue();
        assertThat(engine.approve(good(id, TEN.plusHours(2))).allowed()).as("the next session").isTrue();
    }

    @Test
    void every_reason_is_given_at_once() {
        var c = new TradeCandidate("bad" + UUID.randomUUID(), client(1_000), "NIFTY", "26000 CE", 2 * LOT, LOT, inr(50), inr(30), inr(60),
            TEN.toLocalDate(), TEN.withHour(16));
        assertThat(engine.approve(c).reasons()).hasSize(7);
    }

    @Test
    void only_the_approved_amount_can_be_used() {
        String id = client(30_000);
        refused(new TradeCandidate("big" + UUID.randomUUID(), id, "NIFTY", "26000 CE", 6 * LOT, LOT, inr(80), inr(75), inr(95),
            LocalDate.of(2026, 12, 22), TEN), "only ₹30000 of the approved amount");
        assertThat(engine.approve(good(id, TEN)).allowed()).isTrue(); // costs 19,500
        refused(trade(id, 6, 1, 3, TEN), "only ₹10500 of the approved amount");
        assertThat(engine.setApproval(id, inr(19_000), null, null, TEN)).as("cannot drop below open trades").isNull();
    }

    @Test
    void open_trades_and_losses_share_one_daily_limit_across_indices() {
        String id = client(40_000); // 4,000 a day
        var first = good(id, TEN);
        assertThat(engine.approve(first).allowed()).isTrue();
        assertThat(engine.approve(on("FINNIFTY", id, TEN)).allowed()).isTrue();
        refused(on("SENSEX", id, TEN), "only ₹100 of today's ₹4000");

        engine.close(first.tradeId(), inr(-4_100), BigDecimal.ZERO, TEN.plusMinutes(5)); // slipped past its stop
        var other = new TradeCandidate(UUID.randomUUID().toString(), id, "BANKNIFTY", "55000 PE", 6 * 30, 30,
            inr(50), inr(49), inr(53), LocalDate.of(2026, 12, 29), TEN.plusHours(1));
        refused(other, "Daily loss limit of ₹4000 reached");
        assertThat(engine.approve(good(client(200_000), TEN)).allowed()).as("another client is not affected").isTrue();
    }

    @Test
    void a_lost_week_ends_on_monday() {
        String id = client(200_000); // 10,000 a day and a week
        for (int day = 0; day < 2; day++) { // Wednesday and Thursday
            var c = good(id, TEN.plusDays(day));
            assertThat(engine.approve(c).allowed()).isTrue();
            engine.close(c.tradeId(), inr(day == 0 ? -6_000 : -3_000), BigDecimal.ZERO, TEN.plusDays(day).plusMinutes(10));
        }
        var friday = TEN.plusDays(2);
        refused(good(id, friday), "only ₹1000 of this week's ₹10000");
        assertThat(engine.today(id, friday).orElseThrow().realisedInWeekInr()).isEqualByComparingTo("-9000");
        var small = trade(id, 6, 2, 6, friday); // loses ₹780
        assertThat(engine.approve(small).allowed()).isTrue();
        engine.close(small.tradeId(), inr(-1_100), BigDecimal.ZERO, friday.plusMinutes(10));
        refused(good(id, friday.plusHours(2)), "Weekly loss limit of ₹10000 reached. No more trades until Monday");
        assertThat(engine.approve(good(id, TEN.plusDays(5))).allowed()).as("Monday").isTrue();
    }

    @Test
    void the_loss_limits_count_charges() {
        String day = client(40_000); // 4,000 a day
        var lost = good(day, TEN);
        assertThat(engine.approve(lost).allowed()).isTrue();
        engine.close(lost.tradeId(), inr(-3_850), inr(150), TEN.plusMinutes(5));
        refused(good(day, TEN.plusHours(2)), "Daily loss limit of ₹4000 reached");
        assertThat(engine.today(day, TEN.plusHours(2)).orElseThrow().realisedInr()).isEqualByComparingTo("-4000");

        String week = client(200_000); // 10,000 a week
        for (int d = 0; d < 2; d++) {
            var c = good(week, TEN.plusDays(d));
            assertThat(engine.approve(c).allowed()).isTrue();
            engine.close(c.tradeId(), inr(-4_900), inr(100), TEN.plusDays(d).plusMinutes(10));
        }
        refused(good(week, TEN.plusDays(2)), "Weekly loss limit of ₹10000 reached");
    }

    @Test
    void a_trade_stopped_at_its_buying_price_costs_charges_but_is_not_a_loss_in_a_row() {
        String id = client(1_000_000);
        for (int i = 0; i < 2; i++) {
            var c = good(id, TEN.plusHours(2 * i));
            assertThat(engine.approve(c).allowed()).isTrue();
            engine.close(c.tradeId(), BigDecimal.ZERO, inr(150), TEN.plusHours(2 * i).plusMinutes(10));
        }
        var today = engine.today(id, TEN.plusMinutes(135)).orElseThrow();
        assertThat(today.realisedInr()).isEqualByComparingTo("-300");
        assertThat(today.coolingDownMinutes()).isEmpty();
        assertThat(engine.approve(good(id, TEN.plusHours(4))).allowed()).isTrue();
    }

    @Test
    void a_profit_does_not_raise_what_may_be_lost() {
        String id = client(40_000);
        var win = good(id, TEN);
        engine.approve(win);
        engine.close(win.tradeId(), inr(9_000), BigDecimal.ZERO, TEN.plusMinutes(5));
        refused(trade(id, 6, 11, 33, TEN.plusHours(1)), "only ₹4000 of today's ₹4000"); // would lose 4,290
    }

    @Test
    void two_losses_or_three_trades_end_the_day_and_tomorrow_starts_fresh() {
        String id = client(1_000_000);
        for (int i = 0; i < 2; i++) {
            var c = good(id, TEN.plusHours(2 * i));
            assertThat(engine.approve(c).allowed()).isTrue();
            engine.close(c.tradeId(), inr(-500), BigDecimal.ZERO, TEN.plusHours(2 * i).plusMinutes(10));
            if (i == 0) refused(good(id, TEN.plusMinutes(20)), "5 min left");
        }
        var unfilled = good(client(200_000), TEN);
        engine.approve(unfilled);
        engine.close(unfilled.tradeId(), BigDecimal.ZERO, BigDecimal.ZERO, TEN);
        refused(good(id, TEN.plusHours(4)), "2 losses in a row");
        var today = engine.today(id, TEN.plusMinutes(135)).orElseThrow();
        assertThat(today.realisedInr()).isEqualByComparingTo("-1000");
        assertThat(today.coolingDownMinutes()).containsExactly(java.util.Map.entry("NIFTY", 10L));
        assertThat(engine.today("nobody", TEN)).isEmpty();
        LocalDateTime tomorrow = TEN.plusDays(1);
        for (int i = 0; i < 3; i++) {
            var c = good(id, tomorrow.plusHours(2 * i));
            assertThat(engine.approve(c).allowed()).isTrue();
            engine.close(c.tradeId(), inr(100), BigDecimal.ZERO, tomorrow.plusHours(2 * i).plusMinutes(10));
        }
        refused(good(id, tomorrow.plusHours(4)), "3 trades already");
    }

    @Test
    void a_close_counts_once_and_on_its_own_day() {
        String id = client(200_000);
        var c = good(id, TEN);
        engine.approve(c);
        assertThat(engine.close(c.tradeId(), inr(-4_000), BigDecimal.ZERO, TEN.plusMinutes(1))).isEqualTo(RiskEngineService.CloseOutcome.APPLIED);
        assertThat(engine.close(c.tradeId(), inr(-4_000), BigDecimal.ZERO, TEN.plusDays(1))).isEqualTo(RiskEngineService.CloseOutcome.ALREADY_CLOSED);
        assertThat(engine.close("missing", inr(1), BigDecimal.ZERO, TEN)).isEqualTo(RiskEngineService.CloseOutcome.UNKNOWN_TRADE);
        assertThat(engine.approve(good(id, TEN.plusDays(1))).allowed()).isTrue();
    }

    @Test
    void orders_at_the_same_moment_cannot_share_the_same_money() throws Exception {
        String id = client(40_000); // room for two trades of 1,950
        try (var pool = Executors.newFixedThreadPool(8)) {
            var results = pool.invokeAll(IntStream.range(0, 8)
                .<Callable<RiskDecision>>mapToObj(i -> () -> engine.approve(on("INDEX" + i, id, TEN))).toList());
            long passed = 0;
            for (var r : results) if (r.get().allowed()) passed++;
            assertThat(passed).isEqualTo(2);
        }
    }

    @Test
    void over_http_the_key_is_required_and_bad_input_is_refused() throws Exception {
        String id = UUID.randomUUID() + "+x@example.com";
        String path = "/api/risk/clients/" + id.replace("+", "%2B").replace("@", "%40") + "/approval";
        assertThat(send("PUT", path, "{\"approvedInr\":30000}", null).statusCode()).isEqualTo(401);
        assertThat(send("PUT", path, "{\"approvedInr\":30000}", "wrong").statusCode()).isEqualTo(401);
        assertThat(send("PUT", path, "{\"approvedInr\":-1}", KEY).statusCode()).isEqualTo(400);
        assertThat(send("PUT", path, "{\"approvedInr\":30000}", KEY).body()).isEqualTo("{\"dailyLossLimitInr\":3000}");

        String order = """
            {"tradeId":"%s","clientId":"%s","underlying":"NIFTY","symbol":"26000 CE","qty":390,"lotSize":65,
             "entryPremium":50,"stopPremium":45,"targetPremium":%s,"expiry":"2026-12-22","now":"2026-12-16T10:00:00"}""";
        String tradeId = UUID.randomUUID().toString();
        assertThat(send("POST", "/api/risk/decision", order.formatted(tradeId, id, "null"), KEY).statusCode()).isEqualTo(400);
        assertThat(send("POST", "/api/risk/decision", order.formatted(tradeId, id, "65"), KEY).body())
            .isEqualTo("{\"allowed\":true,\"reasons\":[]}");
        String kept = path.replace("/approval", "/reserved");
        assertThat(send("GET", kept, null, null).statusCode()).isEqualTo(401);
        assertThat(send("GET", kept, null, KEY).body()).contains(tradeId);
        String close = "{\"pnlInr\":-100,\"closedAt\":\"2026-12-16T10:05:00\"}";
        assertThat(send("POST", "/api/risk/trades/" + tradeId + "/close", close, KEY).body()).as("a report without charges, kept from before the update").contains("APPLIED");
        assertThat(send("POST", "/api/risk/trades/" + tradeId + "/close", close.replace("}", ",\"chargesInr\":-5}"), KEY).statusCode()).isEqualTo(400);
        assertThat(send("POST", "/api/risk/trades/" + tradeId + "/close", close.replace("}", ",\"chargesInr\":5}"), KEY).body()).contains("ALREADY_CLOSED");
        assertThat(send("POST", "/api/risk/trades/none/close", close, KEY).statusCode()).isEqualTo(404);
        String approval = path.replace("/approval", "/order-approvals"), yes = "{\"approvalId\":\"" + tradeId + "\",\"underlying\":\"NIFTY\",\"symbol\":\"26000 CE\",\"lots\":%d,\"maxCostInr\":60000}";
        assertThat(send("POST", approval, yes.formatted(17), null).statusCode()).isEqualTo(401);
        assertThat(send("POST", approval, yes.formatted(0), KEY).statusCode()).isEqualTo(400);
        assertThat(send("POST", approval, yes.formatted(17), KEY).body()).contains("true");
        assertThat(send("GET", "/actuator/health", null, null).statusCode()).isEqualTo(200);
    }

    private HttpResponse<String> send(String method, String path, String body, String key) throws Exception {
        var request = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
            .method(method, body == null ? HttpRequest.BodyPublishers.noBody() : HttpRequest.BodyPublishers.ofString(body))
            .header("Content-Type", "application/json");
        if (key != null) request.header("X-Risk-Key", key);
        try (var http = HttpClient.newHttpClient()) {
            return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
        }
    }
}
