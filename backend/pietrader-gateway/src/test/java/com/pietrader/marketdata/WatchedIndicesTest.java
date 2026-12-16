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
        return new MockEnvironment().withProperty("angel.watch.symbols", symbols).withProperty("trading.lot-size.NIFTY", "65");
    }

    @Test
    void the_shipped_settings_follow_all_five_indices() throws Exception {
        assertThat(new WatchedIndices(shipped()).symbols()).containsExactly("NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX");
    }

    @ParameterizedTest
    @CsvSource({"NIFTY,65", "BANKNIFTY,30", "FINNIFTY,60", "MIDCPNIFTY,120", "SENSEX,20"})
    void every_index_has_its_lot(String symbol, int lot) throws Exception {
        assertThat(new PositionSizingEngine(6, shipped()).lotSize(symbol)).isEqualTo(lot);
    }

    @Test
    void no_strike_is_chosen_in_the_settings() throws Exception {
        var text = new String(new org.springframework.core.io.ClassPathResource("application.properties").getInputStream().readAllBytes());
        assertThat(text).doesNotContain("strike.gap", "atm.range", "default.atm", "spot.token");
    }

    @Test
    void the_list_can_be_shortened_and_written_loosely() {
        var indices = new WatchedIndices(one(" nifty , NIFTY,"));
        assertThat(indices.symbols()).containsExactly("NIFTY");
        assertThat(indices.contains("SENSEX")).isFalse();
    }

    @Test
    void a_missing_or_wrong_setting_stops_the_start_and_names_itself() {
        assertThatThrownBy(() -> new WatchedIndices(one("NIFTY,SENSEX"))).hasMessageContaining("trading.lot-size.SENSEX");
        assertThatThrownBy(() -> new WatchedIndices(one(" , "))).hasMessageContaining("names no index");
        for (String bad : List.of("", "0", "-65", "many", "6.5"))
            assertThatThrownBy(() -> new WatchedIndices(one("NIFTY").withProperty("trading.lot-size.NIFTY", bad))).hasMessageContaining("trading.lot-size.NIFTY");
    }

    @ParameterizedTest
    @CsvSource({"MIDCPNIFTY,13062.6,13075,25", "SENSEX,80149,80100,100", "NIFTY,26137.4,26150,50"})
    void the_market_state_for_python_uses_the_listed_strikes_of_one_expiry(String symbol, double price, int atm, int gap) throws Exception {
        var producer = mock(MarketStateKafkaProducer.class);
        var builder = new MarketStateBuilder(producer, mock(AngelTokenService.class), new WatchedIndices(shipped()));
        ReflectionTestUtils.setField(builder, "marketOpenStr", "00:00");
        ReflectionTestUtils.setField(builder, "marketCloseStr", "23:59:59");
        var today = java.time.LocalDate.now(java.time.ZoneId.of("Asia/Kolkata"));
        builder.onTick(Map.of("token", "i", "symbol", symbol, "optionType", "SPOT", "ltp", price));
        for (int n = -30; n <= 30; n++)
            builder.onTick(tick("c" + n, symbol, atm + n * gap, today.plusDays(3)));
        builder.onTick(tick("later", symbol, atm + 1, today.plusDays(10)));  // asked for by hand: not in this chain
        builder.onTick(tick("over", symbol, atm + 2, today));
        builder.onTick(tick("x", "BANKEX", 1, today.plusDays(3)));
        builder.buildAndPublish();

        var sent = ArgumentCaptor.forClass(MarketStateDTO.class);
        verify(producer).publish(sent.capture());
        assertThat(sent.getValue().getSymbol()).isEqualTo(symbol);
        assertThat(sent.getValue().getAtm()).isEqualTo(atm);
        assertThat(sent.getValue().getStrikes()).hasSize(25);
        assertThat(sent.getValue().getStrikes().getFirst().getStrike()).isEqualTo(atm - 12 * gap);
        assertThat(builder.spot(symbol)).isEqualTo(price);
        assertThat(builder.spot("BANKEX")).isZero();
    }

    private static Map<String, Object> tick(String token, String symbol, int strike, java.time.LocalDate expiry) {
        return Map.of("token", token, "symbol", symbol, "optionType", "CE", "strike", strike, "ltp", 100, "oi", 5, "expiry", expiry.toString());
    }
}
