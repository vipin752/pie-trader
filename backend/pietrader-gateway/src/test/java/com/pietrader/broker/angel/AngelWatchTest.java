package com.pietrader.broker.angel;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder;
import com.pietrader.marketdata.WatchedIndices;
import com.pietrader.marketdata.WatchedIndicesTest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.*;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

/** What a login subscribes to, from a contract list laid out like Angel One's. */
class AngelWatchTest {

    private final ObjectMapper json = new ObjectMapper();
    private final AngelRestClient angel = mock(AngelRestClient.class);
    private final AngelWebSocketClient feed = mock(AngelWebSocketClient.class);
    private final MarketStateBuilder live = mock(MarketStateBuilder.class);
    private LiveStrikes strikes;
    private final AngelHistoryService history = mock(AngelHistoryService.class);
    private final AngelTokenService tokens = new AngelTokenService();
    private final Map<String, Double> prices = new HashMap<>(Map.of("Nifty 50", 26137.4, "Nifty Bank", 57651.0, "Nifty Fin Service", 26574.9, "NIFTY MID SELECT", 13062.6, "SENSEX", 80149.0));
    private final List<JsonNode> asked = new ArrayList<>();
    private AngelStartupRunner runner;

    @BeforeEach
    void setUp(@TempDir Path dir) throws Exception {
        List<Map<String, Object>> rows = new ArrayList<>();
        rows.add(index("99926017", "INDIA VIX", "NSE"));
        contracts(rows, "NIFTY", "99926000", "NSE", "NFO", 26150, 50);
        contracts(rows, "BANKNIFTY", "99926009", "NSE", "NFO", 57700, 100);
        contracts(rows, "FINNIFTY", "99926037", "NSE", "NFO", 26550, 50);
        contracts(rows, "MIDCPNIFTY", "99926074", "NSE", "NFO", 13075, 25);
        contracts(rows, "SENSEX", "99919000", "BSE", "BFO", 80100, 100);
        contracts(rows, "BANKEX", "99919012", "BSE", "BFO", 64900, 100); // not followed
        Path list = dir.resolve("contracts.json");
        Files.writeString(list, json.writeValueAsString(rows));
        ReflectionTestUtils.setField(tokens, "contractMasterUrl", list.toUri().toString());

        when(angel.post(anyString(), anyString())).thenAnswer(i -> {
            JsonNode q = json.readTree((String) i.getArgument(1));
            asked.add(q);
            Double price = prices.get(q.path("tradingsymbol").asText());
            return price == null ? null : json.readTree("{\"data\":{\"ltp\":" + price + "}}");
        });
        var session = mock(AngelSessionManager.class);
        when(session.getFeedToken()).thenReturn("F");
        var indices = new WatchedIndices(WatchedIndicesTest.shipped());
        strikes = new LiveStrikes(tokens, feed, live, indices);
        runner = new AngelStartupRunner(session, tokens, feed, angel, history, indices, strikes);
    }

    private static final Map<String, String> ANGEL_NAMES = Map.of("NIFTY", "Nifty 50", "BANKNIFTY", "Nifty Bank", "FINNIFTY", "Nifty Fin Service", "MIDCPNIFTY", "NIFTY MID SELECT");

    private static Map<String, Object> index(String token, String name, String exchange) {
        return Map.of("token", token, "symbol", ANGEL_NAMES.getOrDefault(name, name), "name", name, "expiry", "", "strike", "0.000000", "instrumenttype", "AMXIDX", "exch_seg", exchange);
    }

    /** 60 strikes each way, two expiries, one future. Tokens read like SENSEX-80100CE. */
    private static void contracts(List<Map<String, Object>> rows, String name, String indexToken, String exchange, String options, int atm, int gap) {
        var date = DateTimeFormatter.ofPattern("ddMMMyyyy", Locale.ENGLISH);
        var today = LocalDate.now(ZoneId.of("Asia/Kolkata"));
        rows.add(index(indexToken, name, exchange));
        for (int days : new int[]{5, 12})
            for (int n = -60; n <= 60; n++)
                for (String type : List.of("CE", "PE"))
                    rows.add(Map.of("token", name + "-" + (atm + n * gap) + type + (days == 5 ? "" : "later"), "symbol", name + (atm + n * gap) + type, "name", name,
                        "expiry", today.plusDays(days).format(date).toUpperCase(), "strike", (atm + n * gap) * 100 + ".000000", "instrumenttype", "OPTIDX", "exch_seg", options));
        rows.add(Map.of("token", name + "-FUT", "symbol", name + "FUT", "name", name, "expiry", today.plusDays(12).format(date).toUpperCase(),
            "strike", "-1.000000", "instrumenttype", "FUTIDX", "exch_seg", options));
    }

