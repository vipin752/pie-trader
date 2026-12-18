package com.pietrader.broker.mirae;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

/**
 * Mirae Asset (m.Stock) API, Type B, for reading prices only: there is no order call here.
 * Addresses and fields are those of Mirae's package @maps-mirae-asset/nodetradingapi-typeb 1.0.0.
 * The password and the codes are used once and never kept; the token lives in memory.
 */
@Component
public class MiraeClient {

    private final String       baseUrl;
    private final ObjectMapper json;
    private final HttpClient   http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10)).build();

    private record Login(String apiKey, String token, Instant since) {}

    private volatile Login login;

    public MiraeClient(@Value("${mirae.base.url}") String baseUrl, ObjectMapper json) {
        this.baseUrl = baseUrl.replaceAll("/$", "");
        this.json = json;
    }

    /** Password first, then the authenticator code. Nothing changes if either is refused. */
    public void login(String clientCode, String password, String apiKey, String totp) {
        JsonNode first = data(post("/connect/login", Map.of("clientcode", clientCode, "password", password, "totp", "", "state", ""), null));
        String refresh = first.path("refreshToken").asText("");
        if (refresh.isEmpty()) throw new IllegalStateException("Mirae Asset accepted the password but gave no token for the code.");
        JsonNode second = data(post("/session/verifytotp", Map.of("api_key", apiKey, "refreshToken", refresh, "totp", totp), null));
        String token = second.path("jwtToken").asText("");
        if (token.isEmpty()) throw new IllegalStateException("Mirae Asset accepted the code but gave no login token.");
        login = new Login(apiKey, token, Instant.now());
    }

    /** When this login began; null while not connected. */
    public Instant connectedSince() {
        Login now = login;
        return now == null ? null : now.since();
    }

    public void forget() { login = null; }

    /** {@code mode}: LTP, OHLC or FULL. {@code exchange}: NSE, NFO, BSE or BFO. */
    public JsonNode quotes(String mode, String exchange, List<String> tokens) {
        return data(post("/instruments/quote", Map.of("mode", mode, "exchangeTokens", Map.of(exchange, tokens)), connected()));
    }

    /** One-minute candles. {@code from}, {@code to}: "2026-12-18 09:15". */
    public JsonNode candles(String exchange, String token, String from, String to) {
        return data(post("/instruments/historical",
            Map.of("exchange", exchange, "symboltoken", token, "interval", "ONE_MINUTE", "fromdate", from, "todate", to), connected()));
    }

    private Login connected() {
        Login now = login;
        if (now == null) throw new IllegalStateException("Connect Mirae Asset first.");
        return now;
    }

    private JsonNode data(JsonNode answer) {
        String status = answer.path("status").asText();
        if (status.equals("true") || status.equals("success")) return answer.path("data");
        throw new IllegalStateException("Mirae Asset refused it: " + answer.path("message").asText("no reason given"));
    }

    private JsonNode post(String path, Map<String, ?> body, Login as) {
        try {
            var request = HttpRequest.newBuilder(URI.create(baseUrl + "/openapi/typeb" + path)).timeout(Duration.ofSeconds(20))
                .header("Content-Type", "application/json").header("Accept", "application/json").header("X-Mirae-Version", "1")
                .POST(BodyPublishers.ofString(json.writeValueAsString(body)));
            if (as != null) request.header("X-PrivateKey", as.apiKey()).header("Authorization", "Bearer " + as.token());
            var answer = http.send(request.build(), BodyHandlers.ofString());
            if (as != null && answer.statusCode() == 401) {
                if (login == as) login = null;
                throw new IllegalStateException("The Mirae Asset login has ended. Connect again.");
            }
            return json.readTree(answer.body());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Stopped.");
        } catch (java.io.IOException e) {
            // The reason never holds the password: only the request body does.
            throw new IllegalStateException("No usable answer from Mirae Asset (" + e.getClass().getSimpleName() + ").");
        }
    }
}
