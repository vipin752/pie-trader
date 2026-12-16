package com.pietrader.integration;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.broker.BrokerAdapter;
import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelTokenService;
import com.pietrader.execution.*;
import com.pietrader.kafka.*;
import com.pietrader.marketdata.MarketStateBuilder;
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
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/**
 * From a Python signal to a closed paper trade through the real gateway classes.
 * Only the outside is replaced: Kafka, the broker, Redis (a map) and, except in
 * {@link #withTheRealRiskEngine}, the Risk Engine (a small HTTP server).
 */
class FullPipelineTest {

    private final ObjectMapper mapper = new ObjectMapper().configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false);
    private final BrokerAdapter broker = mock(BrokerAdapter.class);
    private final Map<String, String> store = new ConcurrentHashMap<>();
    private final Map<Object, Object> waiting = new ConcurrentHashMap<>();
    private final List<String> calls = Collections.synchronizedList(new ArrayList<>());
    private volatile String answer = "{\"allowed\":true,\"reasons\":[]}";
    private volatile int closeStatus = 200;

    private HttpServer engine;
    private MarketStateBuilder prices;
    private ModeManager mode;
    private TradingOrchestrator orchestrator;
    private PositionManager positions;
    private RiskEngineClient risk;
    private ExitEngine exits;
    private AnalyticsConsumer consumer;

    @BeforeEach
    void setUp() throws Exception {
        engine = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        engine.createContext("/", x -> {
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
        when(tokens.getTokenMap()).thenReturn(Map.of("near", contract(3), "far", contract(30), "old", contract(-1)));
        prices = new MarketStateBuilder(mock(MarketStateKafkaProducer.class), tokens);

        var sizing = new PositionSizingEngine(6, new MockEnvironment().withProperty("trading.lot-size.NIFTY", "65"));
        mode = new ModeManager("PAPER");
        var states = new TradeStateManager(redis, mapper);
        var stateMachine = mock(TradeStateMachine.class);
        risk = new RiskEngineClient(url, key, client, redis, mapper);
        positions = new PositionManager(states, new PositionEventProducer(kafka, mapper), redis, mapper, stateMachine, risk);
        var orders = new OrderManager(new BrokerOrderService(broker), new PaperTradeService(), sizing, prices, risk);
        ReflectionTestUtils.setField(orders, "slPercent", 10.0);
        ReflectionTestUtils.setField(orders, "riskReward", 3);
        var squareOff = new SquareOffService(positions, new BrokerOrderService(broker), new PaperTradeService(), mock(AlertProducer.class));
        exits = new ExitEngine(positions, squareOff, prices, mock(TradeJournalFacade.class));
        ReflectionTestUtils.setField(exits, "timeExitStr", "23:59:59");
        ReflectionTestUtils.setField(exits, "trailingActivatePct", 20.0);
        ReflectionTestUtils.setField(exits, "trailingLockPct", 10.0);
        orchestrator = new TradingOrchestrator(mode, new ExecutionGate(), orders, positions, exits,
            mock(TradeJournalFacade.class), mock(StatsService.class), stateMachine, squareOff);
        ReflectionTestUtils.setField(orchestrator, "minConfidence", 65);
        consumer = new AnalyticsConsumer(orchestrator, mock(TradeSignalService.class), states, redis, mapper,
            mock(BreakoutTriggerEngine.class), stateMachine);
    }

    private static AngelInstrument contract(int days) {
        var c = new AngelInstrument();
        c.setExpiry(LocalDate.now().plusDays(days).format(DateTimeFormatter.ofPattern("ddMMMyyyy", Locale.ENGLISH)).toUpperCase());
        return c;
    }

    private void price(String token, double ltp) {
        prices.onTick(Map.of("token", token, "symbol", "NIFTY", "strike", 23000, "optionType", "PE", "ltp", ltp));
    }

    private String force() {
        var r = orchestrator.forceExecute("NIFTY", "23000 PE", "BUY");
        return r.getErrorMessage() == null ? r.getStatus() : r.getErrorMessage();
    }

    private static String signal(int confidence, boolean ready) {
        return """
            {"market_context":{"symbol":"NIFTY","spot":23114.5,"session":{"is_market":true,"session":"MARKET"}},
             "auto_trade_decision":{"auto_trade_decision":{"action":"EXECUTE","option":"23000 PE","direction":"BUY_PE"}},
             "execution_layer":{"final_execution":{"execution_ready":%s}},"execution_timing":{"entry_signal":"EXECUTE"},
             "confidence":{"confidence_score":%d}}""".formatted(ready, confidence);
    }

    @Test
    void a_signal_is_priced_from_the_option_checked_and_its_loss_is_reported() {
        price("far", 120); price("old", 1); price("near", 50);
        consumer.consume(signal(80, true));

        assertThat(calls).hasSize(1);
        assertThat(calls.getFirst()).startsWith("/api/risk/decision key ")
            .contains("\"clientId\":\"owner@example.com\"", "\"qty\":390", "\"lotSize\":65", "\"entryPremium\":50.00",
                "\"stopPremium\":45.00", "\"targetPremium\":65.00", "\"expiry\":\"" + LocalDate.now().plusDays(3) + "\"");
        TradeState p = positions.getPosition("NIFTY");
        assertThat(p.getEntryPrice()).isEqualTo(50);
        assertThat(p.getQuantity()).isEqualTo(390);

        consumer.consume(signal(60, true)); // a second signal does not open a second position
        assertThat(calls).hasSize(1);

        price("near", 44);
        exits.runExitChecks();
        assertThat(positions.hasActivePosition("NIFTY")).isFalse();
        assertThat(calls.getLast()).contains("/trades/" + p.getTradeId() + "/close").contains("\"pnlInr\":-2340.00");
        assertThat(waiting).isEmpty();
        verifyNoInteractions(broker);
    }

    @Test
    void the_target_is_three_times_the_risk() {
        price("near", 50);
        consumer.consume(signal(70, true));
        price("near", 59.9); // the trailing stop starts at +20%
        exits.runExitChecks();
        assertThat(positions.hasActivePosition("NIFTY")).isTrue();
        assertThat(force()).contains("already open");
        price("near", 65);
        exits.runExitChecks();
        assertThat(calls.getLast()).contains("\"pnlInr\":5850.00");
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
    void no_order_without_a_live_price_a_good_signal_or_in_a_live_mode() {
        consumer.consume(signal(80, true));
        price("near", 50);
        consumer.consume(signal(80, false));
        consumer.consume(signal(60, true));
        assertThat(orchestrator.forceExecute("NIFTY", "23000 PE", "SELL").getErrorMessage()).contains("only buys");
        assertThat(orchestrator.forceExecute("NIFTY", "23050 PE", "BUY").getErrorMessage()).contains("No live price");
        for (String live : List.of("MANUAL", "SEMI_AUTO", "AUTO")) {
            mode.setMode(live);
            consumer.consume(signal(80, true));
            assertThat(force()).contains("locked");
        }
        assertThat(calls).isEmpty();
        verifyNoInteractions(broker);
    }

    /** Set PIE_TEST_RISK_URL and PIE_RISK_KEY to a running java/pie-risk-engine. */
    @Test
    @EnabledIfEnvironmentVariable(named = "PIE_TEST_RISK_URL", matches = ".+")
    void withTheRealRiskEngine() throws Exception {
        String url = System.getenv("PIE_TEST_RISK_URL"), key = System.getenv("PIE_RISK_KEY"), client = UUID.randomUUID().toString();
        wire(url, key, client);
        price("near", 50);
        assertThat(force()).contains("has not approved");
        try (var http = HttpClient.newHttpClient()) {
            http.send(HttpRequest.newBuilder(URI.create(url + "/api/risk/clients/" + client + "/approval")).header("X-Risk-Key", key)
                .header("Content-Type", "application/json").PUT(HttpRequest.BodyPublishers.ofString("{\"approvedInr\":30000}")).build(),
                HttpResponse.BodyHandlers.discarding());
        }
        consumer.consume(signal(80, true));
        assertThat(positions.hasActivePosition("NIFTY")).isTrue();
        assertThat(risk.today().openRiskInr()).isEqualTo(1950);
        price("near", 42); // falls through the 45 stop: 3,120 lost, past the 3,000 limit
        exits.runExitChecks();
        assertThat(risk.today().realisedInr()).isEqualTo(-3120);
        price("near", 50);
        assertThat(force()).contains("Daily loss limit of ₹3000 reached");
    }
}
