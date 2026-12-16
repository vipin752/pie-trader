package com.pietrader.marketdata;

import com.pietrader.broker.angel.AngelTokenService;
import com.pietrader.dto.market.MarketStateDTO;
import com.pietrader.execution.PositionSizingEngine;
import com.pietrader.marketdata.kafka.MarketStateKafkaProducer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.ArgumentCaptor;
import org.springframework.core.env.Environment;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.support.ResourcePropertySource;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

/** The real application.properties, and what happens when a setting is wrong. */
public class WatchedIndicesTest {

    /** application.properties as shipped. */
    public static Environment shipped() throws Exception {
        var env = new StandardEnvironment();
        env.getPropertySources().addLast(new ResourcePropertySource("classpath:application.properties"));
        return env;
    }

    private static MockEnvironment one(String symbols) {
        return new MockEnvironment().withProperty("angel.watch.symbols", symbols).withProperty("angel.index.symbol.NIFTY", "Nifty 50")
            .withProperty("angel.strike.gap.NIFTY", "50").withProperty("angel.atm.range.NIFTY", "500").withProperty("trading.lot-size.NIFTY", "65");
    }

    @Test
    void the_shipped_settings_follow_all_five_indices() throws Exception {
        assertThat(new WatchedIndices(shipped()).symbols()).containsExactly("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX");
    }

    @ParameterizedTest
    @CsvSource({"NIFTY,26137.4,26150,65", "BANKNIFTY,57651,57700,30", "FINNIFTY,26574.9,26550,60", "MIDCPNIFTY,13062.6,13075,120", "SENSEX,80149,80100,20"})
    void every_index_has_its_own_strikes_and_lot(String symbol, double price, int atm, int lot) throws Exception {
        assertThat(new WatchedIndices(shipped()).get(symbol).atm(price)).isEqualTo(atm);
        assertThat(new PositionSizingEngine(6, shipped()).lotSize(symbol)).isEqualTo(lot);
    }

    @Test
    void the_list_can_be_shortened_and_written_loosely() {
        var indices = new WatchedIndices(one(" nifty , NIFTY,"));
        assertThat(indices.symbols()).containsExactly("NIFTY");
        assertThat(indices.contains("SENSEX")).isFalse();
        assertThatThrownBy(() -> indices.get("SENSEX")).hasMessageContaining("not in angel.watch.symbols");
    }

    @Test
    void a_missing_or_wrong_setting_stops_the_start_and_names_itself() {
        assertThatThrownBy(() -> new WatchedIndices(one("NIFTY,SENSEX"))).hasMessageContaining("angel.index.symbol.SENSEX");
        assertThatThrownBy(() -> new WatchedIndices(one(" , "))).hasMessageContaining("names no index");
        for (String bad : List.of("0", "-50", "fifty", "50.5"))
            assertThatThrownBy(() -> new WatchedIndices(one("NIFTY").withProperty("angel.strike.gap.NIFTY", bad))).hasMessageContaining("angel.strike.gap.NIFTY");
        assertThatThrownBy(() -> new WatchedIndices(one("NIFTY").withProperty("trading.lot-size.NIFTY", ""))).hasMessageContaining("trading.lot-size.NIFTY");
    }

    /** MIDCPNIFTY used to get a gap of 50 here, so its nearest strike could be wrong. */
    @ParameterizedTest
    @CsvSource({"MIDCPNIFTY,13062.6,13075", "SENSEX,80149,80100", "NIFTY,26137.4,26150"})
    void the_market_state_for_python_has_the_right_nearest_strike(String symbol, double price, int atm) throws Exception {
        var producer = mock(MarketStateKafkaProducer.class);
        var builder = new MarketStateBuilder(producer, mock(AngelTokenService.class), new WatchedIndices(shipped()));
        ReflectionTestUtils.setField(builder, "marketOpenStr", "00:00");
        ReflectionTestUtils.setField(builder, "marketCloseStr", "23:59:59");
        builder.onTick(Map.of("token", "i", "symbol", symbol, "optionType", "SPOT", "ltp", price));
        builder.onTick(Map.of("token", "c", "symbol", symbol, "optionType", "CE", "strike", atm, "ltp", 100, "oi", 5));
        builder.onTick(Map.of("token", "x", "symbol", "BANKEX", "optionType", "CE", "strike", 1, "ltp", 100, "oi", 5));
        builder.buildAndPublish();

        var sent = ArgumentCaptor.forClass(MarketStateDTO.class);
        verify(producer).publish(sent.capture());
        assertThat(sent.getValue().getSymbol()).isEqualTo(symbol);
        assertThat(sent.getValue().getAtm()).isEqualTo(atm);
        assertThat(sent.getValue().getStrikes()).hasSize(1);
    }
}
