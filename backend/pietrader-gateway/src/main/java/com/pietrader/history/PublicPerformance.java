package com.pietrader.history;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Function;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;

import com.fasterxml.jackson.databind.JsonNode;
import com.pietrader.client.PythonAnalyticsClient;

import lombok.extern.slf4j.Slf4j;

/**
 * PIE Trader's own results for everybody, in R only: no rupees, no accounts, no people, no single trades.
 * Past, paper and live results stand side by side and are never added together. Nothing here reads a user's broker history.
 */
@Service
@Slf4j
public class PublicPerformance {

    /** A result this close to zero, in R, is neither won nor lost. As in pie_trader/live/option_outcomes.py. */
    private static final double EVEN = 0.05;
    static final int ENOUGH = 30;
    /** Below this many people, or trades a person, a study would say too much about one of them. */
    static final int PEOPLE = 10;

    private final JdbcClient db;
    private final HistoryRepository history;
    private final Reconciliation reconciliation;
    private final PythonAnalyticsClient python;
    private final String trader;
    Clock clock = Clock.system(HistoryImport.INDIA);

    public PublicPerformance(JdbcClient db, HistoryRepository history, Reconciliation reconciliation, PythonAnalyticsClient python, @Value("${pie.trading.client-id:}") String trader) {
        this.db = db;
        this.history = history;
        this.reconciliation = reconciliation;
        this.python = python;
        this.trader = trader.trim().toLowerCase();
    }

    /** INDEPENDENTLY_AUDITED is in the list of levels on the page, but nothing in this program can give it: that takes an auditor. */
    public enum Level { BACKTESTED, PAPER_VERIFIED, BROKER_RECONCILED }

    public enum State { READY, NONE, NOT_AVAILABLE }

    public record Group(String name, int trades, Double averageNetR, Double profitFactor, Double winRate) {}

    /**
     * {@code from} and {@code to}: the days that were looked at. Figures are net of brokerage and taxes unless their name says gross.
     * {@code leftOut}: trades that are not in the figures, and {@code notes} say why.
     */
    public record Section(Level level, State state, String execution, String source, LocalDate from, LocalDate to, boolean enough, Figures figures, List<Figures.Period> monthly,
                          List<Group> instruments, List<Group> strategies, List<Group> plans, int leftOut, Coverage coverage, List<String> notes) {}

    public record Coverage(int days, int daysWithPrices) {}

    /** {@code open}: may people without a login see it? */
    public record View(boolean open, Instant updatedAt, String unit, List<Section> sections) {}

    private record Row(LocalDate day, String instrument, String strategy, String plan, double gross, double net) {}

    public View view() {
        return new View(history.isPublic(), clock.instant(), "R, the amount risked in a trade", List.of(past(), paper(), live()));
    }

    public void open(boolean open, String actor) { history.setPublic(open, actor); }

    private Section past() {
        JsonNode data = python.performance("NIFTY");
        if (data == null) return empty(Level.BACKTESTED, State.NOT_AVAILABLE, "Simulated on past prices", "The past trades are being read or the analytics service is off.");
        List<Row> rows = new ArrayList<>();
        for (JsonNode t : data.path("trades"))
            rows.add(new Row(LocalDate.parse(t.path("day").asText()), data.path("symbol").asText(), strategy(t.path("strategy").asText()), "1:" + t.path("plan").asInt(), t.path("grossR").asDouble(), t.path("netR").asDouble()));
        return section(Level.BACKTESTED, "Simulated on past prices", "Today's rules on stored NIFTY option prices", day(data, "from"), day(data, "to"), rows, 0,
            new Coverage(data.path("daysWithSetups").asInt(), data.path("daysWithPrices").asInt()), List.of(
                "Nobody traded this. Real orders would have done worse: the difference between buying and selling price and slippage are not recorded, so they are not in it.",
                "The rules were changed in December 2026 with these years in view, so a good result here proves little.",
                "Days without stored option prices are left out, not estimated."));
    }

    private record Paper(Long exitAt, String symbol, String regime, String strategy, Integer play, Double entry, Double firstStop, Integer quantity, Double pnl, Double charges) {}

    private Section paper() {
        var all = db.sql("""
                SELECT exit_at, symbol, regime, strategy, play, entry, first_stop, quantity, pnl, charges FROM public.trade_journal
                WHERE is_closed AND pnl IS NOT NULL AND exit_at IS NOT NULL AND mode = 'PAPER' AND strategy IS DISTINCT FROM 'MANUAL' ORDER BY exit_at""").query(Paper.class).list();
        List<Row> rows = new ArrayList<>();
        for (Paper p : all) {
            double risk = p.entry() == null || p.firstStop() == null || p.quantity() == null ? 0 : (p.entry() - p.firstStop()) * p.quantity();
            if (risk <= 0 || p.charges() == null) continue;
            rows.add(new Row(Instant.ofEpochMilli(p.exitAt()).atZone(HistoryImport.INDIA).toLocalDate(), p.symbol(), "Not recorded", p.play() == null ? "Not recorded" : "1:" + p.play(), p.pnl() / risk, (p.pnl() - p.charges()) / risk));
        }
        if (all.isEmpty()) return empty(Level.PAPER_VERIFIED, State.NONE, "Paper, at live prices", "No paper trade is closed yet.");
        return section(Level.PAPER_VERIFIED, "Paper, at live prices", "PIE Trader's own journal, written at the moment of each trade", rows.isEmpty() ? null : rows.getFirst().day(), rows.isEmpty() ? null : rows.getLast().day(), rows,
            all.size() - rows.size(), null, List.of("Bought at the asking price and sold at the bid where the feed had them. Every order is taken as filled in full, which real orders are not.",
                "Trades entered by hand are not in it. Trades without a recorded first stop or charges are left out."));
    }

