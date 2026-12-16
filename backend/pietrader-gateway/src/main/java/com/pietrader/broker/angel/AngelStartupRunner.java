package com.pietrader.broker.angel;

import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.WatchedIndices;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.CommandLineRunner;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * PIE TRADER — AngelStartupRunner
 *
 * Does NOT block on stdin.
 * TOTP is submitted via REST after app starts:
 *   POST /api/broker/login  {"totp":"123456"}
 *
 * FIX: After building option tokens, we now also add the spot/index token
 * for each watched symbol via tokenService.getSpotToken(symbol).
 * Without subscribing token 26000 (NIFTY), Angel SmartStream never sends
 * the spot price tick → Python spot stays 0.0 → "No option chain data".
 */
@Component
@RequiredArgsConstructor
@Slf4j
public class AngelStartupRunner implements CommandLineRunner {

    private final AngelSessionManager  sessionManager;
    private final AngelTokenService    tokenService;
    private final AngelWebSocketClient webSocketClient;
    private final AngelRestClient      restClient;
    private final AngelHistoryService  history;
    private final WatchedIndices       indices;
    private final LiveStrikes          strikes;

    @Value("${angel.startup.auto:false}")
    private boolean autoStart;

    /** Indices whose option prices are live now. */
    public List<String> getWatching() { return strikes.watching(); }

    @Override
    public void run(String... args) {
        log.info("🚀 PIE Trader started.");
        String totpSecret = sessionManager.getTotpSecret();
        if (autoStart && totpSecret != null && !totpSecret.isBlank() && !"NA".equals(totpSecret)) {
            log.info("🔑 Auto-login with configured TOTP secret...");
            try { connectWithTotp(generateTotp(totpSecret)); }
            catch (Exception e) { log.warn("⚠️ Auto-login failed: {} — POST /api/broker/login", e.getMessage()); }
        } else {
            log.info("⏳ Waiting for TOTP. POST http://localhost:8080/api/broker/login  Body: {\"clientCode\":\"...\",\"pin\":\"...\",\"totp\":\"123456\"}");
        }
    }

    /** With the client code and PIN from .env. */
    public void connectWithTotp(String totp) {
        connect(sessionManager.getClientId(), sessionManager.getPassword(), totp);
    }

    public void connect(String clientCode, String pin, String totp) {
        sessionManager.login(clientCode, pin, totp);
        goLive();
    }

    /** The session manager is logged in: look up today's contracts and open the price stream. */
    public void goLive() {
        if (sessionManager.getFeedToken() == null)
            throw new RuntimeException("Login failed — feedToken is null. Check credentials.");
        log.info("✅ Login OK");
        sessionManager.startSessionMaintenance();

        tokenService.refresh();
        List<String> allTokens = new ArrayList<>(tokenService.getSpotTokens("INDIA VIX"));

        boolean anyPrice = false;
        for (String symbol : indices.symbols()) {
            allTokens.addAll(tokenService.getSpotTokens(symbol));
            tokenService.getNearFuture(symbol).ifPresentOrElse(f -> allTokens.add(f.getToken()),
                () -> log.warn("⚠️ No {} future in the contract list: volume will not be known", symbol));

            double price = lastPrice(symbol);
            if (price <= 0) {
                log.error("❌ No {} price from Angel One yet; its options follow with its first live price", symbol);
                continue;
            }
            anyPrice = true;
            List<String> options = tokenService.optionsAround(symbol, price, LiveStrikes.EACH_SIDE);
            log.info("📊 {} at {}: {} options followed", symbol, price, options.size());
            allTokens.addAll(options);
        }
        if (!anyPrice) throw new IllegalStateException("Angel One gave no price for any of " + indices.symbols());

        webSocketClient.connect(allTokens);
        Thread.ofVirtual().start(() -> { history.send("INDIA VIX"); indices.symbols().forEach(history::send); });
        log.info("✅ WebSocket LIVE for {} — {} tokens subscribed → Kafka pie.market.ticks", indices.symbols(), allTokens.size());
    }

    /** 0 if Angel One gives none: guessing a price would follow strikes far from the market. */
    private double lastPrice(String symbol) {
        String token = tokenService.getIndexToken(symbol);
        if (token == null) return 0;
        AngelInstrument index = tokenService.getTokenInfo(token);
        var node = restClient.post("/rest/secure/angelbroking/order/v1/getLtpData", String.format(
            "{\"exchange\":\"%s\",\"tradingsymbol\":\"%s\",\"symboltoken\":\"%s\"}", index.getExchSeg(), index.getTradingSymbol(), token));
        return node == null ? 0 : node.path("data").path("ltp").asDouble();
    }

    private String generateTotp(String secret) throws Exception {
        long c = System.currentTimeMillis() / 1000 / 30;
        byte[] key = base32Decode(secret.toUpperCase().replaceAll("[^A-Z2-7]", ""));
        byte[] msg = new byte[8];
        for (int i = 7; i >= 0; i--) { msg[i] = (byte)(c & 0xFF); c >>= 8; }
        javax.crypto.Mac mac = javax.crypto.Mac.getInstance("HmacSHA1");
        mac.init(new javax.crypto.spec.SecretKeySpec(key, "HmacSHA1"));
        byte[] h = mac.doFinal(msg);
        int off = h[h.length-1] & 0x0F;
        int code = ((h[off]&0x7F)<<24)|((h[off+1]&0xFF)<<16)|((h[off+2]&0xFF)<<8)|(h[off+3]&0xFF);
        return String.format("%06d", code % 1_000_000);
    }

    private byte[] base32Decode(String s) {
        final String A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
        byte[] out = new byte[s.length() * 5 / 8]; int buf=0,bits=0,idx=0;
        for (char ch : s.toCharArray()) { int p=A.indexOf(ch); if(p<0) continue; buf=(buf<<5)|p; bits+=5; if(bits>=8) out[idx++]=(byte)(buf>>(bits-=8)); }
        return out;
    }
}
