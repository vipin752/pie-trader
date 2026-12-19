package com.pietrader.broker.angel;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse.BodyHandlers;
import java.time.Duration;

import org.springframework.stereotype.Component;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/** Calls to Angel One with the owner's login. Null when there is no usable answer. */
@Component
@RequiredArgsConstructor
@Slf4j
public class AngelRestClient {

    private final AngelApiConfig apiConfig;
    private final AngelSessionManager sessionManager;
    private final ObjectMapper mapper = new ObjectMapper();
    /** Java's own client: the former one cut long answers (candles, option chains) after about 256 characters. */
    private final HttpClient http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(10)).build();

    public JsonNode post(String apiPath, String body) {
        String token = sessionManager.getJwtToken();
        return token == null ? null : send(apiPath, token, request(apiPath, token).header("Content-Type", "application/json").POST(BodyPublishers.ofString(body)));
    }

    public JsonNode get(String apiPath) {
        String token = sessionManager.getJwtToken();
        return token == null ? null : send(apiPath, token, request(apiPath, token).GET());
    }

    private HttpRequest.Builder request(String apiPath, String token) {
        return HttpRequest.newBuilder(URI.create(apiConfig.getBaseUrl() + apiPath)).timeout(Duration.ofSeconds(20))
            .header("Accept", "application/json")
            .header("X-PrivateKey", text(sessionManager.getApiKey()))
            .header("X-UserType", "USER")
            .header("X-SourceID", "WEB")
            .header("X-ClientLocalIP", text(sessionManager.getLocalIp()))
            .header("X-ClientPublicIP", text(sessionManager.getPublicIp()))
            .header("X-MACAddress", text(sessionManager.getMacAddress()))
            .header("Authorization", "Bearer " + token);
    }

    private JsonNode send(String apiPath, String token, HttpRequest.Builder request) {
        try {
            var answer = http.send(request.build(), BodyHandlers.ofString());
            if (answer.statusCode() / 100 != 2) {
                if (answer.statusCode() == 401 || AngelSessionManager.saysOver(readable(answer.body()))) sessionManager.ended(token);
                log.error("❌ Angel One answered HTTP {} to {}", answer.statusCode(), apiPath);
                return null;
            }
            JsonNode read = mapper.readTree(answer.body());
            if (AngelSessionManager.saysOver(read)) sessionManager.ended(token);
            return read;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (Exception e) {
            log.error("❌ No usable answer from Angel One to {}: {}", apiPath, e.toString());
            return null;
        }
    }

    private JsonNode readable(String body) {
        try {
            return mapper.readTree(body);
        } catch (Exception e) {
            return null;
        }
    }

    private static String text(String value) { return value == null ? "" : value; }
}