    /** Only orders whose number, size and price agree with the broker's record. The others are counted, not shown as results. */
    private Section live() {
        String execution = "Live orders";
        var orders = reconciliation.ordersOf(trader);
        if (orders.isEmpty()) return empty(Level.BROKER_RECONCILED, State.NONE, execution, "PIE Trader has placed no live orders. They are locked.");
        Map<String, Reconciliation.PieOrder> matched = new TreeMap<>();
        List<Trips.Trip> trips = new ArrayList<>();
        for (var account : history.accounts(trader)) {
            var fills = history.fills(account.id());
            var checks = Reconciliation.check(orders, fills, MyPerformance.covered(history.finished(account.id())));
            for (int i = 0; i < orders.size(); i++) if (checks.get(i).state() == Reconciliation.State.MATCHED) matched.put(orders.get(i).orderId(), orders.get(i));
            trips.addAll(Trips.of(fills).trips().stream().filter(t -> Reconciliation.byPie(t, matched.keySet())).toList());
        }
        trips.sort(Comparator.comparing(Trips.Trip::closed));
        List<Row> rows = new ArrayList<>();
        for (var t : trips) {
            Double stop = matched.get(t.openedBy().iterator().next()).firstStop();
            double risk = stop == null ? 0 : t.bought() - stop * t.qty();
            if (t.openedBy().size() == 1 && risk > 0 && t.chargesFrom().equals("BROKER")) rows.add(new Row(t.closed(), t.underlying(), "Not recorded", "Not recorded", t.gross() / risk, t.net() / risk));
        }
        if (rows.isEmpty()) return empty(Level.BROKER_RECONCILED, State.NONE, execution, "%d live orders exist, but none is closed and confirmed by the broker's record with its charges.".formatted(orders.size()));
        return section(Level.BROKER_RECONCILED, execution, "The broker's own record, matched by order number", rows.getFirst().day(), rows.getLast().day(), rows, orders.size() - rows.size(), null,
            List.of("Only orders whose number, size and price agree with the broker, with the broker's own charges."));
    }

    private static Section empty(Level level, State state, String execution, String why) {
        return new Section(level, state, execution, null, null, null, false, null, List.of(), List.of(), List.of(), List.of(), 0, null, List.of(why));
    }

    private static Section section(Level level, String execution, String source, LocalDate from, LocalDate to, List<Row> rows, int leftOut, Coverage coverage, List<String> notes) {
        var figures = Figures.of(closed(rows), EVEN);
        return new Section(level, rows.isEmpty() ? State.NONE : State.READY, execution, source, from, to, rows.size() >= ENOUGH, figures, Figures.by(Figures::month, closed(rows)),
            groups(rows, Row::instrument), groups(rows, Row::strategy), groups(rows, Row::plan), leftOut, coverage, notes);
    }

    private static List<Group> groups(List<Row> rows, Function<Row, String> name) {
        var parts = new TreeMap<String, List<Row>>();
        for (Row r : rows) parts.computeIfAbsent(name.apply(r), k -> new ArrayList<>()).add(r);
        return parts.entrySet().stream().map(e -> {
            var f = Figures.of(closed(e.getValue()), EVEN);
            return new Group(e.getKey(), f.trades(), f.average(), f.profitFactor(), f.winRate());
        }).toList();
    }

    private static List<Figures.Closed> closed(List<Row> rows) { return rows.stream().map(r -> new Figures.Closed(r.day(), r.gross(), r.net())).toList(); }
    private static LocalDate day(JsonNode n, String field) { return n.path(field).isTextual() ? LocalDate.parse(n.path(field).asText()) : null; }
    private static String strategy(String kind) { return switch (kind) { case "order_block" -> "Order block"; case "pullback" -> "Pullback"; default -> kind; }; }

    // ---------- Study over people who agreed; for the owner, never public ----------

    /** Medians over people, each counted once, so that nobody's size shows. {@code ready} is false, and the rest null, below {@link #PEOPLE} people. */
    public record Study(int needed, boolean ready, Integer people, Double medianWinRate, Double medianProfitFactor) {}

    public Study study() {
        List<Figures> each = new ArrayList<>();
        for (String email : history.consenting()) {
            List<Figures.Closed> closed = new ArrayList<>();
            for (var account : history.accounts(email))
                for (var t : Trips.of(history.fills(account.id())).trips()) if (t.sure() && t.net() != null) closed.add(new Figures.Closed(t.closed(), t.gross(), t.net()));
            if (closed.size() >= PEOPLE) each.add(Figures.of(closed, 0));
        }
        if (each.size() < PEOPLE) return new Study(PEOPLE, false, null, null, null);
        return new Study(PEOPLE, true, each.size() / 5 * 5, median(each.stream().map(Figures::winRate).toList()), median(each.stream().map(f -> f.profitFactor() == null ? Double.MAX_VALUE : f.profitFactor()).toList()));
    }

    /** Rounded, because an exact number can be traced to a person. */
    private static Double median(List<Double> values) {
        var v = values.stream().sorted().toList();
        double m = (v.get((v.size() - 1) / 2) + v.get(v.size() / 2)) / 2;
        return m > 1e6 ? null : Math.round(m * 10) / 10.0;
    }
}
