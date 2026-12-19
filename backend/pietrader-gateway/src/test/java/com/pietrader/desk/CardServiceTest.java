package com.pietrader.desk;

import com.pietrader.execution.Charges;
import com.pietrader.execution.PositionSizingEngine;
import com.pietrader.marketdata.LiveStrikes;
import com.pietrader.marketdata.MarketStateBuilder.LiveOption;
import com.pietrader.risk.RiskEngineClient;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.time.LocalDate;
import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class CardServiceTest {

    private static final LocalDate END = LocalDate.now().plusDays(4);

    private final LiveStrikes strikes = mock(LiveStrikes.class);
    private final RiskEngineClient risk = mock(RiskEngineClient.class);
    private final PositionSizingEngine sizing = mock(PositionSizingEngine.class);
    private final CardService cards = new CardService(strikes, risk, sizing);

    @BeforeEach
    void three_lots_of_65() {
        when(sizing.lotSize("NIFTY")).thenReturn(65);
        when(risk.size(anyInt(), anyBoolean())).thenReturn(new RiskEngineClient.Size(3, 3, null));
        when(risk.preview(any())).thenReturn(new RiskEngineClient.Decision(true, List.of()));
        when(strikes.price(any(), any(), any())).thenReturn(Optional.empty());
    }

    private void price(double ltp, double bid, double ask) {
        when(strikes.price(any(), any(), any())).thenReturn(Optional.of(new LiveOption(ltp, END, bid, ask)));
    }

    @Test
    void the_cards_rupees_by_hand() {
        price(200, 199.5, 200.5);
        var c = cards.read("NIFTY", "25900 CE", END, 200, 184, 3);
        assertThat(c.live()).isTrue();
        assertThat(c.quantity()).isEqualTo(195);
        assertThat(c.cost()).isEqualTo(39_000);
        assertThat(c.risk()).isEqualTo(3_120);             // 16 x 195
        assertThat(c.stopPercent()).isEqualTo(8);
        assertThat(c.reward()).isEqualTo(8_320);           // 65 x 32 + 130 x 48
        assertThat(c.spreadCost()).isEqualTo(195);
        assertThat(c.chargesAtTarget()).isEqualTo(Charges.estimate(39_000, 47_320, 3));
        assertThat(c.netRatio()).isLessThan(8_320 / 3_120.0).isBetween(2.2, 2.4);
        assertThat(c.allowed()).isTrue();
        verify(risk, never()).refusal(any());              // a card never reserves money
    }

    @Test
    void without_a_live_price_the_cards_own_price_is_used_and_said() {
        var c = cards.read("NIFTY", "25900 CE", END, 200, 184, 3);
        assertThat(c.live()).isFalse();
        assertThat(c.price()).isEqualTo(200);
        assertThat(c.spreadCost()).isNull();
    }

    @Test
    void the_card_names_the_plan_that_money_and_style_allow() {
        price(200, 199.5, 200.5);
        when(risk.size(10, false)).thenReturn(new RiskEngineClient.Size(6, 6, null));
        var c = cards.read("NIFTY", "25900 CE", END, 200, 184, 10);
        assertThat(c.play()).as("ten lots need more money, so it is traded as 1:6").isEqualTo(6);
        assertThat(c.lots()).isEqualTo(6);
        assertThat(c.target()).isEqualTo(296);
        assertThat(c.reward()).isEqualTo(65 * 16.0 * (3 * 3 + 2 * 5 + 6));
    }

    @Test
    void every_refusal_is_on_the_card() {
        when(risk.preview(any())).thenReturn(new RiskEngineClient.Decision(false, List.of("This session already had its NIFTY trade.")));
        assertThat(cards.read("NIFTY", "25900 CE", END, 200, 184, 3).reasons()).containsExactly("This session already had its NIFTY trade.");
        price(205, 204.5, 205.5);
        assertThat(cards.read("NIFTY", "25900 CE", END, 200, 184, 3).reasons()).containsExactly("The price has already moved away from the plan.");
        price(200, 190, 200);
        assertThat(cards.read("NIFTY", "25900 CE", END, 200, 184, 3).reasons()).anyMatch(r -> r.contains("too wide"));
        price(180, 179.5, 180.5);
        var below = cards.read("NIFTY", "25900 CE", END, 200, 184, 3);
        assertThat(below.allowed()).isFalse();
        assertThat(below.reasons()).containsExactly("The price is already at or below the stop.");
        when(risk.size(anyInt(), anyBoolean())).thenReturn(new RiskEngineClient.Size(0, 10, "A 1:10 trade today needs more."));
        price(200, 199.5, 200.5);
        assertThat(cards.read("NIFTY", "25900 CE", END, 200, 184, 10).reasons()).containsExactly("A 1:10 trade today needs more.");
        assertThatThrownBy(() -> cards.read("NIFTY", "25900 CE", END, 180, 184, 3)).isInstanceOf(IllegalArgumentException.class);
    }
}
