package com.pietrader.broker.angel;

import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.nio.ByteBuffer;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/** Angel One SmartStream (WebSocket 2.0): live prices in, one tick message out per packet. */
@Component
@RequiredArgsConstructor
@Slf4j
public class AngelWebSocketClient {

    private static final String WS_URL = "wss://smartapisocket.angelone.in/smart-stream";
    /** Angel One's number for each segment; a price never comes if it is wrong. */
    private static final Map<String, Integer> EXCHANGE_TYPE = Map.of("NSE", 1, "NFO", 2, "BSE", 3, "BFO", 4);

    private final AngelSessionManager sessionManager;
    private final AngelTickPublisher  tickPublisher;
    private final AngelTokenService   tokenService;
    private final ObjectMapper        mapper = new ObjectMapper();

    private volatile WebSocketClient client;

    /** Replaces any earlier connection. */
    public synchronized void connect(List<String> tokens) {
        WebSocketClient old = client;
        try {
            WebSocketClient next = new WebSocketClient(new URI(WS_URL), Map.of(
                "Authorization", "Bearer " + sessionManager.getJwtToken(),
                "x-api-key", sessionManager.getApiKey(),
                "x-client-code", sessionManager.getClientId(),
                "x-feed-token", sessionManager.getFeedToken())) {

                @Override public void onOpen(ServerHandshake handshake) {
                    send(subscription(tokens));
                    log.info("📡 Angel One feed connected, {} instruments", tokens.size());
                }

                @Override public void onMessage(String message) {
                    if (!"pong".equals(message)) log.warn("Angel One feed says: {}", message);
                }

                @Override public void onMessage(ByteBuffer packet) { publish(packet); }

                @Override public void onClose(int code, String reason, boolean remote) {
                    if (client != this) return; // replaced by a newer connection
                    log.warn("⚠️ Angel One feed closed ({} {}); trying again in 5 s", code, reason);
                    reconnectLater(tokens);
                }

                @Override public void onError(Exception e) { log.error("❌ Angel One feed: {}", e.getMessage()); }
            };
            client = next;
            if (old != null) old.close();
            next.connectBlocking();
        } catch (Exception e) {
            log.error("❌ Angel One feed did not start: {}", e.getMessage(), e);
        }
    }

    String subscription(List<String> tokens) {
        Map<Integer, List<String>> byExchange = new TreeMap<>();
        for (String token : tokens) {
            AngelInstrument i = tokenService.getTokenInfo(token);
            Integer type = i == null || i.getExchSeg() == null ? null : EXCHANGE_TYPE.get(i.getExchSeg().toUpperCase());
            if (type == null) {
                log.error("❌ Token {} has no known exchange; not subscribed", token);
                continue;
            }
            byExchange.computeIfAbsent(type, x -> new java.util.ArrayList<>()).add(token);
        }
        List<Map<String, Object>> list = byExchange.entrySet().stream()
            .map(e -> Map.<String, Object>of("exchangeType", e.getKey(), "tokens", e.getValue())).toList();
        try {
            return mapper.writeValueAsString(Map.of("correlationID", "pietrader1", "action", 1,
                "params", Map.of("mode", AngelTick.SNAP_QUOTE, "tokenList", list)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    void publish(ByteBuffer packet) {
        try {
            AngelTick t = AngelTick.parse(packet);
            AngelInstrument i = t == null ? null : tokenService.getTokenInfo(t.token());
            if (i == null || t.ltp() <= 0) return;
            Map<String, Object> tick = new HashMap<>();
            tick.put("token", t.token());
            tick.put("symbol", i.getName());
            tick.put("strike", i.getStrikePrice());
            tick.put("optionType", i.getOptionType());
            if (i.getExpiryDate() != null) tick.put("expiry", i.getExpiryDate().toString());
            tick.put("ltp", t.ltp());
            tick.put("volume", t.volume());
            tick.put("oi", t.oi());
            tick.put("bid", t.bid());
            tick.put("ask", t.ask());
            tick.put("open", t.open());
            tick.put("high", t.high());
            tick.put("low", t.low());
            tick.put("close", t.close());
            tick.put("timestamp", t.exchangeTimeMs() > 0 ? t.exchangeTimeMs() : System.currentTimeMillis());
            tickPublisher.publish(mapper.writeValueAsString(tick));
        } catch (Exception e) {
            log.error("❌ Price packet not used: {}", e.getMessage());
        }
    }

    /** Angel One drops a connection that sends no "ping" text. */
    @Scheduled(fixedDelay = 10_000)
    void ping() {
        WebSocketClient c = client;
        if (c != null && c.isOpen()) c.send("ping");
    }

    private void reconnectLater(List<String> tokens) {
        Thread.ofVirtual().start(() -> {
            try {
                Thread.sleep(5000);
                connect(tokens);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
    }

    public boolean isConnected() {
        WebSocketClient c = client;
        return c != null && c.isOpen();
    }
}
