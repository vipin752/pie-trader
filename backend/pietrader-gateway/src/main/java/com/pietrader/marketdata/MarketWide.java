package com.pietrader.marketdata;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelRestClient;
import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.broker.angel.AngelTokenService;

import lombok.RequiredArgsConstructor;

/** The market around the index: sectors, how many big shares rise, and what Angel One has of the world. Only shown. */
@Service
@RequiredArgsConstructor
public class MarketWide {

    private static final long KEEP_MS = 60_000, ONE_REQUEST_MS = 1_100;
    private static final int PER_REQUEST = 50;

    private static final Map<String, String> SECTORS = names("Nifty Bank", "Banks", "Nifty Fin Service", "Financial services", "Nifty IT", "IT",
        "Nifty Auto", "Auto", "Nifty Pharma", "Pharma", "Nifty FMCG", "FMCG", "Nifty Metal", "Metal", "Nifty Energy", "Energy",
        "Nifty Realty", "Realty", "Nifty PSU Bank", "PSU banks", "Nifty Media", "Media", "Nifty Infra", "Infrastructure");
    private static final Map<String, String> CUES = names("CRUDEOIL", "Crude oil, MCX future", "GOLD", "Gold, MCX future", "USDINR", "US dollar in rupees, future", "GIFT NIFTY", "GIFT NIFTY");
    /** The shares of NIFTY 50 as we know them. NSE changes a few twice a year, so the page says "big shares", not "NIFTY 50". */
    private static final List<String> SHARES = List.of(("ADANIENT ADANIPORTS APOLLOHOSP ASIANPAINT AXISBANK BAJAJ-AUTO BAJFINANCE BAJAJFINSV BEL BHARTIARTL CIPLA COALINDIA DRREDDY "
        + "EICHERMOT ETERNAL GRASIM HCLTECH HDFCBANK HDFCLIFE HINDALCO HINDUNILVR ICICIBANK INDIGO INFY ITC JIOFIN JSWSTEEL KOTAKBANK LT M&M MARUTI MAXHEALTH NESTLEIND "
        + "NTPC ONGC POWERGRID RELIANCE SBILIFE SBIN SHRIRAMFIN SUNPHARMA TCS TATACONSUM TMPV TATASTEEL TECHM TITAN TRENT ULTRACEMCO WIPRO").split(" "));

    private final AngelSessionManager session;
    private final AngelTokenService   tokens;
    private final AngelRestClient     angel;
    private final ObjectMapper        json;

    /** {@code price} is null when Angel One does not list it or gave no price; then {@code note} says which. */
    public record Value(String name, Double price, Double changePct, String note) {}

    /** {@code counted}: how many of the {@code asked} shares had a price. */
    public record Breadth(int up, int down, int same, int counted, int asked, List<Value> best, List<Value> worst) {}

    public record Wide(long readAt, List<Value> sectors, Breadth shares, List<Value> cues) {}

    private Wide kept;

    public synchronized Wide now() {
        if (session.getJwtToken() == null || session.getJwtToken().isBlank()) throw new IllegalStateException("Connect Angel One first. Its prices fill this page.");
        if (kept != null && System.currentTimeMillis() - kept.readAt() < KEEP_MS) return kept;
        List<String> names = new ArrayList<>(SHARES.stream().map(s -> s + "-EQ").toList());
        names.addAll(SECTORS.keySet());
        names.addAll(CUES.keySet());
        Map<String, Value> read = read(names);
        if (read.isEmpty()) throw new IllegalStateException("Angel One gave no prices. Its login may have ended: connect again.");
        List<Value> shares = SHARES.stream().filter(s -> read.containsKey(s + "-EQ")).map(s -> new Value(s, read.get(s + "-EQ").price(), read.get(s + "-EQ").changePct(), null))
            .sorted((a, b) -> Double.compare(b.changePct(), a.changePct())).toList();
        int up = (int) shares.stream().filter(v -> v.changePct() > 0).count(), down = (int) shares.stream().filter(v -> v.changePct() < 0).count();
        Breadth breadth = new Breadth(up, down, shares.size() - up - down, shares.size(), SHARES.size(), shares.stream().limit(3).toList(), shares.reversed().stream().limit(3).toList());
        kept = new Wide(System.currentTimeMillis(), named(SECTORS, read), breadth, named(CUES, read));
        return kept;
    }

    private List<Value> named(Map<String, String> wanted, Map<String, Value> read) {
        return wanted.entrySet().stream().map(e -> {
            Value v = read.get(e.getKey());
            String note = v != null ? null : tokens.toLookAt(e.getKey()).isEmpty() ? "Not in Angel One's list" : "No price now";
            return new Value(e.getValue(), v == null ? null : v.price(), v == null ? null : v.changePct(), note);
        }).toList();
    }

    private Map<String, Value> read(List<String> names) {
        Map<String, String> nameOf = new LinkedHashMap<>(); // exchange and token → name
        names.forEach(n -> tokens.toLookAt(n).ifPresent(i -> nameOf.put(i.getExchSeg() + i.getToken(), n)));
        List<AngelInstrument> listed = names.stream().flatMap(n -> tokens.toLookAt(n).stream()).toList();
        Map<String, Value> out = new LinkedHashMap<>();
        for (int from = 0; from < listed.size(); from += PER_REQUEST) {
            if (from > 0) pause();
            Map<String, List<String>> byExchange = new LinkedHashMap<>();
            listed.subList(from, Math.min(listed.size(), from + PER_REQUEST)).forEach(i -> byExchange.computeIfAbsent(i.getExchSeg(), k -> new ArrayList<>()).add(i.getToken()));
            JsonNode answer = angel.post("/rest/secure/angelbroking/market/v1/quote/", write(Map.of("mode", "OHLC", "exchangeTokens", byExchange)));
            if (answer == null) continue;
            for (JsonNode q : answer.path("data").path("fetched")) {
                String name = nameOf.get(q.path("exchange").asText() + q.path("symbolToken").asText());
                double price = q.path("ltp").asDouble(), before = q.path("close").asDouble();
                if (name == null || price <= 0 || before <= 0) continue;
                out.put(name, new Value(name, price, BigDecimal.valueOf((price / before - 1) * 100).setScale(2, RoundingMode.HALF_UP).doubleValue(), null));
            }
        }
        return out;
    }

    /** Angel One allows one such request a second. */
    private static void pause() {
        try {
            Thread.sleep(ONE_REQUEST_MS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Stopped.");
        }
    }

    private String write(Object body) {
        try {
            return json.writeValueAsString(body);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static Map<String, String> names(String... pairs) {
        Map<String, String> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) out.put(pairs[i], pairs[i + 1]);
        return out;
    }
}
