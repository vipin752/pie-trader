package com.pietrader.broker.angel;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.Getter;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;

import org.springframework.web.util.UriComponentsBuilder;
import org.springframework.web.util.UriUtils;

/**
 * Angel One Session Manager.
 *
 * LOGIN FLOW:
 *   On startup → reads TOTP from stdin (one-time input).
 *   Stores JWT + feedToken in memory.
 *   Auto-refreshes JWT every 20h via background thread.
 *
 * NOT a @PostConstruct — called explicitly by AngelStartupRunner
 * so Spring context is fully ready before blocking on stdin.
 */
@Service
@Slf4j
@Getter
public class AngelSessionManager {

    @Value("${angel.api.key}")        private String apiKey;
    @Value("${angel.client.id}")      private String clientId;
    @Value("${angel.password}")       private String password;
    @Value("${angel.client.local.ip:10.0.0.1}")  private String localIp;
    @Value("${angel.client.public.ip:127.0.0.1}") private String publicIp;
    @Value("${angel.mac.address:AA:BB:CC:DD:EE:FF}") private String macAddress;
    @Value("${angel.totp.secret:NA}") private String totpSecret;

    private String  jwtToken;
    private String  refreshToken;
    private String  feedToken;

    public String getTotpSecret() { return totpSecret; }
    private long    lastLoginTime = 0;
    private Long    endedAt;
    private boolean maintaining;

    @Value("${angel.base.url}") private String baseUrl;
    private final ObjectMapper  mapper   = new ObjectMapper();

    /** Every later broker call sends this key. Blank keeps the present one. @return the key before */
    public synchronized String useApiKey(String key) {
        String before = apiKey;
        if (key != null && !key.isBlank()) apiKey = key.trim();
        return before;
    }

    // ── LOGIN ─────────────────────────────────────────────────────────────────
    /** With the client code and PIN from .env. */
    public void login(String totp) {
        login(clientId, password, totp);
    }

    /** The PIN is used for this one request and not kept. */
    public synchronized void login(String clientCode, String pin, String totp) {
        log.info("🔐 Angel login → clientId={}", clientCode);
        try {
            String body = mapper.writeValueAsString(Map.of("clientcode", clientCode, "password", pin, "totp", totp));

            String response = post(
                baseUrl + "/rest/auth/angelbroking/user/v1/loginByPassword",
                body
            );

            JsonNode root = mapper.readTree(response);
            if (!root.path("status").asBoolean()) {
                throw new IllegalStateException(root.path("message").asText("refused"));
            }

            JsonNode data = root.path("data");
            jwtToken     = data.path("jwtToken").asText();
            refreshToken = data.path("refreshToken").asText();
            feedToken    = data.path("feedToken").asText();
            lastLoginTime = System.currentTimeMillis();
            endedAt      = null;
            clientId     = clientCode;

            log.info("✅ Angel login success. feedToken acquired.");

        } catch (Exception e) {
            log.error("❌ Angel login failed: {}", e.getMessage());
            throw new RuntimeException("Angel One login failed: " + e.getMessage(), e);
        }
    }

    /**
     * Uses the tokens Angel One puts in the browser address after a login on its
     * own page. Angel One is asked whose they are before anything is kept.
     */
    public synchronized void useLoginPage(String address) {
        Map<String, String> sent = UriComponentsBuilder.fromUriString(address.trim()).build().getQueryParams().toSingleValueMap();
        String jwt = decoded(sent.get("auth_token")).replaceFirst("(?i)^Bearer\\s+", "");
        String feed = decoded(sent.get("feed_token"));
        if (jwt.isEmpty() || feed.isEmpty())
            throw new IllegalArgumentException("That address has no auth_token and feed_token. Copy the whole address shown after the login");
        try {
            HttpURLConnection conn = open("/rest/secure/angelbroking/user/v1/getProfile", "GET");
            conn.setRequestProperty("Authorization", "Bearer " + jwt);
            JsonNode root = mapper.readTree(readResponse(conn));
            String code = root.path("data").path("clientcode").asText("");
            if (!root.path("status").asBoolean() || code.isEmpty())
                throw new IllegalStateException(root.path("message").asText("refused"));
            jwtToken      = jwt;
            feedToken     = feed;
            refreshToken  = decoded(sent.get("refresh_token"));
            clientId      = code;
            lastLoginTime = System.currentTimeMillis();
            endedAt       = null;
            log.info("✅ Angel login page accepted → clientId={}", code);
        } catch (Exception e) {
            throw new RuntimeException("Angel One did not accept this login: " + e.getMessage(), e);
        }
    }

    /** Angel One's own page: mobile number, client ID or TOTP. */
    public String getLoginPage() {
        return apiKey == null || apiKey.isBlank() || apiKey.equals("NA") ? "Set ANGELONE_API_KEY in .env first"
            : "https://smartapi.angelone.in/publisher-login?api_key=" + apiKey;
    }

    private static String decoded(String value) {
        return value == null ? "" : UriUtils.decode(value, StandardCharsets.UTF_8).trim();
    }

