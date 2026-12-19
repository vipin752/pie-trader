package com.pietrader.integration;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.broker.BrokerAdapter;
import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelTokenService;
import com.pietrader.execution.*;
import com.pietrader.kafka.*;
import com.pietrader.broker.angel.AngelWebSocketClient;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder;
import com.pietrader.marketdata.WatchedIndices;
import com.pietrader.marketdata.kafka.MarketStateKafkaProducer;
import com.pietrader.risk.RiskEngineClient;
import com.pietrader.service.*;
import com.pietrader.state.*;
import com.pietrader.stats.StatsService;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.data.redis.core.*;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;

import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * From a Python trade plan to a closed paper trade through the real gateway classes.
 * Only the outside is replaced: Kafka, the broker, Redis (a map) and, except in
 * {@link #withTheRealRiskEngine}, the Risk Engine (a small HTTP server).
 */
class FullPipelineTest {

    private final ObjectMapper mapper = new com.pietrader.config.JacksonConfig().objectMapper();
    private final BrokerAdapter broker = mock(BrokerAdapter.class);
    private final TradeJournalFacade journal = mock(TradeJournalFacade.class);
    private final Map<String, String> store = new ConcurrentHashMap<>();
    private final Map<Object, Object> waiting = new ConcurrentHashMap<>();
    private final List<String> calls = Collections.synchronizedList(new ArrayList<>());
    private volatile String answer = "{\"allowed\":true,\"reasons\":[]}";
    private volatile int closeStatus = 200;
    private final PaperTradeService paper = spy(new PaperTradeService());

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private HttpServer engine;
    private MarketStateBuilder prices;
    private LiveStrikes strikes;
    /** What the engine says this client trades; 0: no amount approved. */
    private volatile int lots = 6;
    private volatile int approved = 250_000;
    private AngelWebSocketClient feed;
    private AlertProducer alerts;
    private com.pietrader.audit.AuditLog audit;
    private SquareOffService squareOff;
    private ModeManager mode;
    private TradingOrchestrator orchestrator;
    private PositionManager positions;
    private RiskEngineClient risk;
    private ExitEngine exits;
    private OrderManager orders;
    private TradePlanConsumer consumer;

    @BeforeEach
    void setUp() throws Exception {
        engine = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        engine.createContext("/", x -> {
            if (x.getRequestURI().getPath().endsWith("today")) {
                byte[] today = ("{\"lots\":" + lots + ",\"approvedInr\":" + approved + ",\"tenLotsFromInr\":300000,\"tenLotsFromOnExpiryInr\":200000}").getBytes();
                x.getResponseHeaders().add("Content-Type", "application/json");
                x.sendResponseHeaders(lots == 0 ? 404 : 200, today.length);
                x.getResponseBody().write(today);
                x.close();
                return;
            }
            calls.add(x.getRequestURI() + " " + x.getRequestHeaders().getFirst("X-Risk-Key") + " " + new String(x.getRequestBody().readAllBytes()));
            boolean decision = x.getRequestURI().getPath().endsWith("decision");
            byte[] body = (decision ? answer : "{}").getBytes();
            x.getResponseHeaders().add("Content-Type", "application/json");
            x.sendResponseHeaders(decision ? 200 : closeStatus, body.length);
            x.getResponseBody().write(body);
            x.close();
        });
        engine.start();
        wire("http://127.0.0.1:" + engine.getAddress().getPort(), "key", "Owner@Example.com ");
    }

    @AfterEach
    void stop() { engine.stop(0); }

    @SuppressWarnings("unchecked")
    private void wire(String url, String key, String client) {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ValueOperations<String, String> values = mock(ValueOperations.class);
        HashOperations<String, Object, Object> hashes = mock(HashOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        when(redis.opsForHash()).thenReturn(hashes);
        when(values.get(anyString())).thenAnswer(i -> store.get((String) i.getArgument(0)));
        doAnswer(i -> store.put(i.getArgument(0), i.getArgument(1))).when(values).set(anyString(), anyString());
        doAnswer(i -> store.put(i.getArgument(0), i.getArgument(1))).when(values).set(anyString(), anyString(), any(Duration.class));
        when(redis.delete(anyString())).thenAnswer(i -> store.remove((String) i.getArgument(0)) != null);
        when(redis.keys("position:*")).thenAnswer(i -> new HashSet<>(store.keySet().stream().filter(k -> k.startsWith("position:")).toList()));
        when(hashes.entries(anyString())).thenAnswer(i -> new HashMap<>(waiting));
        doAnswer(i -> waiting.put(i.getArgument(1), i.getArgument(2))).when(hashes).put(anyString(), any(), any());
        when(hashes.delete(anyString(), any())).thenAnswer(i -> waiting.remove(i.getArgument(1)) != null ? 1L : 0L);

        KafkaTemplate<String, String> kafka = mock(KafkaTemplate.class);
        AngelTokenService tokens = mock(AngelTokenService.class);
        when(tokens.getTokenInfo("near")).thenReturn(contract(3));
        when(tokens.getTokenInfo("far")).thenReturn(contract(30));
        when(tokens.getTokenInfo("today")).thenReturn(contract(0));
        // 23000 PE is listed for every expiry, 23050 PE only for the nearest one
        when(tokens.findOption("NIFTY", 23000, "PE", null)).thenReturn(Optional.of(contract(3)));
        when(tokens.findOption("NIFTY", 23000, "PE", LocalDate.now(INDIA).plusDays(3))).thenReturn(Optional.of(contract(3)));
        when(tokens.findOption("NIFTY", 23000, "PE", LocalDate.now(INDIA))).thenReturn(Optional.of(contract(0)));
        when(tokens.findOption("NIFTY", 23050, "PE", null)).thenReturn(Optional.of(listed("near2", 3)));
        when(tokens.getTokenInfo("near2")).thenReturn(listed("near2", 3));
        var indices = new WatchedIndices(new MockEnvironment().withProperty("angel.watch.symbols", "NIFTY").withProperty("trading.lot-size.NIFTY", "65"));
        feed = mock(AngelWebSocketClient.class);
        alerts = mock(AlertProducer.class);
        audit = mock(com.pietrader.audit.AuditLog.class);
        prices = new MarketStateBuilder(mock(MarketStateKafkaProducer.class), tokens, indices);

        strikes = new LiveStrikes(tokens, feed, prices, indices);

        var sizing = new PositionSizingEngine(new MockEnvironment().withProperty("trading.lot-size.NIFTY", "65"));
        mode = new ModeManager("PAPER", false);
        var states = new TradeStateManager(redis, mapper);
        var stateMachine = mock(TradeStateMachine.class);
        risk = new RiskEngineClient(url, key, client, redis, mapper);
        positions = new PositionManager(states, new PositionEventProducer(kafka, mapper), redis, mapper, stateMachine, risk);
        orders = new OrderManager(new BrokerOrderService(broker), new PaperTradeService(), sizing, strikes, risk);
        ReflectionTestUtils.setField(orders, "maxRiskPercent", 10.0);
        squareOff = new SquareOffService(positions, new BrokerOrderService(broker), paper, alerts,
            journal, sizing, strikes, audit);
        exits = new ExitEngine(positions, squareOff, strikes, alerts);
        ReflectionTestUtils.setField(exits, "timeExit", "23:59:59");
        orchestrator = new TradingOrchestrator(mode, orders, positions, journal, stateMachine, squareOff, audit);
        consumer = new TradePlanConsumer(orchestrator, audit);
    }

    private static AngelInstrument contract(int days) { return listed(days == 0 ? "today" : "near", days); }

    private static AngelInstrument listed(String token, int days) {
        var c = new AngelInstrument();
        c.setToken(token);
        c.setExpiryDate(LocalDate.now(INDIA).plusDays(days));
        return c;
    }

    private void price(String token, double ltp) {
        prices.onTick(Map.of("token", token, "symbol", "NIFTY", "strike", 23000, "optionType", "PE", "ltp", ltp));
    }

    private String force() {
        var r = orchestrator.forceExecute("NIFTY", "23000 PE", "BUY");
        return r.getErrorMessage() == null ? r.getStatus() : r.getErrorMessage();
    }

    private String planId;
    /** Days from today to the plan's expiry. */
    private int planExpiry = 3;

    /** Entry 50, stop 45: 1R is 5 rupees, 1,950 for 6 lots. */
    private String plan(int play) { return plan(play, 50, 45, 5); }

    private String plan(int play, double entry, double stop, int minutesLeft) {
        planId = UUID.randomUUID().toString();
        return """
            {"planId":"%s","symbol":"NIFTY","option":"23000 PE","expiry":"%s","entry":%s,"stop":%s,"play":%d,"score":75,"validUntil":"%s"}"""
            .formatted(planId, LocalDate.now(INDIA).plusDays(planExpiry), entry, stop, play, LocalDateTime.now(INDIA).plusMinutes(minutesLeft));
    }

    private TradeState at(double price) {
        price("near", price);
        exits.runExitChecks();
        return positions.getPosition("NIFTY");
    }

    private void closedWith(String reason, double pnl) {
        assertThat(positions.hasActivePosition("NIFTY")).isFalse();
        assertThat(calls.getLast()).contains("/trades/" + planId + "/close").contains("\"pnlInr\":" + String.format("%.2f", pnl)).containsPattern("\"chargesInr\":[1-9]");
        verify(journal).recordExit(eq("NIFTY"), anyDouble(), eq(reason), eq(pnl));
        assertThat(waiting).isEmpty();
        verifyNoInteractions(broker);
    }

    @Test
    void a_plan_is_priced_from_its_own_option_checked_and_its_loss_is_reported() {
        price("far", 120); price("today", 1); price("near", 50);
        consumer.consume(plan(3));
        assertThat(calls).hasSize(1);
        assertThat(calls.getFirst()).startsWith("/api/risk/decision key ").contains("\"tradeId\":\"" + planId,
            "\"clientId\":\"owner@example.com\"", "\"qty\":390", "\"entryPremium\":50.00", "\"stopPremium\":45.00",
            "\"targetPremium\":65.00", "\"expiry\":\"" + LocalDate.now(INDIA).plusDays(3) + "\"");
        String first = planId;
        consumer.consume(plan(3)); // a second plan does not open a second position
        assertThat(calls).hasSize(1);
        planId = first;
        at(44);
        closedWith("STOP_LOSS", -2340);
        // Bought 19,500, sold 17,160, two orders: the number the journal keeps.
        double charges = com.pietrader.execution.Charges.estimate(19_500, 17_160, 2);
        assertThat(calls.getLast()).contains("\"chargesInr\":" + String.format("%.2f", charges));
        verify(journal).recordCosts(any(), eq(charges));
    }

    @Test
    void play_1_to_3() {
        price("near", 50);
        consumer.consume(plan(3));
        assertThat(at(54.9).getSl()).isEqualTo(45);
        assertThat(at(55).getSl()).as("1:1 → stop at the buying price").isEqualTo(50);
        TradeState p = at(60);
        assertThat(p.getQuantity()).as("1:2 → 2 of 6 lots booked").isEqualTo(4 * 65);
        assertThat(p.getSl()).as("the stop stays at the buying price").isEqualTo(50);
        assertThat(p.getBookedPnl()).isEqualTo(1300);
        assertThat(at(64.9).getQuantity()).isEqualTo(4 * 65);
        at(65);
        closedWith("TARGET_1_TO_3", 1300 + 15 * 260);
    }

    @Test
    void after_1_to_1_the_trade_is_free_and_what_is_booked_stays_booked() {
        price("near", 50);
        consumer.consume(plan(3));
        at(55); at(50);
        closedWith("STOP_AT_ENTRY", 0);

        reset(journal);
        consumer.consume(plan(3)); // enters at 50 again
        at(61); // a jump past both steps does both
        assertThat(positions.getPosition("NIFTY").getSl()).isEqualTo(50);
        at(50);
        closedWith("STOP_AT_ENTRY", 11 * 130);
    }

    @Test
    void play_1_to_6_books_three_then_two_then_one_lot() {
        price("near", 50);
        consumer.consume(plan(6));
        assertThat(at(60).getQuantity()).as("nothing is booked at 1:2").isEqualTo(390);
        assertThat(at(65).getQuantity()).isEqualTo(3 * 65);
        assertThat(at(74.9).getQuantity()).isEqualTo(3 * 65);
        assertThat(at(75).getQuantity()).as("1:5 → two lots").isEqualTo(65);
        assertThat(at(75).getSl()).as("the stop stays at the buying price").isEqualTo(50);
        at(80);
        closedWith("TARGET_1_TO_6", 15 * 195 + 25 * 130 + 30 * 65);
    }

    @Test
    void play_1_to_10_has_ten_lots_and_books_three_five_one_one() {
        approved = 300_000;
        price("near", 50);
        consumer.consume(plan(10));
        assertThat(calls.getFirst()).contains("\"qty\":650", "\"targetPremium\":100.00");
        assertThat(at(55).getSl()).isEqualTo(50);
        assertThat(at(65).getQuantity()).as("1:3 → three lots").isEqualTo(7 * 65);
        assertThat(at(75).getQuantity()).as("1:5 → five lots").isEqualTo(2 * 65);
        assertThat(at(90).getQuantity()).as("1:8 → one lot").isEqualTo(65);
        assertThat(at(90).getSl()).isEqualTo(50);
        at(100);
        closedWith("TARGET_1_TO_10", 15 * 195 + 25 * 325 + 40 * 65 + 50 * 65);
    }

    @Test
    void by_hand_the_lots_and_the_approval_reach_the_risk_engine() {
        price("near", 50);
        var r = orchestrator.forceExecute("NIFTY", "23000 PE", "BUY", 17, "yes-1");
        assertThat(r.getStatus()).isEqualTo("PAPER");
        assertThat(calls.getFirst()).contains("\"qty\":1105", "\"manual\":true", "\"approvalId\":\"yes-1\"", "\"targetPremium\":65.00");
        at(60);
        assertThat(positions.getPosition("NIFTY").getQuantity()).as("five of 17 lots at 1:2").isEqualTo(12 * 65);
    }

    @Test
    void a_plan_never_takes_lots_or_an_approval_from_outside() {
        price("near", 50);
        consumer.consume(plan(3));
        assertThat(calls.getFirst()).contains("\"manual\":false", "\"approvalId\":\"\"", "\"qty\":390");
    }

    @Test
    void a_quote_shows_cost_and_risk_and_places_nothing() {
        price("near", 50);
        var q = orders.quote("NIFTY", "23000 PE", 17);
        assertThat(q).extracting("lots", "usualLots", "lotSize", "stop", "target", "cost", "risk").containsExactly(17, 6, 65, 45.0, 65.0, 55_250.0, 5_525.0);
        assertThat(orders.quote("NIFTY", "23000 PE", 0).lots()).isEqualTo(6);
        assertThat(calls).isEmpty();
        assertThat(positions.hasActivePosition("NIFTY")).isFalse();
        lots = 0;
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> orders.quote("NIFTY", "23000 PE", 17)).hasMessageContaining("no amount is approved");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> orders.quote("NIFTY", "99 PE", 17)).hasMessageContaining("not a listed option");
    }

    @Test
    void without_three_lakh_a_1_to_10_plan_is_traded_smaller() {
        price("near", 50);
        consumer.consume(plan(10)); // 2.5 lakh approved
        assertThat(calls.getFirst()).contains("\"qty\":390", "\"targetPremium\":80.00");
    }

    @Test
    void on_expiry_day_two_lakh_is_enough_for_1_to_10_and_less_is_refused_with_the_reason() {
        planExpiry = 0;
        price("today", 50);
        approved = 200_000;
        consumer.consume(plan(10));
        assertThat(calls.getFirst()).contains("\"qty\":650", "\"expiry\":\"" + LocalDate.now(INDIA) + "\"");
        assertThat(positions.hasActivePosition("NIFTY")).isTrue();
        assertThat(risk.size(10, true).refusal()).isNull();
        approved = 199_999;
        assertThat(risk.size(10, true).refusal()).isEqualTo("A 1:10 trade today needs ₹200,000 approved; you approved ₹199,999.");
        assertThat(risk.size(10, false)).isEqualTo(new RiskEngineClient.Size(6, 6, null));
    }

    @Test
    void a_smaller_amount_trades_three_lots_and_always_1_to_3() {
        lots = 3;
        price("near", 50);
        consumer.consume(plan(10));
        assertThat(calls.getFirst()).contains("\"qty\":195", "\"targetPremium\":65.00");
        assertThat(at(55).getSl()).isEqualTo(50);
        assertThat(at(60).getQuantity()).as("one of three lots at 1:2").isEqualTo(2 * 65);
        at(65);
        closedWith("TARGET_1_TO_3", 10 * 65 + 15 * 130);
    }

    @Test
    void without_an_approved_amount_the_engine_still_decides() {
        lots = 0;
        answer = "{\"allowed\":false,\"reasons\":[\"This client has not approved an amount for PIE Trader to use.\"]}";
        price("near", 50);
        consumer.consume(plan(3));
        assertThat(calls.getFirst()).contains("\"qty\":195");
        assertThat(positions.hasActivePosition("NIFTY")).isFalse();
    }

    private void structure(String side, int secondsAgo) {
        new TradeStructureConsumer(exits).consume("{\"symbol\":\"NIFTY\",\"side\":\"" + side + "\",\"at\":\"" + LocalDateTime.now(INDIA).minusSeconds(secondsAgo) + "\"}");
    }

    @Test
    void after_half_a_three_minute_close_beyond_the_last_swing_ends_the_trade() {
        price("near", 50);
        consumer.consume(plan(6)); // a put
        at(64);
        structure("PE", 2);
        assertThat(at(75).getQuantity()).as("before half is booked the chart does not close it").isEqualTo(65);
        structure("CE", 2);
        structure("PE", 90);
        structure("", 2);
        assertThat(positions.hasActivePosition("NIFTY")).as("other side, old, broken").isTrue();
        at(68);
        structure("PE", 2);
        closedWith("LOWER_HIGH_BROKEN", 25 * 195 + 25 * 130 + 18 * 65);

        reset(journal);
        price("near", 50);
        consumer.consume(plan(3));
        at(61);
        structure("PE", 2);
        assertThat(positions.hasActivePosition("NIFTY")).as("1:3 keeps its own rules").isTrue();
    }

    @Test
    void one_part_is_always_left_for_the_target() {
        assertThat(PlayBook.steps(6, 6)).extracting(PlayBook.Step::lots).containsExactly(0, 3, 2);
        assertThat(PlayBook.steps(10, 10)).extracting(PlayBook.Step::label).containsExactly("1:1", "1:3", "1:5", "1:8");
        for (int play : List.of(3, 6, 10))
            for (int n = play; n <= 20; n++)
                assertThat(PlayBook.steps(play, n).stream().mapToInt(PlayBook.Step::lots).sum()).isBetween(1, n - 1);
    }

    @Test
    void the_day_end_closes_everything_even_without_a_price() {
        price("near", 50);
        consumer.consume(plan(3));
        at(52);
        ReflectionTestUtils.setField(exits, "timeExit", "00:00");
        ReflectionTestUtils.setField(prices, "tickCache", new ConcurrentHashMap<>());
        exits.runExitChecks();
        closedWith("DAY_END", 780);
    }

    @Test
    void plans_that_are_old_chased_too_risky_or_broken_are_not_traded() {
        price("near", 50);
        consumer.consume(plan(3, 50, 45, -1));
        consumer.consume(plan(3, 48, 44, 5));      // 50 is more than a quarter of the risk above 48
        consumer.consume(plan(3, 51.3, 46.3, 5));  // … or below 51.30: that price is on its way to the stop
        consumer.consume(plan(3, 50, 49.99, 5).replace("\"entry\":50.0", "\"entry\":55.0"));
        consumer.consume(plan(3).replace("\"entry\":50.0", "\"entry\":\"NaN\""));
        consumer.consume(plan(3).replace("\"stop\":45.0", "\"stop\":\"NaN\""));
        consumer.consume(plan(3).replace("\"entry\":50.0", "\"entry\":\"Infinity\""));
        consumer.consume(plan(3, 50, 0, 5));
        consumer.consume(plan(3, 50, -5, 5));
        consumer.consume(plan(3, 50, 50, 5));
        consumer.consume(plan(3, 50, 55, 5));
        consumer.consume(plan(3).replaceAll("\"expiry\":\"[^\"]*\",", ""));
        consumer.consume(plan(3).replaceAll("\"validUntil\":\"[^\"]*\"", "\"validUntil\":null"));
        consumer.consume(plan(3).replace("23000 PE", "23000"));
        consumer.consume(plan(3).replace("23000 PE", "PE"));
        consumer.consume(plan(3).replace("\"NIFTY\"", "\"BANKNIFTY\""));
        consumer.consume(plan(3, 50, 44.9, 5));    // 10.2% of the price
        consumer.consume(plan(4));
        consumer.consume(plan(3).replace("\"stop\":45.0,", ""));
        consumer.consume("not json");
        assertThat(calls).isEmpty();
        assertThat(positions.getActiveSymbols()).isEmpty();
    }

    @Test
    void nothing_opens_when_the_engine_refuses_is_down_or_is_not_set_up() {
        price("near", 50);
        answer = "{\"allowed\":false,\"reasons\":[\"Daily loss limit reached.\"]}";
        assertThat(force()).isEqualTo("Daily loss limit reached.");
        engine.stop(0);
        assertThat(force()).contains("could not be reached");
        assertThat(waiting).as("what a lost approval reserved is freed later").hasSize(1);
        wire("http://127.0.0.1:1", "", "");
        price("near", 50);
        assertThat(force()).contains("not set up");
        assertThat(positions.getActiveSymbols()).isEmpty();
    }

    @Test
    void an_unreported_result_blocks_new_trades_until_the_engine_has_it() {
        price("near", 50);
        assertThat(force()).isEqualTo("PAPER");
        closeStatus = 500;
        assertThat(orchestrator.squareOff("NIFTY").getStatus()).isEqualTo("PAPER");
        assertThat(waiting).hasSize(1);
        assertThat(force()).contains("has not reached");
        closeStatus = 200;
        assertThat(force()).isEqualTo("PAPER");
        assertThat(waiting).isEmpty();
    }

    @Test
    void no_order_without_a_live_price_or_in_a_live_mode() {
        consumer.consume(plan(3));
        price("near", 50);
        assertThat(orchestrator.forceExecute("NIFTY", "23000 PE", "SELL").getErrorMessage()).contains("only buys");
        assertThat(orchestrator.forceExecute("NIFTY", "23050 PE", "BUY").getErrorMessage()).contains("No live price");
        assertThat(orchestrator.forceExecute("NIFTY", "23025 PE", "BUY").getErrorMessage()).contains("not a listed option");
        assertThat(orchestrator.forceExecute("NIFTY", "junk", "BUY").getErrorMessage()).contains("not a listed option");
        assertThat(orchestrator.forceExecute("DAX", "23000 PE", "BUY").getErrorMessage()).contains("not one of the followed");
        assertThat(prices.liveOption("NIFTY", "23000PE", null)).isEqualTo(prices.liveOption("NIFTY", "23000 PE", null)).isPresent();
        // The mode cannot be set while live is locked; here it is, and the order must be refused all the same.
        org.springframework.test.util.ReflectionTestUtils.setField(mode, "liveEnabled", true);
        for (String live : List.of("MANUAL", "SEMI_AUTO", "AUTO")) {
            mode.setMode(com.pietrader.execution.model.TradeMode.valueOf(live));
            consumer.consume(plan(3));
            assertThat(force()).contains("locked");
        }
        assertThat(calls).isEmpty();
        verifyNoInteractions(broker);
    }

    @Test
    void a_strike_nobody_followed_is_added_and_traded_at_its_first_price() {
        when(feed.isConnected()).thenReturn(true);
        doAnswer(i -> {
            if (((List<?>) i.getArgument(0)).contains("near2"))
                Thread.ofVirtual().start(() -> {
                    try { Thread.sleep(200); } catch (InterruptedException ignored) { }
                    prices.onTick(Map.of("token", "near2", "symbol", "NIFTY", "strike", 23050, "optionType", "PE", "ltp", 80));
                });
            return null;
        }).when(feed).add(anyList());

        var r = orchestrator.forceExecute("nifty", "23050PE", "BUY");
        assertThat(r.getStatus()).isEqualTo("PAPER");
        assertThat(r.getPrice()).isEqualTo(80);
        assertThat(positions.getPosition("NIFTY").getSl()).isEqualTo(72);
    }

    @Test
    void no_order_when_buy_and_sell_price_are_far_apart() {
        prices.onTick(Map.of("token", "near", "symbol", "NIFTY", "strike", 23000, "optionType", "PE", "ltp", 50, "bid", 49, "ask", 51));
        assertThat(force()).contains("too wide: 4.0%");
        prices.onTick(Map.of("token", "near", "symbol", "NIFTY", "strike", 23000, "optionType", "PE", "ltp", 50, "bid", 49.5, "ask", 50.5));
        assertThat(force()).isEqualTo("PAPER");
    }

    private void quote(double ltp, double bid, double ask) {
        prices.onTick(Map.of("token", "near", "symbol", "NIFTY", "strike", 23000, "optionType", "PE", "ltp", ltp, "bid", bid, "ask", ask));
    }

    @Test
    void paper_buys_at_the_asking_price_and_sells_at_the_bid() {
        quote(50, 49.8, 50.2);
        consumer.consume(plan(3));
        TradeState p = positions.getPosition("NIFTY");
        assertThat(p.getEntryPrice()).isEqualTo(50.2);
        assertThat(p.getSl()).isEqualTo(45);
        assertThat(p.getTarget()).as("the plan's levels stay").isEqualTo(65);
        quote(44.9, 44.7, 45.1);
        exits.runExitChecks();
        closedWith("STOP_LOSS", Math.round((44.7 - 50.2) * 390 * 100) / 100.0);
    }

    @Test
    void a_refused_sale_leaves_everything_as_it_was_and_is_tried_again() {
        var refused = com.pietrader.broker.model.OrderResponse.builder().status("FAILED").errorMessage("rejected").build();
        price("near", 50);
        consumer.consume(plan(3));
        at(55);
        doReturn(refused).when(paper).squareOff(any(), any(), anyInt(), anyDouble());
        TradeState p = at(60);
        assertThat(p.getQuantity()).as("1:2 not booked").isEqualTo(390);
        assertThat(p.getBookedPnl()).isZero();
        assertThat(p.getStepsDone()).isEqualTo(1);
        verify(alerts).critical(eq("BOOKING_FAILED"), contains("rejected"));
        at(49);                                                     // through the stop, and that sale is refused too
        assertThat(positions.hasActivePosition("NIFTY")).as("still ours, so still watched").isTrue();
        verify(alerts).critical(eq("SQUAREOFF_FAILED"), contains("rejected"));
        verify(journal, never()).recordExit(any(), anyDouble(), any(), anyDouble());
        doCallRealMethod().when(paper).squareOff(any(), any(), anyInt(), anyDouble());
        at(49);
        closedWith("STOP_AT_ENTRY", -390);
    }

    @Test
    void the_target_and_the_chart_at_the_same_moment_sell_once() {
        price("near", 50);
        consumer.consume(plan(6));
        at(65); at(75);
        at(80);
        exits.onStructureBreak("NIFTY", "PE");
        closedWith("TARGET_1_TO_6", 15 * 195 + 25 * 130 + 30 * 65);
        verify(journal, times(1)).recordExit(any(), anyDouble(), any(), anyDouble());
    }

    @Test
    void a_second_entry_cannot_average_a_losing_one() {
        price("near", 50);
        assertThat(force()).isEqualTo("PAPER");
        at(47);
        assertThat(force()).contains("already open");
        assertThat(orchestrator.forceExecute("NIFTY", "23050 PE", "BUY").getErrorMessage()).contains("already open");
        assertThat(positions.getPosition("NIFTY").getQuantity()).isEqualTo(390);
    }

    @Test
    void a_gap_through_the_stop_is_sold_at_the_real_price_and_a_gap_over_the_target_too() {
        price("near", 50);
        consumer.consume(plan(3));
        at(30);
        closedWith("STOP_LOSS", -20 * 390);
        reset(journal);
        price("near", 50);
        approved = 300_000;
        consumer.consume(plan(10));
        at(130);
        closedWith("TARGET_1_TO_10", 80 * 650);
    }

    @Test
    void a_position_left_from_an_earlier_day_is_closed_at_its_first_price() {
        price("near", 50);
        consumer.consume(plan(3));
        TradeState p = positions.getPosition("NIFTY");
        p.setEntryTime(System.currentTimeMillis() - Duration.ofDays(1).toMillis());
        positions.save(p);
        ReflectionTestUtils.setField(prices, "tickCache", new ConcurrentHashMap<>());
        exits.runExitChecks();
        assertThat(positions.hasActivePosition("NIFTY")).as("no price yet").isTrue();
        verify(feed, atLeastOnce()).add(List.of("near")); // after a restart nobody else follows its strike
        at(56);
        closedWith("LEFT_FROM_EARLIER_DAY", 6 * 390);
    }

    @Test
    void an_open_position_without_a_price_raises_an_alarm_once_a_minute() {
        price("near", 50);
        consumer.consume(plan(3));
        ReflectionTestUtils.setField(prices, "tickCache", new ConcurrentHashMap<>());
        exits.runExitChecks();
        verifyNoInteractions(alerts);
        @SuppressWarnings("unchecked")
        var blind = (Map<String, Long>) ReflectionTestUtils.getField(exits, "blind");
        ReflectionTestUtils.setField(exits, "marketOpen", java.time.LocalTime.MIN);
        blind.put("NIFTY", System.currentTimeMillis() - 61_000);
        exits.runExitChecks();
        exits.runExitChecks();
        verify(alerts, times(1)).critical(eq("NO_PRICE"), contains("23000 PE"));
        assertThat(positions.hasActivePosition("NIFTY")).isTrue();
    }

    @Test
    void prices_and_a_manual_close_at_the_same_moment_sell_it_once() throws Exception {
        for (int round = 0; round < 60; round++) {
            price("near", 50);
            consumer.consume(plan(3));
            var go = new java.util.concurrent.CountDownLatch(1);
            var threads = new ArrayList<Thread>();
            for (int n = 0; n < 3; n++)
                threads.add(Thread.ofPlatform().start(() -> { await(go); for (int k = 0; k < 20; k++) exits.runExitChecks(); }));
            for (int n = 0; n < 2; n++)
                threads.add(Thread.ofPlatform().start(() -> { await(go); orchestrator.squareOff("NIFTY"); }));
            go.countDown();
            for (Thread t : threads) t.join();
            assertThat(positions.hasActivePosition("NIFTY")).as("it must not come back").isFalse();
        }
        verify(journal, times(60)).recordExit(eq("NIFTY"), anyDouble(), eq("MANUAL_SQUAREOFF"), anyDouble());
    }

    private static void await(java.util.concurrent.CountDownLatch latch) {
        try { latch.await(); } catch (InterruptedException e) { throw new IllegalStateException(e); }
    }

    /** The same file is checked by tests/test_live.py, so Java and Python cannot drift apart. */
    @Test
    void the_plays_are_the_ones_python_measures() throws Exception {
        var file = mapper.readTree(java.nio.file.Path.of("../../contracts/plays.json").toFile());
        assertThat(file.path("plays").size()).isEqualTo(3);
        for (var size : file.path("plays").properties())
            for (var one : size.getValue().properties()) {
                int play = Integer.parseInt(one.getKey()), lots = Integer.parseInt(size.getKey());
                var expected = one.getValue();
                var steps = PlayBook.steps(play, lots);
                assertThat(expected).hasSize(steps.size() + 1); // and the target
                for (int i = 0; i < steps.size(); i++) {
                    assertThat(steps.get(i).atR()).isEqualTo(expected.get(i).get(0).asDouble());
                    assertThat(steps.get(i).lots()).isEqualTo(expected.get(i).get(1).asInt());
                    assertThat(steps.get(i).stopR()).isEqualTo(expected.get(i).get(2).asInt());
                }
                assertThat(expected.get(steps.size()).get(0).asInt()).isEqualTo(play);
            }
        assertThat(PlayBook.playFor(10, 3)).isEqualTo(3);
        assertThat(PlayBook.playFor(10, 6)).isEqualTo(6);
        assertThat(PlayBook.playFor(10, 10)).isEqualTo(10);
        assertThat(PlayBook.playFor(3, 10)).isEqualTo(3);
    }

    @Test
    @EnabledIfEnvironmentVariable(named = "PIE_TEST_RISK_URL", matches = ".+")
    void theRealRiskEngineWantsAnApprovalForMoreLotsByHand() throws Exception {
        String url = System.getenv("PIE_TEST_RISK_URL"), key = System.getenv("PIE_RISK_KEY"), client = UUID.randomUUID().toString();
        approved(200_000);
        wire(url, key, client);
        LocalDate day = LocalDate.now(INDIA);
        org.junit.jupiter.api.Assumptions.assumeTrue(day.getDayOfWeek().getValue() < 6, "the engine refuses weekends");
        try (var http = HttpClient.newHttpClient()) {
            java.util.function.BiFunction<String, String, Integer> send = (path, body) -> {
                try {
                    return http.send(HttpRequest.newBuilder(URI.create(url + "/api/risk/clients/" + client + path)).header("X-Risk-Key", key)
                        .header("Content-Type", "application/json").method(path.equals("/approval") ? "PUT" : "POST", HttpRequest.BodyPublishers.ofString(body)).build(),
                        HttpResponse.BodyHandlers.discarding()).statusCode();
                } catch (Exception e) { throw new IllegalStateException(e); }
            };
            assertThat(send.apply("/approval", "{\"approvedInr\":200000}")).isEqualTo(200);
            clock(day.atTime(10, 0));
            price("near", 50);
            assertThat(orchestrator.forceExecute("NIFTY", "23000 PE", "BUY", 17, null).getErrorMessage()).contains("needs your approval");
            assertThat(send.apply("/order-approvals", "{\"approvalId\":\"" + client + "\",\"underlying\":\"NIFTY\",\"symbol\":\"23000 PE\",\"lots\":17,\"maxCostInr\":56000}")).isEqualTo(200);
            var order = orchestrator.forceExecute("NIFTY", "23000 PE", "BUY", 17, client);
            assertThat(order.getStatus()).as(String.valueOf(order.getErrorMessage())).isEqualTo("PAPER");
        }
    }

    /** Set PIE_TEST_RISK_URL and PIE_RISK_KEY to a running java/pie-risk-engine. */
    @Test
    @EnabledIfEnvironmentVariable(named = "PIE_TEST_RISK_URL", matches = ".+")
    void withTheRealRiskEngine() throws Exception {
        String url = System.getenv("PIE_TEST_RISK_URL"), key = System.getenv("PIE_RISK_KEY"), client = UUID.randomUUID().toString();
        wire(url, key, client);
        var ten = LocalDateTime.of(LocalDate.now(INDIA), java.time.LocalTime.of(10, 0));
        org.junit.jupiter.api.Assumptions.assumeTrue(ten.getDayOfWeek().getValue() < 6, "the engine refuses weekends");
        clock(ten);
        price("near", 50);
        assertThat(force()).contains("has not approved");
        try (var http = HttpClient.newHttpClient()) {
            http.send(HttpRequest.newBuilder(URI.create(url + "/api/risk/clients/" + client + "/approval")).header("X-Risk-Key", key)
                .header("Content-Type", "application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"approvedInr\":30000}")).build(),
                HttpResponse.BodyHandlers.discarding());
        }
        consumer.consume(plan(3));
        assertThat(positions.hasActivePosition("NIFTY")).isTrue();
        assertThat(risk.today().openRiskInr()).as("three lots on 30,000").isEqualTo(975);
        price("near", 34); // falls through the 45 stop: 3,120 lost, past the 3,000 limit
        exits.runExitChecks();
        assertThat(risk.today().realisedInr()).as("3,120 and its charges").isEqualTo(-3120 - com.pietrader.execution.Charges.estimate(9_750, 6_630, 2));
        price("near", 50);
        assertThat(force()).contains("Daily loss limit of ₹3000 reached");
    }

    private void clock(LocalDateTime at) {
        ReflectionTestUtils.setField(risk, "clock", java.time.Clock.fixed(at.atZone(INDIA).toInstant(), INDIA));
    }

    /** Every refusal of the real engine, seen from the order path. */
    @Test
    @EnabledIfEnvironmentVariable(named = "PIE_TEST_RISK_URL", matches = ".+")
    void theRealRiskEngineStopsEveryBadCase() throws Exception {
        LocalDate day = LocalDate.now(INDIA);
        while (day.getDayOfWeek().getValue() > 5) day = day.minusDays(1);
        record Case(double approved, int hour, int minute, int dayOffset, double price, String why) {}
        LocalDate saturday = day.with(java.time.DayOfWeek.SATURDAY);
        for (Case c : List.of(
            new Case(500_000, 9, 19, 0, 50, "New trades only"), new Case(500_000, 15, 0, 0, 50, "New trades only"), new Case(500_000, 15, 9, 0, 50, "New trades only"),
            new Case(500_000, 10, 0, 1, 50, "New trades only"),
            new Case(9_000, 10, 0, 0, 50, "of the approved amount is free"),
            new Case(90_000, 10, 0, 0, 470, "of the approved amount is free"),
            new Case(100_000, 10, 0, 0, 260, "limit is left"))) {   // three lots: ₹5,070 at risk, ₹5,000 a day allowed
            approved(c.approved());
            clock((c.dayOffset() == 0 ? day : saturday).atTime(c.hour(), c.minute()));
            price("near", c.price());
            assertThat(force()).as(c.toString()).contains(c.why());
            assertThat(positions.getActiveSymbols()).isEmpty();
        }
        approved(500_000);
        clock(day.atTime(14, 59));
        price("near", 50);
        assertThat(force()).as("the last minute of the last session").isEqualTo("PAPER");
        at(44);
        clock(day.atTime(14, 59, 30));
        price("near", 50);
        assertThat(force()).contains("Cooling down after a loss on NIFTY");

        approved(500_000);
        for (int n = 0; n < 2; n++) {
            clock(day.atTime(10 + 2 * n, 0)); // a new session each time
            price("near", 50);
            assertThat(force()).isEqualTo("PAPER");
            at(44);
        }
        clock(day.atTime(14, 0));
        price("near", 50);
        assertThat(force()).contains("2 losses in a row");

        approved(500_000);
        for (int n = 0; n < 3; n++) {
            clock(day.atTime(10 + 2 * n, 0)); // a new session each time
            price("near", 50);
            assertThat(force()).isEqualTo("PAPER");
            at(65);
        }
        clock(day.atTime(14, 30));
        price("near", 50);
        assertThat(force()).contains("3 trades already");
    }

    /** A new client of the real engine with this approved amount. */
    private void approved(double amount) throws Exception {
        String url = System.getenv("PIE_TEST_RISK_URL"), key = System.getenv("PIE_RISK_KEY"), client = UUID.randomUUID().toString();
        store.clear();
        wire(url, key, client);
        try (var http = HttpClient.newHttpClient()) {
            assertThat(http.send(HttpRequest.newBuilder(URI.create(url + "/api/risk/clients/" + client + "/approval")).header("X-Risk-Key", key)
                .header("Content-Type", "application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"approvedInr\":" + (long) amount + "}")).build(),
                HttpResponse.BodyHandlers.discarding()).statusCode()).isEqualTo(200);
        }
    }
}
