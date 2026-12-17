package com.pietrader.broker.angel;

import com.pietrader.broker.angel.AngelLoginController.LoginRequest;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import java.net.InetSocketAddress;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

/** Against a stand-in for Angel One. */
class AngelLoginTest {

    private final List<String> sent = new ArrayList<>();
    private String answer = "{\"status\":true,\"data\":{\"jwtToken\":\"J\",\"refreshToken\":\"R\",\"feedToken\":\"F\"}}";
    private HttpServer angel;
    private AngelSessionManager session;
    private AngelLoginController controller;

    @BeforeEach
    void start() throws Exception {
        angel = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        angel.createContext("/", x -> {
            sent.add(new String(x.getRequestBody().readAllBytes()));
            x.sendResponseHeaders(200, answer.length());
            x.getResponseBody().write(answer.getBytes());
            x.close();
        });
        angel.start();
        session = new AngelSessionManager();
        ReflectionTestUtils.setField(session, "baseUrl", "http://localhost:" + angel.getAddress().getPort());
        ReflectionTestUtils.setField(session, "clientId", "NA");
        ReflectionTestUtils.setField(session, "password", "NA");
        controller = new AngelLoginController(session, null, Optional.empty());
    }

    @AfterEach
    void stop() { angel.stop(0); }

    @Test
    void logs_in_with_the_code_and_pin_it_is_given_and_keeps_only_the_token() {
        var r = controller.login(new LoginRequest(" A1 ", "12\"34", "123456", null));

        assertThat(r.getStatusCode().value()).isEqualTo(200);
        assertThat(sent.getFirst()).contains("\"clientcode\":\"A1\"", "\"password\":\"12\\\"34\"", "\"totp\":\"123456\"");
        assertThat(session.getJwtToken()).isEqualTo("J");
        assertThat(session.getClientId()).isEqualTo("A1");
        assertThat(session.getPassword()).as("the PIN is not kept").isEqualTo("NA");
        assertThat(r.getBody().toString()).doesNotContain("J,", "1234");
    }

    @Test
    void falls_back_to_env_and_says_what_is_missing_or_refused() {
        assertThat(controller.login(new LoginRequest(null, null, "123456", null)).getBody().get("error").toString()).contains("clientCode and pin");
        assertThat(controller.login(new LoginRequest("A1", "1234", "12", null)).getStatusCode().value()).isEqualTo(400);
        assertThat(sent).isEmpty();

        ReflectionTestUtils.setField(session, "clientId", "ENV1");
        ReflectionTestUtils.setField(session, "password", "9999");
        answer = "{\"status\":false,\"message\":\"Invalid totp\"}";
        assertThat(controller.login(new LoginRequest(null, "", "123456", null)).getBody().get("error").toString()).contains("Invalid totp");
        assertThat(sent.getFirst()).contains("ENV1", "9999");
        assertThat(session.getJwtToken()).isNull();
    }

    @Test
    void uses_the_api_key_it_is_given_only_if_the_login_works() {
        ReflectionTestUtils.setField(session, "apiKey", "ENVKEY");
        answer = "{\"status\":false,\"message\":\"Invalid totp\"}";
        controller.login(new LoginRequest("A1", "1234", "123456", null, "SAVEDKEY"));
        assertThat(session.getApiKey()).isEqualTo("ENVKEY");
        answer = "{\"status\":true,\"data\":{\"jwtToken\":\"J\",\"refreshToken\":\"R\",\"feedToken\":\"F\"}}";
        controller.login(new LoginRequest("A1", "1234", "123456", null, " SAVEDKEY "));
        assertThat(session.getApiKey()).isEqualTo("SAVEDKEY");
        controller.login(new LoginRequest("A1", "1234", "123456", null, ""));
        assertThat(session.getApiKey()).isEqualTo("SAVEDKEY");
        assertThat(new LoginRequest("A1", "1234", "123456", null, "K").toString()).doesNotContain("1234", "K");
    }

    @Test
    void takes_the_address_angel_ones_own_page_returns_after_asking_whose_it_is() {
        answer = "{\"status\":true,\"data\":{\"clientcode\":\"B2\"}}";
        var r = controller.login(new LoginRequest("A123456", "1234", "123456",
            "https://smartapi.angelone.in/publisher-login/undefined?auth_token=Bearer%20JJ.x-y_z&feed_token=FF&refresh_token=RR"));

        assertThat(r.getStatusCode().value()).isEqualTo(200);
        assertThat(session.getJwtToken()).isEqualTo("JJ.x-y_z");
        assertThat(session.getFeedToken()).isEqualTo("FF");
        assertThat(session.getRefreshToken()).isEqualTo("RR");
        assertThat(session.getClientId()).isEqualTo("B2");
    }

    @Test
    void keeps_nothing_from_an_address_without_tokens_or_one_angel_one_refuses() {
        assertThat(controller.login(new LoginRequest(null, null, null, "https://x.in/?auth_token=J")).getBody().get("error").toString())
            .contains("whole address");
        assertThat(sent).isEmpty();
        answer = "{\"status\":false,\"message\":\"Invalid Token\"}";
        assertThat(controller.login(new LoginRequest(null, null, null, "https://x.in/?auth_token=J&feed_token=F")).getBody().get("error").toString())
            .contains("Invalid Token");
        assertThat(session.getJwtToken()).isNull();
    }
}