    // ── THE END OF A LOGIN ───────────────────────────────────────────────────
    /** Angel One's words for a login that is over: invalid, expired or missing token, and an ended session. */
    private static final Set<String> OVER = Set.of("AG8001", "AG8002", "AG8003", "AB1010", "AB1011", "AB8050", "AB8051");

    static boolean saysOver(JsonNode answer) {
        return answer != null && (OVER.contains(answer.path("errorcode").asText()) || OVER.contains(answer.path("errorCode").asText()));
    }

    /**
     * Angel One ends every login at night. From then on nothing here may say "connected".
     * @param token the one that was refused: an answer to an older one must not end a new login
     */
    public synchronized void ended(String token) {
        if (jwtToken == null || !jwtToken.equals(token)) return;
        jwtToken = refreshToken = feedToken = null;
        endedAt  = System.currentTimeMillis();
        log.warn("🔒 Angel One has ended this login. Connect again with a new code.");
    }

    /** When the last login ended; null while it is valid and before the first one. */
    public synchronized Long getEndedAt() { return endedAt; }

    // ── REFRESH JWT ───────────────────────────────────────────────────────────
    public void refreshJwt() {
        String token = jwtToken;
        if (token == null || refreshToken == null || refreshToken.isBlank()) return;
        log.info("🔄 Refreshing JWT...");
        try {
            String response = postWithAuth(
                baseUrl + "/rest/auth/angelbroking/jwt/v1/generateTokens",
                mapper.writeValueAsString(Map.of("refreshToken", refreshToken))
            );

            JsonNode root = mapper.readTree(response);
            if (root.path("status").asBoolean()) {
                jwtToken     = root.path("data").path("jwtToken").asText();
                refreshToken = root.path("data").path("refreshToken").asText();
                lastLoginTime = System.currentTimeMillis();
                log.info("✅ JWT refreshed");
            } else {
                log.warn("JWT refresh failed — re-login required");
                if (saysOver(root)) ended(token);
            }
        } catch (Exception e) {
            log.error("❌ JWT refresh error: {}", e.getMessage());
        }
    }

    // ── SESSION MAINTENANCE LOOP ──────────────────────────────────────────────
    public synchronized void startSessionMaintenance() {
        if (maintaining) return;
        maintaining = true;
        Thread.ofVirtual().name("AngelSessionMaintainer").start(() -> {
            while (!Thread.currentThread().isInterrupted()) {
                try {
                    Thread.sleep(5 * 60 * 1000L); // check every 5 min
                    long ageMs = System.currentTimeMillis() - lastLoginTime;
                    if (ageMs > 20 * 60 * 60 * 1000L) { // 20 hours
                        refreshJwt();
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } catch (Exception e) {
                    log.error("Session maintenance error: {}", e.getMessage());
                }
            }
        });
    }

    // ── HTTP HELPERS ──────────────────────────────────────────────────────────
    private String post(String urlStr, String body) throws Exception {
        URL url = new URL(urlStr);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("X-PrivateKey", apiKey);
        conn.setRequestProperty("X-UserType", "USER");
        conn.setRequestProperty("X-SourceID", "WEB");
        conn.setRequestProperty("X-ClientLocalIP", localIp);
        conn.setRequestProperty("X-ClientPublicIP", publicIp);
        conn.setRequestProperty("X-MACAddress", macAddress);

        try (OutputStream os = conn.getOutputStream()) {
            os.write(body.getBytes(StandardCharsets.UTF_8));
        }

        return readResponse(conn);
    }

    private String postWithAuth(String urlStr, String body) throws Exception {
        URL url = new URL(urlStr);
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("Authorization", "Bearer " + jwtToken);
        conn.setRequestProperty("X-PrivateKey", apiKey);
        conn.setRequestProperty("X-UserType", "USER");
        conn.setRequestProperty("X-SourceID", "WEB");
        conn.setRequestProperty("X-ClientLocalIP", localIp);
        conn.setRequestProperty("X-ClientPublicIP", publicIp);
        conn.setRequestProperty("X-MACAddress", macAddress);

        try (OutputStream os = conn.getOutputStream()) {
            os.write(body.getBytes(StandardCharsets.UTF_8));
        }

        return readResponse(conn);
    }

    private HttpURLConnection open(String path, String method) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(baseUrl + path).openConnection();
        conn.setRequestMethod(method);
        conn.setRequestProperty("Accept", "application/json");
        conn.setRequestProperty("X-PrivateKey", apiKey);
        conn.setRequestProperty("X-UserType", "USER");
        conn.setRequestProperty("X-SourceID", "WEB");
        conn.setRequestProperty("X-ClientLocalIP", localIp);
        conn.setRequestProperty("X-ClientPublicIP", publicIp);
        conn.setRequestProperty("X-MACAddress", macAddress);
        return conn;
    }

    private String readResponse(HttpURLConnection conn) throws Exception {
        InputStream is = conn.getResponseCode() < 400
                ? conn.getInputStream() : conn.getErrorStream();
        return new String(is.readAllBytes(), StandardCharsets.UTF_8);
    }
}