    @SuppressWarnings("unchecked")
    private List<String> subscribed() {
        ArgumentCaptor<List<String>> sent = ArgumentCaptor.forClass(List.class);
        verify(feed).connect(sent.capture());
        return sent.getValue();
    }

    private static long options(List<String> subscribed, String symbol) {
        return subscribed.stream().filter(t -> t.startsWith(symbol + "-") && !t.endsWith("FUT")).count();
    }

    @Test
    void a_login_follows_all_five_indices_with_their_own_strikes() {
        runner.goLive();
        List<String> all = subscribed();
        when(feed.follows(anyString())).thenAnswer(i -> all.contains((String) i.getArgument(0)));

        assertThat(runner.getWatching()).containsExactly("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX");
        assertThat(all).doesNotHaveDuplicates().contains("99926017", "99926000", "99926009", "99926037", "99926074", "99919000",
            "NIFTY-FUT", "BANKNIFTY-FUT", "FINNIFTY-FUT", "MIDCPNIFTY-FUT", "SENSEX-FUT");
        // 20 strikes each way and the nearest one, calls and puts
        for (String symbol : runner.getWatching()) assertThat(options(all, symbol)).as(symbol).isEqualTo(82);
        assertThat(all).contains("SENSEX-78100PE", "SENSEX-82100CE", "MIDCPNIFTY-12575PE", "MIDCPNIFTY-13575CE", "BANKNIFTY-55700CE", "BANKNIFTY-59700CE")
            .noneMatch(t -> t.endsWith("later") || t.startsWith("BANKEX"));
        assertThat(all.size()).as("Angel One allows 1,000 on one connection").isLessThan(1000);
    }

    @Test
    void sensex_is_asked_for_and_subscribed_on_bse_and_the_rest_on_nse() throws Exception {
        runner.goLive();
        for (JsonNode q : asked) assertThat(q.path("exchange").asText()).isEqualTo(q.path("tradingsymbol").asText().equals("SENSEX") ? "BSE" : "NSE");
        assertThat(asked.getLast().path("symboltoken").asText()).isEqualTo("99919000");

        var client = new AngelWebSocketClient(mock(AngelSessionManager.class), mock(AngelTickPublisher.class), tokens);
        Map<Integer, List<String>> byType = new HashMap<>();
        List<String> all = new ArrayList<>(subscribed());
        all.add("not-in-the-list");
        json.readTree(client.subscription(all)).path("params").path("tokenList").forEach(e -> {
            List<String> list = new ArrayList<>();
            e.path("tokens").forEach(t -> list.add(t.asText()));
            byType.put(e.path("exchangeType").asInt(), list);
        });
        assertThat(byType.get(1)).containsExactlyInAnyOrder("99926017", "99926000", "99926009", "99926037", "99926074");
        assertThat(byType.get(2)).hasSize(4 * 83).noneMatch(t -> t.startsWith("SENSEX"));
        assertThat(byType.get(3)).containsExactly("99919000");
        assertThat(byType.get(4)).hasSize(83).allMatch(t -> t.startsWith("SENSEX"));
        assertThat(byType).hasSize(4);
    }

    @Test
    void one_index_without_a_price_does_not_stop_the_others_and_joins_with_its_first_price() {
        prices.remove("Nifty Fin Service");
        runner.goLive();
        List<String> all = subscribed();
        assertThat(options(all, "FINNIFTY")).isZero();
        assertThat(options(all, "SENSEX")).isEqualTo(82);
        assertThat(all).as("its own price is followed").contains("99926037");

        when(live.spot("FINNIFTY")).thenReturn(26574.9);
        strikes.follow();
        verify(feed).add(argThat((Collection<String> t) -> t.size() == 82 && t.contains("FINNIFTY-26550CE")));
    }

    @Test
    void the_strikes_move_with_the_index() {
        runner.goLive();
        clearInvocations(feed);
        when(live.spot("NIFTY")).thenReturn(27000.0);
        strikes.follow();
        verify(feed).add(argThat((Collection<String> t) -> t.contains("NIFTY-28000CE") && t.contains("NIFTY-26000PE") && !t.contains("NIFTY-25950PE")));
        verifyNoMoreInteractions(feed);
    }

