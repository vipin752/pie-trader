package com.pietrader.broker.angel;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import lombok.Getter;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.InputStream;
import java.net.URL;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeFormatterBuilder;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.stream.Collectors;

/**
 * Loads OpenAPIScripMaster.json from classpath first, live URL fallback.
 *
 * ROOT CAUSE FIX:
 * NSE spot tokens in OpenAPIScripMaster.json have instrumenttype="" (empty), NOT "INDEX":
 *   token=26000  → NIFTY      instrumenttype=""      exch_seg=NSE
 *   token=26009  → BANKNIFTY  instrumenttype=""      exch_seg=NSE
 *   token=26037  → FINNIFTY   instrumenttype=""      exch_seg=NSE
 *   token=26074  → MIDCPNIFTY instrumenttype=""      exch_seg=NSE
 *   token=99919000 → SENSEX   instrumenttype=AMXIDX  exch_seg=BSE (its only token)
 * (AMXIDX variants 99926000/99926009 also exist but shorter tokens are preferred)
 *
 * Old code: if (!OPTIDX) continue → these tokens were NEVER loaded into tokenMap.
 * Result: getTokenInfo("26000") = null → WebSocket tick decoded as symbol="UNKNOWN",
 *         optionType="" → Python LiveOptionChain.get_spot("NIFTY") = 0.0 forever →
 *         AngelOptionChainAdapter returns null → {"error":"No option chain data"}.
 */
@Service
@Slf4j
public class AngelTokenService {

    private static final Set<String> SUPPORTED_SPOT_NAMES = Set.of(
            "NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "INDIA VIX"
    );

    // NSE and BSE: index and option segments
    private static boolean isIndexSegment(String exchSeg)  { return "NSE".equalsIgnoreCase(exchSeg) || "BSE".equalsIgnoreCase(exchSeg); }
    private static boolean isOptionSegment(String exchSeg) { return "NFO".equalsIgnoreCase(exchSeg) || "BFO".equalsIgnoreCase(exchSeg); }

    // instrumenttype values that identify spot/index feed tokens (NOT options, NOT futures)
    private static final Set<String> SPOT_INSTRUMENT_TYPES = Set.of(
            "",        // 26000-series: empty instrumenttype
            "AMXIDX"   // 99926000-series: alternate spot token format
    );

    @Value("${angel.contract.master:https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json}")
    private String contractMasterUrl;

    private final ObjectMapper mapper = new ObjectMapper();

    @Getter
    private final Map<String, AngelInstrument>       tokenMap  = new ConcurrentHashMap<>();
    private final Map<String, List<AngelInstrument>> symbolMap = new ConcurrentHashMap<>();

    private static final ZoneId INDIA = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter EXPIRY = new DateTimeFormatterBuilder()
            .parseCaseInsensitive().appendPattern("ddMMMyyyy").toFormatter(Locale.ENGLISH);

    // index → its futures, for volume: an index itself has none
    private final Map<String, List<AngelInstrument>> futures = new ConcurrentHashMap<>();

    // index → every token Angel One lists for it (99926000 and 26000 for NIFTY)
    private final Map<String, List<String>> spotTokenMap = new ConcurrentHashMap<>();
    private volatile LocalDate downloadedOn;

    /** Sector indices, shares, commodity and currency futures that are only looked at: Angel One's name → contract. */
    private final Map<String, AngelInstrument> lookedAt = new ConcurrentHashMap<>();
    private static final Set<String> CUES = Set.of("CRUDEOIL", "GOLD", "USDINR");

    @PostConstruct
    public void loadMasterContract() {
        List<Map<String, Object>> data = loadFromClasspath();
        if (data == null || data.isEmpty()) {
            log.warn("Classpath contract missing — downloading live");
            data = loadFromUrl();
        }
        if (data == null || data.isEmpty()) {
            log.error("Failed to load contract from any source"); return;
        }
        parseAndIndex(data);
        log.info("Angel contract loaded: {} option tokens | spot tokens: {}",
                tokenMap.size() - spotTokenMap.size(), spotTokenMap);
    }

