package com.pietrader.history;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.pietrader.execution.Charges;

import static org.assertj.core.api.Assertions.assertThat;

/** Pairing, figures, Angel One's books and the matching of orders, all without a database. */
class TripsTest {

    static final String CE = "NIFTY 22 DEC 2026 25700 CE";
    static final LocalDate MON = LocalDate.of(2026, 12, 14);

    static Fill fill(LocalDate day, String time, String side, int qty, double price, String trade, String order, Double charges) {
        return new Fill(day, time == null ? null : LocalTime.parse(time), "NSE", side, CE, qty, BigDecimal.valueOf(price), trade, order, charges == null ? null : BigDecimal.valueOf(charges));
    }

    @Test
    void an_order_filled_in_parts_and_sold_in_parts_is_one_trade() {
        var r = Trips.of(List.of(fill(MON, "10:00:01", "BUY", 65, 100, "1", "A", null), fill(MON, "10:00:02", "BUY", 130, 101, "2", "A", null),
            fill(MON, "10:30:00", "SELL", 65, 120, "3", "B", null), fill(MON, "11:00:00", "SELL", 130, 130, "4", "C", null)));
        assertThat(r.rest()).isEmpty();
        var t = r.trips().getFirst();
        assertThat(r.trips()).hasSize(1);
        assertThat(t.qty()).isEqualTo(195);
        assertThat(t.fills()).isEqualTo(4);
        assertThat(t.gross()).isEqualTo(65 * 120 + 130 * 130 - 65 * 100 - 130 * 101);
        assertThat(t.charges()).as("three orders, not four fills").isEqualTo(Charges.estimate(19_630, 24_700, 3));
        assertThat(t.chargesFrom()).isEqualTo("ESTIMATE");
    }

    @Test
    void the_brokers_own_charges_are_used_only_when_every_fill_has_them() {
        var whole = Trips.of(List.of(fill(MON, null, "BUY", 65, 100, "1", "A", 24.5), fill(MON, null, "SELL", 65, 110, "2", "B", 35.25))).trips().getFirst();
        assertThat(whole.charges()).isEqualTo(59.75);
        assertThat(whole.net()).isEqualTo(650 - 59.75);
        assertThat(whole.chargesFrom()).isEqualTo("BROKER");
        assertThat(Trips.of(List.of(fill(MON, null, "BUY", 65, 100, "1", "A", 24.5), fill(MON, null, "SELL", 65, 110, "2", "B", null))).trips().getFirst().chargesFrom()).isEqualTo("ESTIMATE");
        var share = new Fill(MON, null, "NSE", "BUY", "SBIN", 1, BigDecimal.TEN, "7", "X", null);
        var sold = new Fill(MON, null, "NSE", "SELL", "SBIN", 1, BigDecimal.TEN, "8", "Y", null);
        assertThat(Trips.of(List.of(share, sold)).trips().getFirst().net()).as("shares have other charges: not guessed").isNull();
    }

    @Test
    void without_a_clock_the_exchange_number_gives_the_order_and_length_comes_first() {
        var r = Trips.of(List.of(fill(MON, null, "SELL", 65, 110, "1000", "B", 1.0), fill(MON, null, "BUY", 65, 100, "999", "A", 1.0)));
        assertThat(r.trips().getFirst().sold()).isFalse();
        // One fill of the day has no clock, so the clock of the other cannot decide.
        assertThat(Trips.of(List.of(fill(MON, "10:00", "SELL", 65, 110, "1000", "B", 1.0), fill(MON, null, "BUY", 65, 100, "999", "A", 1.0))).trips().getFirst().sold()).isFalse();
    }

    @Test
    void a_missing_purchase_is_never_paired_with_a_later_one_as_if_it_were_certain() {
        var r = Trips.of(List.of(fill(MON, null, "SELL", 65, 110, "1", "A", 1.0), fill(MON.plusDays(1), null, "BUY", 65, 100, "2", "B", 1.0)));
        assertThat(r.trips().getFirst().sure()).isFalse();
        assertThat(Trips.of(List.of(fill(MON, null, "SELL", 65, 110, "1", "A", 1.0), fill(MON, null, "BUY", 65, 100, "2", "B", 1.0))).trips().getFirst()).satisfies(t -> {
            assertThat(t.sure()).as("sold first and bought back the same day").isTrue();
            assertThat(t.sold()).isTrue();
            assertThat(t.gross()).isEqualTo(650);
        });
        assertThat(Trips.of(List.of(fill(MON, null, "SELL", 65, 110, "1", "A", 1.0))).rest().getFirst().qty()).isEqualTo(-65);
    }

