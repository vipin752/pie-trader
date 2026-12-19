package com.pietrader.broker.angel;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.kafka.core.KafkaTemplate;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class AngelFeedTest {

    private final ObjectMapper json = new ObjectMapper();
    private final AngelTokenService tokens = mock(AngelTokenService.class);

    @BeforeEach
    void contracts() {
        var option = new AngelInstrument();
        option.setName("NIFTY"); option.setOptionType("CE"); option.setStrikePrice(26000); option.setExpiryDate(LocalDate.of(2026, 12, 22)); option.setExchSeg("NFO");
        var index = new AngelInstrument();
        index.setName("NIFTY"); index.setOptionType("SPOT"); index.setExchSeg("NSE");
        when(tokens.getTokenInfo("54321")).thenReturn(option);
        when(tokens.getTokenInfo("99926000")).thenReturn(index);
        when(tokens.getIndexToken("NIFTY")).thenReturn("99926000");
    }

    /** Built field by field from Angel One's published layout (smartWebSocketV2.py). */
    private static ByteBuffer packet(String token, int buyFlag) {
        ByteBuffer b = ByteBuffer.allocate(379).order(ByteOrder.LITTLE_ENDIAN);
        b.put(0, (byte) 3).put(1, (byte) 2).put(2, token.getBytes());
        b.putLong(27, 1).putLong(35, 1_797_000_000_000L).putLong(43, 15_025).putLong(67, 987_654);
        b.putLong(91, 14_000).putLong(99, 16_000).putLong(107, 13_500).putLong(115, 14_500).putLong(131, 4_200_000);
        for (int i = 0; i < 10; i++) {
            boolean buy = i < 5;
            int row = 147 + i * 20;
            b.putShort(row, (short) (buy ? buyFlag : 1 - buyFlag)).putLong(row + 2, 65).putLong(row + 10, buy ? 15_020 - i * 5 : 15_030 + (i - 5) * 5);
        }
        return b;
    }

    @Test
    void reads_every_field_whichever_side_comes_first() {
        for (int flag : new int[]{0, 1}) {
            assertThat(AngelTick.parse(packet("54321", flag))).isEqualTo(new AngelTick("54321", 1_797_000_000_000L, 150.25, 987_654,
                140, 160, 135, 145, 4_200_000, 150.20, 150.30));
        }
    }

    @Test
    void ignores_short_packets_and_other_modes() {
        assertThat(AngelTick.parse(ByteBuffer.allocate(51))).isNull();
        assertThat(AngelTick.parse(packet("54321", 1).put(0, (byte) 1))).isNull();
    }

    @Test
    void the_message_to_python_names_the_contract_and_the_subscription_splits_exchanges() throws Exception {
        var publisher = mock(AngelTickPublisher.class);
        var client = new AngelWebSocketClient(mock(AngelSessionManager.class), publisher, tokens);
        client.publish(packet("54321", 1));
        client.publish(packet("99926000", 1));
        client.publish(packet("777", 1)); // unknown
        var sent = ArgumentCaptor.forClass(String.class);
        verify(publisher, times(2)).publish(sent.capture());
        JsonNode option = json.readTree(sent.getAllValues().get(0)), index = json.readTree(sent.getAllValues().get(1));
        assertThat(option.path("expiry").asText()).isEqualTo("2026-12-22");
        assertThat(option.path("strike").asInt()).isEqualTo(26000);
        assertThat(option.path("ltp").asDouble()).isEqualTo(150.25);
        assertThat(index.path("optionType").asText()).isEqualTo("SPOT");
        assertThat(index.has("expiry")).isFalse();

        JsonNode request = json.readTree(client.subscription(List.of("99926000", "54321")));
        assertThat(request.path("action").asInt()).isEqualTo(1);
        assertThat(request.path("params").path("mode").asInt()).isEqualTo(3);
        assertThat(request.path("params").path("tokenList").toString())
            .contains("\"exchangeType\":1", "\"exchangeType\":2", "[\"99926000\"]", "[\"54321\"]");
    }

    @SuppressWarnings("unchecked")
    @Test
    void index_candles_carry_the_volume_of_the_near_month_future() throws Exception {
        var angel = mock(AngelRestClient.class);
        var kafka = (KafkaTemplate<String, String>) mock(KafkaTemplate.class);
        var future = new AngelInstrument();
        future.setToken("35001"); future.setSymbol("NIFTYFUT"); future.setExpiryDate(LocalDate.now().plusDays(10)); future.setExchSeg("NFO");
        when(tokens.getNearFuture("NIFTY")).thenReturn(Optional.of(future));
        when(kafka.send(anyString(), anyString(), anyString())).thenReturn(java.util.concurrent.CompletableFuture.completedFuture(null));
        List<JsonNode> asked = new ArrayList<>();
        when(angel.post(anyString(), anyString())).thenAnswer(i -> {
            JsonNode q = json.readTree((String) i.getArgument(1));
            if (q.path("exchange").asText().equals("NSE"))
                return json.readTree("{\"status\":true,\"data\":[[\"T1\",1,2,0.5,1.5,0],[\"T2\",1,2,0.5,1.5,0]]}");
            asked.add(q);
            return json.readTree("{\"status\":true,\"data\":[[\"T1\",9,9,9,9,4200]]}");
        });
        var history = new AngelHistoryService(angel, tokens, kafka);
        ReflectionTestUtils.setField(history, "days", 40);
        ReflectionTestUtils.setField(history, "pauseMs", 0L);
        history.send("NIFTY");

        assertThat(asked).hasSize(2).allSatisfy(q -> {
            assertThat(q.path("symboltoken").asText()).isEqualTo("35001");
            assertThat(q.path("fromdate").asText()).as("only while it is the near month").isGreaterThanOrEqualTo(LocalDate.now().minusDays(17).toString());
        });
        var sent = ArgumentCaptor.forClass(String.class);
        verify(kafka, times(4)).send(eq("pie.market.candles"), eq("NIFTY"), sent.capture());
        assertThat(json.readTree(sent.getAllValues().get(1)).path("candles").toString()).isEqualTo("[[\"T1\",1,2,0.5,1.5,4200],[\"T2\",1,2,0.5,1.5,0]]");
    }

    @SuppressWarnings("unchecked")
    @Test
    void history_is_asked_for_in_parts_and_always_ends_with_a_last_message() throws Exception {
        var angel = mock(AngelRestClient.class);
        var kafka = (KafkaTemplate<String, String>) mock(KafkaTemplate.class);
        when(kafka.send(anyString(), anyString(), anyString())).thenReturn(java.util.concurrent.CompletableFuture.completedFuture(null));
        List<JsonNode> asked = new ArrayList<>();
        when(angel.post(anyString(), anyString())).thenAnswer(i -> {
            asked.add(json.readTree((String) i.getArgument(1)));
            return asked.size() == 3 ? json.readTree("{\"status\":false,\"message\":\"too many requests\"}")
                : json.readTree("{\"status\":true,\"data\":[[\"2026-12-15T09:15:00+05:30\",1,2,0.5,1.5,0]]}");
        });
        var history = new AngelHistoryService(angel, tokens, kafka);
        ReflectionTestUtils.setField(history, "days", 180);
        ReflectionTestUtils.setField(history, "pauseMs", 0L);
        history.send("NIFTY");

        assertThat(asked).hasSize(4);
        assertThat(asked.getLast().path("interval").asText()).as("the closing prices, also after a failure").isEqualTo("ONE_DAY");
        assertThat(asked.getFirst().path("symboltoken").asText()).isEqualTo("99926000");
        assertThat(asked.getFirst().path("interval").asText()).isEqualTo("ONE_MINUTE");
        assertThat(asked.get(1).path("fromdate").asText()).isGreaterThan(asked.get(0).path("todate").asText());
        var sent = ArgumentCaptor.forClass(String.class);
        verify(kafka, times(4)).send(eq("pie.market.candles"), eq("NIFTY"), sent.capture());
        assertThat(json.readTree(sent.getAllValues().get(0)).path("candles").get(0).get(0).asText()).startsWith("2026-12-15T09:15");
        assertThat(json.readTree(sent.getValue()).path("last").asBoolean()).isTrue();
    }

    @SuppressWarnings("unchecked")
    @Test
    void candles_are_sent_again_until_kafka_has_them_and_a_dead_kafka_is_reported() throws Exception {
        var angel = mock(AngelRestClient.class);
        var kafka = (KafkaTemplate<String, String>) mock(KafkaTemplate.class);
        when(angel.post(anyString(), anyString())).thenReturn(json.readTree("{\"status\":true,\"data\":[[\"T1\",1,2,0.5,1.5,0]]}"));
        var refused = java.util.concurrent.CompletableFuture.<org.springframework.kafka.support.SendResult<String, String>>failedFuture(new IllegalStateException("no broker"));
        when(kafka.send(anyString(), anyString(), anyString())).thenReturn(refused, refused, java.util.concurrent.CompletableFuture.completedFuture(null));
        var history = new AngelHistoryService(angel, tokens, kafka);
        ReflectionTestUtils.setField(history, "days", 1);
        ReflectionTestUtils.setField(history, "pauseMs", 0L);
        assertThat(history.progress("NIFTY")).isNull();
        history.send("NIFTY");
        assertThat(history.progress("NIFTY")).isEqualTo(new AngelHistoryService.Progress("SENT", 1, null));

        when(kafka.send(anyString(), anyString(), anyString())).thenReturn(refused);
        history.send("NIFTY");
        assertThat(history.progress("NIFTY").state()).isEqualTo("FAILED");
        assertThat(history.progress("NIFTY").problem()).contains("pietrader-kafka");
    }

    @SuppressWarnings("unchecked")
    @Test
    void the_last_days_option_prices_follow_the_index_with_their_contract() throws Exception {
        var angel = mock(AngelRestClient.class);
        var kafka = (KafkaTemplate<String, String>) mock(KafkaTemplate.class);
        when(kafka.send(anyString(), anyString(), anyString())).thenReturn(java.util.concurrent.CompletableFuture.completedFuture(null));
        List<JsonNode> asked = new ArrayList<>();
        when(angel.post(anyString(), anyString())).thenAnswer(i -> {
            asked.add(json.readTree((String) i.getArgument(1)));
            return json.readTree("{\"status\":true,\"data\":[[\"2026-12-18T15:29:00+05:30\",1,2,0.5,26010,0]]}");
        });
        when(tokens.optionsAround(eq("NIFTY"), eq(26010.0), org.mockito.ArgumentMatchers.anyInt())).thenReturn(List.of("54321"));
        var history = new AngelHistoryService(angel, tokens, kafka);
        ReflectionTestUtils.setField(history, "days", 1);
        ReflectionTestUtils.setField(history, "pauseMs", 0L);
        ReflectionTestUtils.setField(history, "optionsOf", "NIFTY");
        history.send("NIFTY");

        assertThat(asked.getLast().path("symboltoken").asText()).isEqualTo("54321");
        assertThat(asked.getLast().path("fromdate").asText()).isEqualTo("2026-12-18 09:15");
        var sent = ArgumentCaptor.forClass(String.class);
        verify(kafka, times(4)).send(anyString(), anyString(), sent.capture());
        assertThat(json.readTree(sent.getAllValues().get(2)).path("last").asBoolean()).isTrue();
        assertThat(json.readTree(sent.getAllValues().get(1)).path("closes").toString()).isEqualTo("[[\"2026-12-18T15:29:00+05:30\",26010.0]]");
        assertThat(json.readTree(sent.getValue()).path("option").toString()).contains("2026-12-22", "26000", "CE");
    }
}