    /**
     * Contracts change every week, so the bundled list is only good for starting up.
     * Called at each login; downloads once a day and keeps the old list if that fails.
     */
    public synchronized void refresh() {
        LocalDate today = LocalDate.now(INDIA);
        if (today.equals(downloadedOn)) return;
        List<Map<String, Object>> data = loadFromUrl();
        if (data == null || data.isEmpty()) {
            log.error("❌ Today's contract list was not downloaded; new weekly options may be missing");
            return;
        }
        parseAndIndex(data);
        downloadedOn = today;
        log.info("📄 Contract list updated: {} tokens", tokenMap.size());
    }

    private List<Map<String, Object>> loadFromClasspath() {
        try {
            InputStream is = getClass().getClassLoader().getResourceAsStream("angel/OpenAPIScripMaster.json");
            if (is == null) return null;
            List<Map<String, Object>> d = mapper.readValue(is, new TypeReference<>(){});
            log.info("Contract loaded from classpath: {} records", d.size());
            return d;
        } catch (Exception e) { log.warn("Classpath load failed: {}", e.getMessage()); return null; }
    }

    public List<Map<String, Object>> loadFromUrl() {
        try {
            // CR-001.D: this used to call SslConfig.applyGlobalSslBypass()
            // here too — removed along with that method. Standard JVM
            // certificate verification applies to this download now.
            log.info("Downloading contract from: {}", contractMasterUrl);
            List<Map<String, Object>> d = mapper.readValue(new URL(contractMasterUrl).openStream(), new TypeReference<>(){});
            log.info("Live contract downloaded: {} records", d.size());
            return d;
        } catch (Exception e) { log.error("URL contract load failed: {}", e.getMessage()); return null; }
    }

