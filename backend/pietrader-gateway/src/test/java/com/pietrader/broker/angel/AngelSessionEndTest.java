package com.pietrader.broker.angel;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class AngelSessionEndTest {

    private final AngelSessionManager session = new AngelSessionManager();
    private HttpServer server;
    private AngelRestClient client;
    private volatile int status = 200;
    private volatile String body = "";

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", x -> {
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            x.sendResponseHeaders(status, b.length == 0 ? -1 : b.length);
            x.getResponseBody().write(b);
            x.close();
        });
        server.start();
        var config = mock(AngelApiConfig.class);
        when(config.getBaseUrl()).thenReturn("http://127.0.0.1:" + server.getAddress().getPort());
        client = new AngelRestClient(config, session);
        login("first");
    }

    @AfterEach
    void stop() { server.stop(0); }

    private void login(String token) { ReflectionTestUtils.setField(session, "jwtToken", token); }

    @Test
    void an_expired_token_ends_the_login_whatever_the_status() {
        body = "{\"success\":false,\"message\":\"Token Expired\",\"errorCode\":\"AG8002\",\"data\":\"\"}";
        new AngelSessionCheck(session, client).ask();
        assertThat(session.getJwtToken()).isNull();
        assertThat(session.getEndedAt()).isNotNull();
        assertThat(client.get("/any")).as("nothing is asked without a login").isNull();

        login("second");
        status = 403;
        body = "{\"status\":false,\"errorcode\":\"AG8001\"}";
        client.post("/any", "{}");
        assertThat(session.getJwtToken()).isNull();
    }

    @Test
    void other_errors_and_a_broken_line_keep_the_login() {
        for (int s : new int[]{200, 403, 429, 500}) {
            status = s;
            body = "{\"status\":false,\"errorcode\":\"AB1004\",\"message\":\"Something went wrong\"}";
            client.get("/any");
        }
        body = "<html>busy</html>";
        client.get("/any");
        server.stop(0);
        client.get("/any");
        assertThat(session.getJwtToken()).isEqualTo("first");
    }

    @Test
    void a_late_answer_to_an_old_token_does_not_end_the_new_login() {
        login("new");
        session.ended("first");
        assertThat(session.getJwtToken()).isEqualTo("new");
    }
}
