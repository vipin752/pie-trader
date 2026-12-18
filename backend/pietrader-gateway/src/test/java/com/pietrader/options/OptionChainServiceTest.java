package com.pietrader.options;

import java.time.LocalDate;
import java.util.List;
import java.util.stream.IntStream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

import com.fasterxml.jackson.databind.JsonNode;
import com.pietrader.broker.angel.AngelInstrument;
import com.pietrader.broker.angel.AngelRestClient;
import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.broker.angel.AngelTokenService;
import com.pietrader.client.PythonAnalyticsClient;
import com.pietrader.config.JacksonConfig;
import com.pietrader.marketdata.WatchedIndices;
import com.pietrader.options.OptionChainService.Expiry;
import com.pietrader.options.OptionChainService.Kind;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

class OptionChainServiceTest {

    private static final LocalDate EXPIRY = LocalDate.of(2026, 12, 22);
    private final com.fasterxml.jackson.databind.ObjectMapper json = new JacksonConfig().objectMapper();
    private final AngelSessionManager session = mock(AngelSessionManager.class);
    private final AngelTokenService tokens = mock(AngelTokenService.class);
    private final AngelRestClient angel = mock(AngelRestClient.class);
    private final PythonAnalyticsClient python = mock(PythonAnalyticsClient.class);
    private final MockEnvironment env = new MockEnvironment().withProperty("angel.watch.symbols", "NIFTY").withProperty("trading.lot-size.NIFTY", "65");
    private final OptionChainService chains = new OptionChainService(session, tokens, angel, python, new WatchedIndices(env), env, json);

    private static AngelInstrument instrument(String token, int strike, String type, String exchange) {
        AngelInstrument i = new AngelInstrument();
        i.setToken(token); i.setStrikePrice(strike); i.setOptionType(type); i.setExchSeg(exchange); i.setTradingSymbol("Nifty 50");
        return i;
    }

    private JsonNode node(String text) {
        try { return json.readTree(text); } catch (Exception e) { throw new IllegalStateException(e); }
    }

    @BeforeEach
    void connected() {
        when(session.getJwtToken()).thenReturn("t");
        when(tokens.getExpiries("NIFTY")).thenReturn(List.of(EXPIRY, LocalDate.of(2026, 12, 29), LocalDate.of(2027, 1, 5)));
        when(tokens.getIndexToken("NIFTY")).thenReturn("99926000");
        when(tokens.getTokenInfo("99926000")).thenReturn(instrument("99926000", 0, "SPOT", "NSE"));
        List<String> options = IntStream.range(0, 98).mapToObj(i -> "" + i).toList();
        for (int i = 0; i < 98; i++) when(tokens.getTokenInfo("" + i)).thenReturn(instrument("" + i, 24_500 + i / 2 * 50, i % 2 == 0 ? "CE" : "PE", "NFO"));
        when(tokens.optionsAround(eq("NIFTY"), anyDouble(), anyInt(), eq(EXPIRY))).thenReturn(options);
        when(angel.post(contains("getLtpData"), any())).thenReturn(node("{\"status\":true,\"data\":{\"ltp\":25728.55,\"close\":25660.25}}"));
    }

    private void quotes() {
        when(angel.post(contains("quote"), any())).thenAnswer(call -> {
            StringBuilder out = new StringBuilder();
            for (JsonNode t : node(call.getArgument(1)).path("exchangeTokens").path("NFO"))
                out.append(out.isEmpty() ? "" : ",").append("{\"symbolToken\":\"").append(t.asText()).append("\",\"ltp\":100.5,\"close\":90,\"tradeVolume\":650,\"opnInterest\":1300,")
                    .append("\"exchFeedTime\":\"18-Dec-2026 15:30:00\",\"depth\":{\"buy\":[{\"price\":100.4}],\"sell\":[{\"price\":100.6}]}}");
            return node("{\"status\":true,\"message\":\"SUCCESS\",\"data\":{\"fetched\":[" + out + "]}}");
        });
    }

    @Test
    void theLastExpiryOfAMonthIsTheMonthlyOne() {
        assertThat(OptionChainService.withKind(List.of(EXPIRY, LocalDate.of(2026, 12, 29), LocalDate.of(2027, 1, 5), LocalDate.of(2027, 1, 28), LocalDate.of(2027, 3, 30))))
            .extracting(Expiry::kind).containsExactly(Kind.WEEKLY, Kind.MONTHLY, Kind.WEEKLY, Kind.MONTHLY, Kind.MONTHLY);
    }

    @Test
    void everyStrikeHasBothSidesAndTheBrokerIsAskedAtMostFiftyAtATime() {
        quotes();
        when(python.readChain(any())).thenReturn(node("{\"max_pain\":25700}"));

        var chain = chains.chain("NIFTY", null);

        assertThat(chain.rows()).hasSize(49).allMatch(r -> r.call() != null && r.put() != null);
        assertThat(chain.rows().get(0).strike()).isEqualTo(24_500);
        assertThat(chain.rows().get(0).call()).isEqualTo(new OptionChainService.Side(100.5, 90, 100.4, 100.6, 650, 1300));
        assertThat(chain.asOf()).hasToString("2026-12-18T15:30");
        assertThat(chain.reading().path("max_pain").asInt()).isEqualTo(25_700);
        verify(angel, times(2)).post(contains("quote"), any());
        verify(python).readChain(argThat(sent -> sent.path("expiry").asText().equals("2026-12-22") && sent.path("asOf").asText().startsWith("2026-12-18T15:30")));
        chains.chain("NIFTY", EXPIRY);
        verify(angel, times(2)).post(contains("quote"), any()); // the same answer, kept for a few seconds
    }

    @Test
    void thePricesAreShownEvenWithoutPython() {
        quotes();
        assertThat(chains.chain("NIFTY", EXPIRY).reading()).isNull();
    }

    @Test
    void itSaysWhyThereIsNothingToShow() {
        when(angel.post(contains("quote"), any())).thenReturn(node("{\"status\":false,\"message\":\"Invalid Token\"}"));
        assertThatThrownBy(() -> chains.chain("NIFTY", null)).isInstanceOf(IllegalStateException.class).hasMessageContaining("Invalid Token");
        assertThatThrownBy(() -> chains.chain("GOLD", null)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> chains.chain("NIFTY", LocalDate.of(2026, 12, 23))).isInstanceOf(IllegalArgumentException.class);
        when(session.getJwtToken()).thenReturn(null);
        assertThatThrownBy(() -> chains.chain("NIFTY", null)).hasMessageContaining("Connect Angel One");
    }
}