    private void parseAndIndex(List<Map<String, Object>> data) {
        tokenMap.clear();
        symbolMap.clear();
        spotTokenMap.clear();
        futures.clear();
        lookedAt.clear();

        for (Map<String, Object> item : data) {
            String instrument = Optional.ofNullable((String) item.get("instrumenttype")).orElse("");
            String exchSeg    = Optional.ofNullable((String) item.get("exch_seg")).orElse("");
            String token      = (String) item.get("token");
            if (token == null || token.isBlank()) continue;
            keepToLookAt(item, instrument, exchSeg, token);

            // ── OPTION TOKENS (OPTIDX; NFO, or BFO for SENSEX) ─────────────
            if ("OPTIDX".equalsIgnoreCase(instrument) && isOptionSegment(exchSeg)) {
                AngelInstrument inst = new AngelInstrument();
                inst.setToken(token);
                inst.setSymbol((String) item.get("symbol"));
                inst.setName((String) item.get("name"));
                inst.setExpiry((String) item.get("expiry"));
                inst.setStrike((String) item.get("strike"));
                inst.setInstrumentType(instrument);
                inst.setExchSeg(exchSeg);
                try {
                    inst.setExpiryDate(LocalDate.parse(inst.getExpiry(), EXPIRY));
                    inst.setStrikePrice(
                            (int)(Double.parseDouble(
                                    Optional.ofNullable(inst.getStrike()).orElse("0")) / 100));
                } catch (Exception e) { continue; }
                String sym = inst.getSymbol();
                if (sym != null) {
                    if      (sym.endsWith("CE")) inst.setOptionType("CE");
                    else if (sym.endsWith("PE")) inst.setOptionType("PE");
                }
                tokenMap.put(inst.getToken(), inst);
                symbolMap.computeIfAbsent(
                        Optional.ofNullable(inst.getName()).orElse("").toUpperCase(),
                        k -> new ArrayList<>()
                ).add(inst);
                continue;
            }

            if ("FUTIDX".equalsIgnoreCase(instrument) && isOptionSegment(exchSeg)) {
                AngelInstrument future = new AngelInstrument();
                future.setToken(token);
                future.setSymbol((String) item.get("symbol"));
                future.setName(Optional.ofNullable((String) item.get("name")).orElse("").toUpperCase());
                future.setExpiry((String) item.get("expiry"));
                future.setInstrumentType(instrument);
                future.setExchSeg(exchSeg);
                future.setOptionType("FUT");
                try { future.setExpiryDate(LocalDate.parse(future.getExpiry(), EXPIRY)); } catch (Exception e) { continue; }
                tokenMap.put(token, future);
                futures.computeIfAbsent(future.getName(), k -> new ArrayList<>()).add(future);
                continue;
            }

            // ── FIX: SPOT TOKENS (NSE or BSE, empty or AMXIDX instrumenttype) ───────
            // These tokens deliver index spot price via Angel SmartStream WebSocket.
            // Condition: exch_seg=NSE or BSE + name matches a supported symbol
            //            + instrumenttype is "" or "AMXIDX" (NOT options/futures)
            if (isIndexSegment(exchSeg) && SPOT_INSTRUMENT_TYPES.contains(instrument)) {
                String name = (String) item.get("name");
                if (name == null) continue;
                String nameUpper = name.toUpperCase();
                if (!SUPPORTED_SPOT_NAMES.contains(nameUpper)) continue;

                AngelInstrument spot = new AngelInstrument();
                spot.setToken(token);
                spot.setName(nameUpper);
                spot.setSymbol(nameUpper);
                spot.setTradingSymbol((String) item.get("symbol"));
                spot.setOptionType("SPOT");    // Python LiveOptionChain checks optionType=="SPOT"
                spot.setInstrumentType(instrument);
                spot.setExchSeg(exchSeg.toUpperCase());
                spot.setStrikePrice(0);

                // Register in tokenMap so WebSocket tick lookup works
                tokenMap.put(token, spot);

                spotTokenMap.computeIfAbsent(nameUpper, k -> new ArrayList<>()).add(token);
            }
        }

        spotTokenMap.forEach((sym, tok) ->
                log.info("📍 Spot token: {} → {}", sym, tok));
    }

    private void keepToLookAt(Map<String, Object> item, String instrument, String exchSeg, String token) {
        String symbol = Optional.ofNullable((String) item.get("symbol")).orElse(""), name = Optional.ofNullable((String) item.get("name")).orElse("");
        boolean future = instrument.startsWith("FUT") && CUES.contains(name), gift = (symbol + " " + name).toUpperCase(Locale.ENGLISH).matches(".*GIFT.?NIFTY.*") && !instrument.startsWith("OPT");
        if (!future && !gift && !("NSE".equals(exchSeg) && ("AMXIDX".equals(instrument) || symbol.endsWith("-EQ")))) return;
        AngelInstrument it = new AngelInstrument();
        it.setToken(token);
        it.setName(name);
        it.setSymbol(symbol);
        it.setTradingSymbol(symbol);
        it.setExchSeg(exchSeg);
        if (future) {
            try { it.setExpiryDate(LocalDate.parse((String) item.get("expiry"), EXPIRY)); } catch (Exception e) { return; }
            if (it.getExpiryDate().isBefore(LocalDate.now(INDIA))) return;
        }
        lookedAt.merge(future ? name : gift ? "GIFT NIFTY" : symbol, it, (a, b) -> future && b.getExpiryDate().isBefore(a.getExpiryDate()) ? b : a);
    }

    /** "Nifty IT", "HDFCBANK-EQ", "CRUDEOIL" (the nearest future) or "GIFT NIFTY"; empty when Angel One does not list it. */
    public Optional<AngelInstrument> toLookAt(String name) { return Optional.ofNullable(lookedAt.get(name)); }