    @Test
    void any_listed_strike_of_any_index_can_be_asked_for() {
        runner.goLive();
        clearInvocations(feed);
        for (String[] ask : new String[][]{{"SENSEX", "74100CE"}, {"SENSEX", "86100 PE"}, {"NIFTY", "29150 CE"}, {"MIDCPNIFTY", "11575pe"}}) {
            assertThat(strikes.price(ask[0], ask[1], null)).isEmpty();
            String token = ask[0] + "-" + ask[1].replace(" ", "").toUpperCase();
            verify(feed).add(List.of(token));
        }
        var later = LocalDate.now(ZoneId.of("Asia/Kolkata")).plusDays(12);
        strikes.price("SENSEX", "80100 CE", later);
        verify(feed).add(List.of("SENSEX-80100CElater"));
        clearInvocations(feed);
        for (String bad : new String[]{"80150CE", "80100", "CE", "80100 XX", "-5 CE", "99999999999 CE", "", null})
            assertThat(strikes.price("SENSEX", bad, null)).isEmpty();
        assertThat(strikes.price("SENSEX", "80100 CE", later.plusDays(1))).as("no such expiry").isEmpty();
        verifyNoInteractions(feed);
        assertThat(strikes.whyNoPrice("SENSEX", "80150CE", null)).contains("not a listed option");
        assertThat(strikes.whyNoPrice("DAX", "80100CE", null)).contains("not one of the followed");
    }

    @Test
    void the_stream_never_grows_past_what_angel_one_allows_and_asks_again_after_a_cut() throws Exception {
        tokens.refresh();
        var client = new AngelWebSocketClient(mock(AngelSessionManager.class), mock(AngelTickPublisher.class), tokens);
        client.add(List.of("NIFTY-26150CE"));
        assertThat(client.follows("NIFTY-26150CE")).as("nothing to add to before a login").isFalse();

        var socket = mock(org.java_websocket.client.WebSocketClient.class);
        when(socket.isOpen()).thenReturn(true);
        ReflectionTestUtils.setField(client, "client", socket);
        client.add(List.of("NIFTY-26150CE", "SENSEX-80100CE"));
        client.add(List.of("NIFTY-26150CE"));
        var sent = ArgumentCaptor.forClass(String.class);
        verify(socket, times(1)).send(sent.capture());
        assertThat(json.readTree(sent.getValue()).path("params").path("tokenList")).hasSize(2);

        List<String> many = new ArrayList<>();
        for (String s : List.of("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX")) many.addAll(tokens.optionsAround(s, 50_000, 200));
        assertThat(many).hasSizeGreaterThan(1000);
        client.add(many);
        assertThat(many.stream().filter(client::follows).count()).isLessThanOrEqualTo(1000);
        assertThat(client.follows("SENSEX-80100CE")).isTrue();
    }

    @Test
    void no_price_at_all_is_a_failed_login_not_a_quiet_one() {
        prices.clear();
        assertThatThrownBy(() -> runner.goLive()).hasMessageContaining("no price");
        verify(feed, never()).connect(any());
        assertThat(runner.getWatching()).isEmpty();
    }

    @SuppressWarnings("unchecked")
    @Test
    void sensex_history_and_volume_come_from_bse() throws Exception {
        tokens.refresh();
        var rest = mock(AngelRestClient.class);
        Set<String> from = new HashSet<>();
        when(rest.post(anyString(), anyString())).thenAnswer(i -> {
            JsonNode q = json.readTree((String) i.getArgument(1));
            from.add(q.path("exchange").asText() + " " + q.path("symboltoken").asText());
            return json.readTree("{\"status\":true,\"data\":[]}");
        });
        var loader = new AngelHistoryService(rest, tokens, (KafkaTemplate<String, String>) mock(KafkaTemplate.class));
        ReflectionTestUtils.setField(loader, "days", 10);
        ReflectionTestUtils.setField(loader, "pauseMs", 0L);
        loader.send("SENSEX");
        assertThat(from).containsExactlyInAnyOrder("BSE 99919000", "BFO SENSEX-FUT");
    }

    /** Against the contract list shipped with the gateway, so the layout is Angel One's own. */
    @Test
    void the_real_contract_list_has_every_followed_index() throws Exception {
        var real = new AngelTokenService();
        real.loadMasterContract();
        var mapper = new AngelSymbolMapper();
        mapper.load();
        var indices = new WatchedIndices(WatchedIndicesTest.shipped());
        for (String symbol : indices.symbols()) {
            var index = real.getTokenInfo(real.getIndexToken(symbol));
            boolean bse = symbol.equals("SENSEX");
            assertThat(index.getExchSeg()).isEqualTo(bse ? "BSE" : "NSE");
            assertThat(real.getOptions(symbol)).isNotEmpty().allSatisfy(o -> {
                assertThat(o.getExchSeg()).isEqualTo(bse ? "BFO" : "NFO");
                assertThat(o.getOptionType()).isIn("CE", "PE");
            });
            var first = real.getOptions(symbol).getFirst();
            assertThat(mapper.findOption(symbol, String.valueOf(first.getStrikePrice()), first.getOptionType())).containsEntry("exchange", bse ? "BFO" : "NFO");
            assertThat(index.getTradingSymbol()).isNotBlank();
        }
    }
}
