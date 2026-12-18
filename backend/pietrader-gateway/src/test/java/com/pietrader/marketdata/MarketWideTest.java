package com.pietrader.marketdata;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.pietrader.broker.angel.AngelRestClient;
import com.pietrader.broker.angel.AngelSessionManager;
import com.pietrader.broker.angel.AngelTokenService;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** With the contract list that is bundled, so the names are the broker's own. */
class MarketWideTest {

    private final ObjectMapper json = new ObjectMapper();
    private final AngelSessionManager session = mock(AngelSessionManager.class);
    private final AngelRestClient angel = mock(AngelRestClient.class);

    @Test
    void sectors_shares_and_cues_are_the_brokers_and_what_is_missing_is_said() {
        AngelTokenService tokens = new AngelTokenService();
        tokens.loadMasterContract();
        assertThat(tokens.toLookAt("Nifty IT")).isPresent();
        assertThat(tokens.toLookAt("GIFT NIFTY")).as("Angel One does not list it").isEmpty();
        MarketWide market = new MarketWide(session, tokens, angel, json);
        assertThatThrownBy(market::now).hasMessageContaining("Connect Angel One first");

        when(session.getJwtToken()).thenReturn("token");
        // Every contract rises 1%, except HDFCBANK, which falls 2%.
        when(angel.post(any(), any())).thenAnswer(call -> {
            ObjectNode answer = json.createObjectNode();
            var fetched = answer.putObject("data").putArray("fetched");
            json.readTree(call.<String>getArgument(1)).path("exchangeTokens").properties().forEach(e -> {
                assertThat(e.getValue().size()).isLessThanOrEqualTo(50);
                e.getValue().forEach(t -> fetched.addObject().put("exchange", e.getKey()).put("symbolToken", t.asText())
                    .put("ltp", "1333".equals(t.asText()) ? 98 : 101).put("close", 100));
            });
            return answer;
        });
        var wide = market.now();
        assertThat(wide.sectors()).hasSize(12).allSatisfy(s -> assertThat(s.changePct()).isEqualTo(1));
        assertThat(wide.shares().down()).isEqualTo(1);
        assertThat(wide.shares().worst().getFirst().name()).isEqualTo("HDFCBANK");
        assertThat(wide.shares().up() + wide.shares().down()).isEqualTo(wide.shares().counted());
        var gift = wide.cues().stream().filter(c -> c.name().equals("GIFT NIFTY")).findFirst().orElseThrow();
        assertThat(gift.price()).isNull();
        assertThat(gift.note()).contains("Not in Angel One");
        market.now();
        verify(angel, times(2)).post(any(), any()); // the second answer was kept
    }
}
