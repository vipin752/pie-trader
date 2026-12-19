package com.pietrader.broker.angel;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.media.Schema;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;

/**
 * PIE TRADER — AngelLoginController
 *
 * AngelStartupRunner is @ConditionalOnProperty — injected as Optional
 * to prevent ApplicationContext startup failure when angel.startup.enabled=false.
 */
@RestController
@RequestMapping("/api/broker")
@Slf4j
public class AngelLoginController {

    private final AngelSessionManager         sessionManager;
    private final AngelRestClient             restClient;
    private final Optional<AngelStartupRunner> startupRunner;

    @Autowired
    public AngelLoginController(AngelSessionManager sessionManager,
                                AngelRestClient restClient,
                                Optional<AngelStartupRunner> startupRunner) {
        this.sessionManager = sessionManager;
        this.restClient     = restClient;
        this.startupRunner  = startupRunner;
    }

    @GetMapping("/status")
    public ResponseEntity<Map<String, Object>> status() {
        boolean connected = sessionManager.getJwtToken() != null
            && !sessionManager.getJwtToken().isBlank();
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("connected",  connected);
        res.put("clientId",   sessionManager.getClientId());
        res.put("endedAt",    sessionManager.getEndedAt());
        res.put("feedToken",  connected ? "acquired" : "not_acquired");
        res.put("wsEnabled",  startupRunner.isPresent());
        res.put("watching",   startupRunner.map(AngelStartupRunner::getWatching).orElse(java.util.List.of()));
        res.put("loginPage",  sessionManager.getLoginPage());
        res.put("message",    connected
            ? "✅ Angel One connected"
            : "❌ Not connected — POST /api/broker/login with clientCode, pin and totp");
        return ResponseEntity.ok(res);
    }

    /** Client code and PIN may be left out: then the ones in .env are used. */
    public record LoginRequest(
        @Schema(example = "A123456", description = "Angel One client code") String clientCode,
        @Schema(example = "1234", description = "Angel One PIN. Used once, never saved") String pin,
        @Schema(example = "123456", description = "6-digit code from your authenticator app") String totp,
        @Schema(example = "", description = "Instead of the three above: the whole browser address after logging in on loginPage (see GET /api/broker/status)")
        String loginPageAddress,
        @Schema(example = "", description = "SmartAPI key. Left out: the one in .env") String apiKey) {

        public LoginRequest(String clientCode, String pin, String totp, String loginPageAddress) {
            this(clientCode, pin, totp, loginPageAddress, null);
        }

        /** So that no log can show the PIN or the key. */
        @Override public String toString() { return "LoginRequest[hidden]"; }
    }

    @PostMapping("/login")
    @Operation(summary = "Connect Angel One. Its token stays in the gateway and every later broker call uses it")
    public ResponseEntity<Map<String, Object>> login(@RequestBody LoginRequest body) {
        if (body.loginPageAddress() != null && !body.loginPageAddress().isBlank()) {
            return connect(() -> {
                sessionManager.useLoginPage(body.loginPageAddress());
                startupRunner.ifPresent(AngelStartupRunner::goLive);
            });
        }
        String code = given(body.clientCode(), sessionManager.getClientId());
        String pin  = given(body.pin(), sessionManager.getPassword());
        String totp = given(body.totp(), "");
        if (!totp.matches("\\d{6}"))
            return ResponseEntity.badRequest().body(Map.of("success", false, "error", "TOTP must be exactly 6 digits"));
        if (code == null || code.equals("NA") || pin == null || pin.equals("NA"))
            return ResponseEntity.badRequest().body(Map.of("success", false, "error", "Send clientCode and pin, or set them in .env"));
        String before = sessionManager.useApiKey(body.apiKey());
        return connect(() -> {
            if (startupRunner.isPresent()) {
                startupRunner.get().connect(code, pin, totp);
            } else {
                sessionManager.login(code, pin, totp);
            }
        }, () -> sessionManager.useApiKey(before));
    }

    private ResponseEntity<Map<String, Object>> connect(Runnable login) {
        return connect(login, () -> {});
    }

    private ResponseEntity<Map<String, Object>> connect(Runnable login, Runnable onFailure) {
        try {
            login.run();
            return ResponseEntity.ok(Map.of(
                "success",   true,
                "message",   "✅ Connected. Every broker call now uses this login",
                "wsConnected", startupRunner.isPresent()
            ));
        } catch (Exception e) {
            onFailure.run();
            log.error("❌ Login failed: {}", e.getMessage());
            return ResponseEntity.internalServerError().body(
                Map.of("success", false, "error", e.getMessage()));
        }
    }

    /** Money in the owner's own Angel One account. Reading only. */
    @GetMapping("/funds")
    public ResponseEntity<Map<String, Object>> funds() {
        var answer = restClient.get("/rest/secure/angelbroking/user/v1/getRMS");
        if (answer == null || !answer.path("status").asBoolean())
            return ResponseEntity.status(503).body(Map.of("error", "Angel One did not say how much money is in the account."));
        var d = answer.path("data");
        return ResponseEntity.ok(Map.of("net", d.path("net").asDouble(), "cash", d.path("availablecash").asDouble(), "used", d.path("utiliseddebits").asDouble()));
    }

    @GetMapping("/test/ltp")
    public ResponseEntity<Map<String, Object>> testLtp(
            @RequestParam(defaultValue = "Nifty 50") String symbol,
            @RequestParam(defaultValue = "26000")    String token,
            @RequestParam(defaultValue = "NSE")      String exchange) {
        try {
            String b = String.format(
                "{\"exchange\":\"%s\",\"tradingsymbol\":\"%s\",\"symboltoken\":\"%s\"}",
                "BSE".equalsIgnoreCase(exchange) ? "BSE" : "NSE", symbol, token);
            var node = restClient.post("/rest/secure/angelbroking/order/v1/getLtpData", b);
            if (node != null && node.path("status").asBoolean())
                return ResponseEntity.ok(Map.of(
                    "success", true, "symbol", symbol,
                    "ltp", node.path("data").path("ltp").asDouble(),
                    // Yesterday's closing price; 0 when Angel One does not send it.
                    "close", node.path("data").path("close").asDouble()));
            return ResponseEntity.ok(Map.of(
                "success", false, "raw", node != null ? node.toString() : "null"));
        } catch (Exception e) {
            return ResponseEntity.internalServerError().body(
                Map.of("success", false, "error", e.getMessage()));
        }
    }

    @PostMapping("/test/order")
    public ResponseEntity<Map<String, Object>> testOrder(
            @RequestBody(required = false) Map<String, String> body) {
        return ResponseEntity.ok(Map.of(
            "success", true,
            "note", "trading.mode=PAPER — use POST /api/manual-trade for full flow"));
    }

    private static String given(String value, String otherwise) {
        return value == null || value.isBlank() ? otherwise : value.trim();
    }
}
