package com.pietrader.desk;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.pietrader.execution.Charges;
import com.pietrader.journal.entity.TradeJournalEntity;
import com.pietrader.journal.repository.TradeJournalRepository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class JournalServiceTest {

    private final TradeJournalRepository stored = mock(TradeJournalRepository.class);

    private static TradeJournalEntity trade(long at, double pnl, Double charges) {
        var j = new TradeJournalEntity();
        j.setSymbol("NIFTY"); j.setStrike("25900 CE"); j.setEntry(200.0); j.setExitAt(at); j.setPnl(pnl); j.setCharges(charges);
        if (charges != null) { j.setQuantity(195); j.setFirstStop(180.0); j.setPlay(3); } // risk 3,900
        return j;
    }

    @Test
    void charges_are_taken_off_and_the_largest_fall_is_from_the_best_total() {
        when(stored.findClosedOnPaper()).thenReturn(List.of(trade(4, 7_800, 200.0), trade(3, -3_900, 100.0), trade(2, -3_900, 100.0), trade(1, 7_800, 200.0)));
        var j = new JournalService(stored).read();
        assertThat(j.curve()).extracting(JournalService.Point::total).containsExactly(7_600.0, 3_600.0, -400.0, 7_200.0);
        var s = j.summary();
        assertThat(s.largestFall()).isEqualTo(8_000);
        assertThat(s.net()).isEqualTo(7_200);
        assertThat(s.charges()).isEqualTo(600);
        assertThat(s.winRate()).isEqualTo(50);
        assertThat(s.profitFactor()).isEqualTo(1.9);
        assertThat(s.averageR()).isEqualTo(0.5);
        assertThat(j.trades().getFirst().r()).isEqualTo(2);
    }

    @Test
    void no_trades_and_old_trades_without_charges_are_not_guessed() {
        when(stored.findClosedOnPaper()).thenReturn(List.of());
        assertThat(new JournalService(stored).read().summary().winRate()).isNull();
        when(stored.findClosedOnPaper()).thenReturn(List.of(trade(1, 500, null)));
        var j = new JournalService(stored).read();
        assertThat(j.trades().getFirst().charges()).isNull();
        assertThat(j.trades().getFirst().r()).isNull();
        assertThat(j.summary().profitFactor()).isNull();
    }

    @Test
    void an_example_by_hand() {
        // 3 lots bought at 200 (39,000), sold for 46,800 in two orders, so three orders:
        // (60 + 85,800 x 0.03563%) x 1.18 = 106.87, 46,800 x 0.15% = 70.20, 39,000 x 0.003% = 1.17; together 178.24
        double byHand = (60 + 85_800 * (0.0003553 + 0.000001)) * 1.18 + 46_800 * 0.0015 + 39_000 * 0.00003;
        assertThat(Charges.estimate(39_000, 46_800, 3)).isCloseTo(byHand, within(0.01)).isCloseTo(178.2, within(0.5));
    }
}
