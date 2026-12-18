package com.pietrader.options;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;

import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelRestClient;
import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.broker.angel.AngelTokenService;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.marketdata.WatchedIndices;

import lombok.RequiredArgsConstructor;

/**
 * The option chain of an index for any listed expiry, straight from the owner's broker.
 * Java fetches the prices; Python reads them (volatility, Greeks, where writers sit).
 */
@Service
@RequiredArgsConstructor
public class OptionChainService {

    /** 24 strikes below and above: 98 options, so two requests of at most 50. */
    private static final int EACH_SIDE = 24, PER_REQUEST = 50;
    private static final long ONE_REQUEST_MS = 1_100, KEEP_MS = 10_000; // Angel One allows one such request a second
    private static final DateTimeFormatter FEED_TIME = new DateTimeFormatterBuilder().parseCaseInsensitive()
        .appendPattern("dd-MMM-yyyy HH:mm:ss").toFormatter(Locale.ENGLISH);

    private final AngelSessionManager   session;
    private final AngelTokenService     tokens;
    private final AngelRestClient       angel;
    private final PythonAnalyticsClient python;
    private final WatchedIndices        indices;
    private final Environment           env;
    private final ObjectMapper          json;

    public enum Kind { WEEKLY, MONTHLY }

    public record Expiry(LocalDate date, Kind kind) {}

    /** {@code close} is the day before's. Open interest and volume are as Angel One sends them. */
    public record Side(double price, double close, double bid, double ask, long volume, long oi) {}

    /** Either side is null when that option had no answer. */
    public record Row(int strike, Side call, Side put) {}

    /** {@code reading} comes from Python; null when it does not answer, and then only the prices are shown. */
    public record Chain(String symbol, int lot, double spot, double spotClose, LocalDate expiry, List<Expiry> expiries,
                        LocalDateTime asOf, List<Row> rows, JsonNode reading) {}

    private record Kept(long at, Chain chain) {}

    private final Map<String, Kept> kept = new HashMap<>();
    private long lastRequest;

    /** One at a time, so that several open tabs share an answer and stay below the broker's limit. */
    public synchronized Chain chain(String symbol, LocalDate wanted) {
        if (!indices.contains(symbol)) throw new IllegalArgumentException(symbol + " is not one of the followed indices " + indices.symbols() + ".");
        if (session.getJwtToken() == null || session.getJwtToken().isBlank()) throw new IllegalStateException("Connect Angel One first. Its prices fill this page.");
        List<LocalDate> listed = tokens.getExpiries(symbol);
        if (listed.isEmpty()) throw new IllegalStateException("Angel One's contract list has no " + symbol + " options from today on. Connect again to load today's list.");
        LocalDate expiry = wanted == null ? listed.get(0) : wanted;
        if (!listed.contains(expiry)) throw new IllegalArgumentException(symbol + " has no options that end on " + expiry + ".");

        String key = symbol + expiry;
        Kept before = kept.get(key);
        if (before != null && System.currentTimeMillis() - before.at() < KEEP_MS) return before.chain();
        Chain chain = load(symbol, expiry, withKind(listed));
        kept.put(key, new Kept(System.currentTimeMillis(), chain));
        return chain;
    }

    /** The last one listed in a month is the monthly expiry; the others are weekly. */
    static List<Expiry> withKind(List<LocalDate> sorted) {
        List<Expiry> out = new ArrayList<>();
        for (int i = 0; i < sorted.size(); i++) {
            boolean last = i == sorted.size() - 1 || !sorted.get(i + 1).withDayOfMonth(1).equals(sorted.get(i).withDayOfMonth(1));
            out.add(new Expiry(sorted.get(i), last ? Kind.MONTHLY : Kind.WEEKLY));
        }
        return out;
    }

    private Chain load(String symbol, LocalDate expiry, List<Expiry> expiries) {
        AngelInstrument index = tokens.getTokenInfo(tokens.getIndexToken(symbol));
        JsonNode price = angel.post("/rest/secure/angelbroking/order/v1/getLtpData", write(Map.of(
            "exchange", index.getExchSeg(), "tradingsymbol", index.getTradingSymbol(), "symboltoken", index.getToken())));
        double spot = price == null ? 0 : price.path("data").path("ltp").asDouble();
        if (spot <= 0) throw new IllegalStateException("Angel One gave no " + symbol + " price. " + reason(price));

        List<String> wanted = tokens.optionsAround(symbol, spot, EACH_SIDE, expiry);
        Map<Integer, Side[]> strikes = new TreeMap<>();
        LocalDateTime asOf = null;
        JsonNode answer = null;
        for (int from = 0; from < wanted.size(); from += PER_REQUEST) {
            List<String> part = wanted.subList(from, Math.min(wanted.size(), from + PER_REQUEST));
            answer = quotes(tokens.getTokenInfo(part.get(0)).getExchSeg(), part);
            if (answer == null || !answer.path("status").asBoolean()) break;
            for (JsonNode q : answer.path("data").path("fetched")) {
                AngelInstrument o = tokens.getTokenInfo(q.path("symbolToken").asText());
                if (o == null) continue;
                strikes.computeIfAbsent(o.getStrikePrice(), k -> new Side[2])["CE".equals(o.getOptionType()) ? 0 : 1] =
                    new Side(q.path("ltp").asDouble(), q.path("close").asDouble(), q.path("depth").path("buy").path(0).path("price").asDouble(),
                        q.path("depth").path("sell").path(0).path("price").asDouble(), q.path("tradeVolume").asLong(), q.path("opnInterest").asLong());
                LocalDateTime at = time(q.path("exchFeedTime").asText());
                if (at != null && (asOf == null || at.isAfter(asOf))) asOf = at;
            }
        }
        if (strikes.isEmpty()) throw new IllegalStateException("Angel One gave no option prices. " + reason(answer));
        List<Row> rows = strikes.entrySet().stream().map(e -> new Row(e.getKey(), e.getValue()[0], e.getValue()[1])).toList();
        int lot = env.getRequiredProperty("trading.lot-size." + symbol, Integer.class);
        Chain prices = new Chain(symbol, lot, spot, price.path("data").path("close").asDouble(), expiry, expiries, asOf, rows, null);
        return new Chain(symbol, lot, spot, prices.spotClose(), expiry, expiries, asOf, rows, python.readChain(json.valueToTree(prices)));
    }

    private JsonNode quotes(String exchange, List<String> part) {
        long wait = lastRequest + ONE_REQUEST_MS - System.currentTimeMillis();
        if (wait > 0) {
            try {
                Thread.sleep(wait);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Stopped.");
            }
        }
        lastRequest = System.currentTimeMillis();
        return angel.post("/rest/secure/angelbroking/market/v1/quote/", write(Map.of("mode", "FULL", "exchangeTokens", Map.of(exchange, part))));
    }

    private static LocalDateTime time(String text) {
        try {
            return LocalDateTime.parse(text, FEED_TIME).truncatedTo(ChronoUnit.SECONDS);
        } catch (Exception e) {
            return null;
        }
    }

    private static String reason(JsonNode answer) {
        String said = answer == null ? "" : answer.path("message").asText("");
        return said.isBlank() || "SUCCESS".equals(said) ? "Its login may have ended: connect again." : "It said: " + said;
    }

    private String write(Object body) {
        try {
            return json.writeValueAsString(body);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