    @Test
    void selling_more_than_is_held_ends_one_trade_and_begins_another_and_no_rupee_is_lost() {
        var r = Trips.of(List.of(fill(MON, "10:00", "BUY", 65, 100, "1", "A", 10.0), fill(MON, "10:10", "SELL", 130, 110, "2", "B", 20.0), fill(MON, "10:20", "BUY", 65, 90, "3", "C", 10.0)));
        assertThat(r.trips()).extracting(Trips.Trip::gross).containsExactlyInAnyOrder(650.0, 1300.0);
        assertThat(r.trips().stream().mapToDouble(Trips.Trip::charges).sum()).isEqualTo(40);
    }

    @Test
    void an_option_that_ran_out_is_not_counted_as_a_result() {
        var rest = Trips.of(List.of(fill(MON, null, "BUY", 65, 100, "1", "A", 1.0))).rest().getFirst();
        assertThat(rest.expiry()).isEqualTo(LocalDate.of(2026, 12, 22));
        assertThat(rest.value()).isEqualTo(6_500);
    }

    @Test
    void another_expiry_or_a_renamed_contract_is_another_trade() {
        var other = new Fill(MON, null, "NSE", "SELL", "NIFTY 29 DEC 2026 25700 CE", 65, BigDecimal.TEN, "2", "B", null);
        var r = Trips.of(List.of(fill(MON, null, "BUY", 65, 100, "1", "A", 1.0), other));
        assertThat(r.trips()).isEmpty();
        assertThat(r.rest()).hasSize(2);
    }

    @Test
    void figures_by_hand_and_periods_of_the_indian_year() {
        var list = List.of(new Figures.Closed(LocalDate.of(2026, 3, 31), 110, 100), new Figures.Closed(LocalDate.of(2026, 4, 1), -190, -200), new Figures.Closed(LocalDate.of(2026, 4, 3), 60, 50), new Figures.Closed(LocalDate.of(2026, 4, 6), 5, 0));
        var f = Figures.of(list, 0);
        assertThat(f).extracting(Figures::trades, Figures::won, Figures::lost, Figures::even, Figures::winRate).containsExactly(4, 2, 1, 1, 50.0);
        assertThat(f).extracting(Figures::gross, Figures::costs, Figures::net, Figures::average, Figures::profitFactor, Figures::largestFall).containsExactly(-15.0, 35.0, -50.0, -12.5, 0.75, 200.0);
        assertThat(Figures.by(Figures::year, list)).extracting(Figures.Period::from).containsExactly(LocalDate.of(2025, 4, 1), LocalDate.of(2026, 4, 1));
        assertThat(Figures.by(Figures::week, list)).extracting(Figures.Period::from, Figures.Period::trades).containsExactly(org.assertj.core.groups.Tuple.tuple(LocalDate.of(2026, 3, 30), 3), org.assertj.core.groups.Tuple.tuple(LocalDate.of(2026, 4, 6), 1));
        assertThat(Figures.of(List.of(), 0)).extracting(Figures::winRate, Figures::average, Figures::profitFactor).containsOnlyNulls();
        assertThat(Figures.of(list.subList(0, 1), 0).profitFactor()).as("no loss yet").isNull();
    }

    static JsonNode json(String text) {
        try { return new ObjectMapper().readTree(text.replace('\'', '"')); } catch (Exception e) { throw new IllegalStateException(e); }
    }

    static final String ORDER = "{'orderid':'%s','updatetime':'%s','transactiontype':'%s','tradingsymbol':'NIFTY22DEC2625700CE','optiontype':'CE','expirydate':'22DEC2026','strikeprice':25700.0,'quantity':'%d','filledshares':'%d','status':'%s'}";
    static final String TRADE = "{'exchange':'NFO','tradingsymbol':'NIFTY22DEC2625700CE','optiontype':'CE','expirydate':'22DEC2026','strikeprice':25700.0,'transactiontype':'%s','fillprice':%s,'fillsize':'%d','orderid':'%s','fillid':'%s','filltime':'%s'}";

