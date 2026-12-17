package com.pietrader.broker;

import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelTokenService;
import org.junit.jupiter.api.*;
import static org.assertj.core.api.Assertions.*;
import java.util.List;

@DisplayName("AngelTokenService — Contract Load + Token Query Tests")
class AngelTokenServiceTest {

    private AngelTokenService service;

    @BeforeEach void setUp() {
        service = new AngelTokenService();
        service.loadMasterContract();
    }

    @Test @DisplayName("Contract loads: tokens present")
    void contractLoads() {
        assertThat(service.getTokenMap()).isNotEmpty();
        System.out.println("✅ Tokens: " + service.getTokenMap().size());
    }

    @Test @DisplayName("All NIFTY option tokens OPTIDX/NFO")
    void allOptIdxNfo() {
        // getTokenMap() is the FULL raw contract master — equities, futures,
        // commodities (AMXIDX), SPOT entries, other segments — not just
        // NIFTY options, so asserting this over every token is false by
        // construction against real data. Scope to NIFTY options, like the
        // rest of this file's tests already do via getOptions("NIFTY").
        service.getOptions("NIFTY").forEach(i -> {
            assertThat(i.getInstrumentType()).isEqualToIgnoringCase("OPTIDX");
            assertThat(i.getExchSeg()).isEqualToIgnoringCase("NFO");
        });
    }

    @Test @DisplayName("All NIFTY option tokens CE or PE")
    void allCeOrPe() {
        service.getOptions("NIFTY").forEach(i -> assertThat(i.getOptionType()).isIn("CE","PE"));
    }

    @Test @DisplayName("Strike prices positive (paisa/100 correct)")
    void strikePositive() {
        service.getOptions("NIFTY").stream().limit(100).forEach(i -> assertThat(i.getStrikePrice()).isPositive());
    }

    @Test @DisplayName("NIFTY options exist")
    void niftyOptionsExist() {
        List<AngelInstrument> opts = service.getOptions("NIFTY");
        assertThat(opts).isNotEmpty();
        System.out.println("✅ NIFTY options: " + opts.size());
    }

    @Test @DisplayName("BANKNIFTY options exist")
    void bankNiftyOptionsExist() { assertThat(service.getOptions("BANKNIFTY")).isNotEmpty(); }

    @Test @DisplayName("Unknown symbol returns empty")
    void unknownSymbolEmpty() { assertThat(service.getOptions("UNKNOWN_XYZ")).isEmpty(); }

    @Test @DisplayName("getOptions is case-insensitive")
    void caseInsensitive() {
        assertThat(service.getOptions("nifty").size()).isEqualTo(service.getOptions("NIFTY").size());
    }

    @Test @DisplayName("Nearest expiry is the first real date after today, not the first in alphabetical order")
    void nearestExpiry() throws Exception {
        var today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata"));
        var format = java.time.format.DateTimeFormatter.ofPattern("ddMMMyyyy", java.util.Locale.ENGLISH);
        var rows = new java.util.ArrayList<java.util.Map<String, Object>>();
        for (int days : new int[]{-30, 0, 400, 7, 35})
            rows.add(java.util.Map.of("token", "T" + days, "symbol", "X" + days + "CE", "name", "NIFTY", "strike", "2600000.000000",
                "expiry", today.plusDays(days).format(format).toUpperCase(), "instrumenttype", "OPTIDX", "exch_seg", "NFO"));
        org.springframework.test.util.ReflectionTestUtils.invokeMethod(service, "parseAndIndex", rows);
        assertThat(service.getNearestExpiry("NIFTY")).contains(today.plusDays(7));
        assertThat(service.optionsAround("NIFTY", 26100, 10)).as("today's, for expiry-day trades, and the next").containsExactly("T0", "T7");
        assertThat(service.getNearestExpiry("UNKNOWN_XYZ")).isEmpty();
    }

    @Test @DisplayName("Near-month future: the first not yet expired, and never listed as an option")
    void nearFuture() {
        var today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata"));
        var format = java.time.format.DateTimeFormatter.ofPattern("ddMMMyyyy", java.util.Locale.ENGLISH);
        var rows = new java.util.ArrayList<java.util.Map<String, Object>>();
        for (int days : new int[]{35, -1, 0, 70})
            rows.add(java.util.Map.of("token", "F" + days, "symbol", "X" + days + "FUT", "name", "NIFTY", "strike", "-1.000000",
                "expiry", today.plusDays(days).format(format).toUpperCase(), "instrumenttype", "FUTIDX", "exch_seg", "NFO"));
        org.springframework.test.util.ReflectionTestUtils.invokeMethod(service, "parseAndIndex", rows);
        assertThat(service.getNearFuture("NIFTY").orElseThrow().getToken()).isEqualTo("F0");
        assertThat(service.getTokenInfo("F35").getOptionType()).isEqualTo("FUT");
        assertThat(service.getOptions("NIFTY")).isEmpty();
        assertThat(service.getNearFuture("UNKNOWN_XYZ")).isEmpty();
    }

    @Test @DisplayName("Index tokens: both are subscribed, history uses the 99926 one")
    void indexTokens() {
        assertThat(service.getSpotTokens("NIFTY")).containsExactlyInAnyOrder("26000", "99926000");
        assertThat(service.getIndexToken("NIFTY")).isEqualTo("99926000");
        assertThat(service.getIndexToken("BANKNIFTY")).isEqualTo("99926009");
        assertThat(service.getIndexToken("UNKNOWN_XYZ")).isNull();
    }

    @Test @DisplayName("A failed download keeps the list already loaded")
    void refreshFailureKeepsList() {
        org.springframework.test.util.ReflectionTestUtils.setField(service, "contractMasterUrl", "file:///missing");
        service.refresh();
        assertThat(service.getOptions("NIFTY")).isNotEmpty();
    }

    @Test @DisplayName("loadFromUrl downloads contract (network test)")
    @Tag("network")
    void loadFromUrl() {
        try {
            var data = service.loadFromUrl();
            assertThat(data).isNotNull().isNotEmpty();
            System.out.println("✅ Live download: " + data.size() + " records");
        } catch (Exception e) {
            Assumptions.assumeTrue(false, "Network unavailable: " + e.getMessage());
        }
    }

    private int getAtm(String sym) {
        return (int) service.getOptions(sym).stream()
            .filter(i -> i.getExpiry().equals(service.getNearestExpiry(sym)))
            .mapToInt(AngelInstrument::getStrikePrice).average().orElse(23000);
    }
}
