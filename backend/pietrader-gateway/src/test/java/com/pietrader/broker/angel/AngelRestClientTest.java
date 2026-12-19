package com.pietrader.broker.angel;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class AngelRestClientTest {

    @Test
    void long_answers_arrive_whole_also_without_a_length() throws Exception {
        String candle = "[\"2026-12-18T09:15:00+05:30\",25700.5,25710,25690,25705,0]";
        byte[] body = ("{\"status\":true,\"data\":[" + (candle + ",").repeat(9_000) + candle + "]}").getBytes(StandardCharsets.UTF_8);
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/candles", x -> { x.sendResponseHeaders(200, 0); x.getResponseBody().write(body); x.close(); });
        server.createContext("/refused", x -> { x.sendResponseHeaders(403, -1); x.close(); });
        server.start();
        try {
            var config = mock(AngelApiConfig.class);
            when(config.getBaseUrl()).thenReturn("http://127.0.0.1:" + server.getAddress().getPort());
            var session = mock(AngelSessionManager.class);
            when(session.getJwtToken()).thenReturn("token");
            var client = new AngelRestClient(config, session);
            assertThat(client.post("/candles", "{}").path("data")).hasSize(9_001);
            assertThat(client.get("/candles").path("data")).hasSize(9_001);
            assertThat(client.post("/refused", "{}")).isNull();
        } finally {
            server.stop(0);
        }
    }
}