    @Test
    void angel_ones_books_get_their_date_from_the_order_and_the_contract_its_usual_name() {
        var orders = json("[" + ORDER.formatted("A", "18-Dec-2026 10:00:05", "BUY", 195, 130, "open") + "," + ORDER.formatted("R", "18-Dec-2026 10:01:00", "BUY", 65, 0, "rejected") + "]");
        var trades = json("[" + TRADE.formatted("BUY", "100.5", 65, "A", "11", "10:00:01") + "," + TRADE.formatted("BUY", "100.6", 65, "A", "12", "10:00:05") + "," + TRADE.formatted("BUY", "1", 65, "GONE", "13", "10:00:05") + "]");
        var books = AngelBooks.read(trades, orders, json("[{'tradingsymbol':'NIFTY22DEC2625700CE','optiontype':'CE','expirydate':'22DEC2026','strikeprice':'25700.0','netqty':'130','avgnetprice':'100.55','ltp':'101','unrealised':'58.5','producttype':'INTRADAY'},{'tradingsymbol':'X','netqty':'0'}]"));
        assertThat(books.fills()).extracting(Fill::day, Fill::exchange, Fill::contract, Fill::tradeId).containsExactly(
            org.assertj.core.groups.Tuple.tuple(LocalDate.of(2026, 12, 18), "NSE", CE, "11"), org.assertj.core.groups.Tuple.tuple(LocalDate.of(2026, 12, 18), "NSE", CE, "12"));
        assertThat(books.skipped()).as("a trade without its order has no date").isEqualTo(1);
        assertThat(books.orders()).hasSize(2);
        assertThat(books.positions()).extracting(AngelBooks.Position::qty).containsExactly(130);
        assertThat(AngelBooks.read(json("null"), json("null"), json("null")).skipped()).as("no trades that day").isZero();
        assertThat(AngelBooks.contract(json("{'tradingsymbol':'ITC-EQ','optiontype':'','expirydate':''}"))).isEqualTo("ITC");
    }

    @Test
    void only_the_order_number_makes_a_trade_pie_traders_own() {
        var day = java.time.Instant.parse("2026-12-14T04:30:00Z").toEpochMilli();
        var own = new Reconciliation.PieOrder("A", "NIFTY", "25700 CE", 65, 100, 90.0, day);
        var lost = new Reconciliation.PieOrder("Z", "NIFTY", "25700 CE", 65, 100, 90.0, day);
        var other = new Reconciliation.PieOrder("B2", "NIFTY", "25700 CE", 130, 100, null, day);
        var fills = List.of(fill(MON, null, "BUY", 65, 100, "1", "A", 1.0), fill(MON, null, "BUY", 65, 100.4, "2", "B2", 1.0));
        assertThat(Reconciliation.check(List.of(own, other, lost), fills, Set.of(MON))).extracting(Reconciliation.Check::state)
            .containsExactly(Reconciliation.State.MATCHED, Reconciliation.State.DIFFERENT, Reconciliation.State.NOT_AT_BROKER);
        assertThat(Reconciliation.check(List.of(lost), fills, Set.of()).getFirst().state()).isEqualTo(Reconciliation.State.DAY_NOT_READ);
        var same = Trips.of(List.of(fill(MON, null, "BUY", 65, 100, "1", "SOMEBODY", 1.0), fill(MON, null, "SELL", 65, 100, "2", "A", 1.0))).trips().getFirst();
        assertThat(Reconciliation.byPie(same, Set.of("A"))).as("same option and size, another order").isFalse();
        var unnamed = Trips.of(List.of(fill(MON, null, "BUY", 65, 100, "1", null, 1.0), fill(MON, null, "SELL", 65, 100, "2", null, 1.0))).trips().getFirst();
        assertThat(Reconciliation.byPie(unnamed, Set.of("A"))).as("no order number: not attributed").isFalse();
    }
}
