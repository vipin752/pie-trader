package com.pietrader.history;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

/**
 * Which broker trades are PIE Trader's own. Only the order number decides: a live order that PIE Trader itself recorded.
 * The same option, time or size is never enough. Paper orders have no broker number and can never match.
 */
@Service
public class Reconciliation {

    private static final double PAISA = 0.05;

    private final JdbcClient db;
    private final String trader;

    public Reconciliation(JdbcClient db, @Value("${pie.trading.client-id:}") String trader) {
        this.db = db;
        this.trader = trader.trim().toLowerCase();
    }

    /** {@code firstStop} is null when the journal does not have it; then there is no R. */
    public record PieOrder(String orderId, String symbol, String strike, int quantity, double entryPrice, Double firstStop, long entryTime) {
        LocalDate day() { return Instant.ofEpochMilli(entryTime).atZone(HistoryImport.INDIA).toLocalDate(); }
    }

    public enum State { MATCHED, DIFFERENT, NOT_AT_BROKER, DAY_NOT_READ }

    public record Check(LocalDate day, String option, State state, String why) {}

    /** Live orders of PIE Trader for this person. Everybody else has none: live trading exists for one account at most. */
    public List<PieOrder> ordersOf(String email) {
        if (trader.isEmpty() || !trader.equals(email)) return List.of();
        return db.sql("""
                SELECT e.order_id, e.symbol, e.strike, e.quantity, e.entry_price, j.first_stop, e.entry_time
                FROM public.trade_execution e LEFT JOIN public.trade_journal j ON j.trade_id = e.order_id
                WHERE e.mode = 'LIVE' AND e.order_id IS NOT NULL AND e.quantity > 0 AND e.entry_price IS NOT NULL AND e.status IS DISTINCT FROM 'FAILED' ORDER BY e.entry_time""").query(PieOrder.class).list();
    }

    /** A trade counts as PIE Trader's when every order that opened it is one of its own. */
    static boolean byPie(Trips.Trip t, Set<String> pieOrders) {
        return !t.openedBy().isEmpty() && pieOrders.containsAll(t.openedBy());
    }

    /** Each live order against the broker's fills with the same number. {@code read}: the days the records cover. */
    static List<Check> check(List<PieOrder> orders, List<Fill> fills, Set<LocalDate> read) {
        Map<String, List<Fill>> byOrder = new HashMap<>();
        for (Fill f : fills) if (f.orderId() != null) byOrder.computeIfAbsent(f.orderId(), k -> new ArrayList<>()).add(f);
        List<Check> out = new ArrayList<>();
        for (PieOrder o : orders) {
            String option = o.symbol() + " " + o.strike();
            var found = byOrder.get(o.orderId());
            if (found == null) {
                boolean known = read.contains(o.day());
                out.add(new Check(o.day(), option, known ? State.NOT_AT_BROKER : State.DAY_NOT_READ, known ? "The broker has no trade for this order." : "The broker's record of that day was not read."));
                continue;
            }
            int qty = found.stream().mapToInt(f -> f.buy() ? f.qty() : -f.qty()).sum();
            double average = found.stream().mapToDouble(f -> f.price().doubleValue() * f.qty()).sum() / found.stream().mapToInt(Fill::qty).sum();
            List<String> why = new ArrayList<>();
            if (qty != o.quantity()) why.add("PIE Trader bought %d, the broker says %d.".formatted(o.quantity(), qty));
            if (Math.abs(average - o.entryPrice()) > PAISA) why.add("PIE Trader noted ₹%.2f, the broker says ₹%.2f.".formatted(o.entryPrice(), average));
            out.add(new Check(o.day(), option, why.isEmpty() ? State.MATCHED : State.DIFFERENT, why.isEmpty() ? null : String.join(" ", why)));
        }
        return out;
    }
}