    // ── PUBLIC API — all methods below are UNCHANGED (zero regression) ───────

    public AngelInstrument getTokenInfo(String token) { return tokenMap.get(token); }

    public List<AngelInstrument> getOptions(String symbol) {
        return symbolMap.getOrDefault(symbol.toUpperCase(), Collections.emptyList());
    }

    /** The nearest expiry after today. Contracts that end today are used only when asked for by their date. */
    public Optional<LocalDate> getNearestExpiry(String symbol) {
        LocalDate today = LocalDate.now(INDIA);
        return getOptions(symbol).stream().map(AngelInstrument::getExpiryDate)
                .filter(d -> d.isAfter(today)).min(Comparator.naturalOrder());
    }

    /** Both options of the {@code eachSide} listed strikes below and above the one nearest to {@code price},
     *  for the nearest expiry, and on an expiry day also for the contracts that end today. */
    public List<String> optionsAround(String symbol, double price, int eachSide) {
        List<String> around = new ArrayList<>(optionsAround(symbol, price, eachSide, LocalDate.now(INDIA)));
        getNearestExpiry(symbol).ifPresent(next -> around.addAll(optionsAround(symbol, price, eachSide, next)));
        return around;
    }

    public List<String> optionsAround(String symbol, double price, int eachSide, LocalDate expiry) {
        TreeMap<Integer, List<String>> byStrike = new TreeMap<>();
        for (AngelInstrument o : getOptions(symbol))
            if (o.getExpiryDate().equals(expiry)) byStrike.computeIfAbsent(o.getStrikePrice(), k -> new ArrayList<>()).add(o.getToken());
        if (byStrike.isEmpty() || price <= 0) return List.of();
        List<Integer> strikes = new ArrayList<>(byStrike.keySet());
        int nearest = strikes.indexOf(Collections.min(strikes, Comparator.comparingDouble(k -> Math.abs(k - price))));
        return strikes.subList(Math.max(0, nearest - eachSide), Math.min(strikes.size(), nearest + eachSide + 1)).stream()
                .flatMap(k -> byStrike.get(k).stream()).toList();
    }

    /** Every listed expiry from today on, first the nearest. */
    public List<LocalDate> getExpiries(String symbol) {
        LocalDate today = LocalDate.now(INDIA);
        return getOptions(symbol).stream().map(AngelInstrument::getExpiryDate).filter(d -> !d.isBefore(today)).distinct().sorted().toList();
    }

    /** Any listed option; with no expiry given, the nearest after today. */
    public Optional<AngelInstrument> findOption(String symbol, int strike, String type, LocalDate expiry) {
        LocalDate wanted = expiry != null ? expiry : getNearestExpiry(symbol).orElse(null);
        return getOptions(symbol).stream()
                .filter(o -> o.getStrikePrice() == strike && type.equalsIgnoreCase(o.getOptionType()) && o.getExpiryDate().equals(wanted)).findFirst();
    }

    /** Angel One lists an index under two tokens; subscribing to both is harmless. */
    public List<String> getSpotTokens(String symbol) {
        return spotTokenMap.getOrDefault(symbol.toUpperCase(), List.of());
    }

    /** The near-month future; on its expiry day still the expiring one. */
    public Optional<AngelInstrument> getNearFuture(String symbol) {
        LocalDate today = LocalDate.now(INDIA);
        return futures.getOrDefault(symbol.toUpperCase(), List.of()).stream()
                .filter(f -> !f.getExpiryDate().isBefore(today)).min(Comparator.comparing(AngelInstrument::getExpiryDate));
    }

    /** The token its price and history requests accept, e.g. 99926000 for NIFTY. */
    public String getIndexToken(String symbol) {
        return getSpotTokens(symbol).stream().filter(t -> "AMXIDX".equals(tokenMap.get(t).getInstrumentType())).findFirst().orElse(null);
    }
}
