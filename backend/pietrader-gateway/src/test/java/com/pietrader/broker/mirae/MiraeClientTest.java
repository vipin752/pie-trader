package com.pietrader.broker.mirae;

import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.broker.mirae.MiraeController.MiraeLogin;
import com.sun.net.httpserver.HttpServer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Against a stand-in for Mirae Asset. */
class MiraeClientTest {

    private final ObjectMapper json = new ObjectMapper();
    private final List<String> sent = new ArrayList<>();
    private boolean ended;
    private HttpServer server;
    private MiraeController mirae;

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/openapi/typeb/", x -> {
            String path = x.getRequestURI().getPath(), body = new String(x.getRequestBody().readAllBytes());
            var h = x.getRequestHeaders();
            sent.add(path + " " + body);
            boolean allowed = "Bearer JWT".equals(h.getFirst("Authorization")) && "KEY".equals(h.getFirst("X-PrivateKey")) && !ended;
            String answer = path.endsWith("login") ? "{\"status\":true,\"data\":{\"refreshToken\":\"RT\"}}"
                : path.endsWith("verifytotp") ? body.contains("123456") ? "{\"status\":true,\"data\":{\"jwtToken\":\"JWT\"}}" : "{\"status\":false,\"message\":\"Invalid TOTP\",\"data\":null}"
                : "{\"status\":true,\"data\":{\"fetched\":[{\"ltp\":100.5}]}}";
            x.sendResponseHeaders(path.contains("instruments") && !allowed ? 401 : 200, 0);
            x.getResponseBody().write(answer.getBytes());
            x.close();
        });
        server.start();
        mirae = new MiraeController(new MiraeClient("http://127.0.0.1:" + server.getAddress().getPort() + "/", json));
    }

    @AfterEach
    void stop() { server.stop(0); }

    @Test
    void password_and_code_connect_and_prices_can_be_read() {
        assertThat(mirae.login(new MiraeLogin("C1", "secret", "KEY", "123456"))).containsEntry("connected", true);
        assertThat(mirae.quotes("NFO", List.of("54321")).path("fetched").get(0).path("ltp").asDouble()).isEqualTo(100.5);
        assertThat(sent.get(1)).contains("\"refreshToken\":\"RT\"", "\"api_key\":\"KEY\"");
        assertThat(sent.get(2)).contains("\"mode\":\"FULL\"", "\"NFO\":[\"54321\"]");
    }

    @Test
    void a_refused_code_says_why_and_keeps_nothing() {
        assertThatThrownBy(() -> mirae.login(new MiraeLogin("C1", "secret", "KEY", "000000"))).hasMessageContaining("Invalid TOTP").hasMessageNotContaining("secret");
        assertThat(mirae.status()).containsEntry("connected", false);
        assertThatThrownBy(() -> mirae.quotes("NFO", List.of("1"))).hasMessageContaining("Connect Mirae Asset first");
        assertThat(new MiraeLogin("C1", "secret", "KEY", "1").toString()).doesNotContain("secret", "KEY");
    }

    @Test
    void an_ended_login_is_noticed_and_bad_input_never_leaves() {
        mirae.login(new MiraeLogin("C1", "secret", "KEY", "123456"));
        int before = sent.size();
        assertThatThrownBy(() -> mirae.quotes("NFO\"", List.of("1"))).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> mirae.login(new MiraeLogin("C1", "secret", "KEY", "12"))).isInstanceOf(IllegalArgumentException.class);
        assertThat(sent).hasSize(before);
        ended = true;
        assertThatThrownBy(() -> mirae.quotes("NFO", List.of("1"))).hasMessageContaining("has ended");
        assertThat(mirae.status()).containsEntry("connected", false);
    }
}
